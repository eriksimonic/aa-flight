#!/usr/bin/env python3
"""Parameterized, resumable landscape bake orchestrator.

    python3 scripts/bake_theater.py --config theaters/vipava.json
    python3 scripts/bake_theater.py --config theaters/vipava.json --dry-run
    python3 scripts/bake_theater.py --config theaters/vipava.json \
        --only roads_sdf,manifest
    python3 scripts/bake_theater.py --config theaters/vipava.json \
        --skip ortho --force

The ordered landscape DAG is identical for every theatre:

    1 dem          bake_vipava.py + bake_vipava_macro.py
    2 polders      fix_grado_polders.py            (skipped when !hasSea)
    3 rivers_carve carve_vipava_rivers.py
    4 ortho        bake_vipava_ortho.py + harmonize_vipava_ortho.py
    5 osm          bake_vipava_osm.py + bake_vipava_water.py
    6 sea          bake_adriatic_sea.py            (skipped when !hasSea)
    7 water_sdf    bake_river_sdf.py
    8 roads_sdf    bake_road_sdf.py --config <config>
    9 manifest     validate every output, write <outDir>/<id>_manifest.json

Resumability: a stage that finished cleanly leaves a marker in
``theaters/.bake_state/<id>_<stage>.json`` recording the config hash and its
outputs. A stage is "up to date" when the marker matches the current config
file byte-for-byte and every output still exists -- ``--force`` ignores that.

Note: stages 1-7 wrap the existing Vipava-specific bakers (their source bboxes
are baked into those scripts). Everything the orchestrator owns -- output
names, ``outDir``, the ``hasSea`` skip rules, stage ordering and the manifest --
is driven by the config, and ``roads_sdf`` accepts ``--config`` directly.

Pure Python + Pillow only -- numpy is deliberately not used.
"""

import argparse
import datetime
import hashlib
import json
import os
import subprocess
import sys
import time

from PIL import Image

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
    ortho_files = [out(f"{tid}_ortho_hd.jpg"), out(f"{tid}_ortho.jpg"),
                   out(f"{tid}_ortho_macro.jpg"), out(f"{tid}_ortho_meta.json")]
    osm_files = [out(f"{tid}_osm.json"), out(f"{tid}_buildings.bin"),
                 out(f"{tid}_water.json")]
    water_files = [out(f"{tid}_rivers_sdf_hd.png"),
                   out(f"{tid}_rivers_sdf.png"), out(f"{tid}_water_meta.json")]
    road_files = [out(f"{tid}_roads_sdf_hd.png"), out(f"{tid}_roads_sdf.png"),
                  out(f"{tid}_city_night.png"),
                  out(f"{tid}_landscape_meta.json")]

    return [
        {
            "id": "dem",
            "title": "DEM: regional 2048^2 + HD inset + 500 km macro",
            "commands": [py("bake_vipava.py"), py("bake_vipava_macro.py")],
            "outputs": dem_files,
            "runs": True,
        },
        {
            "id": "polders",
            "title": "Grado lagoon polders (sea theatres only)",
            "commands": [py("fix_grado_polders.py")],
            "outputs": [out(f"{tid}_dem.png")],
            "runs": has_sea,
            "reason": "hasSea=false",
        },
        {
            "id": "rivers_carve",
            "title": "Carve river troughs into both DEM tiers",
            "commands": [py("carve_vipava_rivers.py")],
            "outputs": [out(f"{tid}_dem.png"), out(f"{tid}_dem_hd.png")],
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
            "id": "osm",
            "title": "OSM: roads / buildings / urban zones / water ways",
            "commands": [py("bake_vipava_osm.py"), py("bake_vipava_water.py")],
            "outputs": osm_files,
            "runs": True,
        },
        {
            "id": "sea",
            "title": "Adriatic sea SDF / bathymetry",
            "commands": [py("bake_adriatic_sea.py")],
            "outputs": [out(f"{tid}_sea.png")],
            "runs": has_sea,
            "reason": "hasSea=false",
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
            "title": "Road SDFs + city bump / night-light map",
            "commands": [py("bake_road_sdf.py", "--config", cfg_arg)],
            "outputs": road_files,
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
    grid = {
        f"{tid}_dem.png": (2048, 2048),
        f"{tid}_dem_hd.png": (2048, 2048),
        f"{tid}_dem_macro.png": (1024, 1024),
        f"{tid}_sea.png": (1024, 1024),
        f"{tid}_rivers_sdf_hd.png": (4096, 4096),
        f"{tid}_rivers_sdf.png": (1024, 1024),
        f"{tid}_roads_sdf_hd.png": (4096, 4096),
        f"{tid}_roads_sdf.png": (4096, 4096),
        f"{tid}_city_night.png": (2048, 2048),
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
        if len(head) < 16 or head[:4] != b"FBLD":
            return info, f"{rel(path)}: missing FBLD v1 header"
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
    args = parser.parse_args()

    t_start = time.time()
    cfg = load_config(args.config)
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
    for stage in stages:
        if only is not None and stage["id"] not in only:
            state, why = "skip", "--only"
        elif stage["id"] in skip:
            state, why = "skip", "--skip"
        elif not stage["runs"]:
            state, why = "skip", stage.get("reason", "not applicable")
        elif not args.force and up_to_date(cfg, stage, sha):
            state, why = "up-to-date", "marker matches config"
        else:
            state, why = "run", ("forced" if args.force
                                 else "no current marker")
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
    ran = 0
    for stage, state, _why in plan:
        if state != "run":
            print(f"[{stage['id']}] skipped")
            continue

        print(f"\n=== [{stage['id']}] {stage['title']}")
        sys.stdout.flush()
        t0 = time.time()
        if stage.get("builtin") == "manifest":
            code = run_manifest(cfg, stages)
        else:
            code = 0
            for argv in stage["commands"]:
                print(f"[{stage['id']}] $ {rel_command(argv)}")
                sys.stdout.flush()
                proc = subprocess.run(argv, cwd=ROOT)
                if proc.returncode != 0:
                    code = proc.returncode
                    break
        if code != 0:
            print(f"[{stage['id']}] FAILED (exit {code}); marker not written")
            return code

        missing = missing_outputs(stage)
        if missing:
            print(f"[{stage['id']}] FAILED: expected outputs missing: "
                  f"{', '.join(missing)}")
            return 1
        elapsed = time.time() - t0
        write_marker(cfg, stage, sha, elapsed)
        ran += 1
        print(f"[{stage['id']}] ok in {elapsed:.1f}s")

    print(f"\nBake complete: {ran} stage(s) executed in "
          f"{time.time() - t_start:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())