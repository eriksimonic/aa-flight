#!/usr/bin/env python3
"""Bake the high-resolution OSM coastline signed distance field (Vipava theatre).

Produces ``public/media/vipava_coast_sdf.png``: a 4096 x 4096 RGBA texture over
the coast box x in [-51000, -4000] m, z in [8000, 48000] m (about 11.5 x 9.8 m
per texel), plus a ``"coast"`` entry in ``public/media/vipava_water_meta.json``.

Source
    OpenStreetMap ``natural=coastline`` ways from the cached Geofabrik extracts
    ``slovenia-latest.osm.pbf`` and ``nord-est-latest.osm.pbf`` (ways are
    deduplicated by id across both files). Projection is ``scripts/osm_pbf.py``
    ``project()`` with lat0 45.8878 / lon0 13.8869 (the same origin as the
    water meta), so x grows east and z = -(lat - lat0) * M_PER_DEG_LAT grows south.

Land side
    OSM convention: land lies on the LEFT of the way direction when walking the
    lon/lat line (north up, east right). Converting to the stored (x, z) frame
    flips the handedness (z is south), so the land side of a segment with
    direction (dx, dz) is the normal n = (dz, -dx). Check: a way heading east
    (dx > 0, dz = 0) has land to the north, i.e. z < 0, and n = (0, -dx) has
    negative z. Pixels are land when dot(p - closest, N) > 0.

Encoding (see the meta "coast" entry)
    d = signed distance in metres, positive on land, negative at sea, clamped
    to +-RANGE (400 m). R, G = 16-bit v = round((d + RANGE) / (2 RANGE) * 65535)
    (R = high byte, G = low byte). B = 255 land / 0 sea, full resolution.
    A = 255.

Row order
    Row 0 = zMin (north), column 0 = xMin. Written with flipY = false, so
    uv = ((x - xMin) / (xMax - xMin), (z - zMin) / (zMax - zMin)) addresses
    the texel directly, matching water.glsl.js (uSeaBounds) and bake_adriatic_sea.py.

Pure Python + Pillow (numpy/scipy are not available). pyosmium is only needed
for the PBF read.
"""

import argparse
import datetime
import json
import math
import os
import sys
import time
from array import array

from PIL import Image, ImageChops

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "public", "media")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from osm_pbf import DEFAULT_CACHE_DIR, project  # noqa: E402

LAT0 = 45.8878
LON0 = 13.8869
# Preferred order (first extract wins duplicate ids); every other cached
# *.osm.pbf (e.g. croatia-latest for Rijeka / Istria) is read too.
PBF_NAMES = ("slovenia-latest.osm.pbf", "nord-est-latest.osm.pbf", "croatia-latest.osm.pbf")

XMIN, XMAX = -51000.0, -4000.0
ZMIN, ZMAX = 8000.0, 48000.0
# Overridable per theatre: "coastBox" in theaters/<id>.json (one 4096^2 SDF;
# a bigger box means coarser texels, so it stays on the Grado-Piran coast).
try:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import theatre_cfg  # noqa: E402
    _cb = theatre_cfg.load().cfg.get("coastBox")
    if _cb:
        XMIN, XMAX = float(_cb["xMin"]), float(_cb["xMax"])
        ZMIN, ZMAX = float(_cb["zMin"]), float(_cb["zMax"])
except Exception as _exc:  # noqa: BLE001 - keep the shipped box
    print(f"[coast] theatre config not read ({_exc}); default coast box")
RANGE = 400.0
SEG_MAX_M = 120.0       # long coastline segments are split so their bboxes stay tight
SEED_MARGIN_M = 30000.0  # coastline kept this far around the box (sign lookups)
INF = float("inf")


# ---------------------------------------------------------------------------
# OSM ingest
# ---------------------------------------------------------------------------

def collect_coast_ways(paths):
    """Return {way_id: (pts, closed)} for coastline ways near the coast box."""
    import osmium

    ways = {}
    lo_x, hi_x = XMIN - SEED_MARGIN_M, XMAX + SEED_MARGIN_M
    lo_z, hi_z = ZMIN - SEED_MARGIN_M, ZMAX + SEED_MARGIN_M

    class _CoastHandler(osmium.SimpleHandler):
        def way(self, w):
            if w.id in ways or w.tags.get("natural") != "coastline":
                return
            pts = []
            for node in w.nodes:
                loc = node.location
                if not loc.valid():
                    continue
                x, z = project(loc.lat, loc.lon, LAT0, LON0)
                if pts and pts[-1] == (x, z):
                    continue
                pts.append((x, z))
            if len(pts) < 2:
                return
            closed = bool(w.is_closed()) and len(pts) > 2
            if closed and pts[0] == pts[-1]:
                pts.pop()
            xs = [p[0] for p in pts]
            zs = [p[1] for p in pts]
            if max(xs) < lo_x or min(xs) > hi_x or max(zs) < lo_z or min(zs) > hi_z:
                return
            ways[w.id] = (pts, closed)

    for path in paths:
        _CoastHandler().apply_file(path, locations=True, idx="flex_mem")
    return ways


# ---------------------------------------------------------------------------
# Segments with pseudo-normals
# ---------------------------------------------------------------------------

def _unit(x, z):
    n = math.hypot(x, z)
    return (x / n, z / n) if n > 1e-12 else None


def build_segments(ways):
    """Flatten ways into pieces (ax, az, bx, bz, dx, dz, L2, Na, Nb, ns).

    Na / Nb are the pseudo-normals at the two end vertices (angle bisector of
    the two adjacent way segments, so a sharp corner keeps one consistent sign);
    ns is the plain segment land-normal. Pieces inside a long segment reuse ns.
    """
    segs = []
    for pts, closed in ways.values():
        n = len(pts)
        m = n if closed else n - 1
        if m < 1:
            continue
        edge_n = []
        for k in range(m):
            a = pts[k]
            b = pts[(k + 1) % n]
            dx, dz = b[0] - a[0], b[1] - a[1]
            u = _unit(dx, dz)
            edge_n.append(None if u is None else (u[1], -u[0]))  # land normal (dz, -dx)

        vert_n = []
        for k in range(n):
            nin = edge_n[(k - 1) % n] if (closed or k > 0) else None
            nout = edge_n[k] if (closed or k < n - 1) else None
            if nin is None and nout is None:
                vert_n.append(None)
            elif nin is None or nout is None:
                vert_n.append(nin or nout)
            else:
                u = _unit(nin[0] + nout[0], nin[1] + nout[1])
                vert_n.append(u if u is not None else nin)

        for k in range(m):
            ns = edge_n[k]
            if ns is None:
                continue
            a = pts[k]
            b = pts[(k + 1) % n]
            dx, dz = b[0] - a[0], b[1] - a[1]
            length = math.hypot(dx, dz)
            pieces = max(1, int(math.ceil(length / SEG_MAX_M)))
            va = vert_n[k] or ns
            vb = vert_n[(k + 1) % n] or ns
            for q in range(pieces):
                s0 = q / pieces
                s1 = (q + 1) / pieces
                ax, az = a[0] + dx * s0, a[1] + dz * s0
                bx, bz = a[0] + dx * s1, a[1] + dz * s1
                pdx, pdz = bx - ax, bz - az
                l2 = pdx * pdx + pdz * pdz
                if l2 <= 1e-12:
                    continue
                na = va if q == 0 else ns
                nb = vb if q == pieces - 1 else ns
                segs.append((ax, az, bx, bz, pdx, pdz, l2,
                             na[0], na[1], nb[0], nb[1], ns[0], ns[1]))
    return segs


def load_sea_mask():
    """Alpha (sea) channel of vipava_sea.png with its box from the water meta."""
    with open(os.path.join(MEDIA, "vipava_water_meta.json"), "r", encoding="utf-8") as fh:
        sea = json.load(fh)["sea"]
    im = Image.open(os.path.join(MEDIA, "vipava_sea.png")).convert("RGBA")
    mask = im.getchannel("A").tobytes()  # row 0 = zMin, like every baked map
    return mask, im.width, im.height, sea["xMin"], sea["xMax"], sea["zMin"], sea["zMax"]


# ---------------------------------------------------------------------------
# Bake
# ---------------------------------------------------------------------------

def bake(size, preview_path, meta_path, write_meta):
    t_all = time.perf_counter()
    W = H = size
    PX = (XMAX - XMIN) / W
    PZ = (ZMAX - ZMIN) / H
    N = W * H
    R2 = RANGE * RANGE
    xc = [XMIN + (i + 0.5) * PX for i in range(W)]
    zc = [ZMIN + (j + 0.5) * PZ for j in range(H)]

    t = time.perf_counter()
    paths = [os.path.join(ROOT, DEFAULT_CACHE_DIR, name) for name in PBF_NAMES]
    paths = [p for p in paths if os.path.isfile(p)]
    if not paths:
        raise SystemExit("no coastline PBFs found in " + DEFAULT_CACHE_DIR)
    ways = collect_coast_ways(paths)
    print(f"[coast] {len(ways)} coastline ways from {len(paths)} PBFs in {time.perf_counter() - t:.1f}s")

    t = time.perf_counter()
    segs = build_segments(ways)
    print(f"[coast] {len(segs)} pieces (<= {SEG_MAX_M:.0f} m) in {time.perf_counter() - t:.1f}s")
    if not segs:
        raise SystemExit("no coastline segments found near the coast box")

    # -- Exact unsigned distance (squared) for |d| <= RANGE -----------------
    t = time.perf_counter()
    best = array("f", [INF]) * N
    sg = bytearray(N)  # 1 = land for pixels inside the band
    for (ax, az, bx, bz, dx, dz, l2, nax, naz, nbx, nbz, nsx, nsz) in segs:
        i0 = max(0, int(math.floor((min(ax, bx) - RANGE - XMIN) / PX - 0.5)))
        i1 = min(W - 1, int(math.ceil((max(ax, bx) + RANGE - XMIN) / PX - 0.5)))
        j0 = max(0, int(math.floor((min(az, bz) - RANGE - ZMIN) / PZ - 0.5)))
        j1 = min(H - 1, int(math.ceil((max(az, bz) + RANGE - ZMIN) / PZ - 0.5)))
        if i0 > i1 or j0 > j1:
            continue
        for j in range(j0, j1 + 1):
            pz = zc[j]
            wz = pz - az
            base = j * W
            for i in range(i0, i1 + 1):
                px = xc[i]
                wx = px - ax
                tt = (wx * dx + wz * dz) / l2
                if tt <= 0.0:
                    cx, cz, nx, nz = ax, az, nax, naz
                elif tt >= 1.0:
                    cx, cz, nx, nz = bx, bz, nbx, nbz
                else:
                    cx, cz, nx, nz = ax + tt * dx, az + tt * dz, nsx, nsz
                ex, ez = px - cx, pz - cz
                d2 = ex * ex + ez * ez
                k = base + i
                if d2 <= R2 and d2 < best[k]:
                    best[k] = d2
                    s = ex * nx + ez * nz
                    if s == 0.0:
                        s = wx * nsx + wz * nsz
                    sg[k] = 1 if s > 0.0 else 0
    print(f"[coast] band distances in {time.perf_counter() - t:.1f}s")

    # -- Sign image: band pixels known, the rest filled per connected component
    t = time.perf_counter()
    # Far field (|d| > RANGE) takes its sign from the existing 97.75 m sea mask
    # (vipava_sea.png, alpha = sea). Why not the OSM coastline here: the cached
    # extracts (Slovenia, NE Italy) end their coastline ways at the Croatian
    # border and Croatian Istria is not cached, so the open ends make any
    # nearest-feature or component-fill sign wrong across the open Adriatic.
    # Far from the coast the 100 m mask is accurate; the OSM band takes over
    # within RANGE.
    mask, mw, mh, mx0, mx1, mz0, mz1 = load_sea_mask()
    colidx = [min(mw - 1, max(0, int((xc[i] - mx0) / (mx1 - mx0) * mw))) for i in range(W)]
    rowidx = [min(mh - 1, max(0, int((zc[j] - mz0) / (mz1 - mz0) * mh))) for j in range(H)]
    sign = bytearray(N)  # 255 land / 0 sea everywhere
    for j in range(H):
        rbase = rowidx[j] * mw
        base = j * W
        for i in range(W):
            k = base + i
            if best[k] <= R2:
                sign[k] = 255 if sg[k] else 0
            else:
                sign[k] = 0 if mask[rbase + colidx[i]] >= 128 else 255
    # Far-field cleanup (0-1 BFS from the OSM band). The 97 m mask disagrees
    # with OSM away from the shore: EMODnet calls the Grado / Mula di Muggia
    # sandbanks land (square "islets" with foam rims offshore) and paints sea
    # squares over the lagoon marsh inland (blocky light-blue rectangles with
    # hard -RANGE/+RANGE staircase edges). A far-field texel keeps its mask sign
    # only if it connects through same-sign texels to band texels of that sign
    # (cost 0); a mask blob that does not is enclosed by the opposite OSM region
    # and takes that region's sign (cost = number of mask-sign changes on the
    # cheapest path; the sign is the source band texel's). Mask regions that
    # reach the open Croatian coastline ends stay connected at cost 0, so the
    # reason for using the mask out there is preserved.
    from collections import deque
    cost = bytearray(b"\xff") * N
    q = deque()
    for k in range(N):
        if best[k] <= R2:
            cost[k] = 0
            q.append(k)
    msk = bytes(sign)  # band sign in the band, mask sign in the far field
    flipped = 0
    while q:
        k = q.popleft()
        c = cost[k]
        mk = msk[k]
        sk = sign[k]
        i = k % W
        for n in ((k - 1) if i > 0 else -1, (k + 1) if i < W - 1 else -1, k - W, k + W):
            if n < 0 or n >= N:
                continue
            nc = c + (msk[n] != mk)
            if nc < cost[n] and nc < 255:
                cost[n] = nc
                sign[n] = sk
                if nc == c:
                    q.appendleft(n)
                else:
                    q.append(n)
    for k in range(N):
        if sign[k] != msk[k]:
            flipped += 1
    img = Image.frombytes("L", (W, H), bytes(sign))
    print(f"[coast] sign field assembled (far field from sea mask, {flipped} enclosed "
          f"mask texels re-signed from the OSM band) in {time.perf_counter() - t:.1f}s")

    # -- Encode ----------------------------------------------------------------
    t = time.perf_counter()
    inv = 65535.0 / (2.0 * RANGE)
    vals = array("H", bytes(2 * N))
    for k in range(N):
        mag = math.sqrt(best[k]) if best[k] <= R2 else RANGE
        d = mag if sign[k] else -mag
        vals[k] = int(round((d + RANGE) * inv))
    if sys.byteorder == "little":
        vals.byteswap()  # bytes now high, low, high, low (R = v >> 8, G = v & 255)
    hl = vals.tobytes()
    rgba = bytearray(4 * N)
    rgba[0::4] = hl[0::2]
    rgba[1::4] = hl[1::2]
    rgba[2::4] = sign
    rgba[3::4] = b"\xff" * N
    out_img = Image.frombytes("RGBA", (W, H), bytes(rgba))
    out_path = os.path.join(MEDIA, "vipava_coast_sdf.png")
    out_img.save(out_path, optimize=True)
    file_size = os.path.getsize(out_path)
    print(f"[coast] encoded + wrote {out_path} ({file_size / 1e6:.2f} MB) in {time.perf_counter() - t:.1f}s")

    def dist_at(k):
        mag = math.sqrt(best[k]) if best[k] <= R2 else RANGE
        return mag if sign[k] else -mag

    # -- Sanity checks ---------------------------------------------------------
    checks = [
        ("Trieste centre", -8300.0, 26400.0, True),
        ("2 km offshore of Trieste", -10500.0, 26400.0, False),
        ("Piran", -24800.0, 39800.0, True),
        ("open sea", -30000.0, 30000.0, False),
        ("Ajdovscina-side corner", -5000.0, 9000.0, True),
    ]
    print("[coast] sanity:")
    failures = []
    for label, x, z, want_land in checks:
        i = int((x - XMIN) / PX)
        j = int((z - ZMIN) / PZ)
        k = j * W + i
        got = sign[k] == 255
        ok = got == want_land
        if not ok:
            failures.append(label)
        print(f"  {label:28s} x={x:9.0f} z={z:8.0f} d={dist_at(k):8.1f} m -> "
              f"{'land' if got else 'sea'} {'OK' if ok else 'FAIL'}")

    # -- Statistics ------------------------------------------------------------
    land_px = sign.count(255)
    print(f"[coast] land {100.0 * land_px / N:.2f}%  sea {100.0 * (N - land_px) / N:.2f}%")
    # Isolated single-texel islands (all 4 neighbours opposite sign)
    S = img.copy()
    nb_max = ImageChops.lighter(
        ImageChops.lighter(ImageChops.offset(S, 1, 0), ImageChops.offset(S, -1, 0)),
        ImageChops.lighter(ImageChops.offset(S, 0, 1), ImageChops.offset(S, 0, -1)))
    nb_min = ImageChops.darker(
        ImageChops.darker(ImageChops.offset(S, 1, 0), ImageChops.offset(S, -1, 0)),
        ImageChops.darker(ImageChops.offset(S, 0, 1), ImageChops.offset(S, 0, -1)))
    iso_land = ImageChops.darker(S, ImageChops.invert(nb_max)).histogram()[255]
    iso_sea = ImageChops.darker(ImageChops.invert(S), nb_min).histogram()[255]
    print(f"[coast] isolated single texels: land {iso_land}, sea {iso_sea}")
    # OSM band vs sea-mask seam: far texels whose sign disagrees with a band neighbour
    seam = 0
    for j in range(1, H - 1):
        for k in range(j * W + 1, j * W + W - 1):
            if best[k] > R2:
                land_k = sign[k] == 255
                for kk in (k - 1, k + 1, k - W, k + W):
                    if best[kk] <= R2 and (sg[kk] == 1) != land_k:
                        seam += 1
                        break
    print(f"[coast] OSM-band / sea-mask seam texels: {seam}")

    # -- Preview ----------------------------------------------------------------
    if preview_path:
        step = max(1, W // 1024)
        pv = bytearray()
        for j in range(0, H, step):
            for i in range(0, W, step):
                k = j * W + i
                if best[k] <= 100.0:
                    pv += b"\xff\x00\x00"
                elif sign[k]:
                    pv += b"\xe6\xdc\xbe"
                else:
                    pv += b"\x19\x3c\x64"
        pw = len(range(0, W, step))
        ph = len(range(0, H, step))
        Image.frombytes("RGB", (pw, ph), bytes(pv)).save(preview_path)
        print(f"[coast] preview -> {preview_path}")

    if failures:
        raise SystemExit("sanity FAILED (meta not written): " + ", ".join(failures))

    # -- Meta ----------------------------------------------------------------
    if write_meta:
        with open(meta_path, "r", encoding="utf-8") as fh:
            raw = fh.read()
        data = json.loads(raw)
        coast = {
            "url": "./media/vipava_coast_sdf.png",
            "width": W,
            "height": H,
            "xMin": XMIN,
            "xMax": XMAX,
            "zMin": ZMIN,
            "zMax": ZMAX,
            "pxSizeX": round(PX, 4),
            "pxSizeZ": round(PZ, 4),
            "rangeM": RANGE,
            "encoding": {
                "distance": "d metres, positive land, negative sea, clamped to +-rangeM",
                "v16": "v = round((d + rangeM) / (2 * rangeM) * 65535)",
                "R": "v >> 8",
                "G": "v & 255",
                "B": "255 land, 0 sea (full resolution sign)",
                "A": 255,
                "decode": "d = (R * 256 + G) / 65535 * (2 * rangeM) - rangeM",
            },
            "rowOrder": "row 0 = zMin (north), column 0 = xMin; flipY = false; "
                        "uv = ((x - xMin) / (xMax - xMin), (z - zMin) / (zMax - zMin))",
            "landSide": "OSM land-left rule; stored-frame land normal is (dz, -dx)",
            "source": {
                "coastline": "OpenStreetMap natural=coastline via Geofabrik "
                             "slovenia-latest + nord-est-latest PBF",
                "projection": "scripts/osm_pbf.py project(), lat0 45.8878, lon0 13.8869",
            },
            "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        }
        out = {}
        for key, value in data.items():
            if key == "coast":
                continue
            out[key] = value
            if key == "sea":
                out["coast"] = coast
        if "coast" not in out:
            out["coast"] = coast
        text = json.dumps(out, indent=2, ensure_ascii=False)
        if raw.endswith("\n"):
            text += "\n"
        with open(meta_path, "w", encoding="utf-8") as fh:
            fh.write(text)
        print(f"[coast] meta 'coast' entry written -> {meta_path}")

    print(f"[coast] total {time.perf_counter() - t_all:.1f}s")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    parser.add_argument("--size", type=int, default=4096)
    parser.add_argument("--preview", default=None, help="write a 1024^2 preview PNG here")
    parser.add_argument("--no-meta", action="store_true", help="skip updating vipava_water_meta.json")
    args = parser.parse_args(argv)
    meta_path = os.path.join(MEDIA, "vipava_water_meta.json")
    bake(args.size, args.preview, meta_path, write_meta=not args.no_meta)


if __name__ == "__main__":
    main()
