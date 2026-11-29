#!/usr/bin/env python3
"""Bake the Northern Adriatic sea map for the Vipava theatre.

Produces ``public/media/vipava_sea.png``: a 1024 x 1024 RGBA texture covering
the exact 100 x 100 km regional box (x/z in [-50000, +50000] m).

Channels
    R  depth / 35 m                    (0 = shore, 255 = 35 m deep)
    G  distance to shore / 250 m       (0 = waterline, 255 = 250 m offshore)
    B  coastal sediment / turbidity    (0 = clear sapphire, 255 = muddy green)
    A  sea mask                        (255 sea, 0 land, 1 px coast feather)

Sources
    * EMODnet Bathymetry WCS ``emodnet:mean`` (float32 GeoTIFF, metres, land
      is positive / zero, water is negative).
    * ``public/media/vipava_dem.png`` decoded exactly like src/world/dem.js:
      val = (R << 8) | G, h = val / 16 - 200.

Pure Python + Pillow only -- numpy is deliberately not used.
"""

import io
import json
import math
import os
import sys
import time
import urllib.request
from array import array

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "public", "media")

# --- World projection, copied verbatim from scripts/bake_vipava.py -----------
M_PER_DEG_LAT = 111132.92
DEM_OFFSET = -200.0
DEM_SCALE = 16.0

# --- Output texture ---------------------------------------------------------
W = H = 1024
DEPTH_MAX_M = 35.0
SHORE_DIST_MAX_M = 250.0
SEA_LEVEL = 0.05          # same threshold as terrainview.js

WCS_ENDPOINT = "https://ows.emodnet-bathymetry.eu/wcs"
EMODNET_RETRIES = 4


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


def smoothstep(edge0, edge1, x):
    if edge0 == edge1:
        return 1.0 if x >= edge1 else 0.0
    t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


class WorldDEM:
    """Bilinear 16-bit RG elevation sampler in world metres."""

    def __init__(self, path, x_min, x_max, z_min, z_max):
        img = Image.open(path)
        if img.mode != "RGB":
            img = img.convert("RGB")
        self.w, self.h = img.size
        self.raw = img.tobytes()
        self.x_min = x_min
        self.x_max = x_max
        self.z_min = z_min
        self.z_max = z_max
        self.span_x = x_max - x_min
        self.span_z = z_max - z_min
        self._w1 = self.w - 1
        self._h1 = self.h - 1
        self._row_bytes = self.w * 3

    def sample(self, x, z):
        u = (x - self.x_min) / self.span_x * self._w1
        v = (z - self.z_min) / self.span_z * self._h1
        if u < 0.0:
            u = 0.0
        elif u > self._w1:
            u = self._w1
        if v < 0.0:
            v = 0.0
        elif v > self._h1:
            v = self._h1
        ix = int(u)
        iz = int(v)
        if ix >= self._w1:
            ix = self._w1 - 1
        if iz >= self._h1:
            iz = self._h1 - 1
        fx = u - ix
        fz = v - iz
        raw = self.raw
        rb = self._row_bytes
        o = iz * rb + ix * 3
        o2 = o + rb
        r0 = ((raw[o] << 8) | raw[o + 1]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        r1 = ((raw[o + 3] << 8) | raw[o + 4]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        s0 = ((raw[o2] << 8) | raw[o2 + 1]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        s1 = ((raw[o2 + 3] << 8) | raw[o2 + 4]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        top = r0 + (r1 - r0) * fx
        bot = s0 + (s1 - s0) * fx
        return top + (bot - top) * fz


# ---------------------------------------------------------------------------
# EMODnet bathymetry
# ---------------------------------------------------------------------------

def fetch_emodnet(lon_min, lat_min, lon_max, lat_max, width, height):
    url = (
        f"{WCS_ENDPOINT}?service=WCS&version=1.0.0&request=GetCoverage"
        "&coverage=emodnet:mean&crs=EPSG:4326"
        f"&bbox={lon_min:.6f},{lat_min:.6f},{lon_max:.6f},{lat_max:.6f}"
        f"&width={width}&height={height}&format=GeoTIFF"
    )
    last_err = None
    for attempt in range(1, EMODNET_RETRIES + 1):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": "falcon-infinite-sea-baker/1.0"})
            with urllib.request.urlopen(req, timeout=120) as resp:
                payload = resp.read()
            img = Image.open(io.BytesIO(payload))
            img.load()
            if img.size != (width, height):
                raise ValueError(f"EMODnet returned {img.size}, expected {(width, height)}")
            if img.mode != "F":
                img = img.convert("F")
            return img, len(payload)
        except Exception as err:  # noqa: BLE001 - retry transport/parse failures
            last_err = err
            print(f"[sea] EMODnet attempt {attempt}/{EMODNET_RETRIES} failed: {err}")
            time.sleep(1.0 + attempt)
    raise RuntimeError(f"EMODnet bathymetry request failed: {last_err}")


def float_image_values(img):
    vals = array("f")
    vals.frombytes(img.tobytes())
    if len(vals) != img.size[0] * img.size[1]:
        # Very defensive fallback if Pillow ever changes the F-mode layout.
        vals = array("f", img.getdata())
    return vals


# ---------------------------------------------------------------------------
# Exact Euclidean distance transform (Felzenszwalb & Huttenlocher, O(N))
# ---------------------------------------------------------------------------

def _edt_1d(f, n):
    inf = 1e20
    d = [0.0] * n
    v = [0] * n
    z = [0.0] * (n + 1)
    k = 0
    v[0] = 0
    z[0] = -inf
    z[1] = inf
    for q in range(1, n):
        fq = f[q] + q * q
        while True:
            p = v[k]
            s = (fq - (f[p] + p * p)) / (2.0 * (q - p))
            if s > z[k]:
                break
            k -= 1
        k += 1
        v[k] = q
        z[k] = s
        z[k + 1] = inf
    k = 0
    for q in range(n):
        while z[k + 1] < q:
            k += 1
        p = v[k]
        d[q] = (q - p) * (q - p) + f[p]
    return d


def distance_to_land(land, w, h):
    """Squared pixel distance to the nearest land pixel (exact Euclidean)."""
    inf = 1e20
    n = w * h
    f = [0.0 if land[k] else inf for k in range(n)]
    out = [0.0] * n
    for j in range(h):
        base = j * w
        out[base:base + w] = _edt_1d(f[base:base + w], w)
    for i in range(w):
        col = [out[j * w + i] for j in range(h)]
        col = _edt_1d(col, h)
        for j in range(h):
            out[j * w + i] = col[j]
    return out


def build_coast_bins(segs, cell):
    bins = {}
    floor = math.floor
    for idx, (ax, az, bx, bz) in enumerate(segs):
        cx0 = floor(min(ax, bx) / cell)
        cx1 = floor(max(ax, bx) / cell)
        cz0 = floor(min(az, bz) / cell)
        cz1 = floor(max(az, bz) / cell)
        for cx in range(cx0, cx1 + 1):
            for cz in range(cz0, cz1 + 1):
                bins.setdefault((cx, cz), []).append(idx)
    return bins


def coast_distance(px, pz, segs, bins, cell):
    """Exact point-to-coastline distance, metres (None when no segment near)."""
    bx = math.floor(px / cell)
    bz = math.floor(pz / cell)
    best = 1e30
    for ox in (-1, 0, 1):
        for oz in (-1, 0, 1):
            lst = bins.get((bx + ox, bz + oz))
            if not lst:
                continue
            for idx in lst:
                ax, az, bx2, bz2 = segs[idx]
                dx = bx2 - ax
                dz = bz2 - az
                l2 = dx * dx + dz * dz
                if l2 > 0.0:
                    t = ((px - ax) * dx + (pz - az) * dz) / l2
                    if t < 0.0:
                        t = 0.0
                    elif t > 1.0:
                        t = 1.0
                    ex = px - (ax + t * dx)
                    ez = pz - (az + t * dz)
                else:
                    ex = px - ax
                    ez = pz - az
                d2 = ex * ex + ez * ez
                if d2 < best:
                    best = d2
    if best >= 1e29:
        return None
    return math.sqrt(best)


def coastline_segments(heights, w, h, xs, zs, level):
    """Marching-squares coastline at `level`, sub-pixel world coordinates."""
    segs = []
    for j in range(h - 1):
        r0 = j * w
        r1 = r0 + w
        z0 = zs[j]
        z1 = zs[j + 1]
        for i in range(w - 1):
            h0 = heights[r0 + i]
            h1 = heights[r0 + i + 1]
            h3 = heights[r1 + i]
            h2 = heights[r1 + i + 1]
            c0 = h0 > level
            c1 = h1 > level
            c2 = h2 > level
            c3 = h3 > level
            code = c0 | (c1 << 1) | (c2 << 2) | (c3 << 3)
            if code == 0 or code == 15:
                continue
            x0 = xs[i]
            x1 = xs[i + 1]
            pts = []
            if c0 != c1:
                t = (level - h0) / (h1 - h0)
                pts.append((x0 + t * (x1 - x0), z0))
            if c1 != c2:
                t = (level - h1) / (h2 - h1)
                pts.append((x1, z0 + t * (z1 - z0)))
            if c2 != c3:
                t = (level - h2) / (h3 - h2)
                pts.append((x1 + t * (x0 - x1), z1))
            if c3 != c0:
                t = (level - h3) / (h0 - h3)
                pts.append((x0, z1 + t * (z0 - z1)))
            if len(pts) == 2:
                segs.append((pts[0][0], pts[0][1], pts[1][0], pts[1][1]))
            elif len(pts) == 4:
                segs.append((pts[0][0], pts[0][1], pts[1][0], pts[1][1]))
                segs.append((pts[2][0], pts[2][1], pts[3][0], pts[3][1]))
    return segs


# ---------------------------------------------------------------------------
# Bake
# ---------------------------------------------------------------------------

def main():
    t0 = time.time()
    meta = json.load(open(os.path.join(MEDIA, "vipava_meta.json"), "r"))
    ortho = json.load(open(os.path.join(MEDIA, "vipava_ortho_meta.json"), "r"))
    lat0 = float(meta["lat0"])
    lon0 = float(meta["lon0"])
    m_per_deg_lon = 111412.84 * math.cos(math.radians(lat0))

    reg = ortho["regional"]
    x_min, x_max = float(reg["xMin"]), float(reg["xMax"])
    z_min, z_max = float(reg["zMin"]), float(reg["zMax"])
    if abs((x_max - x_min) - 100000.0) > 1e-6 or abs((z_max - z_min) - 100000.0) > 1e-6:
        print(f"[sea] WARNING: regional box is {(x_max - x_min)/1000:.1f} x "
              f"{(z_max - z_min)/1000:.1f} km")

    lat_min = lat0 - z_max / M_PER_DEG_LAT
    lat_max = lat0 - z_min / M_PER_DEG_LAT
    lon_min = lon0 + x_min / m_per_deg_lon
    lon_max = lon0 + x_max / m_per_deg_lon
    print(f"[sea] world box x[{x_min:.0f}..{x_max:.0f}] z[{z_min:.0f}..{z_max:.0f}] m")
    print(f"[sea] WGS84 bbox lon[{lon_min:.4f}..{lon_max:.4f}] "
          f"lat[{lat_min:.4f}..{lat_max:.4f}]")

    # -- DEM ----------------------------------------------------------------
    dem = WorldDEM(os.path.join(MEDIA, "vipava_dem.png"),
                   x_min, x_max, z_min, z_max)

    # Pixel-centre coordinates, identical to dem.js / bake_vipava.py mapping.
    xs = [x_min + (i / (W - 1)) * (x_max - x_min) for i in range(W)]
    zs = [z_min + (j / (H - 1)) * (z_max - z_min) for j in range(H)]
    px_x = (x_max - x_min) / (W - 1)
    px_z = (z_max - z_min) / (H - 1)
    px_size = 0.5 * (px_x + px_z)

    heights = array("f", [0.0]) * (W * H)
    for j in range(H):
        z = zs[j]
        base = j * W
        for i in range(W):
            heights[base + i] = dem.sample(xs[i], z)
    print(f"[sea] DEM sampled at {W}x{H} in {time.time() - t0:.1f}s "
          f"({px_size:.2f} m/px)")

    land = bytearray(W * H)
    sea_count = 0
    for k in range(W * H):
        if heights[k] <= SEA_LEVEL:
            sea_count += 1
        else:
            land[k] = 1
    print(f"[sea] sea pixels: {sea_count} of {W*H} ({100.0*sea_count/(W*H):.2f}%)")

    # -- EMODnet ------------------------------------------------------------
    emod, nbytes = fetch_emodnet(lon_min, lat_min, lon_max, lat_max, W, H)
    evals = float_image_values(emod)
    ew, eh = emod.size
    print(f"[sea] EMODnet emodnet:mean {ew}x{eh} ({nbytes/1e6:.2f} MB)")

    # Precompute fractional source coordinates.
    us = []
    for i in range(W):
        lon = lon0 + xs[i] / m_per_deg_lon
        u = (lon - lon_min) / (lon_max - lon_min) * (ew - 1)
        iu = int(u)
        if iu < 0:
            iu, fu = 0, 0.0
        elif iu >= ew - 1:
            iu, fu = ew - 2, 1.0
        else:
            fu = u - iu
        us.append((iu, fu))
    vs = []
    for j in range(H):
        lat = lat0 - zs[j] / M_PER_DEG_LAT
        v = (lat_max - lat) / (lat_max - lat_min) * (eh - 1)
        iv = int(v)
        if iv < 0:
            iv, fv = 0, 0.0
        elif iv >= eh - 1:
            iv, fv = eh - 2, 1.0
        else:
            fv = v - iv
        vs.append((iv, fv))

    depth = array("f", [0.0]) * (W * H)
    valid_count = 0
    filled_count = 0

    # -- Distance to shore --------------------------------------------------
    t1 = time.time()
    dist2 = distance_to_land(land, W, H)
    segs = coastline_segments(heights, W, H, xs, zs, SEA_LEVEL)
    coast_cell = 300.0
    coast_bins = build_coast_bins(segs, coast_cell)
    print(f"[sea] exact EDT in {time.time() - t1:.1f}s; "
          f"coastline: {len(segs)} marching-squares segments")

    # -- Depth, fill and shore-distance normalisation ------------------------
    shore = array("f", [0.0]) * (W * H)
    shore_band_px2 = 4.5 * 4.5
    shore_fallback = 1000.0
    for j in range(H):
        iv, fv = vs[j]
        base = j * W
        e0 = iv * ew
        e1 = e0 + ew
        z = zs[j]
        for i in range(W):
            k = base + i
            if land[k]:
                continue
            iu, fu = us[i]
            a = evals[e0 + iu]
            b = evals[e0 + iu + 1]
            c = evals[e1 + iu]
            d = evals[e1 + iu + 1]
            top = a + (b - a) * fu
            bot = c + (d - c) * fu
            v = top + (bot - top) * fv

            d2 = dist2[k]
            if d2 <= shore_band_px2:
                dist_m = coast_distance(xs[i], z, segs, coast_bins, coast_cell)
                if dist_m is None:
                    dist_m = math.sqrt(d2) * px_size - 0.5 * px_size
                if dist_m < 0.0:
                    dist_m = 0.0
            else:
                dist_m = shore_fallback
            shore[k] = dist_m

            if v < 0.0 and v > -5000.0 and v == v:
                depth[k] = -v
                valid_count += 1
            else:
                depth[k] = min(3.0, dist_m * 0.015)
                filled_count += 1

    # Light 3x3 smoothing only in the coastal band: removes the seam between
    # EMODnet depth and distance-filled depth and pulls the beach to zero.
    t2 = time.time()
    smooth = array("f", depth)
    band = 4.0 * px_size
    kw = (1, 2, 1)
    for j in range(H):
        base = j * W
        for i in range(W):
            k = base + i
            if land[k] or shore[k] > band:
                continue
            acc = 0.0
            wsum = 0.0
            for dj in (-1, 0, 1):
                jj = j + dj
                if jj < 0 or jj >= H:
                    continue
                rbase = jj * W
                wj = kw[dj + 1]
                for di in (-1, 0, 1):
                    ii = i + di
                    if ii < 0 or ii >= W:
                        continue
                    wt = wj * kw[di + 1]
                    kk = rbase + ii
                    if not land[kk]:
                        acc += depth[kk] * wt
                    wsum += wt
            if wsum > 0.0:
                smooth[k] = acc / wsum
    depth = smooth
    print(f"[sea] coastal depth smoothing in {time.time() - t2:.1f}s")

    # -- Sediment -----------------------------------------------------------
    sediment = array("f", [0.0]) * (W * H)
    for j in range(H):
        base = j * W
        z = zs[j]
        for i in range(W):
            k = base + i
            if land[k]:
                continue
            x = xs[i]
            dep = depth[k]
            shallow = 1.0 - smoothstep(6.0, 14.0, dep)
            very_shallow = 1.0 - smoothstep(1.0, 4.5, dep)
            west = 1.0 - smoothstep(-26000.0, -8000.0, x)
            south = smoothstep(28000.0, 43000.0, z)
            east_coast = smoothstep(-20000.0, -4000.0, x) * smoothstep(15000.0, 26000.0, z)
            rock = max(south, east_coast)

            sed = 0.05
            sed += 0.62 * shallow * (0.30 + 0.70 * west)
            sed += 0.22 * very_shallow * (0.40 + 0.60 * west)
            sed *= (1.0 - 0.78 * rock)
            sediment[k] = clamp(sed, 0.05, 1.0)

    # -- Pack RGBA ----------------------------------------------------------
    t3 = time.time()
    inv_depth = 1.0 / DEPTH_MAX_M
    inv_shore = 1.0 / SHORE_DIST_MAX_M
    buf = bytearray(W * H * 4)
    for j in range(H):
        base = j * W
        for i in range(W):
            k = base + i
            o = k * 4
            if land[k]:
                # 0 depth / 0 shore / neutral sediment / 0 mask
                buf[o + 2] = 30
                continue
            r = int(depth[k] * inv_depth * 255.0 + 0.5)
            if r < 0:
                r = 0
            elif r > 255:
                r = 255
            g = int(shore[k] * inv_shore * 255.0 + 0.5)
            if g < 0:
                g = 0
            elif g > 255:
                g = 255
            b = int(sediment[k] * 255.0 + 0.5)
            if b < 0:
                b = 0
            elif b > 255:
                b = 255
            buf[o] = r
            buf[o + 1] = g
            buf[o + 2] = b

    # 1-pixel coast feather: 3x3 [1 2 1] binomial average of the sea mask,
    # only on sea pixels close to the coast. Land alpha is always exactly 0.
    for j in range(H):
        base = j * W
        for i in range(W):
            k = base + i
            if land[k]:
                continue
            d2 = dist2[k]
            if d2 > 2.25:  # more than 1.5 px from land -> full alpha
                buf[k * 4 + 3] = 255
                continue
            acc = 0
            for dj in (-1, 0, 1):
                jj = j + dj
                if jj < 0 or jj >= H:
                    continue
                rbase = jj * W
                wj = kw[dj + 1]
                for di in (-1, 0, 1):
                    ii = i + di
                    if ii < 0 or ii >= W:
                        continue
                    if not land[rbase + ii]:
                        acc += wj * kw[di + 1]
            a = int(acc * 255.0 / 16.0 + 0.5)
            buf[k * 4 + 3] = 255 if a > 255 else a

    out_path = os.path.join(MEDIA, "vipava_sea.png")
    Image.frombytes("RGBA", (W, H), bytes(buf)).save(out_path)
    print(f"[sea] packed RGBA in {time.time() - t3:.1f}s -> {out_path}")

    # -- Diagnostics --------------------------------------------------------
    sea_depths = [depth[k] for k in range(W * H) if not land[k]]
    sed_vals = [sediment[k] for k in range(W * H) if not land[k]]
    mean_d = sum(sea_depths) / len(sea_depths)
    print(f"[sea] valid EMODnet samples: {valid_count} "
          f"({100.0*valid_count/max(1,sea_count):.1f}% of sea)")
    print(f"[sea] distance-filled sea pixels: {filled_count}")
    print(f"[sea] depth m: min {min(sea_depths):.2f} mean {mean_d:.2f} "
          f"max {max(sea_depths):.2f}")
    print(f"[sea] sediment: min {min(sed_vals):.3f} mean "
          f"{sum(sed_vals)/len(sed_vals):.3f} max {max(sed_vals):.3f}")

    def report(name, lat, lon):
        x = (lon - lon0) * m_per_deg_lon
        z = -(lat - lat0) * M_PER_DEG_LAT
        i = int(round((x - x_min) / (x_max - x_min) * (W - 1)))
        j = int(round((z - z_min) / (z_max - z_min) * (H - 1)))
        i = max(0, min(W - 1, i))
        j = max(0, min(H - 1, j))
        k = j * W + i
        print(f"[sea] {name:18s} ({lat:.3f},{lon:.3f}) -> x={x:8.0f} z={z:8.0f} "
              f"h={heights[k]:7.2f} depth={depth[k]:5.2f}m shore={shore[k]:6.1f}m "
              f"sed={sediment[k]:.2f} mask={buf[k*4+3]}")

    report("Grado", 45.67, 13.38)
    report("Monfalcone bay", 45.7695, 13.5396)
    report("Off Istria/Piran", 45.52, 13.52)
    report("Open Adriatic", 45.45, 13.35)

    print(f"[sea] done in {time.time() - t0:.1f}s "
          f"({os.path.getsize(out_path)/1e6:.2f} MB)")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)