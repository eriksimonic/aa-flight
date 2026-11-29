# Overpass query builders, mirror fallback and tiled fetch for the road bake.
# Split from scripts/bake_road_sdf.py (pure move).

import json
import urllib.parse
import urllib.request

from .common import (
    LINK_FETCH_TIMEOUT_S,
    LINK_QUERY_TIMEOUT_S,
    LINK_ROAD_WIDTHS,
    LOCAL_ROAD_WIDTHS,
    M_PER_DEG_LAT,
    OSM_USER_AGENT,
    OVERPASS_MIRRORS,
    OVERPASS_TIMEOUT_S,
    REGIONAL_ROAD_WIDTHS,
    TUNNEL_YES,
    UNPAVED_SURFACES,
    m_per_deg_lon,
)


_MIRROR_STRIKES = {}   # per-mirror consecutive failure count (see _mirror_order)


def _local_query(bbox):
    s, w, n, e = bbox
    box = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    clauses = "".join(f'way["highway"="{c}"]({box});' for c in LOCAL_ROAD_WIDTHS)
    # geom gives each way its node coordinates inline; no node round-trip.
    return (f"[out:json][timeout:{OVERPASS_TIMEOUT_S}];({clauses});"
            f"out tags geom;")


def _regional_query(bbox):
    """Regional through roads (`primary` / `secondary`) in one box."""
    s, w, n, e = bbox
    box = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    classes = "|".join(REGIONAL_ROAD_WIDTHS)
    return (f"[out:json][timeout:{LINK_QUERY_TIMEOUT_S}];"
            f'way["highway"~"^({classes})$"]({box});'
            "out tags geom;")


def _link_query(bbox):
    """Interchange slip roads (motorway_link .. tertiary_link) in one box."""
    s, w, n, e = bbox
    box = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    classes = "|".join(LINK_ROAD_WIDTHS)
    return (f"[out:json][timeout:{LINK_QUERY_TIMEOUT_S}];"
            f'way["highway"~"^({classes})$"]({box});'
            "out tags geom;")


def _through_service_query(bbox):
    """`highway=service` ways with NO service tag: through roads, not aisles.

    ``[!"service"]`` keeps unnamed/service-unset ways and drops
    service=parking_aisle|driveway, which are parking furniture, not asphalt
    that leads anywhere.
    """
    s, w, n, e = bbox
    box = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    return (f"[out:json][timeout:{LINK_QUERY_TIMEOUT_S}];"
            f'way["highway"="service"][!"service"]({box});'
            "out tags geom;")


def _tunnel_query(bbox):
    """Tunnel-tagged local ways, so the v1 local cache can be tagged without
    re-downloading it (it predates any tunnel bookkeeping)."""
    s, w, n, e = bbox
    box = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    classes = "|".join(LOCAL_ROAD_WIDTHS)
    return (f"[out:json][timeout:{LINK_QUERY_TIMEOUT_S}];"
            f'way["highway"~"^({classes})$"]["tunnel"~"^(yes|true|1)$"]'
            f"({box});"
            "out tags geom;")


def _mirror_order():
    """Live mirrors first; ones that failed twice go last (still tried)."""
    live = [u for u in OVERPASS_MIRRORS if _MIRROR_STRIKES.get(u, 0) < 2]
    dead = [u for u in OVERPASS_MIRRORS if _MIRROR_STRIKES.get(u, 0) >= 2]
    return live + dead


def _post_overpass(query, timeout_s=None, tag="local"):
    """POST one query to the mirrors; return parsed JSON or None."""
    wait_s = OVERPASS_TIMEOUT_S + 15 if timeout_s is None else timeout_s
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")
    for url in _mirror_order():
        try:
            req = urllib.request.Request(
                url, data=payload, headers={"User-Agent": OSM_USER_AGENT})
            with urllib.request.urlopen(req, timeout=wait_s) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            if not isinstance(data, dict) or "elements" not in data:
                print(f"[roads:{tag}] {url.split('/')[2]}: incomplete payload")
                _MIRROR_STRIKES[url] = _MIRROR_STRIKES.get(url, 0) + 1
                continue
            remark = str(data.get("remark", "")).lower()
            if "timed out" in remark or "error" in remark:
                print(f"[roads:{tag}] {url.split('/')[2]}: {remark}")
                _MIRROR_STRIKES[url] = _MIRROR_STRIKES.get(url, 0) + 1
                continue
            _MIRROR_STRIKES[url] = 0
            return data
        except Exception as exc:  # noqa: BLE001 - mirrors fail in many ways
            print(f"[roads:{tag}] {url.split('/')[2]}: "
                  f"{type(exc).__name__}: {exc}")
            _MIRROR_STRIKES[url] = _MIRROR_STRIKES.get(url, 0) + 1
    return None


def _ways_to_roads(data, lat0, lon0, widths=None):
    """Convert an Overpass response into the road dicts the bake consumes.

    ``widths`` maps the OSM highway class to its real carriageway width; it
    also gates which classes are accepted. Defaults to the local-road set.
    """
    widths = LOCAL_ROAD_WIDTHS if widths is None else widths
    scale = m_per_deg_lon(lat0)
    out = []
    for el in data.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = el.get("tags") or {}
        hw = tags.get("highway")
        if not isinstance(hw, str):
            continue
        wide = widths.get(hw)
        if wide is None:
            continue
        # `[!"service"]` already drops these server-side; keep the guard so a
        # mirror (or a future cache version) that returns them anyway cannot
        # paint parking lots as through roads.
        if hw == "service":
            service_kind = str(tags.get("service", "")).strip().lower()
            if service_kind in ("parking_aisle", "driveway"):
                continue
        geom = el.get("geometry") or []
        pts = []
        for node in geom:
            try:
                lon = float(node["lon"])
                lat = float(node["lat"])
            except (KeyError, TypeError, ValueError):
                continue
            pts.append([round((lon - lon0) * scale, 1),
                        round(-(lat - lat0) * M_PER_DEG_LAT, 1)])
        if len(pts) < 2:
            continue
        road = {"w": wide, "hw": hw, "pts": pts}
        if str(tags.get("bridge", "")).lower() in ("yes", "viaduct"):
            road["b"] = 1
        # Tunnels are fetched (they are ordinary highway ways) purely so the
        # bake can drop them: a bore must never paint asphalt on the hillside.
        if str(tags.get("tunnel", "")).lower() in TUNNEL_YES:
            road["tunnel"] = "yes"
        surface = tags.get("surface")
        if isinstance(surface, str) and surface.strip():
            road["surface"] = surface.strip().lower()
        tracktype = tags.get("tracktype")
        if isinstance(tracktype, str) and tracktype.strip():
            road["tracktype"] = tracktype.strip().lower()
        access = tags.get("access")
        if isinstance(access, str) and access.strip():
            road["access"] = access.strip().lower()
        out.append(road)
    return out


def _gravel_query(bbox):
    """`highway=track` plus local classes explicitly tagged as unpaved."""
    s, w, n, e = bbox
    box = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    surfaces = "|".join(UNPAVED_SURFACES)
    return (f"[out:json][timeout:{OVERPASS_TIMEOUT_S}];("
            f'way["highway"="track"]({box});'
            f'way["highway"~"^(unclassified|residential|tertiary|service)$"]'
            f'["surface"~"^({surfaces})$"]({box});'
            f");out tags geom;")


def _tile_boxes(bbox, nx=2, ny=2):
    """Split a WGS84 bbox into an nx x ny grid (a 40x30 km query trips a mirror)."""
    s, w, n, e = bbox
    lats = [s + (n - s) * i / ny for i in range(ny + 1)]
    lons = [w + (e - w) * j / nx for j in range(nx + 1)]
    return [(lats[i], lons[j], lats[i + 1], lons[j + 1])
            for i in range(ny) for j in range(nx)]


def _fetch_tiled(bbox, query_fn, lat0, lon0, widths, label, tiles_cache,
                 tiles=None, timeout_s=None):
    """Fetch one class set over ``bbox`` in tiles, reusing cached tiles.

    ``tiles_cache`` maps ``"<label>:<tile>"`` to the already-converted road
    dicts of that tile and is updated in place. Returns
    ``(roads, tiles_ok, tiles_total, dirty)``: a tile that fails stays absent
    from the cache, so the next bake retries only that quadrant instead of
    re-downloading the ones that succeeded.
    """
    tiles = _tile_boxes(bbox) if tiles is None else tiles
    roads = []
    tiles_ok = 0
    dirty = False
    for ti, tile in enumerate(tiles):
        key = f"{label}:{ti}"
        if key in tiles_cache:
            got = tiles_cache[key] or []
            tiles_ok += 1
            roads.extend(got)
            continue
        data = _post_overpass(query_fn(tile),
                              timeout_s=timeout_s or LINK_FETCH_TIMEOUT_S,
                              tag=label)
        if data is None:
            print(f"[roads:{label}] tile {ti + 1}/{len(tiles)} failed")
            continue
        got = _ways_to_roads(data, lat0, lon0, widths)
        tiles_ok += 1
        tiles_cache[key] = got
        dirty = True
        roads.extend(got)
        print(f"[roads:{label}] tile {ti + 1}/{len(tiles)}: {len(got)} ways")
    return roads, tiles_ok, len(tiles), dirty
