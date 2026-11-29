#!/usr/bin/env python3
"""Bake road SDFs, the city bump / night-light maps and flatten the DEM under
the paved network for one theatre grid.

Reads ``theaters/<id>.json`` (default ``theaters/vipava.json``) and writes,
from ``<outDir>``:

  * ``<id>_roads_sdf_hd.png``    4096x4096 RGBA over ``hdBox``
  * ``<id>_roads_sdf.png``       4096x4096 RGBA over ``[-sizeM/2, +sizeM/2]``
  * ``<id>_city_night.png``      2048x2048 RGBA over the regional 100x100 km box
  * ``<id>_city_night_hd.png``   4096x4096 RGBA over ``hdBox``
  * ``<id>_landscape_meta.json`` exact bounds + encoding constants

and rewrites, in place, the 16-bit RG DEMs:

  * ``<id>_dem.png``     (regional) and ``<id>_dem_hd.png`` (HD inset)

Road SDF packing (ground-level roads + the ground approaches of bridge ways;
their crossing decks stay 3D in roadnet.js):
    R  sdfNorm  = clamp(0.5 + 0.5 * edge_m / sdfRangeM, 0, 1)
                  edge_m = dist_m - halfWidth_m: the SIGNED distance to the
                  nearest road EDGE (negative inside the asphalt, 0.0 exactly
                  on the edge, positive on the shoulder / land). Exactly the
                  same 0.5 == boundary convention as ``bake_river_sdf.py``,
                  so one decode (`(r - 0.5) * 2 * range`) serves both fields.
                  It is built from the unsigned centreline distance minus the
                  (constant per way) half width, so it stays continuous and
                  monotone everywhere: unlike a signed cross-track distance it
                  never flips sign across bends, switchbacks and junctions
                  (that sign flip is what made bilinear filtering weld the two
                  sides of a curve together into dark blobs with holes).
    G  dirX     = tx * 0.5 + 0.5                          (unit tangent X)
    B  dirZ     = tz * 0.5 + 0.5                          (unit tangent Z)
    A  widthNorm= clamp(widthM / 32, 0, 1)                (road class / width)

  Gravel / dirt roads share the same four channels, with the tangent scaled
  to 0.42 before packing (``(dir * 0.42 * 0.5 + 0.5)``). The shader decodes
  ``length(vec2(g, b) * 2 - 1)``: ~1.0 is paved asphalt, ~0.42 is gravel /
  dirt, so ``gbLength < 0.65`` selects the karst-gravel palette with zero
  extra textures. R and A keep exactly the same meaning. Paved asphalt wins
  where a gravel track and a street cover the same texel within
  ``GRAVEL_PAVED_TOL_M`` of edge distance.

Continuity rules (they are what keeps the network from cutting off / thinning
into spaghetti under bilinear filtering):

  * Every way is resampled to a canonical direction (west->east, or
    north->south for north-south ways) so the G/B tangent channel points the
    same way for neighbouring ways; the traffic pass advances along it without
    a field-wide sign flip.
  * Segments meet end-to-end and the endpoint caps are round, so a polyline is
    rasterised as one continuous ribbon with no gaps at vertices.
  * ``MIN_RENDER_TEXELS`` guarantees every carriageway is at least about one
    texel wide. At 4096 over the HD box (~9.8 x 7.3 m/px) a 5 m residential
    road is sub-texel; without the floor it falls between sample centres and
    the whole street blinks out. The floor is stored in A (width), so the
    shader-side geometry stays a single continuous band.
  * Ways shorter than ``MIN_WAY_LEN_M`` (8 m) and ways that merely duplicate a
    wider road already in the set are dropped before rasterising -- they were
    the source of stray stubs and doubled ribbons.

City / night packing (same for the regional and the HD map):
    R  height bump         clamp(heightM / 30, 0, 1), crisp footprint
    G  urban / roof mask   footprint + soft town-core halo, 0..1
    B  baked night lights  dual-scale quadratic falloff around every building
                           and street lamp:
                             core   ~ 1 / (1 + (d / 1.8 m)^2)  -> ~1.0 at the
                                    wall, gone within a couple of metres,
                             halo   ~ 0.10 * (1 - d / 60 m)^2  -> the soft
                                    5..12 % ambient wash that keeps villages
                                    readable from altitude without a flat blob.
                           Bridge ways contribute light here (their crossing deck
                           is 3D, but their ground approaches are baked, so the
                           ribbon never breaks at an abutment).
    A  max(urbanMask, roadMask)

DEM road flattening (``--flatten-dem``, on by default): every motorway / trunk
/ primary / secondary / tertiary centreline (width >= 6 m, bridge=yes and
tunnel=yes excluded -- a deck must never flatten the valley floor it flies
over, and a tunnel bore is under the hillside, so it must never cut a trench
through the slope above it) gets a level cross-section. Each way is resampled
every 12 m, its DEM profile
is smoothed, and the corridor is set to that profile *independently of the
lateral offset* -- so the carriageway is level across its width instead of
tilting with the hillside -- with a cosine embankment blend out to
``--flatten-blend-m`` (20 m) past the shoulder. Sea pixels (elev <= 1 m), river
beds and airfield pads are never filled.

Road widths: the OSM payloads in this repo record no road class -- ``roads``
entries are only ``{w, pts[, b]}`` -- and the inherited ``w`` values were the
old import widths (22 m motorway carriageway, 16 m trunk, 12-13 m primary,
9-10 m secondary, 7/5.5/5 m local classes), i.e. several times a real
Slovenian carriageway. ``road_width_m()`` therefore clamps every way to real
asphalt: motorway 8.5 m per one-way carriageway, trunk 10 m, primary 8.5 m,
secondary 7.5 m, tertiary 6 m, unclassified 5 m, residential 4.5 m, service /
other 4 m, gravel track 3.5 m. A class tag (``kind`` / ``hw`` / ``highway`` /
``k`` / ``class``) wins when present; otherwise the legacy ``w`` is mapped
through ``legacy_width_m()``. Ways tagged ``tunnel=yes`` (or ``t == 1``)
are dropped before rasterising, so a bore never paints asphalt over the hill
it tunnels under.

Pure Python + Pillow only -- numpy is deliberately not used.
"""

import argparse
import json
import math
import os
import struct
import sys
import time
import urllib.parse
import urllib.request
from array import array

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CONFIG = os.path.join("theaters", "vipava.json")

# Offline road source: Geofabrik .osm.pbf extracts cached by scripts/osm_pbf.py
# under theaters/.bake_cache/osm/. When any are present they replace the
# Overpass fetches below entirely (seconds instead of mirror round trips).
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)
try:
    import osm_pbf as _osm_pbf
except Exception:  # noqa: BLE001 - extractor is optional; Overpass still works
    _osm_pbf = None

# FBLD v1 binary building records (see scripts/bake_vipava_osm.py).
FBLD_MAGIC = b"FBLD"
FBLD_HEADER = 16
FBLD_STRIDE = 20

ROAD_SDF_MAX_DIST = 60.0     # centreline distance encoded in R (0 .. this many m)
ROAD_WIDTH_MAX_M = 32.0      # A-channel denominator (shader multiplies by this)
HD_GRID = 4096
# The regional tier covers the full 100 km theatre, so 1024 px was 97.8 m/px:
# the min-render-width floor then blew every carriageway up to a 32 m scalloped
# blob (most visible on the A1 east of Razdrto). 4096 px is 24.4 m/px, the same
# grid the HD inset uses, and keeps the floor near one texel of real asphalt.
REG_GRID = 4096
CITY_GRID = 2048
CITY_HD_GRID = 4096

# Realistic Slovenian carriageways, metres of asphalt per OSM way. A motorway
# way is ONE directional carriageway, so a dual carriageway is 2 x 8.5 m.
ROAD_CLASS_WIDTH_M = {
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
    # Gravel / farm / forest track (unpaved; tagged by the road SDF's GB length).
    "track": 3.5,
    # Anything else (unlabelled legacy way, ...).
    "other": 4.0,
}
# The repo's OSM payloads (public/media/<id>_osm.json and the cached local-road
# fetch) carry no class field, only the inherited import width. Those import
# widths are 22 m motorway / 16 m trunk / 12-13 m primary / 9-10 m secondary /
# 7 m tertiary / 5.5 m unclassified / 5 m residential, so ``legacy_width_m()``
# maps them down to the class table above (5.0 is kept as the residential /
# narrow floor because that is the only 5.0 in the v1 local-road cache).
LEGACY_WIDTH_FLOOR_M = 4.5   # residential / service / anything narrower

# Minimum rendered carriageway width per tier, in texels. A road narrower than
# one texel can fall between sample centres and disappear completely.
MIN_RENDER_TEXELS = {"roadsHd": 1.10, "roadsReg": 1.00}
# Extra metres the floor may add on top of the real width before it saturates.
MIN_RENDER_EXTRA_M = {"roadsHd": 8.0, "roadsReg": 1.0e9}

# Road-set hygiene.
MIN_WAY_LEN_M = 8.0          # shorter micro-stubs are dropped outright
POINT_STEP_MIN_M = 1.0       # consecutive OSM nodes closer than this are merged
DUP_OVERLAP_M = 5.0          # way counting as a duplicate of an accepted road
DUP_OVERLAP_FRAC = 0.85      # share of its length that must sit inside it
DUP_SAMPLE_M = 12.0          # overlap sampling interval

URBAN_HALO_M = 120.0         # soft town-core halo around every footprint
BUMP_HALO_M = 65.0           # roof-relief falloff (keeps the bump crisp)
BUILDING_CORE_M = 1.8        # night-light bright core half-radius
BUILDING_GLOW_M = 60.0       # night-light ambient halo radius
BUILDING_GLOW_PEAK = 0.12    # ambient wash right at a wall
ROAD_CORE_M = 2.2            # street-lamp bright core half-radius
ROAD_GLOW_M = 70.0           # street-lamp ambient halo radius
ROAD_GLOW_PEAK = 0.10        # ambient wash right at the asphalt edge
ROAD_MASK_M = 38.0           # A-channel road-density band
NIGHT_BLUR_M = 25.0          # world-space bloom of the B channel

# DEM flattening.
FLATTEN_MIN_WIDTH_M = 6.0    # motorway .. tertiary (the real Slovenian
                             # tertiary carriageway is 6 m); unclassified and
                             # residential stay off the flatten pass
FLATTEN_BLEND_M = 20.0       # cosine embankment outside the shoulder
FLATTEN_SHOULDER_M = 2.0     # asphalt edge -> flat shoulder
FLATTEN_STEP_M = 12.0        # centreline profile resample interval
FLATTEN_SMOOTH = 5           # profile moving-average window (samples)
FLATTEN_END_BLEND = 3        # samples at each end kept at the raw DEM value, so
                             # two ways sharing a node agree exactly there
FLATTEN_MAX_LIFT_M = 14.0    # never move the ground further than this
FLATTEN_SEA_EPS_M = 1.0      # never touch sea pixels
FLATTEN_RIVER_KEEPOUT_M = 14.0
FLATTEN_BORDER_FADE_M = 1200.0  # fade the HD flatten out at the inset border
FLATTEN_AIRPORT_KEEPOUT_M = 220.0

# Local road classes baked in addition to the imported major network. Widths
# are the real Slovenian carriageways from ROAD_CLASS_WIDTH_M (metres of
# asphalt); the cached payload also records the class in "hw", so the remap in
# road_width_m() resolves these exactly instead of through the legacy bands.
LOCAL_ROAD_WIDTHS = {
    "tertiary": ROAD_CLASS_WIDTH_M["tertiary"],
    "unclassified": ROAD_CLASS_WIDTH_M["unclassified"],
    "residential": ROAD_CLASS_WIDTH_M["residential"],
}
LOCAL_CACHE_VERSION = 1
# The imported payload (``<id>_osm.json``) is missing long stretches of the
# Slovenian regional network (e.g. R2-444 Ajdovscina-Vipava-Nova Gorica and
# Podnanos-Nanos), and it carries no class tag to notice the hole from.
# ``primary`` / ``secondary`` were never in LOCAL_ROAD_WIDTHS, so Overpass was
# never asked for them and nothing filled them in. They are fetched over the
# WHOLE theatre (not just the HD box) so the 100 km regional SDF gets them too;
# separately from the HD local set so the big residential fetch stays cached.
REGIONAL_ROAD_WIDTHS = {
    cls: ROAD_CLASS_WIDTH_M[cls] for cls in ("primary", "secondary")
}
REGIONAL_CACHE_VERSION = 1
REGIONAL_TILE_N = 4          # 4x4 tiles over the 100 km theatre (~25 km each)
REGIONAL_FETCH_TIMEOUT_S = 90  # per HTTP attempt; bounds a dead mirror's cost
# Supplementary ramp fetch. Interchange slips (motorway_link ..) are separate
# OSM ways from every road class in LOCAL_ROAD_WIDTHS, and an unnamed through
# `highway=service` way (no service=parking_aisle|driveway) is the usual stub
# that joins a roundabout or overpass abutment to the street it serves. Neither
# was fetched, so every interchange approach and roundabout exit kept a
# 30-50 m unpaved gap. Cached separately from the local roads so the big
# residential fetch is never repeated.
LINK_ROAD_WIDTHS = {
    cls: ROAD_CLASS_WIDTH_M[cls]
    for cls in ("motorway_link", "trunk_link", "primary_link",
                "secondary_link", "tertiary_link")
}
SERVICE_ROAD_WIDTHS = {"service": ROAD_CLASS_WIDTH_M["service"]}
LINK_CACHE_VERSION = 1

# Gravel / dirt roads. Two sources, both over the HD box:
#   * every `highway=track` (real forest / karst / vineyard / farm gravel),
#     minus the barely-visible `tracktype=grade5` and access=private ones;
#   * any `unclassified` / `service` / `residential` / `tertiary` way whose
#     OSM `surface` tag is unpaved.
# They are baked into the SAME RGBA road SDF (zero extra textures): paved
# asphalt keeps the unit tangent in G/B, gravel stores the same tangent scaled
# to GRAVEL_DIR_LEN so the shader reads `length(gb) < 0.65` as dirt.
GRAVEL_TRACK_WIDTHS = {"track": ROAD_CLASS_WIDTH_M["track"]}
GRAVEL_UNPAVED_WIDTHS = {
    cls: ROAD_CLASS_WIDTH_M[cls]
    for cls in ("unclassified", "service", "residential", "tertiary")
}
GRAVEL_ALL_WIDTHS = dict(GRAVEL_TRACK_WIDTHS, **GRAVEL_UNPAVED_WIDTHS)
GRAVEL_TRACK_EXCLUDE_TRACKTYPE = ("grade5",)
GRAVEL_ACCESS_EXCLUDE = ("private",)
UNPAVED_SURFACES = (
    "gravel", "fine_gravel", "compacted", "unpaved", "dirt", "earth",
    "ground", "pebblestone", "sand", "mud", "rock", "grass",
)
GRAVEL_DIR_LEN = 0.42        # tangent encoded in G/B at this length
GRAVEL_PAVED_TOL_M = 2.0     # paved wins over gravel within this edge gap
GRAVEL_CACHE_VERSION = 1
LINK_FETCH_TIMEOUT_S = 120   # per HTTP attempt: a 50 km link tile takes ~30 s
LINK_QUERY_TIMEOUT_S = 120   # server-side budget for the same tile
OVERPASS_TIMEOUT_S = 20
OVERPASS_MIRRORS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)
OSM_USER_AGENT = "falcon-infinite-road-baker/1.0 (+road-sdf)"
_MIRROR_STRIKES = {}   # per-mirror consecutive failure count (see _mirror_order)
M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON_SCALE = 111412.84

# Bridge-approach connectors: a `bridge=yes` way in OSM often stops at the
# abutment and is not joined to the ground road that leads up to it, so the
# real 30-50 m ramp between deck and street was never baked.
BRIDGE_APPROACH_TOL_M = 3.0      # endpoint this close to another = connected
BRIDGE_APPROACH_MAX_GAP_M = 75.0  # longest synthesised ground ramp
BRIDGE_APPROACH_ALIGN = 0.62     # cos(~52 deg) cone around the bridge heading
BRIDGE_APPROACH_SHORT_M = 20.0   # a joint this short only must not double back
BRIDGE_APPROACH_SHORT_ALIGN = 0.0
BRIDGE_APPROACH_CELL_M = 25.0    # endpoint grid cell (spatial hash)


def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


def smoothstep(t):
    t = clamp(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# Road class / width / tunnel helpers
# ---------------------------------------------------------------------------

CLASS_KEYS = ("kind", "hw", "highway", "k", "class")
TUNNEL_YES = ("yes", "true", "1")


def road_class_of(road):
    """Explicit highway class of a way, or None when the payload has only ``w``.

    The checked-in OSM payloads are ``{w, pts[, b]}``; only a fresh Overpass
    fetch (or a future re-import) carries a class.
    """
    for key in CLASS_KEYS:
        value = road.get(key)
        if not isinstance(value, str):
            continue
        cls = value.strip().lower()
        if cls in ROAD_CLASS_WIDTH_M:
            return cls
        # Unknown sub-class ("primary_link" is covered above; this catches a
        # label we do not carry explicitly) -> fall back to its parent class.
        if cls.endswith("_link") and cls[:-5] in ROAD_CLASS_WIDTH_M:
            return cls[:-5]
    return None


def legacy_width_m(legacy_w):
    """Map an inherited import width (no class tag available) to real asphalt.

    Ladder follows the actual import widths: 22 m motorway, 16 m trunk,
    12-13 m primary, 9-10 m secondary, 7 m tertiary, 5.5 m unclassified,
    5 m residential. Anything below 5 m is already a small street.
    """
    if legacy_w >= 20.0:
        return 8.5    # motorway, one one-way carriageway
    if legacy_w >= 15.0:
        return 8.5    # trunk
    if legacy_w >= 12.0:
        return 7.5    # primary
    if legacy_w >= 9.0:
        return 6.0    # secondary
    if legacy_w >= 6.0:
        return 6.0    # tertiary
    if legacy_w > 5.0:
        return 5.0    # unclassified
    return LEGACY_WIDTH_FLOOR_M


def road_width_m(road):
    """Real Slovenian carriageway width for one way, from its class or legacy w."""
    cls = road_class_of(road)
    if cls is not None:
        return ROAD_CLASS_WIDTH_M[cls]
    try:
        legacy_w = float(road.get("w", 10.0))
    except (TypeError, ValueError):
        legacy_w = 10.0
    if not math.isfinite(legacy_w):
        legacy_w = 10.0
    return legacy_width_m(legacy_w)


def _flag_yes(value):
    """True for an OSM truthy flag: True, "yes"/"true"/"1", or the number 1."""
    if value is True:
        return True
    if isinstance(value, str):
        return value.strip().lower() in TUNNEL_YES
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(value) == 1
    return False


def is_tunnel_way(road):
    """True for a way whose asphalt is inside a bore (tunnel=yes / t == 1)."""
    return _flag_yes(road.get("tunnel")) or _flag_yes(road.get("t"))


def remap_road_widths(roads):
    """Clamp every way to a real carriageway width; report the class mix.

    Returns ``(roads_out, counts, tunnels)``: ``counts`` maps the resolved
    width to the number of ways, ``tunnels`` counts the ways dropped because
    their bore runs under the terrain.
    """
    counts = {}
    tunnels = 0
    out = []
    for road in roads:
        if is_tunnel_way(road):
            tunnels += 1
            continue
        item = dict(road)
        item["w"] = road_width_m(road)
        out.append(item)
        counts[item["w"]] = counts.get(item["w"], 0) + 1
    return out, counts, tunnels


# ---------------------------------------------------------------------------
# Config / inputs
# ---------------------------------------------------------------------------

def resolve_path(path, base=ROOT):
    return path if os.path.isabs(path) else os.path.join(base, path)


def load_config(path):
    cfg_path = resolve_path(path)
    if not os.path.isfile(cfg_path):
        raise SystemExit(f"[roads] config not found: {cfg_path}")
    with open(cfg_path) as fh:
        cfg = json.load(fh)
    for key in ("id", "sizeM", "hdBox", "outDir"):
        if key not in cfg:
            raise SystemExit(f"[roads] config missing '{key}': {cfg_path}")
    cfg["_path"] = cfg_path
    return cfg


def load_json(path, default=None):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def load_roads(path):
    if not os.path.isfile(path):
        raise SystemExit(f"[roads] OSM road source missing: {path}")
    with open(path) as fh:
        return json.load(fh).get("roads", [])


# ---------------------------------------------------------------------------
# Local road classes: Overpass fetch for the HD box (cached, non-fatal)
# ---------------------------------------------------------------------------

def m_per_deg_lon(lat0):
    return M_PER_DEG_LON_SCALE * math.cos(math.radians(lat0))


def hd_latlon_bbox(cfg):
    """WGS84 (south, west, north, east) of the config's hdBox."""
    lat0 = float(cfg.get("lat0", 0.0))
    lon0 = float(cfg.get("lon0", 0.0))
    hd = cfg["hdBox"]
    x0, x1 = float(hd["xMin"]), float(hd["xMax"])
    z0, z1 = float(hd["zMin"]), float(hd["zMax"])
    scale = m_per_deg_lon(lat0)
    return (lat0 - z1 / M_PER_DEG_LAT, lon0 + x0 / scale,
            lat0 - z0 / M_PER_DEG_LAT, lon0 + x1 / scale)


def theatre_latlon_bbox(cfg):
    """WGS84 (south, west, north, east) of the whole theatre square."""
    lat0 = float(cfg.get("lat0", 0.0))
    lon0 = float(cfg.get("lon0", 0.0))
    half = float(cfg["sizeM"]) * 0.5
    scale = m_per_deg_lon(lat0)
    return (lat0 - half / M_PER_DEG_LAT, lon0 - half / scale,
            lat0 + half / M_PER_DEG_LAT, lon0 + half / scale)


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


def _cached_pbfs(tag):
    """Cached Geofabrik extracts, or [] when offline mode is not set up."""
    if _osm_pbf is None:
        return []
    try:
        return _osm_pbf.find_cached_pbfs()
    except Exception as exc:  # noqa: BLE001 - a bad cache dir just means Overpass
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
    is cached (or the scan failed), which sends the caller to Overpass.
    """
    global _PBF_SETS_CACHE
    if _osm_pbf is None:
        return None
    pbfs = _cached_pbfs("roads")
    if not pbfs:
        return None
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
    except Exception as exc:  # noqa: BLE001 - fall back to the mirrors
        print(f"[roads:pbf] extraction failed "
              f"({type(exc).__name__}: {exc}) -> trying Overpass")
        _PBF_SETS_CACHE = (key, None)
        return None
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
    instant. Never fatal: on an Overpass outage the bake keeps the major
    network from ``<id>_osm.json`` and says so.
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
    if sets is not None:
        roads = sets.get("local") or []
        print(f"[roads:pbf] local: {len(roads)} ways over the HD box (offline)")
        _write_roads_cache(cache_path, {
            "version": LOCAL_CACHE_VERSION,
            "bbox": bbox_key,
            "widths": LOCAL_ROAD_WIDTHS,
            "roads": roads}, "local")
        return roads

    print(f"[roads:local] Overpass bbox lon[{bbox[1]:.4f}..{bbox[3]:.4f}] "
          f"lat[{bbox[0]:.4f}..{bbox[2]:.4f}] classes "
          f"{', '.join(LOCAL_ROAD_WIDTHS)} ({OVERPASS_TIMEOUT_S}s/tile)")
    # Four tiles keep each query inside its timeout; a single 40x30 km query
    # for residential roads reliably trips the 20 s budget on a public mirror.
    s, w, n, e = bbox
    mlat, mlon = (s + n) * 0.5, (w + e) * 0.5
    tiles = [(s, w, mlat, mlon), (s, mlon, mlat, e),
             (mlat, w, n, mlon), (mlat, mlon, n, e)]
    roads = []
    tiles_ok = 0
    for ti, tile in enumerate(tiles):
        data = _post_overpass(_local_query(tile))
        if data is None:
            print(f"[roads:local] tile {ti + 1}/{len(tiles)} failed")
            continue
        got = _ways_to_roads(data, lat0, lon0)
        tiles_ok += 1
        roads.extend(got)
        print(f"[roads:local] tile {ti + 1}/{len(tiles)}: {len(got)} ways")

    if tiles_ok == 0:
        print("[roads:local] Overpass unavailable -> falling back to "
              "vipava_osm.json only (roads stay major-network for now)")
        return []
    if tiles_ok < len(tiles):
        # Partial coverage: keep the ways we got, but do not cache, so the next
        # run retries the missing tiles instead of freezing a half bake.
        print(f"[roads:local] WARNING: only {tiles_ok}/{len(tiles)} tiles "
              f"fetched ({len(roads)} ways) - cache not written")
        return roads

    try:
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        with open(cache_path, "w") as fh:
            json.dump({"version": LOCAL_CACHE_VERSION,
                       "bbox": bbox_key,
                       "widths": LOCAL_ROAD_WIDTHS,
                       "roads": roads}, fh)
        print(f"[roads:local] cached {len(roads)} local ways -> {cache_path}")
    except OSError as exc:
        print(f"[roads:local] could not write cache: {exc}")
    return roads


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

    Never fatal: without a PBF cache and with Overpass down the bake simply
    keeps the paved network it already had.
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
    if sets is not None:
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

    print(f"[roads:gravel] Overpass bbox lon[{bbox[1]:.4f}..{bbox[3]:.4f}] "
          f"lat[{bbox[0]:.4f}..{bbox[2]:.4f}] tracks + unpaved surfaces")
    s, w, n, e = bbox
    mlat, mlon = (s + n) * 0.5, (w + e) * 0.5
    tiles = [(s, w, mlat, mlon), (s, mlon, mlat, e),
             (mlat, w, n, mlon), (mlat, mlon, n, e)]
    tiles_cache = {}
    roads = []
    tiles_ok = 0
    for ti, tile in enumerate(tiles):
        data = _post_overpass(_gravel_query(tile), tag="gravel")
        if data is None:
            print(f"[roads:gravel] tile {ti + 1}/{len(tiles)} failed")
            continue
        got = mark_gravel_roads(_ways_to_roads(data, lat0, lon0,
                                               widths=GRAVEL_ALL_WIDTHS))
        tiles_ok += 1
        roads.extend(got)
        print(f"[roads:gravel] tile {ti + 1}/{len(tiles)}: {len(got)} ways")
    if tiles_ok == 0:
        print("[roads:gravel] Overpass unavailable -> gravel/dirt roads "
              "stay out of this bake")
        return []
    if tiles_ok == len(tiles):
        _write_roads_cache(cache_path, {
            "version": GRAVEL_CACHE_VERSION,
            "bbox": bbox_key,
            "widths": GRAVEL_ALL_WIDTHS,
            "surfaces": surfaces_key,
            "roads": roads}, "gravel")
    else:
        print(f"[roads:gravel] WARNING: only {tiles_ok}/{len(tiles)} tiles "
              f"fetched ({len(roads)} ways) - cache not written")
    return roads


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
    the cached local network (see ``mark_local_tunnels``). Never fatal: an
    Overpass outage just leaves the gaps the payloads had.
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
    if sets is not None:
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

    print(f"[roads:link] ramps lon[{theatre_bbox[1]:.4f}..{theatre_bbox[3]:.4f}] "
          f"lat[{theatre_bbox[0]:.4f}..{theatre_bbox[2]:.4f}], "
          f"through service + tunnel tags HD box only "
          f"({LINK_FETCH_TIMEOUT_S}s/tile)")
    ramps, ramp_ok, ramp_tiles, ramp_dirty = _fetch_tiled(
        theatre_bbox, _link_query, lat0, lon0, LINK_ROAD_WIDTHS, "link",
        tiles_cache)
    service, svc_ok, svc_tiles, svc_dirty = _fetch_tiled(
        hd_bbox, _through_service_query, lat0, lon0, SERVICE_ROAD_WIDTHS,
        "service", tiles_cache)
    tunnels, tun_ok, tun_tiles, tun_dirty = _fetch_tiled(
        hd_bbox, _tunnel_query, lat0, lon0, LOCAL_ROAD_WIDTHS, "tunnel",
        tiles_cache)
    roads = ramps + service
    tiles_ok = ramp_ok + svc_ok + tun_ok
    tiles_total = ramp_tiles + svc_tiles + tun_tiles
    if tiles_ok == 0:
        print("[roads:link] Overpass unavailable -> interchange ramps and "
              "roundabout slip roads stay missing this bake")
        return [], []
    if tiles_ok < tiles_total:
        print(f"[roads:link] WARNING: only {tiles_ok}/{tiles_total} tiles "
              f"available ({len(roads)} ways, {len(ramps)} ramps); the "
              f"missing quadrants are retried on the next bake")
    if ramp_dirty or svc_dirty or tun_dirty or tiles_ok < tiles_total:
        try:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            with open(cache_path, "w") as fh:
                json.dump({"version": LINK_CACHE_VERSION,
                           "bbox": bbox_key,
                           "widths": {"links": LINK_ROAD_WIDTHS,
                                      "service": SERVICE_ROAD_WIDTHS,
                                      "tunnel": LOCAL_ROAD_WIDTHS},
                           "tiles": tiles_cache}, fh)
            print(f"[roads:link] cached {tiles_ok}/{tiles_total} tiles "
                  f"({len(roads)} ramp/service ways, {len(ramps)} ramps, "
                  f"{len(tunnels)} tunnel tags) -> {cache_path}")
        except OSError as exc:
            print(f"[roads:link] could not write cache: {exc}")
    return roads, tunnels


def fetch_regional_roads(cfg, cache_path):
    """Fetch `primary` / `secondary` through roads over the whole theatre.

    The imported ``<id>_osm.json`` has gaps in the regional network (R2-444
    Ajdovscina-Vipava-Nova Gorica, Podnanos-Nanos, ...) and no class tag to
    spot them from, so the missing carriageways were never in either road SDF
    and every junction on them stayed interrupted. Overpass is the only source
    that has them; the fetch covers the full theatre square so the 100 km
    regional SDF is complete, not just the HD inset.

    Tile-by-tile cached at ``theaters/.bake_state/<id>_regional_roads.json``
    (class set + bbox + version keyed, so a changed request refetches) and
    never fatal: an Overpass outage leaves the imported network as it was.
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
    if sets is not None:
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

    print(f"[roads:regional] primary/secondary lon"
          f"[{bbox[1]:.4f}..{bbox[3]:.4f}] lat[{bbox[0]:.4f}..{bbox[2]:.4f}] "
          f"in {planned} tiles ({REGIONAL_FETCH_TIMEOUT_S}s/tile)")
    roads, ok, total, dirty = _fetch_tiled(
        bbox, _regional_query, lat0, lon0, REGIONAL_ROAD_WIDTHS, "regional",
        tiles_cache, tiles=tiles, timeout_s=REGIONAL_FETCH_TIMEOUT_S)
    if ok == 0:
        print("[roads:regional] Overpass unavailable -> the imported network "
              "keeps its own regional roads only")
        return []
    if ok < total:
        print(f"[roads:regional] WARNING: only {ok}/{total} tiles fetched "
              f"({len(roads)} ways); the missing tiles are retried next bake")
    if dirty or ok < total:
        try:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            with open(cache_path, "w") as fh:
                json.dump({"version": REGIONAL_CACHE_VERSION,
                           "bbox": bbox_key,
                           "classes": classes_key,
                           "widths": REGIONAL_ROAD_WIDTHS,
                           "tiles": tiles_cache}, fh)
            print(f"[roads:regional] cached {ok}/{total} tiles "
                  f"({len(roads)} ways) -> {cache_path}")
        except OSError as exc:
            print(f"[roads:regional] could not write cache: {exc}")
    return roads


def read_buildings(path):
    """Decode the FBLD v1 binary building set.

    Header: magic 'FBLD', uint32 version, uint32 count, uint32 stride (20).
    Record: float32 x, float32 z, uint16 w10, uint16 d10, uint16 h10,
    int16 rotQ (1e-4 rad), uint8 kind, uint8 roof, uint8 tier, uint8 seed.
    """
    if not os.path.isfile(path):
        raise SystemExit(f"[city] building source missing: {path}")
    raw = open(path, "rb").read()
    if len(raw) < FBLD_HEADER:
        raise SystemExit(f"[city] {path}: buffer shorter than the FBLD header")
    magic, version, count, stride = struct.unpack_from("<4sIII", raw, 0)
    if magic != FBLD_MAGIC or version != 1 or stride != FBLD_STRIDE:
        raise SystemExit(f"[city] {path}: not a FBLD v1 payload "
                         f"(magic={magic!r} version={version} stride={stride})")
    need = FBLD_HEADER + count * stride
    if len(raw) < need:
        raise SystemExit(f"[city] {path}: truncated ({len(raw)} < {need} bytes)")
    records = []
    for i in range(count):
        o = FBLD_HEADER + i * stride
        x, z, w10, d10, h10, rotq, _kind, _roof, _tier, _seed = \
            struct.unpack_from("<ffHHHhBBBB", raw, o)
        records.append((x, z, w10 * 0.1, d10 * 0.1, h10 * 0.1, rotq * 1e-4))
    return records


# ---------------------------------------------------------------------------
# Road-set hygiene: continuity, no micro-stubs, no doubled ribbons
# ---------------------------------------------------------------------------

def way_length(pts):
    return sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
               for i in range(len(pts) - 1))


def dedupe_points(pts, min_step=POINT_STEP_MIN_M):
    out = [pts[0]]
    for p in pts[1:]:
        if math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) >= min_step:
            out.append(p)
    return out


def canonicalize(pts):
    """Point the polyline west->east (or south->north when it is N-S).

    Keeps the baked G/B tangent channel consistent between neighbouring ways;
    the distance field itself is unsigned and unaffected. Closed loops keep
    their original order (the net vector is ~0).
    """
    dx = pts[-1][0] - pts[0][0]
    dz = pts[-1][1] - pts[0][1]
    if abs(dx) + abs(dz) < 1.0:
        return pts
    if dx < 0.0 or (abs(dx) <= 1e-6 and dz < 0.0):
        return list(reversed(pts))
    return pts


class SegmentHash:
    """Coarse uniform grid over accepted road segments (duplicate detection)."""

    def __init__(self, cell=64.0):
        self.cell = cell
        self.grid = {}

    def _key(self, x, z):
        return (int(math.floor(x / self.cell)), int(math.floor(z / self.cell)))

    def add_way(self, pts):
        for i in range(len(pts) - 1):
            x1, z1 = pts[i]
            x2, z2 = pts[i + 1]
            step = self.cell * 0.5
            length = math.hypot(x2 - x1, z2 - z1)
            n = max(1, int(length / step))
            last = None
            for k in range(n + 1):
                t = k / n
                key = self._key(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t)
                if key == last:
                    continue
                self.grid.setdefault(key, []).append((x1, z1, x2, z2))
                last = key

    def distance(self, x, z):
        """Nearest distance from (x, z) to any accepted segment in this cell."""
        best = 1.0e9
        cx, cz = self._key(x, z)
        for dxc in (-1, 0, 1):
            for dzc in (-1, 0, 1):
                for x1, z1, x2, z2 in self.grid.get((cx + dxc, cz + dzc), ()):
                    dx = x2 - x1
                    dz = z2 - z1
                    l2 = dx * dx + dz * dz
                    if l2 < 1e-9:
                        d = math.hypot(x - x1, z - z1)
                    else:
                        t = ((x - x1) * dx + (z - z1) * dz) / l2
                        t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
                        d = math.hypot(x - (x1 + t * dx), z - (z1 + t * dz))
                    if d < best:
                        best = d
        return best


def clean_roads(roads):
    """Drop degenerate stubs and geometry duplicated by a wider road.

    Returns ``(kept, stats)``. Kept ways carry cleaned points and a canonical
    direction; widths are untouched so the class information survives.
    """
    stats = {"in": len(roads), "short": 0, "duplicate": 0, "kept": 0}
    prepared = []
    for road in roads:
        pts = road.get("pts") or []
        clean = []
        for p in pts:
            try:
                x, y = float(p[0]), float(p[1])
            except (TypeError, ValueError, IndexError):
                continue
            if math.isfinite(x) and math.isfinite(y):
                clean.append([x, y])
        if len(clean) < 2:
            stats["short"] += 1
            continue
        clean = dedupe_points(clean)
        if len(clean) < 2:
            stats["short"] += 1
            continue
        length = way_length(clean)
        if length < MIN_WAY_LEN_M:
            stats["short"] += 1
            continue
        item = dict(road)
        item["pts"] = canonicalize(clean)
        item["_len"] = length
        item["_w"] = float(road.get("w", 10.0))
        prepared.append(item)

    # Wider classes are accepted first so a duplicate is always the narrower,
    # redundant copy that gets dropped. Ties keep the longer way. At equal
    # width an unpaved (surface-tagged) way wins: its generic class entry in
    # the local-road cache carries no surface information, so keeping that one
    # would erase the "this is gravel" tag of the very same OSM way.
    prepared.sort(key=lambda r: (-r["_w"], 0 if r.get("gravel") else 1,
                                 -r["_len"]))
    index = SegmentHash()
    kept = []
    for item in prepared:
        pts = item["pts"]
        # Stations evenly spaced by arc length, used to test how much of this
        # way is merely the same asphalt as an already-accepted, wider road.
        stations = resample(pts, DUP_SAMPLE_M)
        near = 0
        for sx, sz in stations:
            if index.distance(sx, sz) <= DUP_OVERLAP_M:
                near += 1
        if near >= DUP_OVERLAP_FRAC * len(stations):
            stats["duplicate"] += 1
            continue
        index.add_way(pts)
        kept.append(item)
    stats["kept"] = len(kept)
    return kept, stats


def is_bridge_way(road):
    """True for an OSM way that roadnet.js lifts onto a 3D deck."""
    return road.get("b") == 1 or road.get("bridge") is True


def iter_segments(roads, want_bridges):
    """Yield (ax, az, bx, bz, width_m, gravel) for bridge or ground segments.

    Tunnel ways never yield: their asphalt is inside a bore, so rasterising
    them would paint a ribbon across the ridge or valley the tunnel passes
    under. ``gravel`` is 1 for an unpaved OSM way; the road SDF stores its
    tangent at GRAVEL_DIR_LEN so the shader can tell dirt from asphalt.
    """
    for road in roads:
        if is_tunnel_way(road):
            continue
        if is_bridge_way(road) != want_bridges:
            continue
        pts = road.get("pts") or []
        width = float(road.get("w", 10.0))
        gravel = 1 if road.get("gravel") else 0
        for i in range(len(pts) - 1):
            ax, az = pts[i][0], pts[i][1]
            bx, bz = pts[i + 1][0], pts[i + 1][1]
            if ax == bx and az == bz:
                continue
            yield ax, az, bx, bz, width, gravel


def bridge_count(roads):
    return sum(1 for r in roads if is_bridge_way(r))


# ---------------------------------------------------------------------------
# Bridge approaches: ground ramps onto dangling `bridge=yes` abutments
# ---------------------------------------------------------------------------

def _endpoint_index(roads):
    """Spatial hash of every non-tunnel road endpoint -> (x, z, road index)."""
    cell = BRIDGE_APPROACH_CELL_M
    index = {}
    pts = []
    for ri, road in enumerate(roads):
        if is_tunnel_way(road):
            continue
        wpts = road.get("pts") or []
        if len(wpts) < 2:
            continue
        for endpt in (wpts[0], wpts[-1]):
            try:
                x, z = float(endpt[0]), float(endpt[1])
            except (TypeError, ValueError, IndexError):
                continue
            if not (math.isfinite(x) and math.isfinite(z)):
                continue
            i = len(pts)
            pts.append((x, z, ri))
            key = (int(math.floor(x / cell)), int(math.floor(z / cell)))
            index.setdefault(key, []).append(i)
    return pts, index, cell


def _endpoints_within(pts, index, cell, x, z, radius):
    """Every indexed endpoint at most ``radius`` metres from (x, z)."""
    span = int(math.ceil(radius / cell))
    cx, cz = int(math.floor(x / cell)), int(math.floor(z / cell))
    out = []
    for ix in range(cx - span, cx + span + 1):
        for iz in range(cz - span, cz + span + 1):
            for i in index.get((ix, iz), ()):
                ex, ez, ri = pts[i]
                d = math.hypot(ex - x, ez - z)
                if d <= radius:
                    out.append((d, ex, ez, ri))
    return out


def add_bridge_approaches(roads):
    """Synthesise a straight ground ramp onto every dangling bridge abutment.

    An OSM ``bridge=yes`` way frequently ends at the abutment without a shared
    node with the street below/behind, so no asphalt was baked for the real
    30-50 m approach and the deck appeared to float off the end of the road.
    For each bridge end:

      * skip it when another way's endpoint is within BRIDGE_APPROACH_TOL_M
        (already connected),
      * otherwise take the nearest endpoint of a DIFFERENT way within
        BRIDGE_APPROACH_MAX_GAP_M that lies inside the
        BRIDGE_APPROACH_ALIGN cone around the bridge heading, and
      * append a two-point ground way of the bridge's own width there.

    Connectors are appended after ``clean_roads`` so the 8 m micro-stub filter
    does not eat a 4 m abutment-to-curb joint. Returns ``(roads, connectors)``.
    """
    pts, index, cell = _endpoint_index(roads)
    connectors = []
    for ri, road in enumerate(roads):
        if not is_bridge_way(road) or is_tunnel_way(road):
            continue
        wpts = road.get("pts") or []
        if len(wpts) < 2:
            continue
        width = float(road.get("w", 10.0))
        for at_start in (True, False):
            ax, az = (float(wpts[0][0]), float(wpts[0][1])) if at_start \
                else (float(wpts[-1][0]), float(wpts[-1][1]))
            nx, nz = (float(wpts[1][0]), float(wpts[1][1])) if at_start \
                else (float(wpts[-2][0]), float(wpts[-2][1]))
            hx, hz = ax - nx, az - nz      # heading pointing OFF the bridge
            hlen = math.hypot(hx, hz)
            if hlen < 1e-6:
                continue
            hx, hz = hx / hlen, hz / hlen
            near = _endpoints_within(pts, index, cell, ax, az,
                                     BRIDGE_APPROACH_TOL_M)
            if any(rj != ri for _, _, _, rj in near):
                continue
            best = None
            for d, ex, ez, rj in _endpoints_within(
                    pts, index, cell, ax, az, BRIDGE_APPROACH_MAX_GAP_M):
                if rj == ri or d < BRIDGE_APPROACH_TOL_M:
                    continue
                align = ((ex - ax) * hx + (ez - az) * hz) / d
                # A short joint is a gap in the asphalt, not a turn: accept it
                # unless it doubles back. A long one must run along the deck
                # heading, or it is a different road passing nearby.
                need = (BRIDGE_APPROACH_SHORT_ALIGN
                        if d <= BRIDGE_APPROACH_SHORT_M
                        else BRIDGE_APPROACH_ALIGN)
                if align < need:
                    continue
                score = d - 12.0 * align   # near + straight wins
                if best is None or score < best[0]:
                    best = (score, ex, ez, align, d)
            if best is None:
                continue
            _, ex, ez, align, d = best
            connectors.append({
                "w": width,
                "pts": canonicalize([[ax, az], [ex, ez]]),
                "_len": d,
                "_w": width,
                "_approach": round(d, 1),
            })
    if connectors:
        gaps = [c["_len"] for c in connectors]
        print(f"[roads] {len(connectors)} dangling bridge abutments bridged "
              f"with a ground approach ramp "
              f"({min(gaps):.1f}-{max(gaps):.1f} m, "
              f"max {BRIDGE_APPROACH_MAX_GAP_M:.0f} m)")
    return roads + connectors, connectors


# ---------------------------------------------------------------------------
# Grids
# ---------------------------------------------------------------------------

class Grid:
    """Pixel-centre mapping identical to dem.js / bake_river_sdf.py."""

    def __init__(self, x_min, x_max, z_min, z_max, width, height):
        self.x_min = float(x_min)
        self.x_max = float(x_max)
        self.z_min = float(z_min)
        self.z_max = float(z_max)
        self.w = int(width)
        self.h = int(height)
        self.sx = (self.x_max - self.x_min) / (self.w - 1)
        self.sz = (self.z_max - self.z_min) / (self.h - 1)
        self.xs = [self.x_min + i * self.sx for i in range(self.w)]
        self.zs = [self.z_min + j * self.sz for j in range(self.h)]

    @property
    def texel_m(self):
        return max(self.sx, self.sz)

    def ix(self, x):
        return int(round((x - self.x_min) / self.sx))

    def jz(self, z):
        return int(round((z - self.z_min) / self.sz))

    def bounds(self):
        return {"xMin": self.x_min, "xMax": self.x_max,
                "zMin": self.z_min, "zMax": self.z_max,
                "width": self.w, "height": self.h,
                "pxSizeX": round(self.sx, 4), "pxSizeZ": round(self.sz, 4)}


def new_layer(grid, fill=0.0):
    return array("f", [fill]) * (grid.w * grid.h)


def render_width(road_w, grid, tier):
    """Carriageway width actually stored in A, floored to ~one texel."""
    floor = MIN_RENDER_TEXELS.get(tier, 1.0) * grid.texel_m
    return min(max(road_w, floor), road_w + MIN_RENDER_EXTRA_M.get(tier, 0.0))


# ---------------------------------------------------------------------------
# Road SDF
# ---------------------------------------------------------------------------

def rasterize_road_sdf(grid, segments, label, tier, sdf_range):
    """Bake the UNSIGNED distance to the nearest road centreline.

    For a segment A->B with unit tangent (tx, tz), the perpendicular offset is
    ``|(p - a) x t|``; past either endpoint it is capped by the radial distance
    to that endpoint (round cap), so every polyline rasterises as one
    continuous ribbon with no gaps at vertices.

    The centreline field is the right intermediate: it is strictly continuous
    and monotone everywhere, so the nearest segment is unambiguous and the
    width that segment carries is exact. ``pack_road_sdf`` then turns it into
    the signed distance to the ASPHALT EDGE (``d - halfW``), which keeps that
    continuity (a constant per way is subtracted) while giving the shader one
    boundary value -- 0.5 -- to antialias, exactly like the river SDF.

    The nearest segment wins. Selection is done in EDGE distance
    (``d - halfW``) so a wide carriageway and a thin track are compared by
    the asphalt they actually cover; when the two edges are within
    ``GRAVEL_PAVED_TOL_M`` a paved way beats a gravel/dirt one, so a track
    that merely crosses or runs along a street never repaints the asphalt.
    The unit tangent, the (texel-floored) carriageway width and the
    paved/gravel flag are stored alongside.
    """
    n = grid.w * grid.h
    sdf = new_layer(grid, sdf_range)
    dir_x = new_layer(grid)
    dir_z = new_layer(grid)
    width_m = new_layer(grid)
    gravel = new_layer(grid)

    xs, zs = grid.xs, grid.zs
    w, h = grid.w, grid.h
    x_min, x_max = grid.x_min, grid.x_max
    z_min, z_max = grid.z_min, grid.z_max
    inv_sx = 1.0 / grid.sx
    inv_sz = 1.0 / grid.sz
    nseg = 0
    t0 = time.time()

    for seg in segments:
        ax, az, bx, bz, road_w = seg[:5]
        is_gravel = 1.0 if (len(seg) > 5 and seg[5]) else 0.0
        draw_w = render_width(road_w, grid, tier)
        half_draw = draw_w * 0.5
        half_w = max(1.0, road_w * 0.5)
        reach = half_w + ROAD_SDF_MAX_DIST
        if max(ax, bx) < x_min - reach or min(ax, bx) > x_max + reach:
            continue
        if max(az, bz) < z_min - reach or min(az, bz) > z_max + reach:
            continue
        dx = bx - ax
        dz = bz - az
        l2 = dx * dx + dz * dz
        if l2 < 1e-9:
            continue
        seg_len = math.sqrt(l2)
        inv_l = 1.0 / seg_len
        tx = dx * inv_l
        tz = dz * inv_l
        # Left normal of the tangent; only |s| is kept (unsigned field).
        nx = -tz
        nz = tx

        i0 = int(math.floor((min(ax, bx) - reach - x_min) * inv_sx))
        i1 = int(math.ceil((max(ax, bx) + reach - x_min) * inv_sx))
        j0 = int(math.floor((min(az, bz) - reach - z_min) * inv_sz))
        j1 = int(math.ceil((max(az, bz) + reach - z_min) * inv_sz))
        i0 = 0 if i0 < 0 else i0
        j0 = 0 if j0 < 0 else j0
        i1 = w - 1 if i1 >= w else i1
        j1 = h - 1 if j1 >= h else j1
        if i0 > i1 or j0 > j1:
            continue

        nseg += 1
        for j in range(j0, j1 + 1):
            rz = zs[j] - az
            base = j * w
            for i in range(i0, i1 + 1):
                rx = xs[i] - ax
                along = rx * tx + rz * tz
                if along < 0.0:
                    d = math.hypot(rx, rz)          # round start cap
                elif along > seg_len:
                    d = math.hypot(rx - dx, rz - dz)  # round end cap
                else:
                    s = rx * nx + rz * nz
                    d = s if s >= 0.0 else -s
                k = base + i
                cur_w = width_m[k]
                if cur_w <= 0.0:
                    take = d < sdf[k]
                else:
                    cand_edge = d - half_draw
                    cur_edge = sdf[k] - cur_w * 0.5
                    gap = cand_edge - cur_edge
                    if gap < -GRAVEL_PAVED_TOL_M:
                        take = True
                    elif gap > GRAVEL_PAVED_TOL_M:
                        take = False
                    elif (gravel[k] < 0.5) != (is_gravel < 0.5):
                        # Comparable coverage at an intersection: asphalt wins.
                        take = is_gravel < 0.5
                    else:
                        take = gap < 0.0
                if take:
                    sdf[k] = d
                    dir_x[k] = tx
                    dir_z[k] = tz
                    width_m[k] = draw_w
                    gravel[k] = is_gravel

    print(f"[roads:{label}] {nseg} road segments rasterised in "
          f"{time.time() - t0:.1f}s (min render width "
          f"{MIN_RENDER_TEXELS[tier] * grid.texel_m:.1f} m)")
    return sdf, dir_x, dir_z, width_m, gravel


def pack_road_sdf(sdf, dir_x, dir_z, width_m, gravel, grid, out_path,
                  sdf_range):
    """Pack the SIGNED distance to the asphalt edge into R (0.5 == edge).

    ``edge = d - halfW`` where ``d`` is the rasterised centreline distance and
    ``halfW`` the carriageway half width stored in A: negative on the asphalt,
    0.0 exactly at the edge, positive on the shoulder. The encoding is the
    river convention -- ``clamp(0.5 + 0.5 * edge / range, 0, 1)`` -- so the
    shader decodes both fields with `(r - 0.5) * 2 * range` and can put a
    screen-space derivative (``fwidth``) straight on the boundary.

    The tangent in G/B is written at length 1.0 for paved asphalt and at
    ``GRAVEL_DIR_LEN`` (0.42) for gravel/dirt roads, so the shader reads
    ``length(gb) < 0.65`` as unpaved without a fourth channel or texture.
    """
    n = grid.w * grid.h
    buf = bytearray(n * 4)
    inv_range = 1.0 / max(1e-6, sdf_range)
    on_asphalt = 0
    near_road = 0
    gravel_px = 0
    min_edge = 1e30
    max_edge = -1e30
    for k in range(n):
        d = sdf[k]
        edge = d - width_m[k] * 0.5
        if edge < min_edge:
            min_edge = edge
        if edge > max_edge:
            max_edge = edge
        r = int((clamp(0.5 + 0.5 * edge * inv_range, 0.0, 1.0)) * 255.0 + 0.5)
        is_gravel = gravel[k] > 0.5
        dir_len = GRAVEL_DIR_LEN if is_gravel else 1.0
        g = int((clamp(dir_x[k] * dir_len * 0.5 + 0.5, 0.0, 1.0)) * 255.0 + 0.5)
        b = int((clamp(dir_z[k] * dir_len * 0.5 + 0.5, 0.0, 1.0)) * 255.0 + 0.5)
        a = int((clamp(width_m[k] / ROAD_WIDTH_MAX_M, 0.0, 1.0)) * 255.0 + 0.5)
        if edge < 0.0:
            on_asphalt += 1
            if is_gravel:
                gravel_px += 1
        if d < sdf_range:
            near_road += 1
        o = k * 4
        buf[o] = r
        buf[o + 1] = g
        buf[o + 2] = b
        buf[o + 3] = a
    Image.frombytes("RGBA", (grid.w, grid.h), bytes(buf)).save(
        out_path, format="PNG", optimize=True)
    return on_asphalt, near_road, min_edge, max_edge, gravel_px


# ---------------------------------------------------------------------------
# City bump + urban mask + night lights
# ---------------------------------------------------------------------------

def stamp_buildings(grid, buildings, bump, urban, night, height_max_m):
    """Slab-stamp every FBLD footprint into the three float layers."""
    w, h = grid.w, grid.h
    x0, z0 = grid.x_min, grid.z_min
    inv_sx, inv_sz = 1.0 / grid.sx, 1.0 / grid.sz
    xs, zs = grid.xs, grid.zs
    height_max = max(1.0, float(height_max_m))
    inside_px = 0
    halo_px = 0
    t0 = time.time()
    inv_bump = 1.0 / BUMP_HALO_M
    inv_urban = 1.0 / URBAN_HALO_M
    inv_glow = 1.0 / BUILDING_GLOW_M
    inv_core = 1.0 / BUILDING_CORE_M

    for x, z, bw, bd, bh, rot in buildings:
        c = math.cos(rot)
        s = math.sin(rot)
        hw = bw * 0.5
        hd = bd * 0.5
        hnorm = clamp(bh / height_max, 0.0, 1.0)
        reach = URBAN_HALO_M + 0.5 * math.hypot(bw, bd)
        i0 = int(math.floor((x - reach - x0) * inv_sx))
        i1 = int(math.ceil((x + reach - x0) * inv_sx))
        j0 = int(math.floor((z - reach - z0) * inv_sz))
        j1 = int(math.ceil((z + reach - z0) * inv_sz))
        i0 = 0 if i0 < 0 else i0
        j0 = 0 if j0 < 0 else j0
        i1 = w - 1 if i1 >= w else i1
        j1 = h - 1 if j1 >= h else j1
        if i0 > i1 or j0 > j1:
            continue

        # A taller footprint reads slightly hotter at night.
        core_peak = 0.90 + 0.10 * hnorm
        amb_peak = BUILDING_GLOW_PEAK * (0.75 + 0.25 * hnorm)

        for j in range(j0, j1 + 1):
            dz = zs[j] - z
            base = j * w
            for i in range(i0, i1 + 1):
                dx = xs[i] - x
                # Inverse of Three.js Euler(0, rot, 0) from buildings.js:
                #   wx = x + su*cos + sv*sin ; wz = z - su*sin + sv*cos
                a = dx * c - dz * s
                b = dx * s + dz * c
                ex = abs(a) - hw
                ez = abs(b) - hd
                k = base + i
                if ex <= 0.0 and ez <= 0.0:
                    # Inside the footprint: full urban mask, roof bump, core.
                    if urban[k] < 1.0:
                        urban[k] = 1.0
                    if bump[k] < hnorm:
                        bump[k] = hnorm
                    if night[k] < core_peak:
                        night[k] = core_peak
                    inside_px += 1
                    continue
                ox = ex if ex > 0.0 else 0.0
                oz = ez if ez > 0.0 else 0.0
                dist = math.sqrt(ox * ox + oz * oz)
                if dist >= URBAN_HALO_M:
                    continue
                halo_px += 1
                # Town-core halo: 1 at the wall, smoothly fading outward.
                gv = (1.0 - dist * inv_urban) ** 1.6
                if urban[k] < gv:
                    urban[k] = gv
                # Roof relief only very near the wall so it stays crisp.
                if dist < BUMP_HALO_M:
                    bv = hnorm * (1.0 - dist * inv_bump)
                    if bump[k] < bv:
                        bump[k] = bv
                # Dual-scale night light: a bright quadratic core within a
                # couple of metres of the wall, plus a wide, faint ambient
                # wash so the village still reads from 20 km out.
                q = dist * inv_core
                core = core_peak / (1.0 + q * q)
                amb = 0.0
                if dist < BUILDING_GLOW_M:
                    t = 1.0 - dist * inv_glow
                    amb = amb_peak * t * t
                v = core if core > amb else amb
                if night[k] < v:
                    night[k] = v

    print(f"[city] {len(buildings)} buildings stamped "
          f"({inside_px} footprint px, {halo_px} halo px) in "
          f"{time.time() - t0:.1f}s")


def stamp_road_lights(grid, segments, night, road_mask):
    """Continuous warm streetlight ribbons + the A-channel road-density mask.

    ``road_mask`` may be None when the pass only adds light (bridge decks are
    lit at night but their asphalt stays 3D in roadnet.js).
    """
    w, h = grid.w, grid.h
    x0, z0 = grid.x_min, grid.z_min
    inv_sx, inv_sz = 1.0 / grid.sx, 1.0 / grid.sz
    xs, zs = grid.xs, grid.zs
    nseg = 0
    t0 = time.time()
    inv_core = 1.0 / ROAD_CORE_M
    inv_glow = 1.0 / ROAD_GLOW_M

    for seg in segments:
        ax, az, bx, bz, road_w = seg[:5]
        gravel = seg[5] if len(seg) > 5 else 0
        if gravel:
            continue          # no street lighting on a raw dirt track
        half_w = max(1.0, road_w * 0.5)
        glow = ROAD_GLOW_M
        # Wider classes are lit brighter and carry their ramp further. The
        # divisor spans the real Slovenian carriageway range (4 m service ..
        # 10 m trunk), not the old 7..22 m import widths.
        strength = 0.62 + 0.30 * clamp((road_w - 4.0) / 6.0, 0.0, 1.0)
        amb_peak = ROAD_GLOW_PEAK * (0.70 + 0.30 * strength)
        reach = half_w + glow
        if max(ax, bx) < x0 - reach or min(ax, bx) > grid.x_max + reach:
            continue
        if max(az, bz) < z0 - reach or min(az, bz) > grid.z_max + reach:
            continue
        dx = bx - ax
        dz = bz - az
        l2 = dx * dx + dz * dz
        if l2 < 1e-9:
            continue
        inv_l2 = 1.0 / l2

        i0 = int(math.floor((min(ax, bx) - reach - x0) * inv_sx))
        i1 = int(math.ceil((max(ax, bx) + reach - x0) * inv_sx))
        j0 = int(math.floor((min(az, bz) - reach - z0) * inv_sz))
        j1 = int(math.ceil((max(az, bz) + reach - z0) * inv_sz))
        i0 = 0 if i0 < 0 else i0
        j0 = 0 if j0 < 0 else j0
        i1 = w - 1 if i1 >= w else i1
        j1 = h - 1 if j1 >= h else j1
        if i0 > i1 or j0 > j1:
            continue

        nseg += 1
        for j in range(j0, j1 + 1):
            pz = zs[j]
            base = j * w
            for i in range(i0, i1 + 1):
                px = xs[i]
                t = ((px - ax) * dx + (pz - az) * dz) * inv_l2
                if t < 0.0:
                    t = 0.0
                elif t > 1.0:
                    t = 1.0
                ex = px - (ax + t * dx)
                ez = pz - (az + t * dz)
                d = math.sqrt(ex * ex + ez * ez) - half_w
                k = base + i
                if d <= 0.0:
                    if night[k] < strength:
                        night[k] = strength
                    if road_mask is not None and road_mask[k] < 1.0:
                        road_mask[k] = 1.0
                    continue
                if road_mask is not None and d < ROAD_MASK_M:
                    mv = 1.0 - d / ROAD_MASK_M
                    if road_mask[k] < mv:
                        road_mask[k] = mv
                # Same dual scale as the buildings: a tight core on the lamp
                # line (1-2 m past the asphalt edge) and a wide ambient wash.
                q = d * inv_core
                core = strength / (1.0 + q * q)
                v = core
                if d < glow:
                    u = 1.0 - d * inv_glow
                    amb = amb_peak * u * u
                    if amb > v:
                        v = amb
                if night[k] < v:
                    night[k] = v

    print(f"[city] {nseg} road light ribbons stamped"
          f"{' (+ road mask)' if road_mask is not None else ''} in "
          f"{time.time() - t0:.1f}s")


def stamp_airports(grid, airports, night):
    """Soft apron / approach glow around every configured airfield."""
    if not airports:
        return
    w, h = grid.w, grid.h
    x0, z0 = grid.x_min, grid.z_min
    inv_sx, inv_sz = 1.0 / grid.sx, 1.0 / grid.sz
    xs, zs = grid.xs, grid.zs
    stamped = 0

    for ap in airports:
        if "x" not in ap or "z" not in ap:
            continue
        cx = float(ap["x"])
        cz = float(ap["z"])
        length = float(ap.get("length", 1200.0))
        rwy_w = float(ap.get("width", 30.0))
        yaw = math.radians(float(ap.get("heading", 0.0)))
        along = length * 0.5 + 900.0
        across = max(rwy_w * 10.0, 650.0)
        if (cx + across < grid.x_min or cx - across > grid.x_max
                or cz + across < grid.z_min or cz - across > grid.z_max):
            continue
        ux, uz = math.cos(yaw), -math.sin(yaw)
        vx, vz = -uz, ux
        i0 = int(math.floor((cx - across - x0) * inv_sx))
        i1 = int(math.ceil((cx + across - x0) * inv_sx))
        j0 = int(math.floor((cz - across - z0) * inv_sz))
        j1 = int(math.ceil((cz + across - z0) * inv_sz))
        i0 = 0 if i0 < 0 else i0
        j0 = 0 if j0 < 0 else j0
        i1 = w - 1 if i1 >= w else i1
        j1 = h - 1 if j1 >= h else j1
        if i0 > i1 or j0 > j1:
            continue
        stamped += 1
        for j in range(j0, j1 + 1):
            dz = zs[j] - cz
            base = j * w
            for i in range(i0, i1 + 1):
                dx = xs[i] - cx
                u = (dx * ux + dz * uz) / along
                v = (dx * vx + dz * vz) / across
                q = u * u + v * v
                if q >= 1.0:
                    continue
                glow = 0.42 * (1.0 - math.sqrt(q)) ** 1.4
                k = base + i
                if night[k] < glow:
                    night[k] = glow

    if stamped:
        print(f"[city] {stamped} airport apron glows stamped")


def pack_city_night(grid, bump, urban, night, road_mask, out_path, label):
    n = grid.w * grid.h
    buf = bytearray(n * 4)
    night_bytes = bytearray(n)
    bump_px = urban_px = night_px = 0
    max_night = 0
    for k in range(n):
        rv = clamp(bump[k], 0.0, 1.0)
        gv = clamp(urban[k], 0.0, 1.0)
        bv = clamp(night[k], 0.0, 1.0)
        av = gv if gv > road_mask[k] else road_mask[k]
        if rv > 0.02:
            bump_px += 1
        if gv > 0.05:
            urban_px += 1
        if bv > max_night:
            max_night = bv
        if bv > 0.05:
            night_px += 1
        o = k * 4
        buf[o] = int(rv * 255.0 + 0.5)
        buf[o + 1] = int(gv * 255.0 + 0.5)
        nb = int(bv * 255.0 + 0.5)
        buf[o + 2] = nb
        buf[o + 3] = int(clamp(av, 0.0, 1.0) * 255.0 + 0.5)
        night_bytes[k] = nb

    # Bloom the night channel in WORLD metres, not texels, so the regional map
    # and the HD inset bloom by the same distance on the ground. The dual-scale
    # falloff above already carries the gradient; this only softens texel steps.
    blur_px = NIGHT_BLUR_M / grid.texel_m
    if blur_px >= 0.35:
        blurred = Image.frombytes(
            "L", (grid.w, grid.h), bytes(night_bytes)).filter(
                ImageFilter.GaussianBlur(radius=blur_px))
        for k, v in enumerate(blurred.tobytes()):
            buf[k * 4 + 2] = v

    Image.frombytes("RGBA", (grid.w, grid.h), bytes(buf)).save(
        out_path, format="PNG", optimize=True)
    return bump_px, urban_px, night_px, max_night


# ---------------------------------------------------------------------------
# DEM: 16-bit RG elevation grid (same encoding as src/world/dem.js)
# ---------------------------------------------------------------------------

class Dem:
    """A 16-bit RG-encoded elevation grid with world-space bounds."""

    def __init__(self, path, grid, x_min, x_max, z_min, z_max, offset, scale):
        self.path = path
        self.grid = int(grid)
        self.x_min, self.x_max = float(x_min), float(x_max)
        self.z_min, self.z_max = float(z_min), float(z_max)
        self.offset, self.scale = float(offset), float(scale)
        self.span_x = self.x_max - self.x_min
        self.span_z = self.z_max - self.z_min
        self.px_x = self.span_x / (self.grid - 1)
        self.px_z = self.span_z / (self.grid - 1)
        self.pixel_m = max(self.px_x, self.px_z)

        img = Image.open(path)
        if img.mode != "RGB":
            img = img.convert("RGB")
        if img.size != (self.grid, self.grid):
            raise SystemExit(f"{path}: got {img.size}, "
                             f"expected {self.grid}x{self.grid}")

        raw = img.tobytes()  # RGB RGB ... row-major, row 0 = zMin
        n = self.grid * self.grid
        # Pack R (high byte) and G (low byte) into native uint16.
        buf = bytearray(2 * n)
        buf[0::2] = raw[1::3]  # low byte first (little-endian friendly)
        buf[1::2] = raw[0::3]  # high byte
        vals = array("H")
        vals.frombytes(bytes(buf))
        if sys.byteorder == "big":
            vals.byteswap()
        self.vals = vals
        self.out = array("H", vals)
        self.raw = raw  # keep for the untouched blue channel

    def elev(self, idx):
        return self.offset + self.vals[idx] / self.scale

    def contains(self, x, z):
        return (self.x_min <= x <= self.x_max) and (self.z_min <= z <= self.z_max)

    def sample(self, x, z):
        """Bilinear elevation in metres at world (x, z), or None if outside."""
        if not self.contains(x, z):
            return None
        g = self.grid
        u = (x - self.x_min) / self.span_x * (g - 1)
        v = (z - self.z_min) / self.span_z * (g - 1)
        u = min(max(u, 0.0), g - 1.0)
        v = min(max(v, 0.0), g - 1.0)
        i0 = int(math.floor(u))
        j0 = int(math.floor(v))
        i1 = min(i0 + 1, g - 1)
        j1 = min(j0 + 1, g - 1)
        fx = u - i0
        fy = v - j0
        row0 = j0 * g
        row1 = j1 * g
        vals = self.vals
        v00 = vals[row0 + i0]
        v10 = vals[row0 + i1]
        v01 = vals[row1 + i0]
        v11 = vals[row1 + i1]
        top = v00 + (v10 - v00) * fx
        bot = v01 + (v11 - v01) * fx
        return self.offset + (top + (bot - top) * fy) / self.scale

    def encode(self):
        """Write the (rewritten) grid back, keeping the blue channel."""
        g = self.grid
        tmp = self.out.tobytes()  # native byte order, [low, high] on LE
        if sys.byteorder != "big":
            hi, lo = tmp[1::2], tmp[0::2]
        else:
            hi, lo = tmp[0::2], tmp[1::2]
        raw = bytearray(self.raw)
        raw[0::3] = hi
        raw[1::3] = lo
        Image.frombytes("RGB", (g, g), bytes(raw)).save(
            self.path, format="PNG", optimize=True)


def load_dems(media_dir, meta):
    outer = Dem(
        os.path.join(media_dir, "vipava_dem.png"),
        int(meta["grid"]),
        -float(meta["sizeM"]) * 0.5,
        float(meta["sizeM"]) * 0.5,
        -float(meta["sizeM"]) * 0.5,
        float(meta["sizeM"]) * 0.5,
        float(meta["offset"]),
        float(meta["scale"]),
    )
    hd = meta["hd"]
    inset = Dem(
        os.path.join(media_dir, os.path.basename(hd.get("url", "vipava_dem_hd.png"))),
        int(hd["grid"]),
        float(hd["xMin"]),
        float(hd["xMax"]),
        float(hd["zMin"]),
        float(hd["zMax"]),
        float(hd["offset"]),
        float(hd["scale"]),
    )
    return outer, inset


def resample(pts, step):
    """Evenly resample a polyline every `step` metres, keeping both ends."""
    out = [pts[0]]
    prev = pts[0]
    since = 0.0
    for p in pts[1:]:
        seg = math.hypot(p[0] - prev[0], p[1] - prev[1])
        if seg <= 1e-6:
            continue
        d = step - since
        while d <= seg:
            t = d / seg
            out.append([prev[0] + (p[0] - prev[0]) * t,
                        prev[1] + (p[1] - prev[1]) * t])
            d += step
        since = seg - (d - step)
        prev = p
    if math.hypot(prev[0] - out[-1][0], prev[1] - out[-1][1]) > 1.0:
        out.append([prev[0], prev[1]])
    return out


def smooth_series(values, window):
    n = len(values)
    if n < 3 or window <= 1:
        return list(values)
    half = window // 2
    out = [0.0] * n
    for i in range(n):
        lo = max(0, i - half)
        hi = min(n - 1, i + half)
        out[i] = sum(values[lo:hi + 1]) / (hi - lo + 1)
    return out


def road_profile(pts, height_at, half_width_m):
    """[(x, z, levelY, halfWidth)] along one way, smoothed so the grade is
    drivable. The level is sampled on the centreline only: the rasteriser then
    lays that one height across the whole carriageway."""
    samples = resample([[float(p[0]), float(p[1])] for p in pts], FLATTEN_STEP_M)
    hs = [height_at(x, z) for x, z in samples]
    if any(h is None for h in hs):
        known = [h for h in hs if h is not None]
        if not known:
            return None
        fill = known[0]
        hs = [h if h is not None else fill for h in hs]
    raw = list(hs)
    hs = smooth_series(hs, FLATTEN_SMOOTH)
    # Pull the two ends back to their unsmoothed DEM value: consecutive OSM
    # ways share a node, and both must derive the *same* level there or every
    # way boundary becomes a step in the road surface.
    n = len(hs)
    raw_w = [0.0] * n
    span = float(max(1, FLATTEN_END_BLEND))
    for i in range(min(FLATTEN_END_BLEND, n)):
        w = 1.0 - i / span
        if w > raw_w[i]:
            raw_w[i] = w
        if w > raw_w[n - 1 - i]:
            raw_w[n - 1 - i] = w
    for i in range(n):
        if raw_w[i] > 0.0:
            hs[i] = hs[i] + (raw[i] - hs[i]) * raw_w[i]
    return [(samples[i][0], samples[i][1], hs[i], half_width_m)
            for i in range(n)]


def wet_mask(dem, water, dilate_px):
    """1-bit mask of river beds / lakes / sea that must never be *filled*."""
    g = dem.grid
    img = Image.new("L", (g, g), 0)
    draw = ImageDraw.Draw(img)
    pxx, pxz = dem.px_x, dem.px_z

    def to_px(x, z):
        return ((x - dem.x_min) / pxx, (z - dem.z_min) / pxz)

    for river in (water.get("rivers") or []):
        pts = river.get("pts") or []
        if len(pts) < 2:
            continue
        w_m = float(river.get("w", 15.0)) + 2.0 * FLATTEN_RIVER_KEEPOUT_M
        width = max(1, int(round(w_m / dem.pixel_m)))
        px = [to_px(float(p[0]), float(p[1])) for p in pts
              if isinstance(p, (list, tuple)) and len(p) >= 2]
        if len(px) >= 2:
            draw.line(px, fill=255, width=width, joint="curve")
    for lake in (water.get("lakes") or []):
        px = [to_px(float(p[0]), float(p[1])) for p in lake
              if isinstance(p, (list, tuple)) and len(p) >= 2]
        if len(px) >= 3:
            draw.polygon(px, fill=255)
    if dilate_px > 0:
        img = img.filter(ImageFilter.MaxFilter(2 * int(dilate_px) + 1))
    return img.tobytes()


def flatten_dem(dem, profiles, label, water, airports, fade_box=None):
    """Lay the paved network level across its width with a cosine embankment."""
    g = dem.grid
    ox, oz = dem.x_min, dem.z_min
    pxx, pxz = dem.px_x, dem.px_z
    offset, scale = dem.offset, dem.scale
    vals, out = dem.vals, dem.out
    keep2 = FLATTEN_AIRPORT_KEEPOUT_M * FLATTEN_AIRPORT_KEEPOUT_M
    wet = wet_mask(dem, water or {}, 1 if dem.pixel_m < 40.0 else 0)

    weight = array("f", [0.0]) * (g * g)
    segments = 0
    touched = 0
    clamped = 0
    t0 = time.time()

    fx_min = fx_max = fz_min = fz_max = 0.0
    inv_fade = 1.0 / FLATTEN_BORDER_FADE_M
    if fade_box is not None:
        fx_min, fx_max, fz_min, fz_max = fade_box

    for profile in profiles:
        if len(profile) < 2:
            continue
        for k in range(len(profile) - 1):
            x0, z0, h0, w0 = profile[k]
            x1, z1, h1, w1 = profile[k + 1]
            # Corridor: level across the carriageway (plus a shoulder and a
            # partial texel, so the DEM's own bilinear tap sits inside the flat
            # zone), then a cosine embankment. At the regional resolution the
            # corridor must be a texel or two wide or the blend degenerates
            # into a one-pixel cliff.
            half_w = max(w0, w1)
            r_in = half_w + max(FLATTEN_SHOULDER_M, dem.pixel_m * 0.65)
            r_out = r_in + max(FLATTEN_BLEND_M, dem.pixel_m * 2.5)
            inv_blend = 1.0 / max(1e-6, r_out - r_in)
            r_out2 = r_out * r_out

            seg_dx = x1 - x0
            seg_dz = z1 - z0
            seg_len2 = seg_dx * seg_dx + seg_dz * seg_dz
            if seg_len2 <= 1e-9:
                continue
            inv_len2 = 1.0 / seg_len2

            i0 = int(math.floor((min(x0, x1) - r_out - ox) / pxx)) - 1
            i1 = int(math.ceil((max(x0, x1) + r_out - ox) / pxx)) + 1
            j0 = int(math.floor((min(z0, z1) - r_out - oz) / pxz)) - 1
            j1 = int(math.ceil((max(z0, z1) + r_out - oz) / pxz)) + 1
            i0 = max(0, i0)
            j0 = max(0, j0)
            i1 = min(g - 1, i1)
            j1 = min(g - 1, j1)
            if i0 > i1 or j0 > j1:
                continue
            segments += 1

            for j in range(j0, j1 + 1):
                pz = oz + j * pxz
                row = j * g
                for i in range(i0, i1 + 1):
                    px = ox + i * pxx
                    dx = px - x0
                    dz = pz - z0
                    d2 = dx * dx + dz * dz
                    if d2 > r_out2:
                        continue
                    d = math.sqrt(d2)
                    if d <= r_in:
                        wgt = 1.0
                    else:
                        wgt = 0.5 + 0.5 * math.cos(math.pi * (d - r_in) * inv_blend)
                    if fade_box is not None:
                        # Never leave a flattening step on the HD inset border:
                        # dem.js blends the two DEMs there, so both tiers must
                        # fade to zero on the same ring (0 at the border,
                        # growing outward and inward alike).
                        edge = min(px - fx_min, fx_max - px, pz - fz_min,
                                   fz_max - pz)
                        wgt *= smoothstep((edge if edge >= 0.0 else -edge)
                                          * inv_fade)

                    idx = row + i
                    if wgt <= weight[idx]:
                        continue
                    old_h = offset + vals[idx] / scale
                    if old_h <= FLATTEN_SEA_EPS_M:
                        continue
                    t = (dx * seg_dx + dz * seg_dz) * inv_len2
                    t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
                    # Level across the carriageway: the target depends only on
                    # the station along the way, never on the lateral offset.
                    target = h0 + (h1 - h0) * t
                    dev = target - old_h
                    if dev > FLATTEN_MAX_LIFT_M:
                        target = old_h + FLATTEN_MAX_LIFT_M
                        clamped += 1
                    elif dev < -FLATTEN_MAX_LIFT_M:
                        target = old_h - FLATTEN_MAX_LIFT_M
                        clamped += 1
                    # Never fill a river bed, a lake or an airfield pad.
                    if target > old_h and wet[idx]:
                        continue
                    for ax, az in airports:
                        ex = px - ax
                        ez = pz - az
                        if ex * ex + ez * ez < keep2:
                            target = old_h
                            break
                    new_h = old_h + (target - old_h) * wgt
                    weight[idx] = wgt
                    v = int(round((new_h - offset) * scale))
                    if v < 0:
                        v = 0
                    elif v > 65535:
                        v = 65535
                    if v != out[idx]:
                        touched += 1
                    out[idx] = v

    print(f"[dem:{label}] {segments} centreline segments flattened, "
          f"{touched} px rewritten ({clamped} clamped at "
          f"+-{FLATTEN_MAX_LIFT_M:.0f} m) in {time.time() - t0:.1f}s")
    return touched


def flatten_dems(media_dir, media_meta, cfg, roads, water):
    """Flatten both DEM tiers under the paved network (motorway .. tertiary)."""
    paved = [r for r in roads
             if not is_bridge_way(r)
             and not is_tunnel_way(r)
             and float(r.get("w", 0.0)) >= FLATTEN_MIN_WIDTH_M]
    if not paved:
        print("[dem] no paved roads to flatten")
        return
    hd_meta = media_meta["hd"]
    outer, inset = load_dems(media_dir, media_meta)
    airports = [(float(a["x"]), float(a["z"])) for a in
                (media_meta.get("airports") or cfg.get("airports") or [])
                if "x" in a and "z" in a]

    def hd_height_at(x, z):
        h = inset.sample(x, z)
        if h is not None:
            return h
        return outer.sample(x, z)

    def reg_height_at(x, z):
        return outer.sample(x, z)

    profiles_hd = [p for p in (road_profile(r["pts"], hd_height_at,
                                            float(r.get("w", 10.0)) * 0.5)
                               for r in paved) if p]
    profiles_reg = [p for p in (road_profile(r["pts"], reg_height_at,
                                             float(r.get("w", 10.0)) * 0.5)
                                for r in paved) if p]

    hd_box = (inset.x_min, inset.x_max, inset.z_min, inset.z_max)
    flatten_dem(inset, profiles_hd, "hd", water, airports, fade_box=hd_box)
    # The regional tier fades on the same ring so the seam blend in dem.js
    # never mixes a flattened HD sample with an unflattened regional one.
    flatten_dem(outer, profiles_reg, "regional", water, airports,
                fade_box=hd_box)
    inset.encode()
    outer.encode()
    print(f"[dem] flattened {len(paved)} paved ways across both DEM tiers "
          f"(blend {FLATTEN_BLEND_M:.0f} m, "
          f"{len(airports)} airfield keepouts)")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="Bake road SDFs, city night-light maps and DEM road "
                    "flattening for a theatre grid config.")
    parser.add_argument("--config", default=DEFAULT_CONFIG,
                        help=f"theatre grid JSON (default {DEFAULT_CONFIG})")
    parser.add_argument("--flatten-dem", dest="flatten_dem", action="store_true",
                        default=True, help="flatten the DEM under paved roads "
                                           "(default on)")
    parser.add_argument("--no-flatten-dem", dest="flatten_dem",
                        action="store_false", help="leave the DEM untouched")
    parser.add_argument("--city-hd", dest="city_hd", action="store_true",
                        default=True,
                        help="also bake the 4096 city/night map (default on)")
    parser.add_argument("--no-city-hd", dest="city_hd", action="store_false",
                        help="skip the 4096 city/night map")
    args = parser.parse_args()

    t_start = time.time()
    cfg = load_config(args.config)
    theatre_id = cfg["id"]
    out_dir = resolve_path(cfg["outDir"])
    os.makedirs(out_dir, exist_ok=True)

    pbfs_cached = _cached_pbfs("roads")
    if pbfs_cached:
        print(f"[roads:pbf] {len(pbfs_cached)} cached Geofabrik .osm.pbf -> "
              f"offline road extraction (no Overpass)")

    size_m = float(cfg["sizeM"])
    half = size_m * 0.5
    hd = cfg["hdBox"]
    hd_box = (float(hd["xMin"]), float(hd["xMax"]),
              float(hd["zMin"]), float(hd["zMax"]))
    start = cfg.get("stages", {})
    sdf_range = float(start.get("roadSdfRangeM", ROAD_SDF_MAX_DIST))
    height_max_m = float(start.get("cityHeightMaxM", 30.0))

    roads = load_roads(os.path.join(out_dir, f"{theatre_id}_osm.json"))
    major_roads = roads
    local_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_local_roads.json"))
    local_roads = fetch_local_roads(cfg, local_cache)
    link_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_link_roads.json"))
    link_roads, local_tunnel_ways = fetch_link_roads(cfg, link_cache)
    # primary/secondary are fetched separately: the imported payload is missing
    # long stretches of the regional network, and neither class was ever in the
    # HD local set, so nothing filled them in.
    regional_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_regional_roads.json"))
    regional_roads = fetch_regional_roads(cfg, regional_cache)
    # Gravel / dirt tracks and unpaved-surface local roads. They ride in the
    # same SDF: paved asphalt still wins where the two overlap.
    gravel_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_gravel_roads.json"))
    gravel_roads = fetch_gravel_roads(cfg, gravel_cache)
    # The v1 local cache predates tunnel bookkeeping; the tunnel-only fetch just
    # made retagging it possible without re-downloading the whole network.
    local_roads, retagged_tunnels = mark_local_tunnels(local_roads,
                                                      local_tunnel_ways)
    # Real Slovenian carriageways: the payloads carry only the old import
    # widths (22 m motorway, 16 m trunk, 13 m primary, ...), so every way is
    # clamped to its class width before it can shape the SDF or the DEM
    # corridor. Ways under a tunnel bore are dropped here, before dedupe, so a
    # bore can neither paint asphalt on the ridge nor shadow the real road.
    raw_roads, width_counts, tunnel_ways = remap_road_widths(
        major_roads + local_roads + link_roads + regional_roads + gravel_roads)
    if tunnel_ways:
        print(f"[roads] {tunnel_ways} tunnel=yes ways skipped from the road "
              f"SDF and the DEM flatten pass")
    print("[roads] widths -> " + ", ".join(
        f"{wk:g} m x{cnt}" for wk, cnt in sorted(width_counts.items(),
                                                key=lambda kv: -kv[0])))
    roads, clean_stats = clean_roads(raw_roads)
    # A `bridge=yes` way that stops at its abutment has no asphalt between the
    # deck and the street it serves; synthesise that missing ground ramp.
    roads, approach_ramps = add_bridge_approaches(roads)
    bridges = bridge_count(roads)
    ground_segments = list(iter_segments(roads, want_bridges=False))
    bridge_segments = list(iter_segments(roads, want_bridges=True))
    # Bridge ways DO go into the ground road SDF. roadnet.js lifts only the
    # real crossing span onto a 3D deck; the rest of a `bridge=yes` way (the
    # approach ramps up to the abutments) is ordinary ground asphalt. Dropping
    # the whole way left 30-50 m of unpaved gap at every overpass approach, so
    # the deck appeared to float off the end of the road. The rasteriser keeps
    # the nearest centreline and breaks exact ties in favour of the wider
    # carriageway, so a deck crossing a wider road below never overrides the
    # road it crosses. Over water the terrain shader still masks the baked
    # asphalt (`rwDry`: sea + baked river sheet), so no ground ribbon shows
    # through a river crossing and the deck is never doubled.
    sdf_segments = ground_segments + bridge_segments
    gravel_segments = sum(1 for seg in sdf_segments if len(seg) > 5 and seg[5])
    gravel_kept = sum(1 for road in roads if road.get("gravel"))
    print(f"[roads] {theatre_id}: {len(major_roads)} imported + "
          f"{len(local_roads)} local + {len(link_roads)} ramp/service + "
          f"{len(regional_roads)} regional + {len(gravel_roads)} gravel/dirt "
          f"OSM ways -> {clean_stats['kept']} kept "
          f"({clean_stats['short']} stubs < {MIN_WAY_LEN_M:.0f} m dropped, "
          f"{clean_stats['duplicate']} duplicates dropped) -> "
          f"{len(ground_segments)} ground + {len(bridge_segments)} bridge "
          f"segments in the road SDF ({bridges} bridge ways, decks stay 3D, "
          f"{len(approach_ramps)} synthetic approach ramps, "
          f"{gravel_segments} gravel/dirt segments from {gravel_kept} ways)")
    if local_roads:
        label_of = {v: k for k, v in LOCAL_ROAD_WIDTHS.items()}
        counts = {}
        for road in local_roads:
            key = road_width_m(road)
            counts[key] = counts.get(key, 0) + 1
        print("[roads:local] " + ", ".join(
            f"{label_of.get(wk, '?')} ({wk:g} m): {cnt}"
            for wk, cnt in sorted(counts.items(), key=lambda kv: -kv[0])))
        local_bridges = bridge_count(local_roads)
        if local_bridges:
            print(f"[roads:local] {local_bridges} bridge ways among them "
                  f"(approaches baked into the SDF, decks stay 3D)")
    if link_roads:
        counts = {}
        for road in link_roads:
            cls = road_class_of(road) or "service"
            counts[cls] = counts.get(cls, 0) + 1
        print("[roads:link] " + ", ".join(
            f"{cls} ({ROAD_CLASS_WIDTH_M.get(cls, 0.0):g} m): {cnt}"
            for cls, cnt in sorted(counts.items(),
                                   key=lambda kv: (-kv[1], kv[0]))))
        link_bridges = bridge_count(link_roads)
        if link_bridges:
            print(f"[roads:link] {link_bridges} bridge ways among the ramps "
                  f"(approaches baked into the SDF, decks stay 3D)")
    if regional_roads:
        counts = {}
        for road in regional_roads:
            cls = road_class_of(road) or "other"
            counts[cls] = counts.get(cls, 0) + 1
        print("[roads:regional] " + ", ".join(
            f"{cls} ({ROAD_CLASS_WIDTH_M.get(cls, 0.0):g} m): {cnt}"
            for cls, cnt in sorted(counts.items(),
                                   key=lambda kv: (-kv[1], kv[0]))))

    # -- Road SDFs ----------------------------------------------------------
    tiers = [
        ("roadsHd", f"{theatre_id}_roads_sdf_hd.png",
         Grid(*hd_box, HD_GRID, HD_GRID)),
        ("roadsReg", f"{theatre_id}_roads_sdf.png",
         Grid(-half, half, -half, half, REG_GRID, REG_GRID)),
    ]
    road_meta = {}
    for name, fname, grid in tiers:
        print(f"[roads:{name}] x[{grid.x_min:.0f}..{grid.x_max:.0f}] "
              f"z[{grid.z_min:.0f}..{grid.z_max:.0f}] {grid.w}x{grid.h} "
              f"({grid.sx:.2f} x {grid.sz:.2f} m/px)")
        sdf, dir_x, dir_z, width_m, gravel = rasterize_road_sdf(
            grid, sdf_segments, name, name, sdf_range)
        out_path = os.path.join(out_dir, fname)
        t0 = time.time()
        on_asphalt, near_road, lo, hi, gravel_px = pack_road_sdf(
            sdf, dir_x, dir_z, width_m, gravel, grid, out_path, sdf_range)
        del sdf, dir_x, dir_z, width_m, gravel
        n = grid.w * grid.h
        print(f"[roads:{name}] packed in {time.time() - t0:.1f}s -> "
              f"{fname} ({os.path.getsize(out_path) / 1e6:.2f} MB)")
        print(f"[roads:{name}] asphalt px {on_asphalt} "
              f"({100.0 * on_asphalt / n:.2f}%), gravel/dirt px {gravel_px} "
              f"({100.0 * gravel_px / n:.2f}%), within {sdf_range:.0f} m "
              f"{near_road} ({100.0 * near_road / n:.2f}%), signed edge "
              f"distance {lo:.1f}..{hi:.1f} m")
        road_meta[name] = {
            "file": fname,
            "url": f"./media/{fname}",
            "width": grid.w,
            "height": grid.h,
            "xMin": grid.x_min,
            "xMax": grid.x_max,
            "zMin": grid.z_min,
            "zMax": grid.z_max,
            "pxSizeX": round(grid.sx, 4),
            "pxSizeZ": round(grid.sz, 4),
            "sdfRangeM": sdf_range,
            "sdfMode": "signedEdge",
            "maxWidthM": ROAD_WIDTH_MAX_M,
            "minRenderTexels": MIN_RENDER_TEXELS[name],
            "minRenderWidthM": round(
                min(MIN_RENDER_TEXELS[name] * grid.texel_m,
                    ROAD_WIDTH_MAX_M), 2),
            "bridgeWays": bridges,
            "bridgeWaysInSdf": True,
            "groundSegments": len(ground_segments),
            "bridgeSegments": len(bridge_segments),
            "importedWays": len(major_roads),
            "localWays": len(local_roads),
            "linkWays": len(link_roads),
            "regionalWays": len(regional_roads),
            "gravelWays": gravel_kept,
            "gravelSourceWays": len(gravel_roads),
            "gravelSegments": gravel_segments,
            "gravelPx": gravel_px,
            "bridgeApproachRamps": len(approach_ramps),
            "tunnelWaysSkipped": tunnel_ways,
            "localTunnelsRetagged": retagged_tunnels,
            "roadWidthsM": dict(ROAD_CLASS_WIDTH_M),
            "widthSource": "class-tag-or-legacy-width-ladder",
            "keptWays": clean_stats["kept"],
            "droppedStubWays": clean_stats["short"],
            "droppedDuplicateWays": clean_stats["duplicate"],
            "localRoadWidths": dict(LOCAL_ROAD_WIDTHS),
            "regionalRoadWidths": dict(REGIONAL_ROAD_WIDTHS),
            "channels": {
                "r": "signedEdgeDistNorm",
                "g": "dirX",
                "b": "dirZ",
                "a": "widthNorm",
            },
            "surfaceFlags": {
                "encode": "length(vec2(g, b) * 2 - 1)",
                "pavedDirLen": 1.0,
                "gravelDirLen": GRAVEL_DIR_LEN,
                "gravelThreshold": 0.65,
                "note": "gbLength < 0.65 => gravel/dirt, otherwise paved asphalt",
            },
            "gravelSurfaces": list(UNPAVED_SURFACES),
            "gravelTrackGrades": ["grade1", "grade2", "grade3", "grade4",
                                  "untagged"],
            "gravelTrackExclude": ["tracktype=grade5", "access=private"],
        }

    # -- City bump + night lights ------------------------------------------
    buildings = read_buildings(
        os.path.join(out_dir, f"{theatre_id}_buildings.bin"))
    print(f"[city] {theatre_id}: {len(buildings)} buildings decoded from "
          f"{theatre_id}_buildings.bin")

    city_tiers = [("regional", Grid(-half, half, -half, half,
                                    CITY_GRID, CITY_GRID),
                   f"{theatre_id}_city_night.png")]
    if args.city_hd:
        city_tiers.append(("hd", Grid(*hd_box, CITY_HD_GRID, CITY_HD_GRID),
                           f"{theatre_id}_city_night_hd.png"))

    city_meta = {}
    for label, grid, fname in city_tiers:
        n = grid.w * grid.h
        bump = new_layer(grid)
        urban = new_layer(grid)
        night = new_layer(grid)
        road_mask = new_layer(grid)
        print(f"[city:{label}] x[{grid.x_min:.0f}..{grid.x_max:.0f}] "
              f"z[{grid.z_min:.0f}..{grid.z_max:.0f}] {grid.w}x{grid.h} "
              f"({grid.sx:.2f} x {grid.sz:.2f} m/px)")
        stamp_buildings(grid, buildings, bump, urban, night, height_max_m)
        stamp_road_lights(grid, ground_segments, night, road_mask)
        stamp_road_lights(grid, bridge_segments, night, None)
        stamp_airports(grid, cfg.get("airports", []), night)

        out_path = os.path.join(out_dir, fname)
        t0 = time.time()
        bump_px, urban_px, night_px, max_night = pack_city_night(
            grid, bump, urban, night, road_mask, out_path, label)
        del bump, urban, night, road_mask
        print(f"[city:{label}] {fname} {grid.w}x{grid.h} packed in "
              f"{time.time() - t0:.1f}s "
              f"({os.path.getsize(out_path) / 1e6:.2f} MB)")
        print(f"[city:{label}] roof-bump px {bump_px} "
              f"({100.0 * bump_px / n:.2f}%), urban px {urban_px} "
              f"({100.0 * urban_px / n:.2f}%), lit px {night_px} "
              f"({100.0 * night_px / n:.2f}%), peak night {max_night:.2f}")
        city_meta[label] = {
            "file": fname,
            "url": f"./media/{fname}",
            "width": grid.w,
            "height": grid.h,
            "xMin": grid.x_min,
            "xMax": grid.x_max,
            "zMin": grid.z_min,
            "zMax": grid.z_max,
            "pxSizeX": round(grid.sx, 4),
            "pxSizeZ": round(grid.sz, 4),
            "heightMaxM": height_max_m,
            "nightBlurPx": round(NIGHT_BLUR_M / grid.texel_m, 2),
            "nightModel": "dualScaleQuadraticCoreHalo",
            "nightCoreM": BUILDING_CORE_M,
            "nightHaloM": BUILDING_GLOW_M,
            "nightHaloPeak": BUILDING_GLOW_PEAK,
            "buildings": len(buildings),
            "nightIncludesBridgeWays": True,
            "channels": {
                "r": "heightBump",
                "g": "urbanMask",
                "b": "nightLights",
                "a": "urbanRoadMask",
            },
        }

    # -- DEM road flattening ------------------------------------------------
    dem_meta = None
    if args.flatten_dem:
        media_dir = out_dir
        media_meta = load_json(os.path.join(media_dir, f"{theatre_id}_meta.json"))
        water = load_json(os.path.join(media_dir, f"{theatre_id}_water.json")) or {}
        if media_meta and "hd" in media_meta:
            flatten_dems(media_dir, media_meta, cfg, roads, water)
            dem_meta = {
                "flattened": True,
                "minWidthM": FLATTEN_MIN_WIDTH_M,
                "blendM": FLATTEN_BLEND_M,
                "shoulderM": FLATTEN_SHOULDER_M,
                "maxLiftM": FLATTEN_MAX_LIFT_M,
                "skips": ["bridge=yes (flattening only)", "tunnel=yes",
                          "elev <= 1.0 m", "riverbeds", "airfield pads"],
            }
        else:
            print(f"[dem] {theatre_id}_meta.json missing -> flattening skipped")
    else:
        print("[dem] road flattening disabled (--no-flatten-dem)")

    # -- Meta --------------------------------------------------------------
    meta = {
        "version": 1,
        "id": theatre_id,
        "name": cfg.get("name", theatre_id),
        "sizeM": size_m,
        "sdfMode": "signedEdge",
        "lat0": float(cfg.get("lat0", 0.0)),
        "lon0": float(cfg.get("lon0", 0.0)),
        "roadsHd": road_meta["roadsHd"],
        "roadsReg": road_meta["roadsReg"],
        "cityNight": city_meta["regional"],
        "source": {
            "osm": f"./media/{theatre_id}_osm.json",
            "buildings": f"./media/{theatre_id}_buildings.bin",
        },
    }
    if "hd" in city_meta:
        meta["cityNightHd"] = city_meta["hd"]
    if dem_meta:
        meta["demFlatten"] = dem_meta

    meta_path = os.path.join(out_dir, f"{theatre_id}_landscape_meta.json")
    with open(meta_path, "w") as fh:
        json.dump(meta, fh, indent=2)
        fh.write("\n")
    print(f"[roads] wrote {meta_path}")
    print(f"[roads] done in {time.time() - t_start:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())