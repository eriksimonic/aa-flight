#!/usr/bin/env python3
"""Resumable 500 km x 500 km grid orchestrator for the Vipava terrain bake.

The 500 km box centred on Vipava (``45.8878 N, 13.8869 E``), i.e. the world
region ``[-250 km, +250 km]`` in X and Z, is split into a 5 x 5 grid of
100 km x 100 km tiles::

    row 0 (z -250..-150 km)   c0 .. c4
    ...
    row 2 (z  -50.. +50 km)   c0 .. c4   <- centre tile (2,2) = existing vipava
    ...
    row 4 (z +150..+250 km)   c0 .. c4

Row grows southwards (+Z), column grows eastwards (+X), matching the
``z = -(lat - lat0) * mPerDegLat`` projection used by ``bake_landuse.py`` and
``bake_road_sdf.py``.

Per tile the orchestrator:

  1. writes ``theaters/vipava_r<r>_c<c>.json`` when it is missing (same schema
     as ``theaters/vipava.json``: id, name, lat0/lon0, sizeM, macroSizeM,
     hdBox, hasSea, outDir, airports, stages);
  2. writes the matching ``public/media/<id>_meta.json`` scaffold the land-use
     baker and the DEM flatten pass read;
  3. runs ``scripts/bake_landuse.py --meta public/media/<id>_meta.json``;
  4. runs ``scripts/bake_theater.py --config theaters/<id>.json --only
     roads_sdf`` once that tile's OSM road source (``<id>_osm.json``) and
     building payload (``<id>_buildings.bin``) exist.

Tile (row=2, col=2) maps onto the existing ``vipava`` theater and is skipped
unless ``--force`` is passed.

Progress is stored in ``theaters/.bake_state/grid_500km_state.json`` (step
timestamps, elapsed seconds, attempts, last error). Completion is also derived
from the output files themselves, so an interrupted run resumes at the first
missing step without needing the state file to be intact. Tiles are baked
strictly one after another with ``--pace`` seconds of quiet time between them
(Overpass etiquette: no parallel tile fetches).

The tile meta declares its HD box as ``hdBox`` rather than ``hd`` on purpose:
``bake_road_sdf.py`` only runs its DEM road-corridor flatten pass when the
media meta carries ``hd``, and that pass still opens the literal
``vipava_dem.png`` / ``vipava_dem_hd.png`` filenames. An outer tile must never
flatten the shared Vipava DEM with its own roads, so the tile meta keeps the
flatten pass off until the DEM bakers are tile-aware.

Usage::

    python3 scripts/bake_grid_500km.py --dry-run
    python3 scripts/bake_grid_500km.py                    # all outer tiles
    python3 scripts/bake_grid_500km.py --tile 3,1
    python3 scripts/bake_grid_500km.py --force --pace 30
    python3 scripts/bake_grid_500km.py --skip-landuse

Pure Python + Pillow (Pillow only for the optional sea sampling off the macro
DEM) -- numpy is deliberately not used.
"""

import argparse
import datetime
import hashlib
import json
import math
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_META = os.path.join(ROOT, "public", "media", "vipava_meta.json")
MEDIA_DIR = os.path.join(ROOT, "public", "media")
THEATER_DIR = os.path.join(ROOT, "theaters")
STATE_PATH = os.path.join(THEATER_DIR, ".bake_state", "grid_500km_state.json")
PYTHON = sys.executable or "python3"

GRID_N = 5
TILE_M = 100000.0
EXTENT_M = 250000.0
CENTER_ROW = 2
CENTER_COL = 2
CENTER_ID = "vipava"

# HD inset per tile: 40 x 40 km centred on the tile -> 9.8 m/px at 4096^2,
# i.e. the same texel density as the Vipava HD box (40 x 30 km).
HD_HALF_M = 20000.0
HD_BLEND_M = 2000.0

M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON_SCALE = 111412.84

DEFAULT_PACE_S = 15.0
SEA_MAX_ELEVATION_M = 1.0


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def rel(path):
    try:
        return os.path.relpath(path, ROOT)
    except ValueError:
        return path


def load_json(path, default=None):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def write_json(path, payload):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")
    os.replace(tmp, path)


def file_sha(path):
    try:
        with open(path, "rb") as fh:
            return hashlib.sha256(fh.read()).hexdigest()[:16]
    except OSError:
        return None


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(
        timespec="seconds")


# ---------------------------------------------------------------------------
# Projection (mirrors scripts/bake_landuse.py)
# ---------------------------------------------------------------------------

class Projection:
    def __init__(self, lat0, lon0):
        self.lat0 = float(lat0)
        self.lon0 = float(lon0)
        self.m_lon = M_PER_DEG_LON_SCALE * math.cos(math.radians(self.lat0))

    def xz(self, lat, lon):
        return ((lon - self.lon0) * self.m_lon,
                -(lat - self.lat0) * M_PER_DEG_LAT)

    def latlon(self, x, z):
        return (self.lat0 - z / M_PER_DEG_LAT,
                self.lon0 + x / self.m_lon)


# ---------------------------------------------------------------------------
# Tiles
# ---------------------------------------------------------------------------

class Tile:
    def __init__(self, row, col, lat, lon):
        self.row = row
        self.col = col
        self.x0 = -EXTENT_M + col * TILE_M
        self.x1 = self.x0 + TILE_M
        self.z0 = -EXTENT_M + row * TILE_M
        self.z1 = self.z0 + TILE_M
        self.cx = 0.5 * (self.x0 + self.x1)
        self.cz = 0.5 * (self.z0 + self.z1)
        self.lat = lat
        self.lon = lon

    @property
    def is_center(self):
        return self.row == CENTER_ROW and self.col == CENTER_COL

    @property
    def id(self):
        if self.is_center:
            return CENTER_ID
        return f"vipava_r{self.row}_c{self.col}"

    @property
    def config_path(self):
        return os.path.join(THEATER_DIR, f"{self.id}.json")

    @property
    def meta_path(self):
        return os.path.join(MEDIA_DIR, f"{self.id}_meta.json")

    def label(self):
        return f"r{self.row}c{self.col}"

    def bounds(self):
        return {"xMin": self.x0, "xMax": self.x1,
                "zMin": self.z0, "zMax": self.z1}


def build_tiles(lat0, lon0):
    proj = Projection(lat0, lon0)
    tiles = []
    for row in range(GRID_N):
        for col in range(GRID_N):
            x = -EXTENT_M + (col + 0.5) * TILE_M
            z = -EXTENT_M + (row + 0.5) * TILE_M
            lat, lon = proj.latlon(x, z)
            tiles.append(Tile(row, col, lat, lon))
    return tiles


def tile_by_rc(tiles, row, col):
    for tile in tiles:
        if tile.row == row and tile.col == col:
            return tile
    raise SystemExit(f"[grid] tile {row},{col} outside the 5x5 grid")


# ---------------------------------------------------------------------------
# Sea detection off the shared 500 km macro DEM
# ---------------------------------------------------------------------------

def sea_min_elevation(tile, src_meta):
    """Lowest macro-DEM sample inside the tile, or None when unreadable."""
    macro = src_meta.get("macro") or {}
    if not macro.get("url"):
        return None
    path = os.path.join(MEDIA_DIR, os.path.basename(macro["url"]))
    if not os.path.isfile(path):
        return None
    try:
        from PIL import Image
    except ImportError:
        return None

    grid = int(macro.get("grid", 1024))
    x_min = float(macro.get("xMin", -EXTENT_M))
    x_max = float(macro.get("xMax", EXTENT_M))
    z_min = float(macro.get("zMin", -EXTENT_M))
    z_max = float(macro.get("zMax", EXTENT_M))
    offset = float(macro.get("offset", -200.0))
    scale = float(macro.get("scale", 16.0))

    span_x = max(1e-9, x_max - x_min)
    span_z = max(1e-9, z_max - z_min)
    best = None

    def sample(ix, iz):
        try:
            value = img.getpixel((ix, iz))
        except (OSError, ValueError):
            return None
        if not isinstance(value, tuple) or len(value) < 2:
            return None
        return int(value[0]), int(value[1])

    with Image.open(path) as opened:
        img = opened.convert("RGB")
        for i in range(7):
            x = tile.x0 + (tile.x1 - tile.x0) * i / 6.0
            u = (x - x_min) / span_x
            ix = min(grid - 1, max(0, int(round(u * (grid - 1)))))
            for j in range(7):
                z = tile.z0 + (tile.z1 - tile.z0) * j / 6.0
                v = (z - z_min) / span_z
                iz = min(grid - 1, max(0, int(round(v * (grid - 1)))))
                rgb = sample(ix, iz)
                if rgb is None:
                    continue
                r, g = rgb
                elev = ((r << 8) | g) / scale + offset
                if best is None or elev < best:
                    best = elev
    return best


# ---------------------------------------------------------------------------
# Generated tile config + media meta
# ---------------------------------------------------------------------------

def build_config(tile, has_sea):
    return {
        "id": tile.id,
        "name": f"Vipava valley grid r{tile.row} c{tile.col} (100x100 km)",
        "lat0": round(tile.lat, 7),
        "lon0": round(tile.lon, 7),
        "sizeM": TILE_M,
        "macroSizeM": 2 * EXTENT_M,
        "hdBox": {
            "xMin": -HD_HALF_M,
            "xMax": HD_HALF_M,
            "zMin": -HD_HALF_M,
            "zMax": HD_HALF_M,
            "blendM": HD_BLEND_M,
        },
        "hasSea": bool(has_sea),
        "bathymetrySource": "emodnet:mean",
        "outDir": "public/media",
        "airports": [],
        "stages": {
            "depthMaxM": 35,
            "shoreDistMaxM": 250,
            "riverSdfRangeM": 120,
            "roadSdfRangeM": 60,
            "cityHeightMaxM": 30,
            "allLakesBaked": True,
        },
    }


def build_meta(tile, cfg, src_meta):
    """Runtime meta scaffold: same fields as vipava_meta.json, minus the DEM
    tiers (they do not exist yet) and with the HD box under 'hdBox' so
    bake_road_sdf.py's Vipava-literal DEM flatten pass stays off."""
    macro = src_meta.get("macro") or {}
    return {
        "name": cfg["name"],
        "id": tile.id,
        "lat0": cfg["lat0"],
        "lon0": cfg["lon0"],
        "sizeM": TILE_M,
        "grid": 2048,
        "offset": -200.0,
        "scale": 16.0,
        "hdBox": dict(cfg["hdBox"]),
        "airports": [],
        "macro": {
            "url": macro.get("url", "./media/vipava_dem_macro.png"),
            "grid": int(macro.get("grid", 1024)),
            "xMin": float(macro.get("xMin", -EXTENT_M)),
            "xMax": float(macro.get("xMax", EXTENT_M)),
            "zMin": float(macro.get("zMin", -EXTENT_M)),
            "zMax": float(macro.get("zMax", EXTENT_M)),
            "blendM": float(macro.get("blendM", 20000.0)),
            "offset": float(macro.get("offset", -200.0)),
            "scale": float(macro.get("scale", 16.0)),
        },
    }


def ensure_tile_files(tile, src_meta):
    """Create the tile config and media meta when missing. -> list of paths."""
    created = []
    if not os.path.isfile(tile.config_path):
        cfg = build_config(tile, has_sea=False)
        lowest = sea_min_elevation(tile, src_meta)
        if lowest is not None:
            cfg["hasSea"] = lowest <= SEA_MAX_ELEVATION_M
        write_json(tile.config_path, cfg)
        created.append(rel(tile.config_path))
        print(f"[grid] wrote {rel(tile.config_path)}  "
              f"(lat0 {cfg['lat0']:.5f}, lon0 {cfg['lon0']:.5f}, "
              f"hasSea={cfg['hasSea']})")

    cfg = load_json(tile.config_path)
    if cfg is None:
        raise SystemExit(f"[grid] unreadable config: {tile.config_path}")

    if not os.path.isfile(tile.meta_path):
        write_json(tile.meta_path, build_meta(tile, cfg, src_meta))
        created.append(rel(tile.meta_path))
        print(f"[grid] wrote {rel(tile.meta_path)}")
    return created


# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------

def load_state(src_meta):
    state = load_json(STATE_PATH)
    if not isinstance(state, dict):
        state = {}
    state.setdefault("version", 1)
    state["grid"] = {
        "rows": GRID_N,
        "cols": GRID_N,
        "tileM": TILE_M,
        "halfExtentM": EXTENT_M,
        "lat0": float(src_meta["lat0"]),
        "lon0": float(src_meta["lon0"]),
    }
    state.setdefault("tiles", {})
    state.setdefault("updatedAt", None)
    return state


def tile_state(state, tile):
    entry = state["tiles"].setdefault(tile.id, {})
    entry.update({
        "row": tile.row,
        "col": tile.col,
        "id": tile.id,
        "center": {"lat": round(tile.lat, 7), "lon": round(tile.lon, 7)},
        "bounds": tile.bounds(),
    })
    entry.setdefault("steps", {})
    entry.setdefault("attempts", 0)
    entry.setdefault("lastError", None)
    return entry


def save_state(state):
    state["updatedAt"] = now_iso()
    write_json(STATE_PATH, state)


# ---------------------------------------------------------------------------
# Status / readiness (files are the source of truth)
# ---------------------------------------------------------------------------

def media(*names):
    return [os.path.join(MEDIA_DIR, n) for n in names]


def landuse_outputs(tile):
    return media(f"{tile.id}_landuse.png", f"{tile.id}_landuse_hd.png",
                 f"{tile.id}_landuse_meta.json")


def roads_outputs(tile):
    return media(f"{tile.id}_roads_sdf.png", f"{tile.id}_roads_sdf_hd.png",
                 f"{tile.id}_landscape_meta.json")


def roads_inputs(tile):
    return media(f"{tile.id}_osm.json", f"{tile.id}_buildings.bin")


def all_present(paths):
    return all(os.path.isfile(p) for p in paths)


def missing(paths):
    return [rel(p) for p in paths if not os.path.isfile(p)]


def landuse_done(tile):
    return all_present(landuse_outputs(tile)) and \
        os.path.isfile(tile.meta_path)


def roads_done(tile):
    return all_present(roads_outputs(tile))


def roads_ready(tile):
    return all_present(roads_inputs(tile))


def tile_status(tile, state, skip_landuse=False):
    entry = state["tiles"].get(tile.id) or {}
    if tile.is_center:
        if os.path.isfile(tile.config_path):
            return "existing vipava"
        return "MISSING vipava"
    if entry.get("lastError"):
        return "failed"
    rd = roads_done(tile)
    if skip_landuse:
        return "complete" if rd else "pending"
    lu = landuse_done(tile)
    if lu and rd:
        return "complete"
    if lu:
        return "landuse done"
    return "pending"


def marks(tile, skip_landuse=False):
    if skip_landuse:
        lu = "-"
    else:
        lu = "ok" if landuse_done(tile) else "todo"
    if roads_done(tile):
        rd = "ok"
    elif roads_ready(tile):
        rd = "todo"
    else:
        rd = "wait"
    return lu, rd


# ---------------------------------------------------------------------------
# Subprocess steps
# ---------------------------------------------------------------------------

def run_command(argv, label):
    print(f"[{label}] $ {' '.join(rel(a) if os.path.isabs(a) else a for a in argv)}")
    sys.stdout.flush()
    t0 = time.time()
    proc = subprocess.run(argv, cwd=ROOT)
    return proc.returncode, time.time() - t0


def run_landuse(tile, state):
    entry = tile_state(state, tile)
    code, elapsed = run_command(
        [PYTHON, os.path.join("scripts", "bake_landuse.py"),
         "--meta", rel(tile.meta_path)],
        "landuse")
    step = entry["steps"].setdefault("landuse", {})
    step.update({"ok": code == 0, "returncode": code,
                 "finishedAt": now_iso(), "elapsedS": round(elapsed, 1)})
    if code != 0:
        entry["lastError"] = f"landuse exit {code}"
        return False
    if not all_present(landuse_outputs(tile)):
        entry["lastError"] = "landuse outputs missing: " + \
            ", ".join(missing(landuse_outputs(tile)))
        return False
    entry["lastError"] = None
    return True


def run_roads(tile, state, force):
    entry = tile_state(state, tile)
    argv = [PYTHON, os.path.join("scripts", "bake_theater.py"),
            "--config", rel(tile.config_path), "--only", "roads_sdf"]
    if force:
        argv.append("--force")
    code, elapsed = run_command(argv, "roads")
    step = entry["steps"].setdefault("roads", {})
    step.update({"ok": code == 0, "returncode": code,
                 "finishedAt": now_iso(), "elapsedS": round(elapsed, 1)})
    if code != 0:
        entry["lastError"] = f"roads exit {code}"
        return False
    if not all_present(roads_outputs(tile)):
        entry["lastError"] = "roads outputs missing: " + \
            ", ".join(missing(roads_outputs(tile)))
        return False
    entry["lastError"] = None
    return True


def bake_tile(tile, args, state, src_meta):
    """Run the missing steps for one tile. -> (ran, ok)."""
    entry = tile_state(state, tile)

    if tile.is_center and not args.force:
        print(f"[grid] {tile.id}: existing vipava theater, skipped "
              f"(pass --force to re-bake)")
        return False, True

    ensure_tile_files(tile, src_meta)
    entry["attempts"] = int(entry.get("attempts") or 0) + 1
    entry["configSha"] = file_sha(tile.config_path)
    ran = False
    ok = True

    if not args.skip_landuse:
        if args.force or not landuse_done(tile):
            ran = True
            ok = run_landuse(tile, state) and ok
        else:
            print(f"[grid] {tile.id}: land-use up to date")

    if roads_done(tile) and not args.force:
        print(f"[grid] {tile.id}: road SDF up to date")
    elif roads_ready(tile):
        ran = True
        ok = run_roads(tile, state, args.force) and ok
    else:
        print(f"[grid] {tile.id}: road SDF waiting for "
              f"{', '.join(missing(roads_inputs(tile)))} "
              f"(the OSM stage is still Vipava-bbox bound)")

    entry["updatedAt"] = now_iso()
    save_state(state)
    return ran, ok


# ---------------------------------------------------------------------------
# Dry run table
# ---------------------------------------------------------------------------

def format_table(tiles, state, skip_landuse=False):
    header = ("row", "col", "tile", "center (lat, lon)", "x [m]", "z [m]",
              "landuse", "roads", "status")
    rows: list[tuple[str, ...]] = [tuple(header)]
    for tile in tiles:
        lu, rd = marks(tile, skip_landuse)
        rows.append((
            str(tile.row), str(tile.col), tile.id,
            f"{tile.lat:.5f}, {tile.lon:.5f}",
            f"{tile.x0:.0f}..{tile.x1:.0f}",
            f"{tile.z0:.0f}..{tile.z1:.0f}",
            lu, rd, tile_status(tile, state, skip_landuse),
        ))
    widths = [max(len(r[i]) for r in rows) for i in range(len(header))]
    lines = []
    for index, row in enumerate(rows):
        cells = [row[i].ljust(widths[i]) for i in range(len(header))]
        lines.append("  " + "  ".join(cells).rstrip())
        if index == 0:
            lines.append("  " + "  ".join("-" * w for w in widths))
    return lines


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def parse_tile_arg(text):
    parts = [p.strip() for p in text.replace(" ", "").split(",")]
    if len(parts) != 2:
        raise argparse.ArgumentTypeError("--tile wants 'row,col', e.g. 3,1")
    try:
        row, col = int(parts[0]), int(parts[1])
    except ValueError:
        raise argparse.ArgumentTypeError("--tile wants integer row,col")
    if not (0 <= row < GRID_N and 0 <= col < GRID_N):
        raise argparse.ArgumentTypeError(
            f"--tile row/col must be 0..{GRID_N - 1}")
    return row, col


def main():
    parser = argparse.ArgumentParser(
        description="Resumable 5x5 / 100 km tile orchestrator for the 500 km "
                    "Vipava grid.")
    parser.add_argument("--dry-run", action="store_true",
                        help="print the 5x5 tile table and exit")
    parser.add_argument("--tile", type=parse_tile_arg, default=None,
                        metavar="R,C", help="bake a single tile, e.g. --tile 3,1")
    parser.add_argument("--force", action="store_true",
                        help="re-bake tiles/steps that are already complete")
    parser.add_argument("--skip-landuse", action="store_true",
                        help="do not run scripts/bake_landuse.py")
    parser.add_argument("--pace", type=float, default=DEFAULT_PACE_S,
                        metavar="S",
                        help=f"seconds of quiet time between tiles "
                             f"(default {DEFAULT_PACE_S:.0f})")
    args = parser.parse_args()

    src_meta = load_json(SRC_META)
    if not src_meta or "lat0" not in src_meta or "lon0" not in src_meta:
        raise SystemExit(f"[grid] projection source missing/invalid: {SRC_META}")

    tiles = build_tiles(src_meta["lat0"], src_meta["lon0"])
    if args.tile:
        tiles = [tile_by_rc(tiles, *args.tile)]

    state = load_state(src_meta)
    print(f"500 km grid: {GRID_N}x{GRID_N} tiles of {TILE_M / 1000:.0f} km "
          f"centred on {float(src_meta['lat0']):.4f}, "
          f"{float(src_meta['lon0']):.4f}")
    print(f"projection: x = (lon - lon0) * {M_PER_DEG_LON_SCALE:.2f} * "
          f"cos(lat0), z = -(lat - lat0) * {M_PER_DEG_LAT:.2f}")
    print(f"state: {rel(STATE_PATH)}")

    if args.dry_run:
        print()
        for line in format_table(tiles, state, args.skip_landuse):
            print(line)
        counts = {}
        for tile in tiles:
            label = tile_status(tile, state, args.skip_landuse)
            counts[label] = counts.get(label, 0) + 1
        summary = ", ".join(f"{n} {label}" for label, n in sorted(counts.items()))
        print(f"\n{len(tiles)} tile(s): {summary}")
        print("landuse: ok = PNGs baked, todo = will run, - = --skip-landuse")
        print("roads:   ok = SDFs baked, todo = ready to run, "
              "wait = needs <id>_osm.json + <id>_buildings.bin")
        print("dry run: no files written, no bakes executed")
        return 0

    errors = 0
    interrupted = False
    try:
        for index, tile in enumerate(tiles):
            print(f"\n=== [grid] tile r{tile.row}c{tile.col} ({tile.id}) "
                  f"{tile.lat:.4f}, {tile.lon:.4f}")
            ran, ok = bake_tile(tile, args, state, src_meta)
            if not ok:
                errors += 1
            save_state(state)
            if ran and index < len(tiles) - 1 and args.pace > 0:
                print(f"[grid] pacing {args.pace:.0f}s before the next tile")
                sys.stdout.flush()
                time.sleep(args.pace)
    except KeyboardInterrupt:
        interrupted = True
        print("\n[grid] interrupted -- progress saved, re-run to resume")

    save_state(state)
    print()
    for line in format_table(tiles, state, args.skip_landuse):
        print(line)
    if interrupted:
        return 130
    if errors:
        print(f"\n[grid] {errors} tile(s) failed; state saved in "
              f"{rel(STATE_PATH)}")
        return 1
    print(f"\n[grid] done; state saved in {rel(STATE_PATH)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())