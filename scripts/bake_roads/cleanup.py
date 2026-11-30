# Building reader, road cleanup, de-duplication and bridge approach synthesis.
# Split from scripts/bake_road_sdf.py (pure move).

import math
import os
import struct

from .common import (
    BRIDGE_APPROACH_ALIGN,
    BRIDGE_APPROACH_CELL_M,
    BRIDGE_APPROACH_MAX_GAP_M,
    BRIDGE_APPROACH_SHORT_ALIGN,
    BRIDGE_APPROACH_SHORT_M,
    BRIDGE_APPROACH_TOL_M,
    DUP_OVERLAP_FRAC,
    DUP_OVERLAP_M,
    DUP_SAMPLE_M,
    FBLD_HEADER,
    FBLD_MAGIC,
    FBLD_STRIDE,
    MIN_WAY_LEN_M,
    POINT_STEP_MIN_M,
    is_tunnel_way,
    resample,
)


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


FPRT_MAGIC = b"FPRT"
FPRT_HEADER = struct.Struct("<4sIIIfffI")
FPRT_TILE = struct.Struct("<hhIII")
FPRT_REC = struct.Struct("<ffHHBBBBHH")


def read_footprints(path):
    """Decode the FPRT v1 footprint set (scripts/bake_footprints.py) into the
    same ``(x, z, w, d, h, rot)`` oriented boxes that ``read_buildings`` yields,
    so the city/night stamper can consume either source.

    Each polygon becomes the box around its vertices in its own principal-axis
    frame (axis = dominant direction of the vertex scatter). That is an
    over-estimate for L/U-shaped buildings, which is harmless for a glow map.
    The stamper's rotation convention is local a = (c, -s) . d, b = (s, c) . d,
    so rot = atan2(-e1z, e1x) for the first principal axis e1.
    """
    if not os.path.isfile(path):
        raise SystemExit(f"[city] building source missing: {path}")
    raw = open(path, "rb").read()
    if len(raw) < FPRT_HEADER.size:
        raise SystemExit(f"[city] {path}: buffer shorter than the FPRT header")
    magic, version, count, _tiles, _tile_m, _ox, _oz, _res = \
        FPRT_HEADER.unpack_from(raw, 0)
    if magic != FPRT_MAGIC or version != 1:
        raise SystemExit(f"[city] {path}: not a FPRT v1 payload "
                         f"(magic={magic!r} version={version})")
    records = []
    off = FPRT_HEADER.size + _tiles * FPRT_TILE.size
    unpack_rec = FPRT_REC.unpack_from
    head = FPRT_REC.size
    for _ in range(count):
        cx, cz, h10, _minh, _kind, _roof, _lv, _seed, nv, _flags = \
            unpack_rec(raw, off)
        if nv < 3:
            raise SystemExit(f"[city] {path}: record with {nv} vertices")
        pts = []
        o = off + head
        for k in range(nv):
            dx, dz = struct.unpack_from("<hh", raw, o + 4 * k)
            pts.append((cx + dx * 0.1, cz + dz * 0.1))
        off = o + 4 * nv
        mx = sum(p[0] for p in pts) / nv
        mz = sum(p[1] for p in pts) / nv
        sxx = szz = sxz = 0.0
        for px, pz in pts:
            ux, uz = px - mx, pz - mz
            sxx += ux * ux
            szz += uz * uz
            sxz += ux * uz
        theta = 0.5 * math.atan2(2.0 * sxz, sxx - szz)
        e1x, e1z = math.cos(theta), math.sin(theta)
        e2x, e2z = -e1z, e1x
        lo1 = lo2 = math.inf
        hi1 = hi2 = -math.inf
        for px, pz in pts:
            ux, uz = px - mx, pz - mz
            p1 = ux * e1x + uz * e1z
            p2 = ux * e2x + uz * e2z
            if p1 < lo1:
                lo1 = p1
            if p1 > hi1:
                hi1 = p1
            if p2 < lo2:
                lo2 = p2
            if p2 > hi2:
                hi2 = p2
        w = max(hi1 - lo1, 0.5)
        d = max(hi2 - lo2, 0.5)
        m1 = 0.5 * (lo1 + hi1)
        m2 = 0.5 * (lo2 + hi2)
        x = mx + m1 * e1x + m2 * e2x
        z = mz + m1 * e1z + m2 * e2z
        rot = math.atan2(-e1z, e1x)
        records.append((x, z, w, d, h10 * 0.1, rot))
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
