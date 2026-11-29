# Road-source fetchers (local .osm.pbf cache only) and tunnel/gravel marking.
# Split from scripts/bake_road_sdf.py (pure move).

import json
import os
import sys
import time

from .common import (
    GRAVEL_ACCESS_EXCLUDE,
    GRAVEL_ALL_WIDTHS,
    GRAVEL_CACHE_VERSION,
    GRAVEL_TRACK_EXCLUDE_TRACKTYPE,
    GRAVEL_TRACK_WIDTHS,
    GRAVEL_UNPAVED_WIDTHS,
    LINK_CACHE_VERSION,
    LINK_FETCH_TIMEOUT_S,
    LINK_ROAD_WIDTHS,
    LOCAL_CACHE_VERSION,
    LOCAL_ROAD_WIDTHS,
    REGIONAL_CACHE_VERSION,
    REGIONAL_FETCH_TIMEOUT_S,
    REGIONAL_ROAD_WIDTHS,
    REGIONAL_TILE_N,
    SERVICE_ROAD_WIDTHS,
    UNPAVED_SURFACES,
    hd_latlon_bbox,
    is_tunnel_way,
    road_class_of,
    theatre_latlon_bbox,
)


def _tile_boxes(bbox, nx=2, ny=2):
    """Split a WGS84 bbox into an nx x ny grid (cache-layout compatibility)."""
    s, w, n, e = bbox
    lats = [s + (n - s) * i / ny for i in range(ny + 1)]
    lons = [w + (e - w) * j / nx for j in range(nx + 1)]
    return [(lats[i], lons[j], lats[i + 1], lons[j + 1])
            for i in range(ny) for j in range(nx)]


# Road source: Geofabrik .osm.pbf extracts cached by scripts/osm_pbf.py under
# theaters/.bake_cache/osm/. There is no network fallback: without them the
# bake stops and says how to download them.
# scripts/ (the parent of this package), where osm_pbf.py lives.
_SCRIPT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)
try:
    import osm_pbf as _osm_pbf
except Exception:  # noqa: BLE001 - reported by _pbf_road_sets()
    _osm_pbf = None


def _cached_pbfs(tag):
    """Cached Geofabrik extracts, or [] when offline mode is not set up."""
    if _osm_pbf is None:
        return []
    try:
        return _osm_pbf.find_cached_pbfs()
    except Exception as exc:  # noqa: BLE001 - reported by _pbf_road_sets()
        print(f"[roads:{tag}] .osm.pbf cache scan failed: {exc}")
        return []


def _write_roads_cache(path, payload, tag):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as fh:
            json.dump(payload, fh)
        return True
    except OSError as exc:
        print(f"[roads:{tag}] could not write cache: {exc}")
        return False


_PBF_SETS_CACHE = None   # (key, {label: roads} | None) for one bake process


def _pbf_road_sets(cfg):
    """All PBF-sourced road sets for this bake, from ONE shared scan.

    ``fetch_local_roads``, ``fetch_link_roads`` and ``fetch_regional_roads``
    each need a different class set and box. Extracting them together lets the
    first call read the cached .osm.pbf files once and the other two reuse the
    result, instead of each paying a 900 MB scan. Returns None when no extract
    is cached or the scan fails, the bake stops: there is no Overpass fallback.
    """
    global _PBF_SETS_CACHE
    if _osm_pbf is None:
        raise SystemExit("[roads:pbf] pyosmium / scripts/osm_pbf.py unavailable; "
                         "bakes read OSM only from the local .osm.pbf cache")
    pbfs = _cached_pbfs("roads")
    if not pbfs:
        raise SystemExit("[roads:pbf] no cached .osm.pbf; run "
                         "`python3 scripts/osm_pbf.py --download` first")
    lat0 = float(cfg.get("lat0", 0.0))
    lon0 = float(cfg.get("lon0", 0.0))
    hd = hd_latlon_bbox(cfg)
    theatre = theatre_latlon_bbox(cfg)
    key = (tuple((p, os.path.getsize(p), os.path.getmtime(p)) for p in pbfs),
           lat0, lon0, hd, theatre)
    if _PBF_SETS_CACHE is not None and _PBF_SETS_CACHE[0] == key:
        return _PBF_SETS_CACHE[1]
    requests = [
        {"label": "local", "bbox": hd, "classes": LOCAL_ROAD_WIDTHS},
        {"label": "regional", "bbox": theatre, "classes": REGIONAL_ROAD_WIDTHS},
        {"label": "link", "bbox": theatre, "classes": LINK_ROAD_WIDTHS},
        {"label": "service", "bbox": hd, "classes": SERVICE_ROAD_WIDTHS,
         "require_no_service_tag": True},
        {"label": "tunnel", "bbox": hd, "classes": LOCAL_ROAD_WIDTHS,
         "tunnels_only": True},
        # Gravel / dirt: tracks (minus grade5 / private) plus any local class
        # explicitly tagged with an unpaved surface. Kept as two requests so
        # an untagged track is still accepted while a residential way only
        # becomes gravel when OSM says so.
        {"label": "gravelTrack", "bbox": hd, "classes": GRAVEL_TRACK_WIDTHS,
         "exclude_tracktype": GRAVEL_TRACK_EXCLUDE_TRACKTYPE,
         "exclude_access": GRAVEL_ACCESS_EXCLUDE},
        {"label": "gravelSurface", "bbox": hd, "classes": GRAVEL_UNPAVED_WIDTHS,
         "surfaces": UNPAVED_SURFACES},
    ]
    started = time.time()
    try:
        sets = _osm_pbf.extract_road_sets_from_pbf(pbfs, requests, lat0, lon0)
    except Exception as exc:  # noqa: BLE001 - no network fallback any more
        raise SystemExit(f"[roads:pbf] extraction failed ({type(exc).__name__}: {exc})")
    print(f"[roads:pbf] one pass over {len(pbfs)} cached .osm.pbf -> "
          f"local {len(sets.get('local') or [])}, "
          f"regional {len(sets.get('regional') or [])}, "
          f"link {len(sets.get('link') or [])}, "
          f"service {len(sets.get('service') or [])}, "
          f"tunnel {len(sets.get('tunnel') or [])}, "
          f"gravelTrack {len(sets.get('gravelTrack') or [])}, "
          f"gravelSurface {len(sets.get('gravelSurface') or [])} ways in "
          f"{time.time() - started:.1f}s (offline)")
    _PBF_SETS_CACHE = (key, sets)
    return sets


def fetch_local_roads(cfg, cache_path):
    """Fetch tertiary / unclassified / residential ways over the HD box.

    Cached at ``theaters/.bake_state/<id>_local_roads.json`` so a re-run is
    instant. Read from the local .osm.pbf cache (no network).
    """
    lat0 = float(cfg.get("lat0", 0.0))
    lon0 = float(cfg.get("lon0", 0.0))
    bbox = hd_latlon_bbox(cfg)
    bbox_key = [round(v, 5) for v in bbox]

    if os.path.isfile(cache_path):
        try:
            with open(cache_path) as fh:
                cached = json.load(fh)
            cached_classes = cached.get("widths")
            same_classes = (isinstance(cached_classes, dict)
                            and sorted(cached_classes) == sorted(
                                LOCAL_ROAD_WIDTHS))
            if (cached.get("version") == LOCAL_CACHE_VERSION
                    and cached.get("bbox") == bbox_key
                    and same_classes
                    and cached.get("roads")):
                roads = cached.get("roads") or []
                print(f"[roads:local] {len(roads)} cached local ways "
                      f"({os.path.basename(cache_path)})")
                return roads
            if cached.get("bbox") == bbox_key and not same_classes:
                # A cache baked from a different class set is missing whole
                # classes, so reusing it silently leaves those roads out.
                print(f"[roads:local] cached class set "
                      f"{sorted(cached_classes or {})} != requested "
                      f"{sorted(LOCAL_ROAD_WIDTHS)} -> refetching")
        except Exception:  # noqa: BLE001 - a corrupt cache just refetches
            pass

    sets = _pbf_road_sets(cfg)
    if sets is not None:   # _pbf_road_sets() exits if no extract is cached
        roads = sets.get("local") or []
        print(f"[roads:pbf] local: {len(roads)} ways over the HD box (offline)")
        _write_roads_cache(cache_path, {
            "version": LOCAL_CACHE_VERSION,
            "bbox": bbox_key,
            "widths": LOCAL_ROAD_WIDTHS,
            "roads": roads}, "local")
        return roads


def mark_gravel_roads(roads):
    """Keep only real gravel/dirt ways and flag them for the SDF packing.

    ``highway=track`` is gravel unless it is ``tracktype=grade5`` (a faint
    two-rut path) or ``access=private``; the other classes only become gravel
    when their OSM ``surface`` tag is explicitly unpaved.
    """
    out = []
    for road in roads:
        hw = road_class_of(road) or str(road.get("hw", "")).strip().lower()
        surface = {p.strip() for p in str(road.get("surface") or "").split(";")
                   if p.strip()}
        if hw == "track":
            if (road.get("tracktype") or "") in GRAVEL_TRACK_EXCLUDE_TRACKTYPE:
                continue
            if (road.get("access") or "") in GRAVEL_ACCESS_EXCLUDE:
                continue
        elif not surface & set(UNPAVED_SURFACES):
            continue
        item = dict(road)
        item["w"] = GRAVEL_ALL_WIDTHS.get(hw, GRAVEL_TRACK_WIDTHS["track"])
        item["gravel"] = 1
        out.append(item)
    return out


def fetch_gravel_roads(cfg, cache_path):
    """Gravel / dirt ways over the HD box, cached like the local-road set.

    Read from the local .osm.pbf cache (no network).
    """
    lat0 = float(cfg.get("lat0", 0.0))
    lon0 = float(cfg.get("lon0", 0.0))
    bbox = hd_latlon_bbox(cfg)
    bbox_key = [round(v, 5) for v in bbox]
    surfaces_key = sorted(UNPAVED_SURFACES)

    if os.path.isfile(cache_path):
        try:
            with open(cache_path) as fh:
                cached = json.load(fh)
            same_widths = (isinstance(cached.get("widths"), dict)
                           and sorted(cached["widths"]) == sorted(
                               GRAVEL_ALL_WIDTHS))
            same_surfaces = sorted(cached.get("surfaces") or []) == surfaces_key
            if (cached.get("version") == GRAVEL_CACHE_VERSION
                    and cached.get("bbox") == bbox_key
                    and same_widths and same_surfaces
                    and cached.get("roads")):
                roads = cached.get("roads") or []
                print(f"[roads:gravel] {len(roads)} cached gravel/dirt ways "
                      f"({os.path.basename(cache_path)})")
                return roads
            if cached.get("bbox") == bbox_key and not (same_widths
                                                       and same_surfaces):
                print("[roads:gravel] cached surface/class key differs from "
                      "the request -> refetching")
        except Exception:  # noqa: BLE001 - a corrupt cache just refetches
            pass

    sets = _pbf_road_sets(cfg)
    if sets is not None:   # _pbf_road_sets() exits if no extract is cached
        raw = (list(sets.get("gravelTrack") or [])
               + list(sets.get("gravelSurface") or []))
        roads = mark_gravel_roads(raw)
        print(f"[roads:pbf] gravel: {len(roads)} gravel/dirt ways over the "
              f"HD box ({len(sets.get('gravelTrack') or [])} tracks + "
              f"{len(sets.get('gravelSurface') or [])} unpaved-surface ways, "
              f"offline)")
        _write_roads_cache(cache_path, {
            "version": GRAVEL_CACHE_VERSION,
            "bbox": bbox_key,
            "widths": GRAVEL_ALL_WIDTHS,
            "surfaces": surfaces_key,
            "roads": roads}, "gravel")
        return roads


def mark_local_tunnels(local_roads, tunnel_roads):
    """Tag cached local ways whose geometry is a freshly-fetched tunnel way.

    ``vipava_local_roads.json`` v1 carries no ``tunnel`` tag, so a tertiary /
    unclassified / residential bore still painted asphalt on the hillside. The
    tunnel-tagged ways come from the same OSM nodes as the cached ways, so
    their rounded endpoints coincide; matching on those keys retags the cache
    entry without re-downloading the whole local network. Returns
    ``(roads, marked)``; ``roads`` is a new list (cached dicts are copied, so
    the cache file itself is untouched).
    """
    if not tunnel_roads:
        return local_roads, 0
    keys = set()
    for road in tunnel_roads:
        pts = road.get("pts") or []
        if len(pts) < 2:
            continue
        a, b = pts[0], pts[-1]
        ka = (round(a[0]), round(a[1]))
        kb = (round(b[0]), round(b[1]))
        keys.add((ka, kb))
        keys.add((kb, ka))

    marked = 0
    out = []
    for road in local_roads:
        pts = road.get("pts") or []
        if is_tunnel_way(road) or len(pts) < 2:
            out.append(road)
            continue
        a, b = pts[0], pts[-1]
        ka = (round(a[0]), round(a[1]))
        kb = (round(b[0]), round(b[1]))
        if (ka, kb) in keys or (kb, ka) in keys:
            item = dict(road)
            item["tunnel"] = "yes"
            out.append(item)
            marked += 1
        else:
            out.append(road)
    if marked:
        print(f"[roads:link] {marked} cached local ways retagged tunnel=yes "
              f"from the tunnel-only fetch")
    return out, marked


def fetch_link_roads(cfg, cache_path):
    """Fetch interchange slips, unnamed through service roads and tunnel tags.

    Ramps (motorway_link .. tertiary_link) are taken across the whole theatre;
    unnamed ``highway=service`` ways and the tunnel-tagged local classes only
    inside the HD box. Cached tile-by-tile at
    ``theaters/.bake_state/<id>_link_roads.json`` so neither the (large, slow)
    ``<id>_local_roads.json`` fetch nor a converged tile is ever repeated.
    Returns ``(roads, tunnel_roads)``; ``tunnel_roads`` exists only to retag
    the cached local network (see ``mark_local_tunnels``). Read from the
    local .osm.pbf cache (no network).
    """
    lat0 = float(cfg.get("lat0", 0.0))
    lon0 = float(cfg.get("lon0", 0.0))
    theatre_bbox = theatre_latlon_bbox(cfg)
    hd_bbox = hd_latlon_bbox(cfg)
    bbox_key = {"theatre": [round(v, 5) for v in theatre_bbox],
                "hd": [round(v, 5) for v in hd_bbox]}

    tiles_cache = {}
    if os.path.isfile(cache_path):
        try:
            with open(cache_path) as fh:
                cached = json.load(fh)
            # The class set is part of the key: a cache baked for a different
            # request (or one written by an older class list) must not be
            # reused, or the missing classes stay missing forever.
            cached_widths = cached.get("widths") or {}
            same_classes = (isinstance(cached_widths, dict)
                            and sorted(cached_widths.get("links") or {})
                            == sorted(LINK_ROAD_WIDTHS)
                            and sorted(cached_widths.get("service") or {})
                            == sorted(SERVICE_ROAD_WIDTHS)
                            and sorted(cached_widths.get("tunnel") or {})
                            == sorted(LOCAL_ROAD_WIDTHS))
            if (cached.get("version") == LINK_CACHE_VERSION
                    and cached.get("bbox") == bbox_key
                    and same_classes):
                tiles_cache = dict(cached.get("tiles") or {})
            elif cached.get("bbox") == bbox_key:
                print("[roads:link] cached class set differs from the "
                      "request -> refetching")
        except Exception:  # noqa: BLE001 - a corrupt cache just refetches
            tiles_cache = {}

    labels = ("link", "service", "tunnel")
    planned = 4 * len(labels)
    have = sum(1 for k in tiles_cache if k.split(":")[0] in labels)
    if have >= planned:
        roads, tunnels = [], []
        for label in labels:
            bucket = tunnels if label == "tunnel" else roads
            for ti in range(4):
                bucket.extend(tiles_cache.get(f"{label}:{ti}") or [])
        if roads or tunnels:
            print(f"[roads:link] {len(roads)} cached ramp/service ways + "
                  f"{len(tunnels)} tunnel-tagged local ways "
                  f"({os.path.basename(cache_path)})")
            return roads, tunnels
        # Every tile answered with zero ways: that is a mirror returning an
        # empty element list, not a theatre without ramps. Freezing such a
        # cache is exactly what leaves junctions and ramps interrupted, so
        # drop it and refetch.
        print("[roads:link] cached tiles hold 0 ways -> refetching")
        tiles_cache = {}
        have = 0
    if have:
        print(f"[roads:link] {have}/{planned} tiles cached, fetching the rest")

    sets = _pbf_road_sets(cfg)
    if sets is not None:   # _pbf_road_sets() exits if no extract is cached
        tiles_cache = {}
        for label in labels:
            bucket = sets.get(label) or []
            tiles_cache[f"{label}:0"] = bucket
            for ti in range(1, 4):
                tiles_cache[f"{label}:{ti}"] = []
        ramps = sets.get("link") or []
        service = sets.get("service") or []
        tunnels = sets.get("tunnel") or []
        print(f"[roads:pbf] link: {len(ramps)} ramps, {len(service)} through "
              f"service, {len(tunnels)} tunnel-tagged local ways (offline)")
        _write_roads_cache(cache_path, {
            "version": LINK_CACHE_VERSION,
            "bbox": bbox_key,
            "widths": {"links": LINK_ROAD_WIDTHS,
                       "service": SERVICE_ROAD_WIDTHS,
                       "tunnel": LOCAL_ROAD_WIDTHS},
            "tiles": tiles_cache}, "link")
        return ramps + service, tunnels


def fetch_regional_roads(cfg, cache_path):
    """Fetch `primary` / `secondary` through roads over the whole theatre.

    The imported ``<id>_osm.json`` has gaps in the regional network (R2-444
    Ajdovscina-Vipava-Nova Gorica, Podnanos-Nanos, ...) and no class tag to
    spot them from, so the missing carriageways were never in either road SDF
    and every junction on them stayed interrupted. The local .osm.pbf cache
    has them; the fetch covers the full theatre square so the 100 km
    regional SDF is complete, not just the HD inset.

    Tile-by-tile cached at ``theaters/.bake_state/<id>_regional_roads.json``
    (class set + bbox + version keyed, so a changed request refetches) and
    read from the local .osm.pbf cache (no network).
    """
    lat0 = float(cfg.get("lat0", 0.0))
    lon0 = float(cfg.get("lon0", 0.0))
    bbox = theatre_latlon_bbox(cfg)
    bbox_key = [round(v, 5) for v in bbox]
    classes_key = sorted(REGIONAL_ROAD_WIDTHS)

    tiles = _tile_boxes(bbox, REGIONAL_TILE_N, REGIONAL_TILE_N)
    tiles_cache = {}
    if os.path.isfile(cache_path):
        try:
            with open(cache_path) as fh:
                cached = json.load(fh)
            if (cached.get("version") == REGIONAL_CACHE_VERSION
                    and cached.get("bbox") == bbox_key
                    and sorted(cached.get("classes") or []) == classes_key):
                tiles_cache = dict(cached.get("tiles") or {})
            elif cached.get("bbox") == bbox_key:
                print(f"[roads:regional] cached key "
                      f"(v{cached.get('version')}, "
                      f"{sorted(cached.get('classes') or [])}) differs from "
                      f"the request -> refetching")
        except Exception:  # noqa: BLE001 - a corrupt cache just refetches
            tiles_cache = {}

    planned = len(tiles)
    have = sum(1 for k in tiles_cache if k.split(":")[0] == "regional")
    if have >= planned:
        roads = []
        for ti in range(planned):
            roads.extend(tiles_cache.get(f"regional:{ti}") or [])
        if roads:
            print(f"[roads:regional] {len(roads)} cached primary/secondary "
                  f"ways ({os.path.basename(cache_path)})")
            return roads
        # An all-empty cache means a mirror answered with no elements; refetch
        # rather than freeze the missing regional roads in place.
        print("[roads:regional] cached tiles hold 0 ways -> refetching")
        tiles_cache = {}
        have = 0
    if have:
        print(f"[roads:regional] {have}/{planned} tiles cached, "
              f"fetching the rest")

    sets = _pbf_road_sets(cfg)
    if sets is not None:   # _pbf_road_sets() exits if no extract is cached
        roads = sets.get("regional") or []
        # One PBF pass covers the whole theatre, so the 4x4 tile cache is
        # filled from a single extract; later bakes hit it as usual.
        tiles_cache = {"regional:0": roads}
        for ti in range(1, len(tiles)):
            tiles_cache[f"regional:{ti}"] = []
        print(f"[roads:pbf] regional: {len(roads)} primary/secondary ways "
              f"over the 100 km theatre (offline)")
        _write_roads_cache(cache_path, {
            "version": REGIONAL_CACHE_VERSION,
            "bbox": bbox_key,
            "classes": classes_key,
            "widths": REGIONAL_ROAD_WIDTHS,
            "tiles": tiles_cache}, "regional")
        return roads


