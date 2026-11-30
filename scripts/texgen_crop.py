#!/usr/bin/env python3
"""Cut a real aerial square of the Vipava ortho mosaic at a world position.

Used to prepare --from-image inputs for tools/texgen (img2img enhancement). Reads
the native ortho tiles (public/media/ortho_tiles, 8.333 m/px) and stitches the
requested square from them, so crops that straddle tile borders stay continuous.
Pure PIL (no numpy), like scripts/bake_ortho_tiles.py.

Coordinates: world X/Z in metres (same frame as the game, public/media/vipava_places.json).
Tile (c,r) covers X in [x0+c*tileM, x0+(c+1)*tileM) and Z in [z0+r*tileM, ...).
Each tile is tilePx square with gutterPx of overlap on every side; the interior
(tilePx-2*gutterPx px) is the footprint. Image row increases with Z.

Examples:
  scripts/texgen_crop.py --x 10299 --z 11220 --size-m 150 --px 1024 --out .temp/texgen/in/nanos.png
  scripts/texgen_crop.py --place Nanos --size-m 150 --px 1024 --out .temp/texgen/in/nanos.png
"""

import argparse
import json
import math
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
META = ROOT / "public" / "media" / "vipava_ortho_tiles.json"
PLACES = ROOT / "public" / "media" / "vipava_places.json"
GREY = (128, 128, 128)


def load_meta(path):
    with open(path, "r", encoding="utf-8") as f:
        m = json.load(f)
    interior = m["tilePx"] - 2 * m["gutterPx"]
    m["px_m"] = m["tileM"] / interior
    return m


def find_place(name):
    with open(PLACES, "r", encoding="utf-8") as f:
        places = json.load(f)["places"]
    hits = [p for p in places if p["name"].lower() == name.lower()]
    if not hits:
        raise SystemExit(f"no place named '{name}' in {PLACES.name}")
    return hits[0]


def crop(meta, tiles_dir, cx, cz, size_m):
    """Return (PIL image at native resolution, info dict).

    Each tile's footprint intersected with the request is copied at integer pixel
    offsets (rounded once, consistently), so no sampling blur is introduced.
    """
    tileM, x0, z0 = meta["tileM"], meta["x0"], meta["z0"]
    g, pm = meta["gutterPx"], meta["px_m"]
    n = max(1, int(round(size_m / pm)))
    xmin, zmin = cx - size_m / 2.0, cz - size_m / 2.0
    xmax, zmax = xmin + size_m, zmin + size_m

    canvas = Image.new("RGB", (n, n), GREY)
    used, missing = [], []
    c_lo, c_hi = math.floor((xmin - x0) / tileM), math.floor((xmax - x0) / tileM)
    r_lo, r_hi = math.floor((zmin - z0) / tileM), math.floor((zmax - z0) / tileM)
    for ci in range(c_lo, c_hi + 1):
        for ri in range(r_lo, r_hi + 1):
            X0, Z0 = x0 + ci * tileM, z0 + ri * tileM
            ix0, ix1 = max(X0, xmin), min(X0 + tileM, xmax)
            iz0, iz1 = max(Z0, zmin), min(Z0 + tileM, zmax)
            if ix1 <= ix0 or iz1 <= iz0:
                continue
            # Canvas box (row 0 = smallest Z, so row increases with Z).
            cl, cr = round((ix0 - xmin) / pm), round((ix1 - xmin) / pm)
            ct, cb = round((iz0 - zmin) / pm), round((iz1 - zmin) / pm)
            if not (0 <= ci < meta["cols"] and 0 <= ri < meta["rows"]):
                missing.append(f"{ci}_{ri} (outside mosaic)")
                continue  # stays grey
            path = tiles_dir / f"{ci}_{ri}.jpg"
            if not path.is_file():
                missing.append(f"{ci}_{ri}")
                continue
            # Tile pixel box (tile px increases with X and with Z).
            tl = round(g + (ix0 - X0) / pm)
            tr = round(g + (ix1 - X0) / pm)
            tt = round(g + (iz0 - Z0) / pm)
            tb = round(g + (iz1 - Z0) / pm)
            with Image.open(path) as im:
                piece = im.convert("RGB").crop((tl, tt, tr, tb))
            if piece.size != (cr - cl, cb - ct):
                piece = piece.resize((cr - cl, cb - ct), Image.NEAREST)
            canvas.paste(piece, (cl, ct))
            used.append(f"{ci}_{ri}")

    info = {
        "centre_x": cx,
        "centre_z": cz,
        "size_m": size_m,
        "native_px": n,
        "native_m_per_px": round(pm, 4),
        "tiles_used": used,
        "tiles_missing": missing,
    }
    return canvas, info


def main(argv=None):
    ap = argparse.ArgumentParser(description="Crop a real aerial square from the Vipava ortho tiles.")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--place", help="centre on a named place from vipava_places.json")
    g.add_argument("--x", type=float, help="world X (metres); use with --z")
    ap.add_argument("--z", type=float, help="world Z (metres)")
    ap.add_argument("--size-m", type=float, default=150.0, help="square side in metres (default 150)")
    ap.add_argument("--px", type=int, default=1024, help="output size in px (default 1024)")
    ap.add_argument("--out", required=True, help="output PNG path")
    ap.add_argument("--meta", default=str(META), help="ortho tiles json")
    args = ap.parse_args(argv)

    if args.place:
        p = find_place(args.place)
        cx, cz = p["x"], p["z"]
    else:
        if args.z is None:
            raise SystemExit("--x needs --z")
        cx, cz = args.x, args.z

    meta = load_meta(Path(args.meta))
    tiles_dir = ROOT / "public" / meta["urlPattern"].replace("./", "", 1).rsplit("/", 1)[0]
    if not tiles_dir.is_dir():
        raise SystemExit(f"tiles directory not found: {tiles_dir}")

    img, info = crop(meta, tiles_dir, cx, cz, args.size_m)
    native = img.size[0]
    if args.px != native:
        img = img.resize((args.px, args.px), Image.LANCZOS)
    info["output_px"] = args.px
    info["upscale"] = round(args.px / native, 2)
    if info["upscale"] > 1.0:
        print(f"[crop] warning: native crop is {native}px; upscaling x{info['upscale']} (img2img will need more strength)", file=sys.stderr)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    img.save(out, "PNG")
    with open(out.with_suffix(".json"), "w", encoding="utf-8") as f:
        json.dump(info, f, indent=2)
    print(f"[crop] {out} ({args.px}px, {info['native_m_per_px']} m/px native, tiles {', '.join(info['tiles_used'])})")
    if info["tiles_missing"]:
        print(f"[crop] missing tiles: {', '.join(info['tiles_missing'])}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
