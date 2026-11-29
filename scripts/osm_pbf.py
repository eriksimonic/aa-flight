#!/usr/bin/env python3
"""Offline Geofabrik .osm.pbf cache + road extractor for the bakers.

Geofabrik publishes one clipped OSM extract per country/region; downloading
them once makes every later road bake a local file scan instead of a dozen
Overpass round trips that may time out, rate-limit or return half a theatre.

Cache lives in ``theaters/.bake_cache/osm/`` (git-ignored, the files run to
hundreds of MB). Presets list the extracts one bake size needs:

    vipava     Slovenia + Italian Nord-Est       (the 100 x 100 km theatre)
    grid500km  vipava + Croatia + Austria        (the 500 km macro grid)

CLI:

    python3 scripts/osm_pbf.py --download [--preset vipava|grid500km] [--force]
    python3 scripts/osm_pbf.py --status

Python API:

    find_cached_pbfs(cache_dir="theaters/.bake_cache/osm") -> [paths]
    extract_roads_from_pbf(pbf_paths, bbox_latlon, highway_classes,
                           lat0, lon0, *, require_no_service_tag=False,
                           tunnels_only=False) -> [road dicts]
    extract_road_sets_from_pbf(pbf_paths, requests, lat0, lon0)
        -> {label: [road dicts]}      (one pass over each PBF for every set)

Road dicts are exactly the shape ``scripts/bake_road_sdf.py`` consumes:
``{"w", "hw", "pts": [[x, z], ...]}`` plus ``b: 1`` on bridge ways,
``t: 1`` / ``"tunnel": "yes"`` on tunnel ways (so the bake's remap drops
them), and ``surface`` / ``tracktype`` / ``access`` when the OSM way carries
them (gravel tracks and unpaved-surface filtering).

Projection is deliberately identical to ``bake_road_sdf.py``: x grows east,
z grows south, both in metres from (lat0, lon0), rounded to 0.1 m.
"""

import argparse
import math
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from collections.abc import Mapping

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CACHE_DIR = os.path.join("theaters", ".bake_cache", "osm")

# Same constants as scripts/bake_road_sdf.py -- keep in sync so an extract
# lands in exactly the same bake plane as the Overpass fetches it replaces.
M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON_SCALE = 111412.84

GEOFABRIK = "https://download.geofabrik.de/europe/"
PRESETS = {
    "vipava": {
        "slovenia-latest.osm.pbf": GEOFABRIK + "slovenia-latest.osm.pbf",
        "nord-est-latest.osm.pbf": GEOFABRIK + "italy/nord-est-latest.osm.pbf",
    },
    "grid500km": {
        "slovenia-latest.osm.pbf": GEOFABRIK + "slovenia-latest.osm.pbf",
        "nord-est-latest.osm.pbf": GEOFABRIK + "italy/nord-est-latest.osm.pbf",
        "croatia-latest.osm.pbf": GEOFABRIK + "croatia-latest.osm.pbf",
        "austria-latest.osm.pbf": GEOFABRIK + "austria-latest.osm.pbf",
    },
}
DEFAULT_PRESET = "vipava"

# Fallback widths used when the caller passes an iterable of class names
# instead of a {class: width_m} mapping. Mirrors bake_road_sdf.ROAD_CLASS_WIDTH_M
# and adds `track` (the gravel class the surface tag is being prepared for).
DEFAULT_CLASS_WIDTH_M = {
    "motorway": 8.5,
    "motorway_link": 6.5,
    "trunk": 10.0,
    "trunk_link": 7.0,
    "primary": 8.5,
    "primary_link": 6.0,
    "secondary": 7.5,
    "secondary_link": 5.5,
    "tertiary": 6.0,
    "tertiary_link": 4.5,
    "unclassified": 5.0,
    "residential": 4.5,
    "living_street": 4.0,
    "service": 4.0,
    "track": 3.5,
    "other": 4.0,
}
TUNNEL_YES = ("yes", "true", "1")
BRIDGE_YES = ("yes", "viaduct")


# ---------------------------------------------------------------------------
# Cache discovery
# ---------------------------------------------------------------------------

def _resolve_dir(cache_dir):
    if os.path.isabs(cache_dir):
        return cache_dir
    return os.path.join(ROOT, cache_dir)


def find_cached_pbfs(cache_dir=DEFAULT_CACHE_DIR):
    """Sorted paths of every ``*.osm.pbf`` in the cache directory."""
    directory = _resolve_dir(cache_dir)
    try:
        names = sorted(os.listdir(directory))
    except OSError:
        return []
    return [os.path.join(directory, name) for name in names
            if name.endswith(".osm.pbf")
            and os.path.isfile(os.path.join(directory, name))]


def missing_preset_files(preset=DEFAULT_PRESET, cache_dir=DEFAULT_CACHE_DIR):
    """Preset entries not yet present in the cache (empty list = complete)."""
    directory = _resolve_dir(cache_dir)
    return [name for name in PRESETS[preset]
            if not os.path.isfile(os.path.join(directory, name))]


# ---------------------------------------------------------------------------
# Projection (identical to bake_road_sdf)
# ---------------------------------------------------------------------------

def m_per_deg_lon(lat0):
    return M_PER_DEG_LON_SCALE * math.cos(math.radians(lat0))


def project(lat, lon, lat0, lon0, scale=None):
    """WGS84 -> bake-plane (x east, z south) in metres, rounded to 0.1 m."""
    scale = m_per_deg_lon(lat0) if scale is None else scale
    return [round((lon - lon0) * scale, 1),
            round(-(lat - lat0) * M_PER_DEG_LAT, 1)]


# ---------------------------------------------------------------------------
# Extraction
# ---------------------------------------------------------------------------

def _normalise_widths(highway_classes):
    if isinstance(highway_classes, Mapping):
        return {str(k): float(v) for k, v in highway_classes.items()}
    if isinstance(highway_classes, str):
        highway_classes = [highway_classes]
    return {str(k): DEFAULT_CLASS_WIDTH_M.get(str(k), DEFAULT_CLASS_WIDTH_M[
        "other"]) for k in (highway_classes or ())}


def _flag_yes(value):
    if value is True:
        return True
    if isinstance(value, str):
        return value.strip().lower() in TUNNEL_YES
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(value) == 1
    return False


def _tag(tags, key):
    value = tags.get(key)
    return value.strip().lower() if isinstance(value, str) else ""


def _matches(request, hw, tags):
    if request["tunnels_only"] and not _flag_yes(tags.get("tunnel")):
        return False
    if request["require_no_service_tag"]:
        if hw != "service" or "service" in tags:
            return False
    # Gravel/unpaved requests: a surface allow-list (the class carries no
    # reliable surface of its own) plus optional tracktype / access skips.
    if request.get("surfaces"):
        surfaces = {p.strip() for p in _tag(tags, "surface").split(";")
                    if p.strip()}
        if not surfaces & request["surfaces"]:
            return False
    if request.get("exclude_tracktype") and \
            _tag(tags, "tracktype") in request["exclude_tracktype"]:
        return False
    if request.get("exclude_access") and \
            _tag(tags, "access") in request["exclude_access"]:
        return False
    # Same guard as bake_road_sdf._ways_to_roads: parking furniture is not a
    # through road, whatever class a caller asked for.
    if hw == "service":
        service_kind = str(tags.get("service", "")).strip().lower()
        if service_kind in ("parking_aisle", "driveway"):
            return False
    return True


def _make_handler(requests, lat0, lon0):
    """Build a pyosmium handler that fills every request's bucket in one pass."""
    import osmium

    scale = m_per_deg_lon(lat0)
    results = {req["label"]: [] for req in requests}
    seen = {req["label"]: set() for req in requests}

    class _RoadHandler(osmium.SimpleHandler):
        def way(self, w):
            tags = w.tags
            hw = tags.get("highway")
            if not isinstance(hw, str):
                return
            hits = [req for req in requests
                    if hw in req["widths"] and _matches(req, hw, tags)]
            if not hits:
                return

            # One pass over the node list projects every point and records the
            # way's lat/lon extent. A way is kept when its extent overlaps a
            # request box: a superset of Overpass's "has a node inside", and
            # one that also keeps a road clipping the box corner -- exactly the
            # corridor the bake needs. Testing every box at every node was the
            # bulk of the extraction time on a 900 MB cache.
            pts = []
            lat_min = lon_min = float("inf")
            lat_max = lon_max = -float("inf")
            for node in w.nodes:
                loc = node.location
                if not loc.valid():
                    continue
                lat = loc.lat
                lon = loc.lon
                if lat < lat_min:
                    lat_min = lat
                if lat > lat_max:
                    lat_max = lat
                if lon < lon_min:
                    lon_min = lon
                if lon > lon_max:
                    lon_max = lon
                # Same projection as bake_road_sdf._ways_to_roads, but kept at
                # full precision here: rounding 25M nodes costs far more than
                # the few hundred thousand points that survive the box filter
                # and get rounded below.
                pts.append(((lon - lon0) * scale, -(lat - lat0) * M_PER_DEG_LAT))
            if len(pts) < 2:
                return

            inside = []
            for req in hits:
                box = req["bbox"]
                if (box[0] <= lat_max and box[2] >= lat_min
                        and box[1] <= lon_max and box[3] >= lon_min):
                    inside.append(req)
            if not inside:
                return

            bridge = str(tags.get("bridge", "")).strip().lower() in BRIDGE_YES
            tunnel = _flag_yes(tags.get("tunnel"))
            surface = tags.get("surface")
            if isinstance(surface, str):
                surface = surface.strip().lower() or None
            else:
                surface = None
            tracktype = _tag(tags, "tracktype") or None
            access = _tag(tags, "access") or None

            for req in inside:
                label = req["label"]
                if w.id in seen[label]:
                    continue   # the same way in an overlapping country extract
                seen[label].add(w.id)
                road = {"w": req["widths"][hw], "hw": hw,
                        "pts": [[round(x, 1), round(z, 1)] for x, z in pts]}
                if bridge:
                    road["b"] = 1
                if tunnel:
                    road["t"] = 1
                    road["tunnel"] = "yes"
                if surface:
                    road["surface"] = surface
                if tracktype:
                    road["tracktype"] = tracktype
                if access:
                    road["access"] = access
                results[label].append((w.id, road))

    # Raw (way id, road) buckets: ids are needed to deduplicate ways that
    # appear in two overlapping country extracts, and to merge parallel scans.
    return _RoadHandler(), results


def _extract_one_pbf(path, requests, lat0, lon0):
    """Scan one extract; top-level so a worker process can run it."""
    if not os.path.isfile(path):
        print(f"[pbf] missing extract, skipped: {path}")
        return {req["label"]: [] for req in requests}
    handler, results = _make_handler(requests, lat0, lon0)
    handler.apply_file(path, locations=True, idx="flex_mem")
    return results


def _merge_buckets(parts):
    """Union the per-file buckets, first way id wins, output sorted by id."""
    merged = {}
    for part in parts:
        for label, bucket in part.items():
            dst = merged.setdefault(label, {})
            for wid, road in bucket:
                dst.setdefault(wid, road)
    return {label: [roads[wid] for wid in sorted(roads)]
            for label, roads in merged.items()}


def _scan_pbfs(pbf_paths, prepared, lat0, lon0):
    """Scan every extract, in parallel worker processes when there are several.

    Each scan builds its own node location index (the expensive part), so two
    country extracts on two cores is close to half the wall time. Falls back to
    a serial scan if the process pool cannot be used.
    """
    paths = [p for p in pbf_paths if os.path.isfile(p)]
    missing = [p for p in pbf_paths if not os.path.isfile(p)]
    for path in missing:
        print(f"[pbf] missing extract, skipped: {path}")
    if not paths:
        return []
    if len(paths) > 1:
        try:
            import multiprocessing
            from concurrent.futures import ProcessPoolExecutor
            # Fork, not the 3.14 forkserver default: a library call must not
            # re-import the caller's __main__ in the worker.
            context = multiprocessing.get_context("fork")
            workers = min(4, len(paths))
            with ProcessPoolExecutor(max_workers=workers,
                                     mp_context=context) as pool:
                return list(pool.map(_extract_one_pbf, paths,
                                     [prepared] * len(paths),
                                     [lat0] * len(paths),
                                     [lon0] * len(paths)))
        except Exception as exc:  # noqa: BLE001 - serial scan always works
            print(f"[pbf] parallel scan unavailable "
                  f"({type(exc).__name__}: {exc}) -> serial")
    return [_extract_one_pbf(path, prepared, lat0, lon0) for path in paths]


def extract_road_sets_from_pbf(pbf_paths, requests, lat0, lon0):
    """Extract several road sets in ONE pass over each PBF.

    ``requests`` is a list of dicts with ``label``, ``bbox`` (south, west,
    north, east), ``classes`` ({class: width_m} or iterable of classes) and
    optional ``require_no_service_tag`` / ``tunnels_only`` flags. Gravel
    requests add ``surfaces`` (accepted OSM surface values, split on ``;``),
    ``exclude_tracktype`` and ``exclude_access``. Returns ``{label: roads}``.
    Using one pass matters: a full-country scan with a location index costs
    seconds, so a bake that needs local, regional, ramp, service, tunnel and
    gravel sets must not scan the file six times.
    """
    pbf_paths = [p for p in (pbf_paths or []) if p]
    if not pbf_paths or not requests:
        return {req["label"]: [] for req in requests}
    prepared = []
    for req in requests:
        prepared.append({
            "label": req["label"],
            "bbox": tuple(float(v) for v in req["bbox"]),
            "widths": _normalise_widths(req.get("classes")),
            "require_no_service_tag": bool(req.get("require_no_service_tag")),
            "tunnels_only": bool(req.get("tunnels_only")),
            "surfaces": frozenset(
                str(s).strip().lower() for s in (req.get("surfaces") or ())),
            "exclude_tracktype": frozenset(
                str(s).strip().lower()
                for s in (req.get("exclude_tracktype") or ())),
            "exclude_access": frozenset(
                str(s).strip().lower()
                for s in (req.get("exclude_access") or ())),
        })
    merged = _merge_buckets(_scan_pbfs(pbf_paths, prepared, lat0, lon0))
    for req in prepared:
        merged.setdefault(req["label"], [])
    return merged


def extract_roads_from_pbf(pbf_paths, bbox_latlon, highway_classes, lat0, lon0,
                           *, require_no_service_tag=False, tunnels_only=False):
    """Road dicts of ``highway_classes`` inside ``bbox_latlon`` from local PBFs.

    ``bbox_latlon`` is ``(lat_min, lon_min, lat_max, lon_max)``. A way is kept
    when its extent overlaps the box; its full geometry is returned so ribbons
    continue across the box edge exactly like Overpass ``out geom``. Ways are
    deduplicated by OSM id across overlapping country extracts.
    """
    sets = extract_road_sets_from_pbf(pbf_paths, [{
        "label": "roads",
        "bbox": bbox_latlon,
        "classes": highway_classes,
        "require_no_service_tag": require_no_service_tag,
        "tunnels_only": tunnels_only,
    }], lat0, lon0)
    return sets.get("roads", [])


# ---------------------------------------------------------------------------
# Download
# ---------------------------------------------------------------------------

def _human_size(nbytes):
    for unit in ("B", "KiB", "MiB", "GiB"):
        if nbytes < 1024.0 or unit == "GiB":
            return f"{nbytes:.1f} {unit}" if unit != "B" else f"{int(nbytes)} B"
        nbytes /= 1024.0
    return f"{nbytes:.1f} GiB"


def _download_urllib(url, part_path):
    """Resume-friendly urllib fallback when curl is not installed."""
    have = os.path.getsize(part_path) if os.path.isfile(part_path) else 0
    request = urllib.request.Request(url)
    if have:
        request.add_header("Range", f"bytes={have}-")
    with urllib.request.urlopen(request, timeout=60) as response:
        mode = "ab" if have and response.status == 206 else "wb"
        with open(part_path, mode) as fh:
            while True:
                chunk = response.read(1 << 20)
                if not chunk:
                    break
                fh.write(chunk)


def _download_one(url, dest):
    """Download ``url`` to ``dest`` atomically, resuming a partial ``.part``."""
    part = dest + ".part"
    if os.path.isfile(part) and os.path.getsize(part) == 0:
        os.remove(part)
    curl = shutil.which("curl")
    if curl:
        base = [curl, "-fSL", "--retry", "5", "--retry-delay", "3",
                "--retry-all-errors"]
        result = subprocess.run(base + ["-C", "-", "-o", part, url],
                                check=False)
        if result.returncode == 33 and os.path.isfile(part):
            # "Range not satisfiable": the .part is already complete (or the
            # server dropped range support) -- restart it cleanly once.
            os.remove(part)
            result = subprocess.run(base + ["-o", part, url], check=False)
        if result.returncode != 0:
            raise RuntimeError(f"curl exited {result.returncode}")
    else:
        _download_urllib(url, part)
    size = os.path.getsize(part)
    if size == 0:
        raise RuntimeError("downloaded file is empty")
    os.replace(part, dest)
    return size


def download_preset(preset=DEFAULT_PRESET, cache_dir=DEFAULT_CACHE_DIR,
                    force=False):
    """Fetch every extract of ``preset`` that is missing (or all with force)."""
    if preset not in PRESETS:
        raise SystemExit(f"[pbf] unknown preset '{preset}' "
                         f"(choose from: {', '.join(PRESETS)})")
    directory = _resolve_dir(cache_dir)
    os.makedirs(directory, exist_ok=True)
    downloaded = []
    for name, url in PRESETS[preset].items():
        dest = os.path.join(directory, name)
        if os.path.isfile(dest) and not force:
            print(f"[pbf] cached  {name} ({_human_size(os.path.getsize(dest))})")
            continue
        print(f"[pbf] fetching {name} <- {url}")
        started = time.time()
        try:
            size = _download_one(url, dest)
        except Exception as exc:  # noqa: BLE001 - report and keep other files
            print(f"[pbf] FAILED  {name}: {type(exc).__name__}: {exc}")
            continue
        print(f"[pbf] saved   {dest} ({_human_size(size)} in "
              f"{time.time() - started:.0f}s)")
        downloaded.append(dest)
    return downloaded


def print_status(cache_dir=DEFAULT_CACHE_DIR):
    directory = _resolve_dir(cache_dir)
    files = find_cached_pbfs(directory)
    print(f"[pbf] cache: {directory}")
    if not files:
        print("[pbf] no .osm.pbf cached -- run --download")
    else:
        total = 0
        for path in files:
            size = os.path.getsize(path)
            total += size
            print(f"[pbf]   {_human_size(size):>10}  {os.path.basename(path)}")
        print(f"[pbf]   {_human_size(total):>10}  ({len(files)} file"
              f"{'s' if len(files) != 1 else ''})")
    for preset in PRESETS:
        missing = missing_preset_files(preset, directory)
        state = "complete" if not missing else "missing " + ", ".join(missing)
        print(f"[pbf] preset {preset}: {state}")
    return files


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Offline Geofabrik .osm.pbf cache + road extractor")
    parser.add_argument("--download", action="store_true",
                        help="download missing .osm.pbf files for a preset")
    parser.add_argument("--status", action="store_true",
                        help="list cached .osm.pbf files and their sizes")
    parser.add_argument("--preset", default=DEFAULT_PRESET, choices=sorted(PRESETS),
                        help=f"region preset (default: {DEFAULT_PRESET})")
    parser.add_argument("--force", action="store_true",
                        help="re-download even when the file is already cached")
    parser.add_argument("--cache-dir", default=DEFAULT_CACHE_DIR,
                        help=f"cache directory (default: {DEFAULT_CACHE_DIR})")
    args = parser.parse_args(argv)

    if args.status:
        print_status(args.cache_dir)
    if args.download:
        download_preset(args.preset, args.cache_dir, args.force)
        missing = missing_preset_files(args.preset, args.cache_dir)
        if missing:
            print(f"[pbf] preset {args.preset} still incomplete: "
                  f"{', '.join(missing)}")
            return 1
    if not args.status and not args.download:
        parser.print_help()
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())