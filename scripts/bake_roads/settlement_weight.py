# Settlement-size weights for the baked city-night emission.
#
# Building footprints are grouped into settlements (union-find over a 35 m
# occupancy grid, occupied cells within LINK_CELLS join one settlement). Every
# building and every street segment then gets a weight from the size of the
# settlement it belongs to (or, for streets, the nearest settlement):
#
#   1 .. 9 objects    farmstead         -> FARM_W        (~0.08, a yard lamp)
#   10 .. 199         hamlet / village -> 0.12 .. 0.35  (log-scale ramp)
#   200 .. 1999       town             -> 0.35 .. 0.80  (log-scale ramp)
#   >= 2000           city             -> 1.0 (unchanged emission)
#
# Major streets (remapped width >= MAJOR_ROAD_MIN_W) inside settlements of
# >= VILLAGE_MAX objects get MAJOR_ROAD_BOOST, clamped to 1.0. Villages are
# never boosted, so they stay at or below VILLAGE_W (0.35).
#
# Pure Python, no numpy, no PIL: importable from the bake and from tests.

import math
from collections import deque

CELL_M = 35.0
LINK_CELLS = 2          # occupied cells within Chebyshev distance 2 (~70 m) join
FARM_W = 0.08           # objects < 10: isolated farmstead
FARM_MAX = 10
VILLAGE_MAX = 200       # objects; hamlets/villages below this, towns above
TOWN_MAX = 2000         # objects; cities from here up
VILLAGE_W = 0.35        # ceiling for every settlement below VILLAGE_MAX
TOWN_LO_W = 0.35
TOWN_HI_W = 0.80
RURAL_W = FARM_W        # streets with no settlement within NEAR_RADIUS_CELLS
NEAR_RADIUS_CELLS = 10  # ~350 m: how far a street may sit from a settlement
MAJOR_ROAD_MIN_W = 7.5  # remapped widths: secondary 7.5, primary 8.5, trunk 10
MAJOR_ROAD_BOOST = 1.2


def settlement_weight(n_objects):
    """Emission weight for a settlement of ``n_objects`` buildings."""
    if n_objects <= 0:
        return RURAL_W
    if n_objects < FARM_MAX:
        return FARM_W
    if n_objects < VILLAGE_MAX:
        t = math.log(n_objects / FARM_MAX) / math.log(VILLAGE_MAX / FARM_MAX)
        return 0.12 + (VILLAGE_W - 0.12) * t
    if n_objects < TOWN_MAX:
        t = math.log(n_objects / VILLAGE_MAX) / math.log(TOWN_MAX / VILLAGE_MAX)
        return TOWN_LO_W + (TOWN_HI_W - TOWN_LO_W) * t
    return 1.0


def size_class(n_objects):
    if n_objects < VILLAGE_MAX:
        return "village"
    if n_objects < TOWN_MAX:
        return "town"
    return "city"


class SettlementField:
    """Settlement clusters built from building footprint centres.

    ``buildings`` uses the footprint tuple layout ``(x, z, w, d, h, rot)``.
    """

    def __init__(self, buildings):
        cells = {}
        for x, z, _w, _d, _h, _rot in buildings:
            c = (int(x // CELL_M), int(z // CELL_M))
            cells[c] = cells.get(c, 0) + 1
        self._cells = cells

        parent = {c: c for c in cells}

        def find(c):
            root = c
            while parent[root] != root:
                root = parent[root]
            while parent[c] != root:
                parent[c], c = root, parent[c]
            return root

        L = LINK_CELLS
        offsets = [(di, dj) for di in range(-L, L + 1)
                   for dj in range(-L, L + 1) if (di, dj) != (0, 0)]
        for (ci, cj) in cells:
            for di, dj in offsets:
                n = (ci + di, cj + dj)
                if n in parent:
                    ra = find((ci, cj))
                    rb = find(n)
                    if ra != rb:
                        parent[rb] = ra

        root_of = {c: find(c) for c in cells}
        size = {}
        for c, cnt in cells.items():
            r = root_of[c]
            size[r] = size.get(r, 0) + cnt
        self._root_of = root_of
        self._size = size

        # Nearest settlement per cell within NEAR_RADIUS_CELLS (multi-source
        # BFS over the 8-neighbourhood; first arrival wins).
        near = {c: root_of[c] for c in cells}
        queue = deque((c, 0) for c in cells)
        while queue:
            c, d = queue.popleft()
            if d >= NEAR_RADIUS_CELLS:
                continue
            r = near[c]
            ci, cj = c
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    n = (ci + di, cj + dj)
                    if n not in near:
                        near[n] = r
                        queue.append((n, d + 1))
        self._near = near

    # -- lookups -----------------------------------------------------------

    def cluster_size_at(self, x, z):
        """Object count of the settlement containing (x, z), 0 if none."""
        r = self._root_of.get((int(x // CELL_M), int(z // CELL_M)))
        return 0 if r is None else self._size[r]

    def _nearest_size(self, x, z):
        r = self._near.get((int(x // CELL_M), int(z // CELL_M)))
        return 0 if r is None else self._size[r]

    def building_weights(self, buildings):
        """Per-building emission weight, aligned with ``buildings``."""
        out = []
        for x, z, _w, _d, _h, _rot in buildings:
            n = self.cluster_size_at(x, z)
            out.append(settlement_weight(n))
        return out

    def segment_weights(self, segments):
        """Per-street emission weight, aligned with ``segments``.

        Segments are ``(ax, az, bx, bz, width, ...)``; the weight is taken at
        the midpoint from the nearest settlement.
        """
        out = []
        for seg in segments:
            ax, az, bx, bz, road_w = seg[:5]
            n = self._nearest_size(0.5 * (ax + bx), 0.5 * (az + bz))
            if not n:
                out.append(RURAL_W)
                continue
            w = settlement_weight(n)
            if road_w >= MAJOR_ROAD_MIN_W and n >= VILLAGE_MAX:
                w = min(1.0, w * MAJOR_ROAD_BOOST)
            out.append(w)
        return out

    # -- reporting ---------------------------------------------------------

    def stats(self):
        """Counts per size class: clusters, objects, and the largest sizes."""
        per = {"village": [0, 0], "town": [0, 0], "city": [0, 0]}
        for n in self._size.values():
            k = size_class(n)
            per[k][0] += 1
            per[k][1] += n
        largest = sorted(self._size.values(), reverse=True)[:10]
        return {"classes": per, "largest": largest,
                "clusters": len(self._size),
                "objects": sum(self._size.values())}


def format_stats(st):
    lines = []
    for k in ("village", "town", "city"):
        n_cl, n_obj = st["classes"][k]
        lines.append(f"{k}: {n_cl} clusters, {n_obj} objects")
    lines.append("largest: " + ", ".join(str(v) for v in st["largest"]))
    return "[settlement] " + "; ".join(lines)
