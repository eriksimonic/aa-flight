#!/usr/bin/env python3
"""Parameterized, resumable landscape bake orchestrator -- THE way to bake.

    # bake an area (WGS84 south,west,north,east); it is written into the config
    python3 scripts/bake_theater.py --area 45.2939,13.2426,46.5177,14.6858
    python3 scripts/bake_theater.py --dry-run            # show the plan
    python3 scripts/bake_theater.py --only roads_sdf,manifest

The area goes into ``theaters/<id>.json`` ("area" + the covering regional
square "sizeM"); every baker reads it through ``scripts/theatre_cfg.py`` (the
runner exports FALCON_THEATRE_CONFIG). Ordered stages:

     1 places       bake_places.py                  OSM place names
     2 osm          bake_vipava_osm.py + bake_vipava_water.py
     3 dem          bake_vipava.py + bake_vipava_macro.py
     4 landuse      bake_landuse.py
     5 ortho        bake_vipava_ortho.py + harmonize_vipava_ortho.py --adopt-current
     6 polders      fix_grado_polders.py --fresh     (sea theatres)
     7 sea          bake_adriatic_sea.py             (sea theatres)
     8 coast        bake_coast_sdf.py + condition_coast_dem.py (sea theatres)
     9 rivers_carve carve_vipava_rivers.py
    10 water_sdf    bake_river_sdf.py
    11 roads_sdf    bake_road_sdf.py --config <config>
    12 buildings    bake_footprints.py + bake_streets.py
    13 lakes        bake_lake_colors.py
    14 ortho_tiles  bake_ortho_tiles.py
    15 manifest     validate every output, write <outDir>/<id>_manifest.json

All sources are local caches (theaters/.bake_cache/: Geofabrik .osm.pbf via
osm_local.py, web tiles via bake_cache.py).

Resumability: a stage that finished cleanly leaves a marker in
``theaters/.bake_state/<id>_<stage>.json`` (config hash + outputs). A stage is
"up to date" when its marker matches the config and its outputs exist. The
DEM is edited in place by later stages, so once any stage runs every later
stage re-runs too. ``--force`` re-runs everything.

Pure Python + Pillow only -- numpy is deliberately not used.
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

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import theatre_cfg  # noqa: E402  area / grids shared with every baker

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CONFIG = os.path.join("theaters", "vipava.json")
PYTHON = sys.executable or "python3"


def rel(path):
    try:
        return os.path.relpath(path, ROOT)
    except ValueError:
        return path


def resolve_path(path):
    return path if os.path.isabs(path) else os.path.join(ROOT, path)


def load_config(path):
    cfg_path = resolve_path(path)
    if not os.path.isfile(cfg_path):
        raise SystemExit(f"[theater] config not found: {cfg_path}")
    with open(cfg_path) as fh:
        cfg = json.load(fh)
    for key in ("id", "sizeM", "outDir"):
        if key not in cfg:
            raise SystemExit(f"[theater] config missing '{key}': {cfg_path}")
    cfg["_path"] = cfg_path
    return cfg


def config_sha(cfg_path):
    with open(cfg_path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()[:16]


# ---------------------------------------------------------------------------
# Stage plan
# ---------------------------------------------------------------------------

def build_stages(cfg):
    """Return the ordered DAG with concrete paths and argv for this config."""
    tid = cfg["id"]
    out_dir = resolve_path(cfg["outDir"])
    cfg_arg = rel(cfg["_path"])
    has_sea = bool(cfg.get("hasSea", False))

    def out(name):
        return os.path.join(out_dir, name)

    def py(script, *extra):
        return [PYTHON, os.path.join("scripts", script), *extra]

    dem_files = [out(f"{tid}_dem.png"), out(f"{tid}_dem_hd.png"),
                 out(f"{tid}_dem_macro.png"), out(f"{tid}_meta.json")]
    dem_tiers = [out(f"{tid}_dem.png"), out(f"{tid}_dem_hd.png")]
    ortho_files = [out(f"{tid}_ortho_hd.jpg"), out(f"{tid}_ortho.jpg"),
                   out(f"{tid}_ortho_macro.jpg"), out(f"{tid}_ortho_meta.json")]
    osm_files = [out(f"{tid}_osm.json"), out(f"{tid}_buildings.bin"),
                 out(f"{tid}_water.json")]
    water_files = [out(f"{tid}_rivers_sdf_hd.png"),
                   out(f"{tid}_rivers_sdf.png"), out(f"{tid}_water_meta.json")]
    road_files = [out(f"{tid}_roads_sdf_hd.png"), out(f"{tid}_roads_sdf.png"),
                  out(f"{tid}_city_night.png"),
                  out(f"{tid}_landscape_meta.json")]

    # Linear DAG. Order matters twice: every stage reads what the ones above
    # wrote, and the DEM is EDITED in place by polders, coast_dem,
    # rivers_carve, water_sdf (lake basins) and roads_sdf (corridors) -- so
    # once any stage runs, every later stage runs too (see main()).
    stages = [
        {
            "id": "places",
            "title": "OSM place names over the area (map labels, town regions)",
            "commands": [py("bake_places.py")],
            "outputs": [out(f"{tid}_places.json")],
            "runs": True,
        },
        {
            "id": "osm",
            "title": "OSM: roads / bridges / building boxes / urban zones / water ways",
            "commands": [py("bake_vipava_osm.py"), py("bake_vipava_water.py")],
            "outputs": osm_files,
            "runs": True,
        },
        {
            "id": "dem",
            "title": "DEM: regional square + HD inset + 500 km macro",
            "commands": [py("bake_vipava.py"), py("bake_vipava_macro.py")],
            "outputs": dem_files,
            "runs": True,
        },
        {
            "id": "landuse",
            "title": "OSM land use / cultivation masks (+ sand rings for rivers)",
            "commands": [py("bake_landuse.py")],
            "outputs": [out(f"{tid}_landuse.png"), out(f"{tid}_landuse_hd.png"),
                        out(f"{tid}_landuse_meta.json")],
            "runs": True,
        },
        {
            "id": "ortho",
            "title": "Orthoimagery: Esri mosaic + Sentinel-2 harmonisation",
            # The ortho bake just wrote fresh, un-harmonized tiers, so the
            # harmonizer may adopt them as its pristine copy.
            "commands": [py("bake_vipava_ortho.py"),
                         py("harmonize_vipava_ortho.py", "--adopt-current")],
            "outputs": ortho_files,
            "runs": True,
        },
        {
            "id": "polders",
            "title": "Grado lagoon polders (sea theatres only)",
            "commands": [py("fix_grado_polders.py", "--fresh")],
            "outputs": [out(f"{tid}_dem.png")],
            "runs": has_sea,
            "reason": "hasSea=false",
        },
        {
            "id": "sea",
            "title": "Adriatic sea map / bathymetry",
            "commands": [py("bake_adriatic_sea.py")],
            "outputs": [out(f"{tid}_sea.png")],
            "runs": has_sea,
            "reason": "hasSea=false",
        },
        {
            "id": "coast",
            "title": "OSM coastline SDF + sea baked into the DEM tiers",
            "commands": [py("bake_coast_sdf.py"), py("condition_coast_dem.py")],
            "outputs": [out(f"{tid}_coast_sdf.png")] + dem_tiers,
            "runs": has_sea,
            "reason": "hasSea=false",
        },
        {
            "id": "rivers_carve",
            "title": "Carve river troughs into both DEM tiers",
            "commands": [py("carve_vipava_rivers.py")],
            "outputs": dem_tiers,
            "runs": True,
        },
        {
            "id": "water_sdf",
            "title": "Inland water SDF + lake-basin DEM flattening",
            "commands": [py("bake_river_sdf.py")],
            "outputs": water_files,
            "runs": True,
        },
        {
            "id": "roads_sdf",
            "title": "Road SDFs + city bump / night-light map (+ DEM corridors)",
            "commands": [py("bake_road_sdf.py", "--config", cfg_arg)],
            "outputs": road_files,
            "runs": True,
        },
        {
            "id": "buildings",
            "title": "OSM building footprints + town street ribbons",
            "commands": [py("bake_footprints.py"), py("bake_streets.py")],
            "outputs": [out(f"{tid}_footprints.bin"), out(f"{tid}_streets.bin")],
            "runs": True,
        },
        {
            "id": "lakes",
            "title": "Per-lake photo colour map",
            "commands": [py("bake_lake_colors.py")],
            "outputs": [out(f"{tid}_lakes.png")],
            "runs": True,
        },
        {
            "id": "ortho_tiles",
            "title": "Streamed HD ortho tiles over the area",
            "commands": [py("bake_ortho_tiles.py")],
            "outputs": [out(f"{tid}_ortho_tiles.json")],
            "runs": True,
        },
        {
            "id": "manifest",
            "title": "Validate every output + write the asset manifest",
            "commands": [],
            "outputs": [out(f"{tid}_manifest.json")],
            "runs": True,
            "builtin": "manifest",
        },
    ]
    # Data dependencies (what each stage reads). The scheduler runs a stage as
    # soon as these are done, so independent branches (dem / ortho / places->
    # osm, lakes / ortho_tiles / buildings) bake side by side. The DEM chain
    # polders -> sea -> coast -> rivers_carve -> water_sdf -> roads_sdf stays
    # serial because each step edits the DEM in place.
    deps = {
        "places": [],
        "osm": ["places"],                       # town boxes from places
        "dem": [],
        "landuse": [],                           # box from the theatre config
        "ortho": [],
        "polders": ["dem", "osm", "ortho"],      # DEM + roads/buildings + regional photo
        "sea": ["polders", "dem"],
        "coast": ["sea", "osm"],
        "rivers_carve": ["coast", "osm"],
        "water_sdf": ["rivers_carve", "landuse", "ortho", "sea"],
        "roads_sdf": ["water_sdf", "osm"],
        "buildings": ["roads_sdf", "osm", "places"],
        "lakes": ["osm", "ortho"],
        "ortho_tiles": ["ortho"],
    }
    # Stages whose commands are independent of each other (run concurrently).
    # (not "dem": bake_vipava_macro.py adds its block to the vipava_meta.json
    # that bake_vipava.py writes, so the two must run in that order)
    parallel_cmds = {"osm", "buildings"}
    ids = [st["id"] for st in stages]
    for st in stages:
        st["deps"] = deps.get(st["id"], [i for i in ids if i != st["id"]])
        st["parallel"] = st["id"] in parallel_cmds
    return stages


def marker_path(cfg, stage_id):
    return os.path.join(ROOT, "theaters", ".bake_state",
                        f"{cfg['id']}_{stage_id}.json")


def read_marker(cfg, stage_id):
    path = marker_path(cfg, stage_id)
    if not os.path.isfile(path):
        return None
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def write_marker(cfg, stage, sha, elapsed):
    path = marker_path(cfg, stage["id"])
    os.makedirs(os.path.dirname(path), exist_ok=True)
    payload = {
        "id": cfg["id"],
        "stage": stage["id"],
        "config": rel(cfg["_path"]),
        "configSha": sha,
        "finishedAt": datetime.datetime.now(datetime.timezone.utc)
        .isoformat(timespec="seconds"),
        "elapsedS": round(elapsed, 2),
        "commands": [rel_command(c) for c in stage["commands"]],
        "outputs": [rel(p) for p in stage["outputs"]],
    }
    with open(path, "w") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")


def rel_command(argv):
    if argv and os.path.basename(argv[0]).startswith("python"):
        return " ".join(["python3"] + [str(a) for a in argv[1:]])
    return " ".join(str(a) for a in argv)


def up_to_date(cfg, stage, sha):
    marker = read_marker(cfg, stage["id"])
    if not marker or marker.get("configSha") != sha:
        return False
    return all(os.path.isfile(p) for p in stage["outputs"])


def missing_outputs(stage):
    return [rel(p) for p in stage["outputs"] if not os.path.isfile(p)]


# ---------------------------------------------------------------------------
# Manifest stage
# ---------------------------------------------------------------------------

def kind_of(filename):
    base = os.path.basename(filename)
    for suffix, kind in (
        ("_roads_sdf_hd.png", "roadSdfHd"),
        ("_roads_sdf.png", "roadSdfRegional"),
        ("_city_night.png", "cityNight"),
        ("_rivers_sdf_hd.png", "riverSdfHd"),
        ("_rivers_sdf.png", "riverSdfRegional"),
        ("_dem_hd.png", "demHd"),
        ("_dem_macro.png", "demMacro"),
        ("_dem.png", "demRegional"),
        ("_ortho_hd.jpg", "orthoHd"),
        ("_ortho_macro.jpg", "orthoMacro"),
        ("_ortho.jpg", "orthoRegional"),
        ("_sea.png", "sea"),
        ("_ortho_meta.json", "orthoMeta"),
        ("_water_meta.json", "waterMeta"),
        ("_landscape_meta.json", "landscapeMeta"),
        ("_meta.json", "terrainMeta"),
        ("_osm.json", "osm"),
        ("_water.json", "water"),
        ("_buildings.bin", "buildingsBin"),
        ("_manifest.json", "manifest"),
    ):
        if base.endswith(suffix):
            return kind
    return os.path.splitext(base)[1].lstrip(".").lower() or "file"


def expected_dims(cfg):
    tid = cfg["id"]
    out_dir = resolve_path(cfg["outDir"])
    th = theatre_cfg.load(cfg["_path"])
    dem, sea, riv = th.grid("dem"), th.grid("sea"), th.grid("rivers")
    city = max(2048, min(4096, int(math.ceil(th.size_m / 48.8 / 256.0)) * 256))
    grid = {
        f"{tid}_dem.png": (dem, dem),
        f"{tid}_dem_hd.png": (2048, 2048),
        f"{tid}_dem_macro.png": (1024, 1024),
        f"{tid}_sea.png": (sea, sea),
        f"{tid}_rivers_sdf_hd.png": (4096, 4096),
        f"{tid}_rivers_sdf.png": (riv, riv),
        f"{tid}_roads_sdf_hd.png": (4096, 4096),
        f"{tid}_roads_sdf.png": (4096, 4096),
        f"{tid}_city_night.png": (city, city),
    }
    return {os.path.join(out_dir, k): v for k, v in grid.items()}


def inspect_asset(path, dims):
    """Return (info dict, error string or None)."""
    info = {
        "file": rel(path),
        "url": "./media/" + os.path.basename(path),
        "kind": kind_of(path),
        "bytes": os.path.getsize(path),
        "modified": datetime.datetime.fromtimestamp(
            os.path.getmtime(path), datetime.timezone.utc)
        .isoformat(timespec="seconds"),
    }
    ext = os.path.splitext(path)[1].lower()
    if ext in (".png", ".jpg", ".jpeg"):
        try:
            with Image.open(path) as img:
                img.verify()
            with Image.open(path) as img:
                info["width"], info["height"] = img.size
                info["mode"] = img.mode
        except Exception as exc:  # noqa: BLE001 - report, never crash
            return info, f"{rel(path)}: unreadable image ({exc})"
        want = dims.get(os.path.abspath(path))
        if want and (info["width"], info["height"]) != want:
            return info, (f"{rel(path)}: {info['width']}x{info['height']} px, "
                          f"expected {want[0]}x{want[1]}")
    elif ext == ".json":
        try:
            with open(path) as fh:
                payload = json.load(fh)
            info["jsonKeys"] = len(payload) if isinstance(payload, dict) else 0
        except (OSError, ValueError) as exc:
            return info, f"{rel(path)}: invalid JSON ({exc})"
    elif ext == ".bin":
        try:
            with open(path, "rb") as fh:
                head = fh.read(16)
        except OSError as exc:
            return info, f"{rel(path)}: unreadable binary ({exc})"
        # FBLD buildings, FPRT footprints, FSTR streets: all magic + u32 version.
        magic = head[:4]
        if len(head) < 16 or magic not in (b"FBLD", b"FPRT", b"FSTR"):
            return info, f"{rel(path)}: unknown binary header {magic!r}"
        info["format"] = magic.decode()
        if magic == b"FBLD":
            info["records"] = int.from_bytes(head[8:12], "little")
    if info["bytes"] <= 0:
        return info, f"{rel(path)}: empty file"
    return info, None


def run_manifest(cfg, stages):
    tid = cfg["id"]
    out_dir = resolve_path(cfg["outDir"])
    dims = expected_dims(cfg)

    planned = []
    seen = set()
    for stage in stages:
        if not stage["runs"]:
            continue  # e.g. sea/polders on a landlocked theatre
        for path in stage["outputs"]:
            ap = os.path.abspath(path)
            if ap in seen:
                continue
            seen.add(ap)
            planned.append((stage["id"], ap))

    manifest_name = f"{tid}_manifest.json"
    assets = []
    errors = []
    for stage_id, path in planned:
        if os.path.basename(path) == manifest_name:
            continue
        if not os.path.isfile(path):
            errors.append(f"{rel(path)}: missing (stage {stage_id})")
            continue
        info, err = inspect_asset(path, dims)
        info["stage"] = stage_id
        assets.append(info)
        if err:
            errors.append(err)

    stage_states = []
    generated_at = datetime.datetime.now(datetime.timezone.utc).isoformat(
        timespec="seconds")
    for stage in stages:
        marker = read_marker(cfg, stage["id"])
        stage_states.append({
            "id": stage["id"],
            "outputs": len(stage["outputs"]),
            "finishedAt": (generated_at if stage["id"] == "manifest"
                           else (marker or {}).get("finishedAt")),
        })

    payload = {
        "version": 1,
        "id": tid,
        "name": cfg.get("name", tid),
        "generatedAt": generated_at,
        "config": rel(cfg["_path"]),
        "outDir": "./media",
        "ok": not errors,
        "assets": assets,
        "totals": {
            "files": len(assets),
            "bytes": sum(a["bytes"] for a in assets),
        },
        "stages": stage_states,
        "validation": {"errors": errors},
    }
    path = os.path.join(out_dir, manifest_name)
    with open(path, "w") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")
    print(f"[manifest] {len(assets)} assets, "
          f"{payload['totals']['bytes'] / 1e6:.2f} MB -> {rel(path)}")
    if errors:
        for err in errors:
            print(f"[manifest] ERROR {err}")
        return 1
    print("[manifest] all outputs present, dimensions and JSON valid")
    return 0


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def set_area(config_path, text):
    """Write "area" (and the covering regional sizeM) into the theatre config."""
    s, w, n, e = (float(v) for v in text.split(","))
    if not (s < n and w < e):
        raise SystemExit("[theater] --area must be south,west,north,east")
    path = resolve_path(config_path)
    with open(path) as fh:
        cfg = json.load(fh)
    size = theatre_cfg.size_for_area(float(cfg["lat0"]), float(cfg["lon0"]), (s, w, n, e))
    cfg["area"] = {"south": s, "west": w, "north": n, "east": e}
    cfg["sizeM"] = float(size)
    with open(path, "w") as fh:
        json.dump(cfg, fh, indent=2)
        fh.write("\n")
    print(f"[theater] area {s},{w} .. {n},{e} -> regional square {size / 1000:.0f} km "
          f"written to {rel(path)}")


def parse_stage_list(text):
    return [s.strip() for s in text.split(",") if s.strip()]


def main():
    parser = argparse.ArgumentParser(
        description="Run the parameterized landscape bake DAG for a theatre.")
    parser.add_argument("--config", default=DEFAULT_CONFIG,
                        help=f"theatre grid JSON (default {DEFAULT_CONFIG})")
    parser.add_argument("--only", default=None,
                        help="comma-separated stage ids to run exclusively")
    parser.add_argument("--skip", default=None,
                        help="comma-separated stage ids to skip")
    parser.add_argument("--dry-run", action="store_true",
                        help="print the ordered stage plan and exit")
    parser.add_argument("--force", action="store_true",
                        help="re-run stages even when their marker is current")
    parser.add_argument("--jobs", type=int, default=max(2, min(6, (os.cpu_count() or 4) // 4)),
                        help="stages run concurrently (default: cpu/4, 2..6)")
    parser.add_argument("--area", default=None,
                        help="south,west,north,east (WGS84): set the bake area in "
                             "the config (regional square sizeM follows) and bake it")
    args = parser.parse_args()

    t_start = time.time()
    if args.area:
        set_area(args.config, args.area)
    cfg = load_config(args.config)
    # Every baker reads the area / grids through scripts/theatre_cfg.py.
    os.environ["FALCON_THEATRE_CONFIG"] = cfg["_path"]
    stages = build_stages(cfg)
    sha = config_sha(cfg["_path"])
    ids = [s["id"] for s in stages]

    only = parse_stage_list(args.only) if args.only else None
    skip = set(parse_stage_list(args.skip)) if args.skip else set()
    unknown = [s for s in (only or []) + list(skip) if s not in ids]
    if unknown:
        raise SystemExit(f"[theater] unknown stage(s): {', '.join(unknown)}; "
                         f"known: {', '.join(ids)}")
    if only is not None:
        only = set(only)

    plan = []
    will_run = set()   # a stage whose input re-runs must re-run too (cascade)
    for stage in stages:
        cascade = any(d in will_run for d in stage["deps"])
        if only is not None and stage["id"] not in only:
            state, why = "skip", "--only"
        elif stage["id"] in skip:
            state, why = "skip", "--skip"
        elif not stage["runs"]:
            state, why = "skip", stage.get("reason", "not applicable")
        elif not args.force and not cascade and up_to_date(cfg, stage, sha):
            state, why = "up-to-date", "marker matches config"
        else:
            state, why = "run", ("forced" if args.force
                                 else "an input stage re-runs" if cascade
                                 else "no current marker")
        if state == "run":
            will_run.add(stage["id"])
        plan.append((stage, state, why))

    print(f"Bake plan: {cfg.get('name', cfg['id'])}  "
          f"({rel(cfg['_path'])}, config {sha})")
    print(f"  outDir {cfg['outDir']}   hasSea={bool(cfg.get('hasSea'))}   "
          f"sizeM={float(cfg['sizeM']):.0f}")
    for index, (stage, state, why) in enumerate(plan, start=1):
        print(f"  {index}. {stage['id']:<12} {state.upper():<10} "
              f"({why})")
        print(f"     {stage['title']}")
        for argv in stage["commands"]:
            print(f"     $ {rel_command(argv)}")
        if state == "run":
            print(f"     out: {', '.join(rel(p) for p in stage['outputs'])}")

    if args.dry_run:
        todo = [s["id"] for s, state, _ in plan if state == "run"]
        print(f"\nDry run: {len(todo)} stage(s) would run: "
              f"{', '.join(todo) if todo else 'none'}")
        return 0

    sys.stdout.flush()
    return execute(cfg, stages, plan, sha, args.jobs, t_start)


def _stage_log(cfg, stage_id):
    d = os.path.join(ROOT, ".temp", "bake_logs")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, f"{cfg['id']}_{stage_id}.log")


def run_stage(cfg, stage, stages):
    """Run one stage's commands (concurrently when independent); output goes
    to .temp/bake_logs/<id>_<stage>.log. Returns the exit code."""
    if stage.get("builtin") == "manifest":
        return run_manifest(cfg, stages)
    log_path = _stage_log(cfg, stage["id"])
    with open(log_path, "w") as log:
        if stage.get("parallel") and len(stage["commands"]) > 1:
            procs = []
            for argv in stage["commands"]:
                log.write(f"$ {rel_command(argv)}\n")
                log.flush()
                procs.append(subprocess.Popen(argv, cwd=ROOT, stdout=log,
                                              stderr=subprocess.STDOUT))
            codes = [p.wait() for p in procs]
            return next((c for c in codes if c != 0), 0)
        for argv in stage["commands"]:
            log.write(f"$ {rel_command(argv)}\n")
            log.flush()
            proc = subprocess.run(argv, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
            if proc.returncode != 0:
                return proc.returncode
    return 0


def execute(cfg, stages, plan, sha, jobs, t_start):
    """Dependency-driven parallel scheduler over the planned stages."""
    import threading
    from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

    todo = {st["id"]: st for st, state, _ in plan if state == "run"}
    for st, state, _ in plan:
        if state != "run":
            print(f"[{st['id']}] skipped ({state})")
    done = {st["id"] for st, state, _ in plan if state != "run"}
    lock = threading.Lock()
    ran = 0
    failed = None
    futures = {}

    def ready(st):
        return all(d in done for d in st["deps"])

    def launch(ex, st):
        with lock:
            print(f"=== [{st['id']}] start: {st['title']}  "
                  f"(log {rel(_stage_log(cfg, st['id']))})")
            sys.stdout.flush()
        t0 = time.time()
        fut = ex.submit(run_stage, cfg, st, stages)
        futures[fut] = (st, t0)

    with ThreadPoolExecutor(max_workers=max(1, jobs)) as ex:
        while (todo or futures) and failed is None:
            for sid in list(todo):
                if len(futures) >= jobs:
                    break
                if ready(todo[sid]):
                    launch(ex, todo.pop(sid))
            if not futures:
                failed = ("deadlock", "unsatisfiable stage dependencies: "
                          + ", ".join(todo))
                break
            finished, _ = wait(list(futures), return_when=FIRST_COMPLETED)
            for fut in finished:
                st, t0 = futures.pop(fut)
                code = fut.result()
                missing = missing_outputs(st) if code == 0 else []
                elapsed = time.time() - t0
                if code != 0 or missing:
                    why = (f"exit {code}" if code != 0
                           else "missing outputs: " + ", ".join(missing))
                    print(f"[{st['id']}] FAILED ({why}); marker not written; "
                          f"see {rel(_stage_log(cfg, st['id']))}")
                    try:
                        with open(_stage_log(cfg, st["id"])) as fh:
                            print("".join(fh.readlines()[-25:]))
                    except OSError:
                        pass
                    failed = (st["id"], why)
                    continue
                write_marker(cfg, st, sha, elapsed)
                done.add(st["id"])
                ran += 1
                print(f"[{st['id']}] ok in {elapsed:.1f}s")
                sys.stdout.flush()
        if failed:
            for fut in list(futures):   # let running stages finish cleanly
                fut.result()
            return 1
    print(f"\nBake complete: {ran} stage(s) executed in "
          f"{time.time() - t_start:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())