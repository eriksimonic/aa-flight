# Shared constants, road-class widths and small helpers for the road bake.
# Split from scripts/bake_road_sdf.py (pure move).

import json
import math
import os


# Repo root: this file lives in scripts/bake_roads/ (one level below scripts/).
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_CONFIG = os.path.join("theaters", "vipava.json")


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
