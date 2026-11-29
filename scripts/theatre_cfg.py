"""One place that says WHERE a theatre bake happens and at what resolution.

Every baker reads the theatre config (``theaters/<id>.json``) through this
module, so a bake area is changed in one spot -- ``scripts/bake_theater.py
--area S,W,N,E`` writes it there and re-runs the whole pipeline.

Geometry (unchanged from the original Vipava bake, so existing worlds keep
their coordinates):
  * world origin = (lat0, lon0) (Ajdovscina, LJAJ); +X east, +Z south, metres.
  * ``area``      = the lat/lon box the user asked for (``south, west, north,
                    east``). It drives the OSM extracts, place names, building /
                    street regions and the streamed ortho tile grid.
  * regional tier = the origin-centred square ``sizeM`` that covers the area
                    (runtime DEM / road / river / land-use / sea tiers are all
                    centred squares). sizeM is rounded up to 10 km.
  * ``hdBox``     = the fixed high-detail inset (Vipava valley).

Grid sizes are derived from target metres-per-pixel (RES_M, overridable under
``"resolution"`` in the config) so a bigger area keeps its texel density,
capped at MAX_GRID per side (WebGL-safe textures, sane PNG sizes).

The config path comes from ``--config`` / the ``FALCON_THEATRE_CONFIG``
environment variable the runner exports, default ``theaters/vipava.json``.
"""

import json
import math
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CONFIG = os.path.join(ROOT, "theaters", "vipava.json")

M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON_SCALE = 111412.84

# Target texel size (m) per regional layer. At the old 100 km square these
# reproduce the shipped grids, except the DEM, which is refined (34 m).
RES_M = {
    "dem": 34.2,          # regional DEM (was 48.8 m at 2048 / 100 km)
    "landuse": 97.7,      # regional land-use mask
    "rivers": 97.7,       # regional river SDF
    "sea": 97.7,          # EMODnet sea map
    "roads": 24.4,        # regional road SDF (capped at MAX_GRID)
    "cityNight": 48.8,    # regional night-light map
    "orthoReg": 48.8,     # regional ortho JPEG
}
MAX_GRID = 4096
GRID_STEP = 256


class Theatre:
    def __init__(self, cfg, path):
        self.cfg = cfg
        self.path = path
        self.id = cfg.get("id", "vipava")
        self.lat0 = float(cfg["lat0"])
        self.lon0 = float(cfg["lon0"])
        self.m_per_deg_lon = M_PER_DEG_LON_SCALE * math.cos(math.radians(self.lat0))
        self.size_m = float(cfg.get("sizeM", 100000.0))
        self.half = self.size_m * 0.5
        hd = cfg.get("hdBox") or {"xMin": -25000, "xMax": 15000, "zMin": -15000, "zMax": 15000}
        self.hd = {k: float(hd[k]) for k in ("xMin", "xMax", "zMin", "zMax")}
        self.hd["blendM"] = float(hd.get("blendM", 1500.0))
        a = cfg.get("area")
        if a:
            self.area_ll = (float(a["south"]), float(a["west"]), float(a["north"]), float(a["east"]))
        else:   # no explicit area: the regional square itself
            self.area_ll = self.latlon_box(-self.half, self.half, -self.half, self.half)
        self.res = dict(RES_M)
        self.res.update({k: float(v) for k, v in (cfg.get("resolution") or {}).items()})

    # -- boxes ------------------------------------------------------------
    @property
    def regional(self):
        return {"xMin": -self.half, "xMax": self.half, "zMin": -self.half, "zMax": self.half}

    @property
    def area_world(self):
        s, w, n, e = self.area_ll
        x0, z0 = self.to_world(n, w)
        x1, z1 = self.to_world(s, e)
        return {"xMin": x0, "xMax": x1, "zMin": z0, "zMax": z1}

    @property
    def regional_ll(self):
        return self.latlon_box(-self.half, self.half, -self.half, self.half)

    # -- projection -------------------------------------------------------
    def to_world(self, lat, lon):
        return (lon - self.lon0) * self.m_per_deg_lon, -(lat - self.lat0) * M_PER_DEG_LAT

    def to_latlon(self, x, z):
        return self.lat0 - z / M_PER_DEG_LAT, self.lon0 + x / self.m_per_deg_lon

    def latlon_box(self, x_min, x_max, z_min, z_max):
        """World rect -> (south, west, north, east)."""
        n, w = self.to_latlon(x_min, z_min)
        s, e = self.to_latlon(x_max, z_max)
        return (s, w, n, e)

    # -- grids ------------------------------------------------------------
    def grid(self, layer, span_m=None, cap=MAX_GRID):
        span = self.size_m if span_m is None else float(span_m)
        n = int(math.ceil(span / self.res[layer] / GRID_STEP)) * GRID_STEP
        return max(GRID_STEP, min(cap, n))


def config_path(argv_path=None):
    return argv_path or os.environ.get("FALCON_THEATRE_CONFIG") or DEFAULT_CONFIG


def load(path=None):
    p = config_path(path)
    if not os.path.isabs(p):
        p = os.path.join(ROOT, p)
    with open(p) as f:
        return Theatre(json.load(f), p)


def size_for_area(lat0, lon0, area_ll, round_m=10000.0):
    """Smallest origin-centred square (rounded up) covering a lat/lon box."""
    m_lon = M_PER_DEG_LON_SCALE * math.cos(math.radians(lat0))
    s, w, n, e = area_ll
    ext = max(abs((w - lon0) * m_lon), abs((e - lon0) * m_lon),
              abs((n - lat0) * M_PER_DEG_LAT), abs((s - lat0) * M_PER_DEG_LAT))
    return math.ceil(2.0 * ext / round_m - 1e-3) * round_m   # tolerate lat/lon round-off
