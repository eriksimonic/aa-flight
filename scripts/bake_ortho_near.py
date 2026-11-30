#!/usr/bin/env python3
"""Near (3.33 m/px) field-only ortho tier for the Vipava theater (I-C38, nt1b).

Every near tile is Esri World Imagery z15 colour-matched to the far tier:

    matched = near + lowpass(far) - lowpass(near)        (Gaussian, sigma 25-40 m)

The imagery-based field mask (scripts/bake_field_mask.py, fp3b: field = 1 - tree
cover, OSM urban/rock veto) is computed on the matched tile, and the tile is
baked as a blend of the sharp near imagery and the far tier:

    out = m * matched + (1 - m) * far_up

where far_up is the 8 km far tile resampled (bicubic) onto the near footprint.
Tree cover therefore looks exactly like the far tier, and only fields get the
sharp 3.33 m imagery. The runtime needs no land-use mask (see
ortho.near.landuseMask in src/world/terrain/ortho_tiles.js).

Keep rule: a tile is kept when the mean of m over its interior (the 960 px
inner footprint, gutter excluded) is >= --min-field (default 0.25). Tiles that
are not kept are removed from public/media/ortho_near/ and the meta.

Tiles are 3200 m, 1024 px with a 32 px gutter (960 px interior = 3.333 m/px),
so the runtime (src/world/terrain/ortho_tiles.js) uses the same gutter maths as
the far tier. Layers in the runtime texture are addressed toroidally, so the
grid only needs to be a plain (c, r) lattice here.

Inputs are read from the MAIN checkout (Esri cache, OSM landuse PNG); outputs go
into the current worktree (public/media/ortho_near/, vipava_ortho_near.json).

Usage:
  python3 scripts/bake_ortho_near.py [--area xMin,xMax,zMin,zMax]
                                     [--only c_r,c_r,...] [--min-field 0.25]
                                     [--match-sigma-m 30] [--debug-dir DIR]
"""
import argparse
import json
import math
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from PIL import Image, ImageChops, ImageFilter  # noqa: E402

import bake_cache  # noqa: E402
import bake_field_mask as bfm  # noqa: E402
import bake_vipava_ortho as bvo  # noqa: E402

ROOT = os.path.dirname(HERE)  # worktree root (outputs)

TILE_M = 3200.0
TILE_PX = 1024
GUTTER_PX = 32
INNER_PX = TILE_PX - 2 * GUTTER_PX          # 960
PX_N = TILE_M / INNER_PX                    # 3.333 m
GUTTER_N = GUTTER_PX * PX_N                 # 106.67 m
ZOOM = 15
QUALITY = 84
BLEND_M = 1500
SMALL_PX = 128                              # colour-match working scale
DEFAULT_MIN_FIELD = 0.25
# Tiles that get a debug dump (mask overlay, far_up, out): world (x, z) points.
DEBUG_WORLD = [(1200.0, 1600.0), (5800.0, 8900.0)]

OUT_DIR = os.path.join(ROOT, "public", "media", "ortho_near")
META_PATH = os.path.join(ROOT, "public", "media", "vipava_ortho_near.json")
FAR_META_PATH = os.path.join(ROOT, "public", "media", "vipava_ortho_tiles.json")
FAR_DIR = os.path.join(ROOT, "public", "media", "ortho_tiles")
DEFAULT_DEBUG_DIR = os.path.join(ROOT, ".temp", "tasks", "nt1b")


def main_root():
    """The main checkout that owns theaters/.bake_cache and the landuse PNG."""
    common = subprocess.check_output(
        ["git", "rev-parse", "--git-common-dir"], cwd=ROOT, text=True).strip()
    if not os.path.isabs(common):
        common = os.path.join(ROOT, common)
    return os.path.dirname(os.path.abspath(common))


def near_grid(area):
    x_min, x_max, z_min, z_max = area
    x0 = math.floor(x_min / TILE_M) * TILE_M
    z0 = math.floor(z_min / TILE_M) * TILE_M
    cols = int(math.ceil((x_max - x0) / TILE_M - 1e-6))
    rows = int(math.ceil((z_max - z0) / TILE_M - 1e-6))
    return x0, z0, cols, rows


def tile_of(grid, x, z):
    x0, z0, cols, rows = grid
    return int(math.floor((x - x0) / TILE_M)), int(math.floor((z - z0) / TILE_M))


def far_canvas(far_meta, x_o, z_o, span_m):
    """Far-tier colour (inner tiles only) over [x_o, x_o+span_m] at far resolution.

    Returns (image, missing_count). Missing far tiles stay black and are counted.
    """
    fx0, fz0 = far_meta["x0"], far_meta["z0"]
    ftm = far_meta["tileM"]
    fpx = far_meta["tilePx"]
    fg = far_meta["gutterPx"]
    fpx_m = ftm / (fpx - 2 * fg)
    cols, rows = far_meta["cols"], far_meta["rows"]
    size = int(round(span_m / fpx_m))
    canvas = Image.new("RGB", (size, size), (0, 0, 0))
    missing = 0
    c0 = max(0, int(math.floor((x_o - fx0) / ftm)))
    c1 = min(cols - 1, int(math.floor((x_o + span_m - fx0) / ftm)))
    r0 = max(0, int(math.floor((z_o - fz0) / ftm)))
    r1 = min(rows - 1, int(math.floor((z_o + span_m - fz0) / ftm)))
    for r in range(r0, r1 + 1):
        for c in range(c0, c1 + 1):
            path = os.path.join(FAR_DIR, f"{c}_{r}.jpg")
            if not os.path.exists(path):
                missing += 1
                continue
            with Image.open(path) as im:
                inner = im.convert("RGB").crop((fg, fg, fpx - fg, fpx - fg))
            ox = int(round((fx0 + c * ftm - x_o) / fpx_m))
            oz = int(round((fz0 + r * ftm - z_o) / fpx_m))
            canvas.paste(inner, (ox, oz))
    return canvas, missing


def colour_match(near, far, sigma_m):
    """near + lowpass(far) - lowpass(near), computed at SMALL_PX then upsampled."""
    small_m = TILE_PX * PX_N / SMALL_PX
    sigma = sigma_m / small_m
    n_s = near.resize((SMALL_PX, SMALL_PX), Image.BOX).filter(ImageFilter.GaussianBlur(sigma))
    f_s = far.resize((SMALL_PX, SMALL_PX), Image.BOX).filter(ImageFilter.GaussianBlur(sigma))
    delta = ImageChops.subtract(f_s, n_s, scale=1.0, offset=128)
    delta_up = delta.resize((TILE_PX, TILE_PX), Image.BICUBIC)
    return ImageChops.add(near, delta_up, scale=1.0, offset=-128)


def interior_mean(mask):
    """Mean of an 'L' mask (0..255) over the tile interior, as a 0..1 fraction."""
    crop = mask.crop((GUTTER_PX, GUTTER_PX, TILE_PX - GUTTER_PX, TILE_PX - GUTTER_PX))
    hist = crop.histogram()
    n = sum(hist)
    return sum(i * v for i, v in enumerate(hist)) / (255.0 * n) if n else 0.0


def parse_only(text):
    out = set()
    for part in text.split(","):
        part = part.strip()
        if not part:
            continue
        c, r = part.split("_")
        out.add((int(c), int(r)))
    return out


def load_existing(grid):
    if not os.path.exists(META_PATH):
        return {}
    with open(META_PATH) as f:
        old = json.load(f)
    if (old.get("x0"), old.get("z0"), old.get("cols"), old.get("rows")) != grid:
        return {}
    return {t["id"]: t for t in old.get("tiles", [])}


def tile_path(c, r):
    return os.path.join(OUT_DIR, f"{c}_{r}.jpg")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--area", default="-25000,15000,-15000,15000",
                    help="xMin,xMax,zMin,zMax in metres (default: landuse HD extent)")
    ap.add_argument("--only", default="", help="comma list of c_r tiles to bake (default: whole area)")
    ap.add_argument("--min-field", type=float, default=DEFAULT_MIN_FIELD,
                    help="keep a tile when mean field mask over its interior >= this (default 0.25)")
    ap.add_argument("--match-sigma-m", type=float, default=30.0)
    ap.add_argument("--debug-dir", default=DEFAULT_DEBUG_DIR,
                    help="where mask overlay / far_up / out PNGs of the DEBUG_WORLD tiles go")
    args = ap.parse_args()

    if not (25.0 <= args.match_sigma_m <= 40.0):
        ap.error("--match-sigma-m must be within 25..40 m")
    area = tuple(float(v) for v in args.area.split(","))
    if len(area) != 4:
        ap.error("--area needs four values")

    main_dir = main_root()
    bake_cache.CACHE_ROOT = os.path.join(main_dir, "theaters", ".bake_cache")

    with open(FAR_META_PATH) as f:
        far_meta = json.load(f)

    grid = near_grid(area)
    x0, z0, cols, rows = grid
    only = parse_only(args.only)
    debug_tiles = {tile_of(grid, x, z): (x, z) for x, z in DEBUG_WORLD}  # (c, r) -> world point
    os.makedirs(args.debug_dir, exist_ok=True)
    existing = load_existing((x0, z0, cols, rows))
    print(f"near grid x0={x0} z0={z0} cols={cols} rows={rows} tiles={cols * rows}")
    print(f"cache root: {bake_cache.CACHE_ROOT}")
    print(f"debug tiles: " + ", ".join(f"{c}_{r} (world {x:.0f},{z:.0f})"
                                         for (c, r), (x, z) in debug_tiles.items()))

    tiles = dict(existing)
    attempted = set()
    fractions = {}
    skipped_missing = []
    t_start = time.time()
    for r in range(rows):
        for c in range(cols):
            if only and (c, r) not in only:
                continue
            tid = c + r * cols
            attempted.add(tid)
            x_lo = x0 + c * TILE_M
            z_lo = z0 + r * TILE_M

            # Outer extent (gutter included), pixel-centre convention of bake_tier.
            ox0 = x_lo - GUTTER_N
            oz0 = z_lo - GUTTER_N
            span = TILE_PX * PX_N
            px_lo = ox0 + 0.5 * PX_N
            pz_lo = oz0 + 0.5 * PX_N
            px_hi = px_lo + (TILE_PX - 1) * PX_N
            pz_hi = pz_lo + (TILE_PX - 1) * PX_N
            label = f"near {c},{r}"
            t0 = time.time()
            mosaic = bvo.EsriMosaic(ZOOM, px_lo, px_hi, pz_lo, pz_hi, label=label)
            near = bvo.bake_tier(mosaic, px_lo, px_hi, pz_lo, pz_hi, TILE_PX, TILE_PX, label=label).convert("RGB")

            far, missing = far_canvas(far_meta, ox0, oz0, span)
            if missing:
                # The field blend needs a far fallback everywhere; a black hole would show.
                print(f"  {c}_{r}: {missing} far tiles missing, tile not baked")
                skipped_missing.append(f"{c}_{r}")
                tiles.pop(tid, None)
                continue
            matched = colour_match(near, far, args.match_sigma_m)

            m = bfm.field_mask(matched, PX_N, x0=ox0, z0=oz0)
            frac = interior_mean(m)
            fractions[f"{c}_{r}"] = round(frac, 4)
            if frac < args.min_field:
                print(f"  {c}_{r} field={frac:.3f} drop (< {args.min_field})")
                tiles.pop(tid, None)
                continue

            far_up = far.resize((TILE_PX, TILE_PX), Image.BICUBIC)
            out = Image.composite(matched, far_up, m)

            path = tile_path(c, r)
            out.save(path + ".part.jpg", "JPEG", quality=QUALITY, optimize=True)
            os.replace(path + ".part.jpg", path)
            size = os.path.getsize(path)
            tiles[tid] = {"id": tid, "c": c, "r": r, "field": round(frac, 4)}
            print(f"  {c}_{r} field={frac:.3f} keep {size} B ({time.time() - t0:.1f}s)")

            if (c, r) in debug_tiles:
                stem = os.path.join(args.debug_dir, f"{c}_{r}")
                bfm.overlay(matched, m, stem + "_mask_overlay.png")
                m.save(stem + "_mask.png")
                far_up.save(stem + "_far_up.png")
                out.save(stem + "_out.png")
                print(f"    debug dump -> {stem}_*.png")

    # Drop the attempted tiles that are not kept (and any stale files in the grid).
    grid_ids = {c + r * cols for r in range(rows) for c in range(cols)}
    for tid in list(tiles):
        if tid not in grid_ids:
            del tiles[tid]
    for tid in attempted:
        if tid not in tiles:
            c, r = tid % cols, tid // cols
            if os.path.exists(tile_path(c, r)):
                os.remove(tile_path(c, r))
                print(f"  removed stale {c}_{r}.jpg")
    if not only and os.path.isdir(OUT_DIR):
        for name in os.listdir(OUT_DIR):
            if not name.endswith(".jpg") or name.endswith(".part.jpg"):
                continue
            c, r = (int(v) for v in name[:-4].split("_"))
            if c + r * cols not in tiles:
                os.remove(os.path.join(OUT_DIR, name))
                print(f"  removed stale {name}")

    total = 0
    for t in tiles.values():
        p = tile_path(t["c"], t["r"])
        if os.path.exists(p):
            total += os.path.getsize(p)
    meta = {
        "version": 1,
        "name": "Vipava near fields (Esri z15, colour-matched, imagery field mask over far tier)",
        "urlPattern": "./media/ortho_near/{c}_{r}.jpg",
        "x0": x0,
        "z0": z0,
        "tileM": TILE_M,
        "cols": cols,
        "rows": rows,
        "tilePx": TILE_PX,
        "gutterPx": GUTTER_PX,
        "blendM": BLEND_M,
        "minField": args.min_field,
        "matchSigmaM": args.match_sigma_m,
        "source": ("Esri World Imagery z15 (~3.3 m/px), colour-matched to the far tier; "
                   "out = m*near + (1-m)*far, m = field mask (bake_field_mask fp3b, 1 - tree cover)"),
        "present": len(tiles),
        "bytes": total,
        "tiles": [tiles[k] for k in sorted(tiles)],
    }
    tmp = META_PATH + ".part"
    with open(tmp, "w") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    os.replace(tmp, META_PATH)
    print(f"fractions: {json.dumps(fractions, sort_keys=True)}")
    if skipped_missing:
        print(f"skipped (missing far tiles): {', '.join(skipped_missing)}")
    print(f"kept {len(tiles)} tiles, {total} B on disk, in {time.time() - t_start:.0f}s")


if __name__ == "__main__":
    main()
