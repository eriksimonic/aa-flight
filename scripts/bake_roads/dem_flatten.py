# DEM load, resampling and road-embankment flattening for the road bake.
# Split from scripts/bake_road_sdf.py (pure move).

from PIL import Image, ImageDraw, ImageFilter
import math
import os
import sys
import time
from array import array

from .common import (
    FLATTEN_AIRPORT_KEEPOUT_M,
    FLATTEN_BLEND_M,
    FLATTEN_BORDER_FADE_M,
    FLATTEN_END_BLEND,
    FLATTEN_MAX_LIFT_M,
    FLATTEN_MIN_WIDTH_M,
    FLATTEN_RIVER_KEEPOUT_M,
    FLATTEN_SEA_EPS_M,
    FLATTEN_SHOULDER_M,
    FLATTEN_SMOOTH,
    FLATTEN_STEP_M,
    is_tunnel_way,
    resample,
    smoothstep,
)
from .cleanup import is_bridge_way


# ---------------------------------------------------------------------------
# DEM: 16-bit RG elevation grid (same encoding as src/world/dem.js)
# ---------------------------------------------------------------------------

class Dem:
    """A 16-bit RG-encoded elevation grid with world-space bounds."""

    def __init__(self, path, grid, x_min, x_max, z_min, z_max, offset, scale):
        self.path = path
        self.grid = int(grid)
        self.x_min, self.x_max = float(x_min), float(x_max)
        self.z_min, self.z_max = float(z_min), float(z_max)
        self.offset, self.scale = float(offset), float(scale)
        self.span_x = self.x_max - self.x_min
        self.span_z = self.z_max - self.z_min
        self.px_x = self.span_x / (self.grid - 1)
        self.px_z = self.span_z / (self.grid - 1)
        self.pixel_m = max(self.px_x, self.px_z)

        img = Image.open(path)
        if img.mode != "RGB":
            img = img.convert("RGB")
        if img.size != (self.grid, self.grid):
            raise SystemExit(f"{path}: got {img.size}, "
                             f"expected {self.grid}x{self.grid}")

        raw = img.tobytes()  # RGB RGB ... row-major, row 0 = zMin
        n = self.grid * self.grid
        # Pack R (high byte) and G (low byte) into native uint16.
        buf = bytearray(2 * n)
        buf[0::2] = raw[1::3]  # low byte first (little-endian friendly)
        buf[1::2] = raw[0::3]  # high byte
        vals = array("H")
        vals.frombytes(bytes(buf))
        if sys.byteorder == "big":
            vals.byteswap()
        self.vals = vals
        self.out = array("H", vals)
        self.raw = raw  # keep for the untouched blue channel

    def elev(self, idx):
        return self.offset + self.vals[idx] / self.scale

    def contains(self, x, z):
        return (self.x_min <= x <= self.x_max) and (self.z_min <= z <= self.z_max)

    def sample(self, x, z):
        """Bilinear elevation in metres at world (x, z), or None if outside."""
        if not self.contains(x, z):
            return None
        g = self.grid
        u = (x - self.x_min) / self.span_x * (g - 1)
        v = (z - self.z_min) / self.span_z * (g - 1)
        u = min(max(u, 0.0), g - 1.0)
        v = min(max(v, 0.0), g - 1.0)
        i0 = int(math.floor(u))
        j0 = int(math.floor(v))
        i1 = min(i0 + 1, g - 1)
        j1 = min(j0 + 1, g - 1)
        fx = u - i0
        fy = v - j0
        row0 = j0 * g
        row1 = j1 * g
        vals = self.vals
        v00 = vals[row0 + i0]
        v10 = vals[row0 + i1]
        v01 = vals[row1 + i0]
        v11 = vals[row1 + i1]
        top = v00 + (v10 - v00) * fx
        bot = v01 + (v11 - v01) * fx
        return self.offset + (top + (bot - top) * fy) / self.scale

    def encode(self):
        """Write the (rewritten) grid back, keeping the blue channel."""
        g = self.grid
        tmp = self.out.tobytes()  # native byte order, [low, high] on LE
        if sys.byteorder != "big":
            hi, lo = tmp[1::2], tmp[0::2]
        else:
            hi, lo = tmp[0::2], tmp[1::2]
        raw = bytearray(self.raw)
        raw[0::3] = hi
        raw[1::3] = lo
        Image.frombytes("RGB", (g, g), bytes(raw)).save(
            self.path, format="PNG", optimize=True)


def load_dems(media_dir, meta):
    outer = Dem(
        os.path.join(media_dir, "vipava_dem.png"),
        int(meta["grid"]),
        -float(meta["sizeM"]) * 0.5,
        float(meta["sizeM"]) * 0.5,
        -float(meta["sizeM"]) * 0.5,
        float(meta["sizeM"]) * 0.5,
        float(meta["offset"]),
        float(meta["scale"]),
    )
    hd = meta["hd"]
    inset = Dem(
        os.path.join(media_dir, os.path.basename(hd.get("url", "vipava_dem_hd.png"))),
        int(hd["grid"]),
        float(hd["xMin"]),
        float(hd["xMax"]),
        float(hd["zMin"]),
        float(hd["zMax"]),
        float(hd["offset"]),
        float(hd["scale"]),
    )
    return outer, inset


def smooth_series(values, window):
    n = len(values)
    if n < 3 or window <= 1:
        return list(values)
    half = window // 2
    out = [0.0] * n
    for i in range(n):
        lo = max(0, i - half)
        hi = min(n - 1, i + half)
        out[i] = sum(values[lo:hi + 1]) / (hi - lo + 1)
    return out


def road_profile(pts, height_at, half_width_m):
    """[(x, z, levelY, halfWidth)] along one way, smoothed so the grade is
    drivable. The level is sampled on the centreline only: the rasteriser then
    lays that one height across the whole carriageway."""
    samples = resample([[float(p[0]), float(p[1])] for p in pts], FLATTEN_STEP_M)
    hs = [height_at(x, z) for x, z in samples]
    if any(h is None for h in hs):
        known = [h for h in hs if h is not None]
        if not known:
            return None
        fill = known[0]
        hs = [h if h is not None else fill for h in hs]
    raw = list(hs)
    hs = smooth_series(hs, FLATTEN_SMOOTH)
    # Pull the two ends back to their unsmoothed DEM value: consecutive OSM
    # ways share a node, and both must derive the *same* level there or every
    # way boundary becomes a step in the road surface.
    n = len(hs)
    raw_w = [0.0] * n
    span = float(max(1, FLATTEN_END_BLEND))
    for i in range(min(FLATTEN_END_BLEND, n)):
        w = 1.0 - i / span
        if w > raw_w[i]:
            raw_w[i] = w
        if w > raw_w[n - 1 - i]:
            raw_w[n - 1 - i] = w
    for i in range(n):
        if raw_w[i] > 0.0:
            hs[i] = hs[i] + (raw[i] - hs[i]) * raw_w[i]
    return [(samples[i][0], samples[i][1], hs[i], half_width_m)
            for i in range(n)]


def wet_mask(dem, water, dilate_px):
    """1-bit mask of river beds / lakes / sea that must never be *filled*."""
    g = dem.grid
    img = Image.new("L", (g, g), 0)
    draw = ImageDraw.Draw(img)
    pxx, pxz = dem.px_x, dem.px_z

    def to_px(x, z):
        return ((x - dem.x_min) / pxx, (z - dem.z_min) / pxz)

    for river in (water.get("rivers") or []):
        pts = river.get("pts") or []
        if len(pts) < 2:
            continue
        w_m = float(river.get("w", 15.0)) + 2.0 * FLATTEN_RIVER_KEEPOUT_M
        width = max(1, int(round(w_m / dem.pixel_m)))
        px = [to_px(float(p[0]), float(p[1])) for p in pts
              if isinstance(p, (list, tuple)) and len(p) >= 2]
        if len(px) >= 2:
            draw.line(px, fill=255, width=width, joint="curve")
    for lake in (water.get("lakes") or []):
        px = [to_px(float(p[0]), float(p[1])) for p in lake
              if isinstance(p, (list, tuple)) and len(p) >= 2]
        if len(px) >= 3:
            draw.polygon(px, fill=255)
    if dilate_px > 0:
        img = img.filter(ImageFilter.MaxFilter(2 * int(dilate_px) + 1))
    return img.tobytes()


def flatten_dem(dem, profiles, label, water, airports, fade_box=None):
    """Lay the paved network level across its width with a cosine embankment."""
    g = dem.grid
    ox, oz = dem.x_min, dem.z_min
    pxx, pxz = dem.px_x, dem.px_z
    offset, scale = dem.offset, dem.scale
    vals, out = dem.vals, dem.out
    keep2 = FLATTEN_AIRPORT_KEEPOUT_M * FLATTEN_AIRPORT_KEEPOUT_M
    wet = wet_mask(dem, water or {}, 1 if dem.pixel_m < 40.0 else 0)

    weight = array("f", [0.0]) * (g * g)
    segments = 0
    touched = 0
    clamped = 0
    t0 = time.time()

    fx_min = fx_max = fz_min = fz_max = 0.0
    inv_fade = 1.0 / FLATTEN_BORDER_FADE_M
    if fade_box is not None:
        fx_min, fx_max, fz_min, fz_max = fade_box

    for profile in profiles:
        if len(profile) < 2:
            continue
        for k in range(len(profile) - 1):
            x0, z0, h0, w0 = profile[k]
            x1, z1, h1, w1 = profile[k + 1]
            # Corridor: level across the carriageway (plus a shoulder and a
            # partial texel, so the DEM's own bilinear tap sits inside the flat
            # zone), then a cosine embankment. At the regional resolution the
            # corridor must be a texel or two wide or the blend degenerates
            # into a one-pixel cliff.
            half_w = max(w0, w1)
            r_in = half_w + max(FLATTEN_SHOULDER_M, dem.pixel_m * 0.65)
            r_out = r_in + max(FLATTEN_BLEND_M, dem.pixel_m * 2.5)
            inv_blend = 1.0 / max(1e-6, r_out - r_in)
            r_out2 = r_out * r_out

            seg_dx = x1 - x0
            seg_dz = z1 - z0
            seg_len2 = seg_dx * seg_dx + seg_dz * seg_dz
            if seg_len2 <= 1e-9:
                continue
            inv_len2 = 1.0 / seg_len2

            i0 = int(math.floor((min(x0, x1) - r_out - ox) / pxx)) - 1
            i1 = int(math.ceil((max(x0, x1) + r_out - ox) / pxx)) + 1
            j0 = int(math.floor((min(z0, z1) - r_out - oz) / pxz)) - 1
            j1 = int(math.ceil((max(z0, z1) + r_out - oz) / pxz)) + 1
            i0 = max(0, i0)
            j0 = max(0, j0)
            i1 = min(g - 1, i1)
            j1 = min(g - 1, j1)
            if i0 > i1 or j0 > j1:
                continue
            segments += 1

            for j in range(j0, j1 + 1):
                pz = oz + j * pxz
                row = j * g
                for i in range(i0, i1 + 1):
                    px = ox + i * pxx
                    dx = px - x0
                    dz = pz - z0
                    d2 = dx * dx + dz * dz
                    if d2 > r_out2:
                        continue
                    d = math.sqrt(d2)
                    if d <= r_in:
                        wgt = 1.0
                    else:
                        wgt = 0.5 + 0.5 * math.cos(math.pi * (d - r_in) * inv_blend)
                    if fade_box is not None:
                        # Never leave a flattening step on the HD inset border:
                        # dem.js blends the two DEMs there, so both tiers must
                        # fade to zero on the same ring (0 at the border,
                        # growing outward and inward alike).
                        edge = min(px - fx_min, fx_max - px, pz - fz_min,
                                   fz_max - pz)
                        wgt *= smoothstep((edge if edge >= 0.0 else -edge)
                                          * inv_fade)

                    idx = row + i
                    if wgt <= weight[idx]:
                        continue
                    old_h = offset + vals[idx] / scale
                    if old_h <= FLATTEN_SEA_EPS_M:
                        continue
                    t = (dx * seg_dx + dz * seg_dz) * inv_len2
                    t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
                    # Level across the carriageway: the target depends only on
                    # the station along the way, never on the lateral offset.
                    target = h0 + (h1 - h0) * t
                    dev = target - old_h
                    if dev > FLATTEN_MAX_LIFT_M:
                        target = old_h + FLATTEN_MAX_LIFT_M
                        clamped += 1
                    elif dev < -FLATTEN_MAX_LIFT_M:
                        target = old_h - FLATTEN_MAX_LIFT_M
                        clamped += 1
                    # Never fill a river bed, a lake or an airfield pad.
                    if target > old_h and wet[idx]:
                        continue
                    for ax, az in airports:
                        ex = px - ax
                        ez = pz - az
                        if ex * ex + ez * ez < keep2:
                            target = old_h
                            break
                    new_h = old_h + (target - old_h) * wgt
                    weight[idx] = wgt
                    v = int(round((new_h - offset) * scale))
                    if v < 0:
                        v = 0
                    elif v > 65535:
                        v = 65535
                    if v != out[idx]:
                        touched += 1
                    out[idx] = v

    print(f"[dem:{label}] {segments} centreline segments flattened, "
          f"{touched} px rewritten ({clamped} clamped at "
          f"+-{FLATTEN_MAX_LIFT_M:.0f} m) in {time.time() - t0:.1f}s")
    return touched


def flatten_dems(media_dir, media_meta, cfg, roads, water):
    """Flatten both DEM tiers under the paved network (motorway .. tertiary)."""
    paved = [r for r in roads
             if not is_bridge_way(r)
             and not is_tunnel_way(r)
             and float(r.get("w", 0.0)) >= FLATTEN_MIN_WIDTH_M]
    if not paved:
        print("[dem] no paved roads to flatten")
        return
    hd_meta = media_meta["hd"]
    outer, inset = load_dems(media_dir, media_meta)
    airports = [(float(a["x"]), float(a["z"])) for a in
                (media_meta.get("airports") or cfg.get("airports") or [])
                if "x" in a and "z" in a]

    def hd_height_at(x, z):
        h = inset.sample(x, z)
        if h is not None:
            return h
        return outer.sample(x, z)

    def reg_height_at(x, z):
        return outer.sample(x, z)

    profiles_hd = [p for p in (road_profile(r["pts"], hd_height_at,
                                            float(r.get("w", 10.0)) * 0.5)
                               for r in paved) if p]
    profiles_reg = [p for p in (road_profile(r["pts"], reg_height_at,
                                             float(r.get("w", 10.0)) * 0.5)
                                for r in paved) if p]

    hd_box = (inset.x_min, inset.x_max, inset.z_min, inset.z_max)
    flatten_dem(inset, profiles_hd, "hd", water, airports, fade_box=hd_box)
    # The regional tier fades on the same ring so the seam blend in dem.js
    # never mixes a flattened HD sample with an unflattened regional one.
    flatten_dem(outer, profiles_reg, "regional", water, airports,
                fade_box=hd_box)
    inset.encode()
    outer.encode()
    print(f"[dem] flattened {len(paved)} paved ways across both DEM tiers "
          f"(blend {FLATTEN_BLEND_M:.0f} m, "
          f"{len(airports)} airfield keepouts)")
