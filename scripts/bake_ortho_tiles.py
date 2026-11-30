"""Bake the streamed HD ortho tile set: Grado -> Ljubljana -> Alps -> Rijeka.

One HD imagery tier over the whole flying area, cut into 8 km tiles that
TerrainView streams into a texture array around the camera
(src/world/terrain/ortho_tiles.js). Replaces the single 40 x 30 km Vipava HD
JPEG and the Grado patch as the runtime HD tier.

Grid (world metres, +X east, +Z south, same projection as every Vipava bake):
    x  -50000 .. +62000   14 columns   (Grado lagoon 13.24 E .. east of Ljubljana 14.75 E)
    z  -70000 .. +66000   17 rows      (Kranjska Gora / Kamnik Alps 46.52 N .. Rijeka 45.29 N)
    8000 m per tile, 1024 x 1024 px = 960 px interior (8.33 m/px) + 32 px gutter
    on every side copied from the neighbouring ground, so bilinear + mip
    filtering never sees a tile edge (mips 0..5 stay seamless).

Texel centre i of a tile (col, row) lies at
    x = X0 + col*TILE_M - GUTTER_M + (i + 0.5) * PX_M
with PX_M = TILE_M / 960 and GUTTER_M = 32 * PX_M; the shader maps
    uv = (32 + local * 960) / 1024,  local = fract((x - X0) / TILE_M).

Source: Esri World Imagery z15 (~3.3 m/px), the provider of every other ortho
tier. Tiles are cached in theaters/.bake_cache/esri_world_imagery/ (shared
with bake_grado_ortho history), raw baked tiles in
theaters/.bake_cache/ortho_tiles_raw/, so a colour-retune rerun is offline.

Colour: each raw tile is pulled onto the LOW-FREQUENCY colour of what the
renderer shows today (macro <- regional <- Vipava HD tiers, composited with
their own runtime edge blends; all three are Sentinel-2 harmonized). One
global gain map (62.5 m cells, ~750 m blur, clamped) is built over the whole
grid, so neighbouring tiles share it and no tile-to-tile tone step appears.

Run:
    python3 scripts/bake_ortho_tiles.py            # download + bake + colour
    python3 scripts/bake_ortho_tiles.py --colour   # re-colour from the raw cache
    python3 scripts/bake_ortho_tiles.py --colour --tiles 2_6,7_10
                                                   # re-clean + re-encode a subset
    python3 scripts/bake_ortho_tiles.py --colour --no-clean
                                                   # skip scripts/clean_ortho_tiles.py

Clean-up (scripts/clean_ortho_tiles.py) runs per raw tile before colouring:
colour-seam correction against the reference, and haze fill inside the
user-marked CLOUD_ZONES. Cleaned PNGs go to .temp/ortho_tiles/cleaned/.
"""

import json
import math
import os
import sys
import time
from array import array
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageChops, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bake_vipava_ortho as bvo  # noqa: E402  (shared projection + resampler)

# Grid = the theatre's bake area (theaters/<id>.json "area"), origin snapped
# to 1 km, whole 8 km tiles.
import theatre_cfg  # noqa: E402
import clean_ortho_tiles as CLEAN  # noqa: E402  (seam + haze clean-up, per raw tile)

CLEAN_DIR = os.path.join(".temp", "ortho_tiles", "cleaned")
_AREA = theatre_cfg.load().area_world
TILE_M = 8000.0
X0 = round(_AREA["xMin"] / 1000.0) * 1000.0
Z0 = round(_AREA["zMin"] / 1000.0) * 1000.0
COLS = int(math.ceil((_AREA["xMax"] - X0) / TILE_M - 1e-3))   # metre-level lat/lon round-off
ROWS = int(math.ceil((_AREA["zMax"] - Z0) / TILE_M - 1e-3))   # metre-level lat/lon round-off
TILE_PX = 1024
GUTTER_PX = 32
INNER_PX = TILE_PX - 2 * GUTTER_PX
PX_M = TILE_M / INNER_PX
GUTTER_M = GUTTER_PX * PX_M
ZOOM = 15
QUALITY = 84
BLEND_M = 1500.0

RAW_DIR = os.path.join("theaters", ".bake_cache", "ortho_tiles_raw")
OUT_DIR = os.path.join("public", "media", "ortho_tiles")
META_PATH = os.path.join("public", "media", "vipava_ortho_tiles.json")
ORTHO_META = os.path.join("public", "media", "vipava_ortho_meta.json")

CELL_PX = 128                       # gain-map cells per tile (62.5 m)
BLUR_RADIUS = 12                    # cells (~750 m): tone only
GAIN_MIN, GAIN_MAX = 0.50, 1.40


# bvo.EsriMosaic reads/writes theaters/.bake_cache/esri_world_imagery/ itself
# (scripts/bake_cache.py), so repeated bakes are offline.
CachedEsriMosaic = bvo.EsriMosaic


def tile_extent(col, row):
    """Corner-aligned extents of the outer texel centres (bake_tier convention)."""
    x_lo = X0 + col * TILE_M - GUTTER_M + 0.5 * PX_M
    z_lo = Z0 + row * TILE_M - GUTTER_M + 0.5 * PX_M
    span = (TILE_PX - 1) * PX_M
    return x_lo, x_lo + span, z_lo, z_lo + span


def raw_path(col, row):
    # Keyed by the tile's world origin and size, not its grid index, so a
    # different bake area never reuses a raw tile from another place.
    x = int(round(X0 + col * TILE_M))
    z = int(round(Z0 + row * TILE_M))
    return os.path.join(RAW_DIR, f"x{x}_z{z}_{int(TILE_M)}m_{TILE_PX}.png")


def bake_raw(col, row):
    path = raw_path(col, row)
    if os.path.exists(path):
        return
    x0, x1, z0, z1 = tile_extent(col, row)
    mosaic = CachedEsriMosaic(ZOOM, x0, x1, z0, z1, label=f"{col},{row}")
    img = bvo.bake_tier(mosaic, x0, x1, z0, z1, TILE_PX, TILE_PX, label=f"{col},{row}")
    os.makedirs(RAW_DIR, exist_ok=True)
    img.save(path + ".part.png")
    os.replace(path + ".part.png", path)


# ---------------------------------------------------------------------------
# Global colour reference = today's displayed ortho (macro <- regional <- HD)
# ---------------------------------------------------------------------------

def tier_sample_grid(meta_tier, path, width, height):
    """Resample a tier image onto the global cell grid (EXTENT, black outside)."""
    img = Image.open(path).convert("RGB")
    sx = img.width / (meta_tier["xMax"] - meta_tier["xMin"])
    sz = img.height / (meta_tier["zMax"] - meta_tier["zMin"])
    gx0, gz0 = X0, Z0
    gx1, gz1 = X0 + COLS * TILE_M, Z0 + ROWS * TILE_M
    box = ((gx0 - meta_tier["xMin"]) * sx, (gz0 - meta_tier["zMin"]) * sz,
           (gx1 - meta_tier["xMin"]) * sx, (gz1 - meta_tier["zMin"]) * sz)
    return img.transform((width, height), Image.Transform.EXTENT, box,
                         Image.Resampling.BILINEAR)


def tier_weight_mask(t, width, height):
    """Runtime orthoWeight() of a tier on the global cell grid, as an L mask."""
    out = bytearray(width * height)
    blend = max(1.0, float(t.get("blendM", 1.0)))
    cell = TILE_M / CELL_PX
    for j in range(height):
        z = Z0 + (j + 0.5) * cell
        dz = min(z - t["zMin"], t["zMax"] - z)
        for i in range(width):
            x = X0 + (i + 0.5) * cell
            e = min(x - t["xMin"], t["xMax"] - x, dz)
            if e <= 0.0:
                continue
            s = min(1.0, e / blend)
            out[j * width + i] = int(round(s * s * (3.0 - 2.0 * s) * 255.0))
    return Image.frombytes("L", (width, height), bytes(out))


def build_reference(width, height):
    meta = json.load(open(ORTHO_META))
    ref = Image.new("RGB", (width, height), (0, 0, 0))
    # Reference = macro <- regional only. The legacy HD layer is deliberately
    # excluded: the baked HD tiles must match the tier the player sees at
    # distance, not the pale legacy HD image (see d_col.report.md).
    for key, fname in (("macro", "vipava_ortho_macro.jpg"),
                       ("regional", "vipava_ortho.jpg")):
        t = meta[key]
        layer = tier_sample_grid(t, os.path.join("public", "media", fname), width, height)
        ref = Image.composite(layer, ref, tier_weight_mask(t, width, height))
        print(f"[ref] composited {key}")
    return ref


def build_gain(raw_small, ref):
    w, h = raw_small.size
    a = raw_small.filter(ImageFilter.GaussianBlur(BLUR_RADIUS)).tobytes()
    b = ref.filter(ImageFilter.GaussianBlur(BLUR_RADIUS)).tobytes()
    n = w * h
    base = [array("B", bytes(n)) for _ in range(3)]
    extra = [array("B", bytes(n)) for _ in range(3)]
    gsum = [0.0, 0.0, 0.0]
    clamp_lo = [0, 0, 0]
    clamp_hi = [0, 0, 0]
    for i in range(n):
        j = i * 3
        for c in range(3):
            g = (b[j + c] + 2.0) / (a[j + c] + 2.0)
            if g < GAIN_MIN:
                clamp_lo[c] += 1
                g = GAIN_MIN
            elif g > GAIN_MAX:
                clamp_hi[c] += 1
                g = GAIN_MAX
            gsum[c] += g
            base[c][i] = int(round(min(1.0, g) * 255.0))
            extra[c][i] = int(round(max(0.0, g - 1.0) * 255.0))
    print("[gain] mean R/G/B = " + " / ".join(f"{s / n:.3f}" for s in gsum))
    print("[gain] clamped low (<%.2f) R/G/B = %s of %d cells" % (
        GAIN_MIN, " / ".join(f"{k / n:.1%}" for k in clamp_lo), n))
    print("[gain] clamped high (>%.2f) R/G/B = %s of %d cells" % (
        GAIN_MAX, " / ".join(f"{k / n:.1%}" for k in clamp_hi), n))
    return ([Image.frombytes("L", (w, h), bytes(p)) for p in base],
            [Image.frombytes("L", (w, h), bytes(p)) for p in extra])


def apply_gain(img, col, row, base, extra):
    # Gain-map pixel box covering this tile's outer texel extent (incl. gutter).
    x0, x1, z0, z1 = tile_extent(col, row)
    cell = TILE_M / CELL_PX
    half = 0.5 * PX_M
    box = ((x0 - half - X0) / cell, (z0 - half - Z0) / cell,
           (x1 + half - X0) / cell, (z1 + half - Z0) / cell)
    out = []
    for c, ch in enumerate(img.split()):
        gb = base[c].transform(img.size, Image.Transform.EXTENT, box, Image.Resampling.BILINEAR)
        ge = extra[c].transform(img.size, Image.Transform.EXTENT, box, Image.Resampling.BILINEAR)
        out.append(ImageChops.add(ImageChops.multiply(ch, gb), ImageChops.multiply(ch, ge)))
    return Image.merge("RGB", out)


_GAIN = None


def _bake_raw_star(cr):
    bake_raw(*cr)


_REF = None


def clean_path(col, row):
    return os.path.join(CLEAN_DIR, f"{col}_{row}.png")


def _clean_star(cr):
    """Seam + haze clean-up of one raw tile; writes the cleaned PNG."""
    c, r = cr
    img, rep = CLEAN.clean_tile(Image.open(raw_path(c, r)), c, r, _REF,
                                debug_prefix=f"{c}_{r}")
    os.makedirs(CLEAN_DIR, exist_ok=True)
    img.save(clean_path(c, r) + ".part.png")
    os.replace(clean_path(c, r) + ".part.png", clean_path(c, r))
    return rep


def tile_source(col, row):
    """Cleaned tile if present (and cleaning enabled), else the raw tile."""
    p = clean_path(col, row)
    return p if os.path.exists(p) else raw_path(col, row)


def _finish_tile(cr):
    """Colour one cleaned tile, write its JPEG; returns (bytes, thumbnail RGB)."""
    c, r = cr
    base, extra = _GAIN
    img = apply_gain(Image.open(tile_source(c, r)).convert("RGB"), c, r, base, extra)
    out = os.path.join(OUT_DIR, f"{c}_{r}.jpg")
    img.save(out, format="JPEG", quality=QUALITY, optimize=True)
    g0 = GUTTER_PX
    inner = img.crop((g0, g0, g0 + INNER_PX, g0 + INNER_PX))
    thumb = inner.resize((CELL_PX, CELL_PX), Image.Resampling.BOX).tobytes()
    return os.path.getsize(out), thumb


def _tile_filter():
    """--tiles 2_6,7_10 -> set of (col, row); None = every tile."""
    if "--tiles" not in sys.argv:
        return None
    spec = sys.argv[sys.argv.index("--tiles") + 1]
    return {tuple(int(v) for v in t.split("_")) for t in spec.split(",")}


def main():
    colour_only = "--colour" in sys.argv
    tiles = [(c, r) for r in range(ROWS) for c in range(COLS)]
    t0 = time.time()
    if not colour_only:
        # Tiles in parallel; each mosaic fetches with its own 8 workers, so keep
        # the outer pool small to stay polite to the tile server.
        # Processes (resampling is CPU work); each mosaic still fetches its
        # source tiles with 8 threads, so 6 processes stay polite on a cold cache.
        import multiprocessing
        todo = [cr for cr in tiles if not os.path.exists(raw_path(*cr))]
        with multiprocessing.get_context("fork").Pool(min(6, max(1, os.cpu_count() or 1))) as pool:
            for i, _ in enumerate(pool.imap_unordered(_bake_raw_star, todo)):
                if i % 20 == 0:
                    print(f"[raw] {i + 1}/{len(todo)} tiles  {time.time() - t0:.0f}s", flush=True)
    missing = [cr for cr in tiles if not os.path.exists(raw_path(*cr))]
    if missing:
        raise SystemExit(f"missing raw tiles: {missing[:5]} ...")

    W, H = COLS * CELL_PX, ROWS * CELL_PX
    ref = build_reference(W, H)
    global _REF
    _REF = ref
    # Seam + haze clean-up, per tile. --tiles limits re-cleaning to a subset;
    # --no-clean bypasses it entirely (raw tiles are used as-is).
    import multiprocessing
    if "--no-clean" not in sys.argv:
        only = _tile_filter()
        todo_clean = [cr for cr in tiles if only is None or cr in only]
        t1 = time.time()
        with multiprocessing.get_context("fork").Pool(min(8, max(1, os.cpu_count() or 1))) as pool:
            reports = pool.map(_clean_star, todo_clean)
        n_seam = sum(len(rep["seams"]) for rep in reports)
        n_cloud = sum(len(rep["clouds"]) for rep in reports)
        print(f"[clean] {len(todo_clean)} tiles in {time.time() - t1:.1f}s: "
              f"{n_seam} seam(s), {n_cloud} cloud blob(s) filled", flush=True)
        for rep in reports:
            if rep["seams"] or rep["clouds"]:
                print(json.dumps(rep), flush=True)
    raw_small = Image.new("RGB", (W, H))
    g0 = GUTTER_PX
    for c, r in tiles:
        img = Image.open(tile_source(c, r)).convert("RGB")
        inner = img.crop((g0, g0, g0 + INNER_PX, g0 + INNER_PX))
        raw_small.paste(inner.resize((CELL_PX, CELL_PX), Image.Resampling.BOX),
                        (c * CELL_PX, r * CELL_PX))
    base, extra = build_gain(raw_small, ref)
    os.makedirs(os.path.join(".temp", "ortho_tiles"), exist_ok=True)
    raw_small.save(os.path.join(".temp", "ortho_tiles", "raw_small.jpg"), quality=85)
    ref.save(os.path.join(".temp", "ortho_tiles", "ref_small.jpg"), quality=85)

    os.makedirs(OUT_DIR, exist_ok=True)
    after_small = Image.new("RGB", (W, H))
    global _GAIN
    _GAIN = (base, extra)
    workers = max(1, min(24, (os.cpu_count() or 2) - 1))
    only = _tile_filter()
    encode = [cr for cr in tiles if only is None or cr in only]
    with multiprocessing.get_context("fork").Pool(workers) as pool:
        results = pool.map(_finish_tile, encode)
    _GAIN = None
    total = 0
    for c, r in tiles:
        total += os.path.getsize(os.path.join(OUT_DIR, f"{c}_{r}.jpg"))
    for (c, r), (size, thumb) in zip(encode, results):
        after_small.paste(Image.frombytes("RGB", (CELL_PX, CELL_PX), thumb),
                          (c * CELL_PX, r * CELL_PX))
    after_small.save(os.path.join(".temp", "ortho_tiles", "after_small.jpg"), quality=85)

    def lf(a, b):
        d = ImageChops.difference(a.filter(ImageFilter.GaussianBlur(4)),
                                  b.filter(ImageFilter.GaussianBlur(4)))
        return sum(d.resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))) / 3.0
    print(f"[colour] low-freq diff vs displayed tiers: {lf(raw_small, ref):.1f} -> "
          f"{lf(after_small, ref):.1f}")

    meta = {
        "version": 1,
        "name": "Grado - Ljubljana - Alps - Rijeka",
        "urlPattern": "./media/ortho_tiles/{c}_{r}.jpg",
        "x0": X0, "z0": Z0, "tileM": TILE_M, "cols": COLS, "rows": ROWS,
        "tilePx": TILE_PX, "gutterPx": GUTTER_PX, "blendM": BLEND_M,
        "source": "Esri World Imagery z15, colour-matched to the harmonized Vipava tiers",
        "bytes": total,
    }
    with open(META_PATH, "w") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    print(f"wrote {len(tiles)} tiles, {total / 1e6:.1f} MB -> {OUT_DIR}; {META_PATH}")
    print(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
