#!/usr/bin/env python3
"""Bake river / stream SDF textures for the Vipava theatre.

Two tiers, from ``public/media/vipava_water.json``:

  * HD  40 x 30 km inset  -> public/media/vipava_rivers_sdf_hd.png (4096^2)
  * REG regional square   -> public/media/vipava_rivers_sdf.png    (~98 m texels)

RGBA packing (per pixel)
    R  sdfNorm   = (signedDistM + 120) / 240   (0.5 = bank, <0.5 inside water)
    G  flowX     = 0.5 + 0.5 * fx              (128 = no flow)
    B  flowZ     = 0.5 + 0.5 * fz              (128 = no flow)
    A  widthNorm = riverWidthM / 80            (0 = no feature)

``(fx, fz)`` is the downstream unit heading scaled by the terrain grade: the
flow profile is the DEM elevation sampled along the polyline, box-smoothed,
and the vector is flipped wherever the smoothed ground rises downstream (OSM
ways -- and this bake's concatenated polylines -- are not reliably wound
downhill).  Its length is the slope-driven speed: ~0.25 on the flat valley
floor, ~0.55-0.75 on a 0.5-2 % reach, 1.0 in a gorge.  Lakes bake (128, 128).

The signed distance is exact Euclidean point-to-segment distance minus the
REAL river half width (floored only at ``MIN_HALF_M``), evaluated only inside
each segment's local bounding box (radius MAX_DIST + halfWidth).  Channels
narrower than a texel are NOT widened in the bake: the shader reconstructs
them from the stored centreline distance and width as a thin, energy-conserving
line.  **Every** inland water polygon is rasterised here -- every lake, every
reservoir, every pond and every elongated OSM ``natural=water`` river-channel
polygon.  Channel polygons are then gated by the HD ortho (see WaterGate) and
OSM shingle/sand, so ribbon-mapped gravel bars do not bake as water.  There is
no area/compactness skip:
the runtime ``InlandWaterSystem`` runs with ``bakedInTerrain: true`` and builds
zero overlapping 3D water triangles, so the baked SDF is the single source of
truth for all inland water.

A second pass, ``flatten_lake_basins()``, flattens the DEM inside every real
lake/reservoir polygon (``area >= 15 000 m^2`` AND compactness
``4*pi*A/P^2 >= 0.06`` -- Vogrscek is 45.6 ha @ 0.085, Cerknisko jezero
1 867 ha @ 0.139) to the median perimeter waterline, with a ~25 m smooth
shore ring.  The lake surface is therefore horizontal on the one terrain
surface, exactly where the SDF paints water.

Pure Python + Pillow only -- numpy is deliberately not used.
"""

import argparse
import json
import math
import os
import sys
import time
from array import array

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# Same photo water test the width measurement uses (one definition, not two).
from measure_river_widths import classify_water  # noqa: E402
import theatre_cfg  # noqa: E402  bake area + grids (theaters/<id>.json)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "public", "media")

M_PER_DEG_LAT = 111132.92
DEM_OFFSET = -200.0
DEM_SCALE = 16.0

MAX_DIST = 120.0
SDF_RANGE = 120.0
WIDTH_MAX_M = 80.0
# Kept for the meta JSON contract (src/world/water.js unit tests still build
# the legacy compact-lakes-only mesh); the bake itself no longer skips lakes.
LARGE_LAKE_MIN_AREA_M2 = 25000.0
# Isoperimetric compactness (4*pi*A/P^2, 1.0 = circle). OSM maps wide braided
# rivers as long thin `natural=water` polygons; the runtime mesh filter in
# src/world/water.js uses the same 0.18 for its legacy/hybrid modes.
LARGE_LAKE_MIN_COMPACTNESS = 0.18
# Named reservoirs that are still water although their outline is elongated
# (compactness < LARGE_LAKE_MIN_COMPACTNESS).  Same anchors as the lake colour
# bake (bake_lake_colors.LAKE_OVERRIDES): the OSM names are not in
# vipava_water.json, so each lake is matched to the nearest polygon within
# LAKE_NAME_MAX_M of its anchor.  Vogrscek (45.6 ha, compactness 0.085) is a
# reservoir; without this its river crossing bakes a current into the lake.
# Elongated polygons that are NOT listed here stay flowing river beds: the
# outline alone cannot tell a reservoir from a braided river (an 82 ha grey
# braided Isonzo reach has the same shape class).
STILL_NAMED_LAKES = (
    ("Vogrscek", -12487.0, -1990.0),   # dam
)
LAKE_NAME_MAX_M = 150.0
RIVER_MIN_ELEVATION_M = 1.2
# Floor on the stored river half width (metres).  Only a numerical guard: the
# baked width is the REAL channel width.  A channel narrower than a texel is not
# widened here any more (that inflated every 15 m default to 16.6 m on the HD
# tier, the mistake R1 removed for roads); the shader rebuilds it as an
# energy-conserving thin line from the stored real width (see water.glsl.js).
MIN_HALF_M = 0.5
# Channel polygons (OSM riverbank / natural=water ribbons) are gated by the
# HD ortho: a pixel only becomes water where the photo reads water.  Unmapped
# gravel bars and bare braided bed inside the ribbon become shingle instead.
# Lakes (still) are never gated -- their baked colour comes from the photo.
SAND_RINGS_CACHE = os.path.join(ROOT, "theaters", ".bake_state",
                                "vipava_landuse_osm.json")

# -- slope-driven flow field ------------------------------------------------
# gb carries the downstream heading scaled by a DEM-derived speed, so the
# runtime can tell a drifting valley reach from a rushing gorge.  Each river's
# polyline is resampled onto an arc-length elevation profile and box-smoothed:
# the narrow window feeds the speed, the wide one the direction (a wide
# baseline is what keeps DEM noise from flipping a reach around).
FLOW_PROFILE_STEP_M = 5.0
FLOW_SPEED_WINDOW_M = 90.0      # +/-45 m gradient baseline -> flow speed
FLOW_DIR_WINDOW_M = 240.0       # wider baseline -> flow direction
FLOW_DIR_MIN_SLOPE = 0.0005     # below this local trend use the river's drop
FLOW_DIR_MIN_DROP_M = 0.05      # whole-river drop that still names a heading
FLOW_SPEED_MIN = 0.25           # flat valley drift
FLOW_SPEED_MAX = 1.0            # gorge / rapids
# Piecewise-linear grade -> speed: 0 % -> 0.25, 0.5 % -> 0.55, 2 % -> 0.75,
# 3.5 % and steeper -> 1.0.
FLOW_SPEED_CURVE = ((0.0, FLOW_SPEED_MIN), (0.005, 0.55), (0.02, 0.75),
                    (0.035, FLOW_SPEED_MAX))

# -- DEM lake-basin flattening ----------------------------------------------
# A real lake/reservoir is compact enough to hold one horizontal waterline:
# Vogrscek (45.6 ha, compactness 0.085) sits just above the 0.06 floor, while
# sloping river canyons are far more elongated and stay untouched.
LAKE_FLATTEN_MIN_AREA_M2 = 15000.0
LAKE_FLATTEN_MIN_COMPACTNESS = 0.06
# Outer ring over which the flat waterline blends back into the original bank.
LAKE_FLATTEN_SHORE_M = 25.0
# Lakes at/below the sea datum are left alone: the Adriatic plane owns them.
LAKE_FLATTEN_MIN_Y = 2.0
LAKE_FLATTEN_PERIM_STEP_M = 30.0


def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


class WorldDEM:
    """Bilinear 16-bit RG elevation sampler (same decode as src/world/dem.js)."""

    def __init__(self, path, x_min, x_max, z_min, z_max):
        img = Image.open(path)
        if img.mode != "RGB":
            img = img.convert("RGB")
        self.w, self.h = img.size
        self.raw = img.tobytes()
        self.x_min = x_min
        self.x_max = x_max
        self.z_min = z_min
        self.z_max = z_max
        self.span_x = x_max - x_min
        self.span_z = z_max - z_min
        self._w1 = self.w - 1
        self._h1 = self.h - 1
        self._row_bytes = self.w * 3

    def sample(self, x, z):
        u = (x - self.x_min) / self.span_x * self._w1
        v = (z - self.z_min) / self.span_z * self._h1
        if u < 0.0:
            u = 0.0
        elif u > self._w1:
            u = self._w1
        if v < 0.0:
            v = 0.0
        elif v > self._h1:
            v = self._h1
        ix = int(u)
        iz = int(v)
        if ix >= self._w1:
            ix = self._w1 - 1
        if iz >= self._h1:
            iz = self._h1 - 1
        fx = u - ix
        fz = v - iz
        raw = self.raw
        rb = self._row_bytes
        o = iz * rb + ix * 3
        o2 = o + rb
        r0 = ((raw[o] << 8) | raw[o + 1]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        r1 = ((raw[o + 3] << 8) | raw[o + 4]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        s0 = ((raw[o2] << 8) | raw[o2 + 1]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        s1 = ((raw[o2 + 3] << 8) | raw[o2 + 4]) * (1.0 / DEM_SCALE) + DEM_OFFSET
        top = r0 + (r1 - r0) * fx
        bot = s0 + (s1 - s0) * fx
        return top + (bot - top) * fz


class FlowElevation:
    """Terrain height for the flow profile: HD inset over the regional bake.

    Mirrors src/world/dem.js -- the HD tier is exact inside its box and fades
    over ``blendM`` into the regional bake -- so a reach that crosses the inset
    border gets no elevation seam and therefore no bogus grade.
    """

    def __init__(self, regional, hd, hd_meta):
        self.regional = regional
        self.hd = hd
        if hd is not None and hd_meta:
            self.x_min = float(hd_meta["xMin"])
            self.x_max = float(hd_meta["xMax"])
            self.z_min = float(hd_meta["zMin"])
            self.z_max = float(hd_meta["zMax"])
            self.blend = max(1.0, float(hd_meta.get("blendM", 1500.0)))

    def sample(self, x, z):
        hd = self.hd
        if hd is None or not (self.x_min <= x <= self.x_max
                              and self.z_min <= z <= self.z_max):
            return self.regional.sample(x, z)
        edge = min(x - self.x_min, self.x_max - x, z - self.z_min, self.z_max - z)
        if edge >= self.blend:
            return hd.sample(x, z)
        w = 0.5 - 0.5 * math.cos(math.pi * clamp(edge / self.blend, 0.0, 1.0))
        return self.regional.sample(x, z) * (1.0 - w) + hd.sample(x, z) * w


def flow_speed(grade):
    """Map |downstream grade| (m/m) to the baked flow speed (0.25 .. 1.0)."""
    g = abs(grade)
    if g <= FLOW_SPEED_CURVE[0][0]:
        return FLOW_SPEED_MIN
    for (g0, v0), (g1, v1) in zip(FLOW_SPEED_CURVE, FLOW_SPEED_CURVE[1:]):
        if g <= g1:
            return v0 + (v1 - v0) * (g - g0) / (g1 - g0)
    return FLOW_SPEED_MAX


def _box_smooth(values, half):
    """Centred box filter over a half-width in samples (clamped at the ends)."""
    n = len(values)
    half = max(1, int(round(half)))
    pre = [0.0] * (n + 1)
    for i in range(n):
        pre[i + 1] = pre[i] + values[i]
    out = [0.0] * n
    for k in range(n):
        a = k - half
        b = k + half
        if a < 0:
            a = 0
        if b > n - 1:
            b = n - 1
        out[k] = (pre[b + 1] - pre[a]) / (b - a + 1)
    return out


def _profile_at(ss, vals, t):
    """Linear interpolation of a (distances, smoothed elevation) profile."""
    n = len(ss)
    if t <= ss[0]:
        return vals[0]
    if t >= ss[-1]:
        return vals[-1]
    lo = 0
    hi = n - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if ss[mid] <= t:
            lo = mid
        else:
            hi = mid
    span = ss[hi] - ss[lo]
    f = 0.0 if span <= 0.0 else (t - ss[lo]) / span
    return vals[lo] + (vals[hi] - vals[lo]) * f


class FlowProfile:
    """Smoothed DEM elevation profile along one river polyline.

    ``fast`` (FLOW_SPEED_WINDOW_M) is the gradient baseline for the speed,
    ``wide`` (FLOW_DIR_WINDOW_M) the one for the direction -- wide enough that
    DEM noise (the channel is only a few DEM texels wide) cannot turn a reach
    around.  ``flow()`` returns the downstream vector scaled by the speed.
    """

    def __init__(self, pts, elevation):
        self.dist = [0.0]
        for i in range(1, len(pts)):
            self.dist.append(self.dist[-1] + math.hypot(
                pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
        self.total = self.dist[-1]
        self.ss = self.fast = self.wide = None
        self.drop = 0.0
        if len(pts) < 2 or self.total < 1e-6:
            return

        ns = max(3, int(math.ceil(self.total / FLOW_PROFILE_STEP_M)) + 1)
        step = self.total / (ns - 1)
        ss = [self.total * k / (ns - 1) for k in range(ns)]
        elev = [0.0] * ns
        si = 0
        last = len(pts) - 2
        for k in range(ns):
            t = ss[k]
            while si < last and self.dist[si + 1] < t:
                si += 1
            seg = self.dist[si + 1] - self.dist[si]
            f = 0.0 if seg <= 0.0 else clamp((t - self.dist[si]) / seg, 0.0, 1.0)
            ax, az = pts[si]
            bx, bz = pts[si + 1]
            elev[k] = elevation.sample(ax + (bx - ax) * f, az + (bz - az) * f)

        self.ss = ss
        self.fast = _box_smooth(elev, FLOW_SPEED_WINDOW_M * 0.5 / step)
        self.wide = _box_smooth(elev, FLOW_DIR_WINDOW_M * 0.5 / step)
        self.drop = self.wide[0] - self.wide[-1]

    def _grade(self, vals, s_mid, half):
        a = s_mid - half
        b = s_mid + half
        if a < 0.0:
            a = 0.0
        if b > self.total:
            b = self.total
        span = b - a
        if span <= 1e-6:
            return 0.0
        return (_profile_at(self.ss, vals, b)
                - _profile_at(self.ss, vals, a)) / span

    def flow(self, s_mid, ux, uz):
        """Downstream flow vector: unit heading * slope-driven speed."""
        if self.ss is None:
            return ux * FLOW_SPEED_MIN, uz * FLOW_SPEED_MIN

        speed = flow_speed(self._grade(
            self.fast, s_mid, min(FLOW_SPEED_WINDOW_M * 0.5, self.total * 0.5)))
        trend = self._grade(
            self.wide, s_mid, min(FLOW_DIR_WINDOW_M * 0.5, self.total * 0.5))
        if trend > FLOW_DIR_MIN_SLOPE:
            sign = -1.0                       # ground rises downstream
        elif trend < -FLOW_DIR_MIN_SLOPE:
            sign = 1.0
        elif abs(self.drop) >= FLOW_DIR_MIN_DROP_M:
            sign = 1.0 if self.drop > 0.0 else -1.0
        else:
            sign = 1.0                        # unreadable: keep the way's order
        return ux * sign * speed, uz * sign * speed


def polygon_area(pts):
    s = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        s += x1 * z2 - x2 * z1
    return abs(s) * 0.5


def polygon_perimeter(pts):
    p = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        p += math.hypot(x2 - x1, z2 - z1)
    return p


def polygon_compactness(pts):
    """Isoperimetric compactness 4*pi*area/perimeter^2 (1.0 = a circle)."""
    p = polygon_perimeter(pts)
    return (4.0 * math.pi * polygon_area(pts)) / (p * p + 1e-6)


# ---------------------------------------------------------------------------
# Rasterisation
# ---------------------------------------------------------------------------

def make_layer(width, height):
    n = width * height
    return (
        array("f", [MAX_DIST]) * n,   # signed distance, metres
        array("f", [0.0]) * n,        # flow x
        array("f", [0.0]) * n,        # flow z
        array("f", [0.0]) * n,        # river width (m)
    )


def rasterize_rivers(sdf, flow_x, flow_z, width_m, xs, zs,
                     x_min, x_max, z_min, z_max, width, height,
                     rivers, profiles, elevation, label):
    sx = (x_max - x_min) / (width - 1)
    sz = (z_max - z_min) / (height - 1)
    nseg = 0
    skipped = 0
    slow = moderate = fast = 0
    t0 = time.time()

    for ri in range(len(rivers)):
        river = rivers[ri]
        pts = river["pts"]
        profile = profiles[ri]
        # Real channel width: no texel-size inflation (see MIN_HALF_M).
        half_w = max(MIN_HALF_M, float(river.get("w", 15.0)) * 0.5)
        river_w = min(WIDTH_MAX_M, half_w * 2.0)
        reach = half_w + MAX_DIST
        for si in range(len(pts) - 1):
            ax, az = pts[si]
            bx, bz = pts[si + 1]
            if max(ax, bx) < x_min - reach or min(ax, bx) > x_max + reach:
                continue
            if max(az, bz) < z_min - reach or min(az, bz) > z_max + reach:
                continue
            if elevation.sample((ax + bx) * 0.5,
                                (az + bz) * 0.5) < RIVER_MIN_ELEVATION_M:
                skipped += 1
                continue
            dx = bx - ax
            dz = bz - az
            l2 = dx * dx + dz * dz
            if l2 < 1e-9:
                continue
            inv_l2 = 1.0 / l2
            inv_l = 1.0 / math.sqrt(l2)
            ufx = dx * inv_l
            ufz = dz * inv_l
            # Downstream heading * slope-driven speed (0.25 flat .. 1.0 gorge).
            s_mid = (profile.dist[si] + profile.dist[si + 1]) * 0.5
            ffx, ffz = profile.flow(s_mid, ufx, ufz)
            speed = math.hypot(ffx, ffz)
            if speed < 0.4:
                slow += 1
            elif speed < 0.8:
                moderate += 1
            else:
                fast += 1

            i0 = int(math.floor((min(ax, bx) - reach - x_min) / sx))
            i1 = int(math.ceil((max(ax, bx) + reach - x_min) / sx))
            j0 = int(math.floor((min(az, bz) - reach - z_min) / sz))
            j1 = int(math.ceil((max(az, bz) + reach - z_min) / sz))
            if i0 < 0:
                i0 = 0
            if j0 < 0:
                j0 = 0
            if i1 >= width:
                i1 = width - 1
            if j1 >= height:
                j1 = height - 1
            if i0 > i1 or j0 > j1:
                continue

            nseg += 1
            for j in range(j0, j1 + 1):
                pz = zs[j]
                base = j * width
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
                    if d < sdf[k]:
                        sdf[k] = d
                        flow_x[k] = ffx
                        flow_z[k] = ffz
                        width_m[k] = river_w

    print(f"[{label}] rivers: {nseg} segments rasterised, {skipped} skipped "
          f"(h < {RIVER_MIN_ELEVATION_M} m); flow speed slow {slow} / "
          f"moderate {moderate} / fast {fast} in {time.time() - t0:.1f}s")


def rasterize_polygon(sdf, flow_x, flow_z, width_m, xs, zs,
                      x_min, x_max, z_min, z_max, width, height,
                      pts, water_w, still=False, gate=None):
    """Rasterise one closed water polygon into the SDF layer.

    Two passes keep long, thin river-channel polygons (thousands of vertices,
    multi-kilometre reaches) cheap -- an all-pairs bbox scan over
    ``pixels * edges`` would be billions of edge tests:

      1. stamp the exact unsigned point-to-edge distance only inside each
         edge's MAX_DIST band (near-bank pixels);
      2. walk the rows once with an active-edge table, pairing even-odd
         crossings and signing the channel interior.

    Interior pixels deeper than MAX_DIST pack to the same "deep water" value
    as their exact distance (r = 0), so they are clamped rather than measured.

    ``still`` marks a lake/pond sheet: where it wins the distance test it also
    zeroes the flow vector, so a centreline river crossing a basin cannot leave
    a current running through still water.

    Returns the number of interior pixels filled.
    """
    n = len(pts)
    sx = (x_max - x_min) / (width - 1)
    sz = (z_max - z_min) / (height - 1)
    inv_sx = 1.0 / sx
    inv_sz = 1.0 / sz

    def stamp(k, signed, interior):
        if signed < sdf[k]:
            sdf[k] = signed
            # A river already owning this pixel keeps its flow vector, so the
            # current still advects across a braided riverbed polygon.
            if width_m[k] == 0.0:
                flow_x[k] = 0.0
                flow_z[k] = 0.0
                width_m[k] = water_w
        # A still lake sheet owns every pixel INSIDE its outline, whichever
        # distance wins: a centreline river crossing the basin leaves its
        # current behind on the bank pixels it still owns, but never inside.
        # Outside the polygon (band pixels) the river's flow is kept.
        if still and interior:
            flow_x[k] = 0.0
            flow_z[k] = 0.0
            width_m[k] = water_w

    # -- Pass 1: exact unsigned distance inside each edge's band -------------
    band = {}
    edges = []
    for ei in range(n):
        ax, az = pts[ei]
        bx, bz = pts[(ei + 1) % n]
        edges.append((ax, az, bx, bz))
        dx = bx - ax
        dz = bz - az
        l2 = dx * dx + dz * dz
        inv_l2 = (1.0 / l2) if l2 > 0.0 else 0.0
        i0 = int(math.floor((min(ax, bx) - MAX_DIST - x_min) * inv_sx))
        i1 = int(math.ceil((max(ax, bx) + MAX_DIST - x_min) * inv_sx))
        j0 = int(math.floor((min(az, bz) - MAX_DIST - z_min) * inv_sz))
        j1 = int(math.ceil((max(az, bz) + MAX_DIST - z_min) * inv_sz))
        if i1 < 0 or j1 < 0 or i0 >= width or j0 >= height:
            continue
        if i0 < 0:
            i0 = 0
        if j0 < 0:
            j0 = 0
        if i1 >= width:
            i1 = width - 1
        if j1 >= height:
            j1 = height - 1
        for j in range(j0, j1 + 1):
            pz = zs[j]
            base = j * width
            for i in range(i0, i1 + 1):
                px = xs[i]
                if inv_l2 > 0.0:
                    t = ((px - ax) * dx + (pz - az) * dz) * inv_l2
                    if t < 0.0:
                        t = 0.0
                    elif t > 1.0:
                        t = 1.0
                    ex = px - (ax + t * dx)
                    ez = pz - (az + t * dz)
                else:
                    ex = px - ax
                    ez = pz - az
                d = math.sqrt(ex * ex + ez * ez)
                if d < MAX_DIST:
                    k = base + i
                    prev = band.get(k)
                    if prev is None or d < prev:
                        band[k] = d

    # -- Pass 2: even-odd scanline fill signs the channel --------------------
    row_edges = {}
    for ax, az, bx, bz in edges:
        ea = int(math.floor((min(az, bz) - z_min) * inv_sz))
        eb = int(math.ceil((max(az, bz) - z_min) * inv_sz))
        if eb < 0 or ea >= height:
            continue
        if ea < 0:
            ea = 0
        if eb >= height:
            eb = height - 1
        for j in range(ea, eb + 1):
            cell = row_edges.get(j)
            if cell is None:
                row_edges[j] = [(ax, az, bx, bz)]
            else:
                cell.append((ax, az, bx, bz))

    filled = 0
    for j, es in row_edges.items():
        pz = zs[j]
        cross = []
        for ax, az, bx, bz in es:
            if (az > pz) != (bz > pz):
                cross.append((bx - ax) * (pz - az) / (bz - az) + ax)
        if not cross:
            continue
        cross.sort()
        base = j * width
        for c in range(0, len(cross) - 1, 2):
            ia = int(math.ceil((cross[c] - x_min) * inv_sx))
            ib = int(math.floor((cross[c + 1] - x_min) * inv_sx))
            if ia < 0:
                ia = 0
            if ib >= width:
                ib = width - 1
            for i in range(ia, ib + 1):
                k = base + i
                d = band.pop(k, None)
                dist_in = MAX_DIST if d is None else d
                if gate is not None and not gate(i, j, xs[i], pz):
                    # Inside the ribbon but not water in the photo (gravel bar,
                    # bare braided bed): land on the bank side of the outline.
                    stamp(k, dist_in, False)
                else:
                    stamp(k, -dist_in, True)
                filled += 1

    # -- Pass 3: band pixels left over are outside the polygon --------------
    for k, d in band.items():
        stamp(k, d, False)

    return filled


def _point_in_ring(x, z, pts):
    inside = False
    n = len(pts)
    j = n - 1
    for i in range(n):
        xi, zi = pts[i]
        xj, zj = pts[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def _dist_to_ring(x, z, pts):
    best = float("inf")
    n = len(pts)
    for i in range(n):
        ax, az = pts[i]
        bx, bz = pts[(i + 1) % n]
        dx, dz = bx - ax, bz - az
        l2 = dx * dx + dz * dz
        t = 0.0 if l2 <= 1e-12 else max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / l2))
        best = min(best, math.hypot(x - (ax + t * dx), z - (az + t * dz)))
    return best


def classify_still(lakes):
    """Still-water flag per polygon (None for degenerate rings).

    Small ponds (< LARGE_LAKE_MIN_AREA_M2) are always still.  Large polygons are
    still when compact (>= LARGE_LAKE_MIN_COMPACTNESS) or when they are a named
    reservoir from STILL_NAMED_LAKES; every other elongated polygon is a river
    bed and flows.
    """
    flags = []
    for pl in lakes:
        area = polygon_area(pl)
        if area < 4.0:
            flags.append(None)
        elif area < LARGE_LAKE_MIN_AREA_M2:
            flags.append(True)
        else:
            flags.append(polygon_compactness(pl) >= LARGE_LAKE_MIN_COMPACTNESS)

    for name, ax, az in STILL_NAMED_LAKES:
        best_i, best_d = None, float("inf")
        for i, pl in enumerate(lakes):
            if flags[i] is None:
                continue
            d = 0.0 if _point_in_ring(ax, az, pl) else _dist_to_ring(ax, az, pl)
            if d < best_d:
                best_i, best_d = i, d
        if best_i is None or best_d > LAKE_NAME_MAX_M:
            print(f"[still] '{name}': no polygon within {LAKE_NAME_MAX_M:.0f} m "
                  f"of ({ax:.0f},{az:.0f}); not promoted")
            continue
        was = flags[best_i]
        flags[best_i] = True
        print(f"[still] '{name}' -> polygon #{best_i} ({polygon_area(lakes[best_i]) / 1e4:.1f} ha, "
              f"d {best_d:.0f} m)" + ("" if was else " promoted from river bed"))

    print(f"[still] {sum(1 for f in flags if f)} still / "
          f"{sum(1 for f in flags if f is False)} flowing polygons")
    return flags


def rasterize_lakes(sdf, flow_x, flow_z, width_m, xs, zs,
                    x_min, x_max, z_min, z_max, width, height,
                    lakes, label, gate=None, still_flags=None):
    """Rasterise every inland water polygon -- zero exclusions.

    All-water-in-terrain: the runtime builds no overlapping 3D water mesh, so
    large compact lakes/reservoirs (Vogrscek, Koseški bajer, Cerknisko
    jezero ...) must be baked here exactly like small ponds and elongated
    river-channel polygons.  Only degenerate (< 4 m^2) rings are dropped.
    ``still_flags`` (from classify_still) decides lake vs river bed per polygon.
    """
    t0 = time.time()
    n_lakes = 0
    n_channels = 0
    n_pts = 0

    for idx, pl in enumerate(lakes):
        area = polygon_area(pl)
        if area < 4.0:
            continue
        perim = polygon_perimeter(pl)
        still = still_flags[idx] if still_flags is not None else True
        if still:
            # Lake / reservoir: baked like everything else, neutral flow.
            water_w = min(WIDTH_MAX_M, 2.0 * math.sqrt(area / math.pi))
            n_lakes += 1
        else:
            # Elongated river-channel polygon (Soča/Isonzo/Vipava bed): bake it
            # at its true width. 2*A/P is the mean ribbon width. It is flowing
            # water, so it keeps the river's baked current.
            water_w = min(WIDTH_MAX_M, max(4.0, 2.0 * area / perim))
            n_channels += 1
        n_pts += len(pl)
        rasterize_polygon(sdf, flow_x, flow_z, width_m, xs, zs,
                          x_min, x_max, z_min, z_max, width, height,
                          pl, water_w, still,
                          gate=None if still else gate)

    print(f"[{label}] lakes: {n_lakes} water polygons + {n_channels} elongated "
          f"river channels ({n_pts} vertices) baked, 0 excluded, "
          f"in {time.time() - t0:.1f}s")


# ---------------------------------------------------------------------------
# Channel gate: photo water + OSM shingle/sand
# ---------------------------------------------------------------------------

def _scan_fill_grid(mask, ring, value, width, height, x_min, x_max, z_min, z_max):
    """Scanline-fill one closed ring into a flat byte mask on a tier grid."""
    sx = (x_max - x_min) / (width - 1)
    sz = (z_max - z_min) / (height - 1)
    zmin = min(p[1] for p in ring)
    zmax = max(p[1] for p in ring)
    j0 = max(0, int(math.ceil((zmin - z_min) / sz)))
    j1 = min(height - 1, int(math.floor((zmax - z_min) / sz)))
    n = len(ring)
    for j in range(j0, j1 + 1):
        pz = z_min + j * sz
        cross = []
        for i in range(n):
            ax, az = ring[i]
            bx, bz = ring[(i + 1) % n]
            if (az > pz) != (bz > pz):
                cross.append((bx - ax) * (pz - az) / (bz - az) + ax)
        cross.sort()
        base = j * width
        for c in range(0, len(cross) - 1, 2):
            ia = max(0, int(math.ceil((cross[c] - x_min) / sx)))
            ib = min(width - 1, int(math.floor((cross[c + 1] - x_min) / sx)))
            for i in range(ia, ib + 1):
                mask[base + i] = value


def load_sand_rings():
    """OSM natural=shingle|sand rings from the cached landuse bake (offline).

    Returns ``[(outer, holes), ...]`` in world metres, or ``[]`` when the cache
    is absent (the gate then only uses the photo).
    """
    if not os.path.exists(SAND_RINGS_CACHE):
        print(f"[gate] no landuse cache at {SAND_RINGS_CACHE}; sand not gated")
        return []
    with open(SAND_RINGS_CACHE, "r") as fh:
        cache = json.load(fh)
    rings = []
    for tile in cache.get("tiles", {}).values():
        for e in tile:
            if e.get("cat") == "sand" and len(e.get("outer", [])) >= 3:
                rings.append((e["outer"], e.get("holes", [])))
    return rings


def sand_grid(width, height, x_min, x_max, z_min, z_max, rings):
    """Byte mask on a tier grid: 1 where OSM maps shingle/sand (holes cut)."""
    mask = bytearray(width * height)
    for outer, holes in rings:
        ring = [(float(p[0]), float(p[1])) for p in outer]
        _scan_fill_grid(mask, ring, 1, width, height, x_min, x_max, z_min, z_max)
        for h in holes:
            hr = [(float(p[0]), float(p[1])) for p in h]
            if len(hr) >= 3:
                _scan_fill_grid(mask, hr, 0, width, height,
                                x_min, x_max, z_min, z_max)
    return mask


class PhotoGate:
    """Per-pixel water test for channel polygons on one tier.

    ``photo`` is the HD ortho (9.77 m/px, the same classifier as
    scripts/measure_river_widths.py); only the HD tier has one.  ``sand`` is a
    tier-grid mask of OSM shingle/sand.  ``gate(i, j, x, z)`` is True where the
    pixel stays water.
    """

    def __init__(self, width, sand, photo=None):
        self.width = width
        self.sand = sand
        self.photo = photo
        self.n_sand = 0
        self.n_bar = 0

    def __call__(self, i, j, x, z):
        if self.sand is not None and self.sand[j * self.width + i]:
            self.n_sand += 1
            return False
        if self.photo is not None:
            px = self.photo(x, z)
            if px is not None and not px:
                self.n_bar += 1
                return False
        return True


def load_ortho_hd():
    """(pixels, width, height, bounds) of the HD ortho, or None when absent."""
    meta_path = os.path.join(MEDIA, "vipava_ortho_meta.json")
    img_path = os.path.join(MEDIA, "vipava_ortho_hd.jpg")
    if not (os.path.exists(meta_path) and os.path.exists(img_path)):
        return None
    hd = json.load(open(meta_path, "r"))["hd"]
    img = Image.open(img_path).convert("RGB")
    return (img.tobytes(), img.size[0], img.size[1],
            (float(hd["xMin"]), float(hd["xMax"]),
             float(hd["zMin"]), float(hd["zMax"])))


def make_photo_water(ortho):
    """World (x, z) -> True/False photo water, or None outside the HD box."""
    data, w, h, (x0, x1, z0, z1) = ortho

    def test(x, z):
        if not (x0 <= x <= x1 and z0 <= z <= z1):
            return None
        u = int(round((x - x0) / (x1 - x0) * (w - 1)))
        v = int(round((z - z0) / (z1 - z0) * (h - 1)))
        o = (v * w + u) * 3
        return classify_water(data[o], data[o + 1], data[o + 2])
    return test


def pack(sdf, flow_x, flow_z, width_m, width, height, out_path):
    n = width * height
    buf = bytearray(n * 4)
    r_scale = 255.0 / (2.0 * SDF_RANGE)
    w_scale = 255.0 / WIDTH_MAX_M
    for k in range(n):
        r = int((sdf[k] + SDF_RANGE) * r_scale + 0.5)
        if r < 0:
            r = 0
        elif r > 255:
            r = 255
        g = int((flow_x[k] * 0.5 + 0.5) * 255.0 + 0.5)
        if g < 0:
            g = 0
        elif g > 255:
            g = 255
        b = int((flow_z[k] * 0.5 + 0.5) * 255.0 + 0.5)
        if b < 0:
            b = 0
        elif b > 255:
            b = 255
        a = int(width_m[k] * w_scale + 0.5)
        if a < 0:
            a = 0
        elif a > 255:
            a = 255
        o = k * 4
        buf[o] = r
        buf[o + 1] = g
        buf[o + 2] = b
        buf[o + 3] = a
    Image.frombytes("RGBA", (width, height), bytes(buf)).save(out_path)
    return buf


def tier_stats(sdf, flow_x, flow_z, width_m, n):
    inside = 0
    near = 0
    min_sdf = 1e30
    max_sdf = -1e30
    flow_mag = 0.0
    w_min = 1e30
    w_max = -1e30
    for k in range(n):
        v = sdf[k]
        if v < min_sdf:
            min_sdf = v
        if v > max_sdf:
            max_sdf = v
        if v < 0.0:
            inside += 1
        if v < MAX_DIST:
            near += 1
        if width_m[k] > 0.0:
            if width_m[k] < w_min:
                w_min = width_m[k]
            if width_m[k] > w_max:
                w_max = width_m[k]
            flow_mag += math.hypot(flow_x[k], flow_z[k])
    mean_flow = flow_mag / max(1, near)
    return inside, near, min_sdf, max_sdf, w_min, w_max, mean_flow


# ---------------------------------------------------------------------------
# DEM lake-basin flattening
# ---------------------------------------------------------------------------

class DemImage:
    """Editable 16-bit RG-encoded elevation grid (same bytes as dem.js reads).

    Header/scale/offset come straight from ``vipava_meta.json``; the blue
    channel is preserved untouched.
    """

    def __init__(self, path, x_min, x_max, z_min, z_max, offset, scale):
        self.path = path
        img = Image.open(path)
        if img.mode != "RGB":
            img = img.convert("RGB")
        self.w, self.h = img.size
        self.raw = img.tobytes()
        self.x_min = float(x_min)
        self.x_max = float(x_max)
        self.z_min = float(z_min)
        self.z_max = float(z_max)
        self.span_x = self.x_max - self.x_min
        self.span_z = self.z_max - self.z_min
        self.offset = float(offset)
        self.scale = float(scale)
        self.px_x = self.span_x / (self.w - 1)
        self.px_z = self.span_z / (self.h - 1)

    # -- coordinate helpers -------------------------------------------------
    def u_of(self, x):
        return (x - self.x_min) / self.span_x * (self.w - 1)

    def v_of(self, z):
        return (z - self.z_min) / self.span_z * (self.h - 1)

    def x_of(self, i):
        return self.x_min + (i / (self.w - 1)) * self.span_x

    def z_of(self, j):
        return self.z_min + (j / (self.h - 1)) * self.span_z

    def contains(self, x, z, eps=1e-6):
        return (self.x_min - eps <= x <= self.x_max + eps
                and self.z_min - eps <= z <= self.z_max + eps)

    def height(self, idx):
        o = idx * 3
        return ((self.raw[o] << 8) | self.raw[o + 1]) / self.scale + self.offset

    def sample_height(self, x, z):
        """Bilinear height in metres (same decode as src/world/dem.js)."""
        u = clamp(self.u_of(x), 0.0, self.w - 1.0)
        v = clamp(self.v_of(z), 0.0, self.h - 1.0)
        i = int(u)
        j = int(v)
        if i >= self.w - 1:
            i = self.w - 2
        if j >= self.h - 1:
            j = self.h - 2
        fx = u - i
        fz = v - j
        o = (j * self.w + i) * 3
        o2 = o + self.w * 3
        r = self.raw

        def hh(off):
            return ((r[off] << 8) | r[off + 1]) / self.scale + self.offset

        top = hh(o) + (hh(o + 3) - hh(o)) * fx
        bot = hh(o2) + (hh(o2 + 3) - hh(o2)) * fx
        return top + (bot - top) * fz

    def save(self, out):
        tmp = self.path + ".tmp"
        Image.frombytes("RGB", (self.w, self.h), bytes(out)).save(
            tmp, format="PNG", optimize=True)
        os.replace(tmp, self.path)
        return os.path.getsize(self.path)


def _write_height(dem, out, idx, height_m):
    v = int(round((height_m - dem.offset) * dem.scale))
    if v < 0:
        v = 0
    elif v > 65535:
        v = 65535
    o = idx * 3
    out[o] = v >> 8
    out[o + 1] = v & 0xFF


def _polygon_edges(pts):
    n = len(pts)
    return [(pts[i][0], pts[i][1], pts[(i + 1) % n][0], pts[(i + 1) % n][1])
            for i in range(n)]


def _clean_contour(raw):
    """Finite (x, z) ring without a duplicated closing vertex, or None."""
    if not isinstance(raw, list) or len(raw) < 3:
        return None
    pts = []
    for p in raw:
        if (not isinstance(p, (list, tuple)) or len(p) < 2
                or not math.isfinite(p[0]) or not math.isfinite(p[1])):
            return None
        pts.append((float(p[0]), float(p[1])))
    if len(pts) > 3 and math.hypot(pts[0][0] - pts[-1][0],
                                   pts[0][1] - pts[-1][1]) < 1e-6:
        pts.pop()
    return pts if len(pts) >= 3 else None


def _interior_pixels(dem, pts, min_x, max_x, min_z, max_z):
    """Pixel-centre indices inside a polygon (tight bbox), or None."""
    c0 = max(0, int(math.floor(dem.u_of(min_x))))
    c1 = min(dem.w - 1, int(math.ceil(dem.u_of(max_x))))
    r0 = max(0, int(math.floor(dem.v_of(min_z))))
    r1 = min(dem.h - 1, int(math.ceil(dem.v_of(max_z))))
    if c0 > c1 or r0 > r1:
        return None

    inside = set()
    for j in range(r0, r1 + 1):
        pz = dem.z_of(j)
        cross = []
        for ax, az, bx, bz in _polygon_edges(pts):
            if (az > pz) != (bz > pz):
                cross.append((bx - ax) * (pz - az) / (bz - az) + ax)
        if not cross:
            continue
        cross.sort()
        for k in range(0, len(cross) - 1, 2):
            ia = max(c0, int(math.ceil(dem.u_of(cross[k]))))
            ib = min(c1, int(math.floor(dem.u_of(cross[k + 1]))))
            for i in range(ia, ib + 1):
                inside.add(j * dem.w + i)
    return inside, c0, c1, r0, r1


def _flatten_dem(dem, lakes, label):
    """Flatten every qualifying lake basin inside one DEM image.

    Returns ``(flattened, skipped_low, skipped_shape, skipped_flat,
    inside_px, ring_px)``.
    """
    out = bytearray(dem.raw)
    blend = LAKE_FLATTEN_SHORE_M
    flattened = 0
    skipped_low = 0
    skipped_shape = 0
    skipped_flat = 0
    inside_px = 0
    ring_px = 0
    records = []
    all_inside = set()
    t0 = time.time()

    for raw in lakes:
        pts = _clean_contour(raw)
        if pts is None:
            continue
        area = polygon_area(pts)
        if area < LAKE_FLATTEN_MIN_AREA_M2:
            continue
        compactness = polygon_compactness(pts)
        if compactness < LAKE_FLATTEN_MIN_COMPACTNESS:
            skipped_shape += 1
            continue

        xs = [p[0] for p in pts]
        zs = [p[1] for p in pts]
        min_x, max_x = min(xs), max(xs)
        min_z, max_z = min(zs), max(zs)
        if (max_x < dem.x_min - blend or min_x > dem.x_max + blend
                or max_z < dem.z_min - blend or min_z > dem.z_max + blend):
            continue

        interior = _interior_pixels(dem, pts, min_x, max_x, min_z, max_z)
        if interior is None:
            continue
        inside, _ic0, _ic1, _ir0, _ir1 = interior
        if not inside:
            continue
        # Protect this basin from every other lake's shore ring, including
        # basins that were flattened (or left alone) by an earlier pass.
        all_inside.update(inside)

        edges = _polygon_edges(pts)

        # -- waterline: median terrain height around the shoreline ----------
        hs = []
        for ax, az, bx, bz in edges:
            seg = math.hypot(bx - ax, bz - az)
            steps = max(1, int(math.ceil(seg / LAKE_FLATTEN_PERIM_STEP_M)))
            for s in range(steps):
                t = s / steps
                x = ax + (bx - ax) * t
                z = az + (bz - az) * t
                if dem.contains(x, z):
                    hs.append(dem.sample_height(x, z))
        if len(hs) < 3:
            continue
        hs.sort()
        water_y = hs[len(hs) // 2]
        if water_y < LAKE_FLATTEN_MIN_Y:
            skipped_low += 1
            continue

        # Idempotent re-bake: a basin whose interior is already one flat level was
        # flattened by a previous pass. Leave it (and its ring) untouched
        # instead of smoothing the ring again -- which would slowly flatten its
        # way out into the surrounding bank on every run.
        hs_min = 1e30
        hs_max = -1e30
        for idx in inside:
            h = dem.height(idx)
            if h < hs_min:
                hs_min = h
            if h > hs_max:
                hs_max = h
        if hs_max - hs_min <= 0.1:
            skipped_flat += 1
            continue

        # -- pixel window: polygon bbox + the blend ring --------------------
        c0 = max(0, int(math.floor(dem.u_of(min_x - blend))) - 1)
        c1 = min(dem.w - 1, int(math.ceil(dem.u_of(max_x + blend))) + 1)
        r0 = max(0, int(math.floor(dem.v_of(min_z - blend))) - 1)
        r1 = min(dem.h - 1, int(math.ceil(dem.v_of(max_z + blend))) + 1)
        if c0 > c1 or r0 > r1:
            continue

        # -- smooth outer ring: blend water_y back to the original bank -----
        ring = {}
        for ax, az, bx, bz in edges:
            e0 = max(c0, int(math.floor(dem.u_of(min(ax, bx) - blend))) - 1)
            e1 = min(c1, int(math.ceil(dem.u_of(max(ax, bx) + blend))) + 1)
            f0 = max(r0, int(math.floor(dem.v_of(min(az, bz) - blend))) - 1)
            f1 = min(r1, int(math.ceil(dem.v_of(max(az, bz) + blend))) + 1)
            dx = bx - ax
            dz = bz - az
            l2 = dx * dx + dz * dz
            inv_l2 = (1.0 / l2) if l2 > 1e-9 else 0.0
            for j in range(f0, f1 + 1):
                pz = dem.z_of(j)
                for i in range(e0, e1 + 1):
                    px = dem.x_of(i)
                    if inv_l2 > 0.0:
                        t = ((px - ax) * dx + (pz - az) * dz) * inv_l2
                        t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
                        ex = px - (ax + t * dx)
                        ez = pz - (az + t * dz)
                    else:
                        ex = px - ax
                        ez = pz - az
                    d = math.sqrt(ex * ex + ez * ez)
                    if d >= blend:
                        continue
                    k = j * dem.w + i
                    prev = ring.get(k)
                    if prev is None or d < prev:
                        ring[k] = d

        records.append((water_y, inside, ring))
        all_inside.update(inside)
        inside_px += len(inside)
        flattened += 1

    # Apply in two phases so polygon order never matters: first every interior
    # (one flat waterline per lake), then the shore rings -- and a ring never
    # writes into any lake interior. A single interleaved pass let a later
    # lake's ring break an earlier lake's flat bed, which made re-bakes drift.
    for water_y, inside, _ring in records:
        for idx in inside:
            _write_height(dem, out, idx, water_y)

    for water_y, _inside, ring in records:
        for idx, d in ring.items():
            if idx in all_inside:
                continue
            t = d / blend
            s = 0.5 - 0.5 * math.cos(math.pi * t)  # C1 smoothstep
            orig = dem.height(idx)
            _write_height(dem, out, idx, water_y + (orig - water_y) * s)
            ring_px += 1

    size = dem.save(out) if flattened else os.path.getsize(dem.path)
    print(f"[flatten:{label}] {flattened} lake basins flattened "
          f"({inside_px} interior px @ waterline, {ring_px} shore-ring px), "
          f"{skipped_low} skipped below {LAKE_FLATTEN_MIN_Y:.1f} m, "
          f"{skipped_shape} skipped as elongated channels, {skipped_flat} "
          f"already flat; {dem.path} ({size / 1e6:.2f} MB) in "
          f"{time.time() - t0:.1f}s")
    return (flattened, skipped_low, skipped_shape, skipped_flat,
            inside_px, ring_px)


def flatten_lake_basins(meta, water, enabled=True, label="dem"):
    """Flatten all lakes/reservoirs in both baked DEMs (idempotent)."""
    if not enabled:
        print("[flatten] skipped (--no-flatten-dem)")
        return None

    specs = [(
        "regional",
        os.path.join(MEDIA, "vipava_dem.png"),
        -float(meta["sizeM"]) * 0.5,
        float(meta["sizeM"]) * 0.5,
        -float(meta["sizeM"]) * 0.5,
        float(meta["sizeM"]) * 0.5,
        float(meta["offset"]),
        float(meta["scale"]),
    )]
    hd = meta.get("hd")
    if hd:
        specs.append((
            "hd",
            os.path.join(MEDIA, os.path.basename(hd.get("url", "vipava_dem_hd.png"))),
            float(hd["xMin"]), float(hd["xMax"]),
            float(hd["zMin"]), float(hd["zMax"]),
            float(hd["offset"]), float(hd["scale"]),
        ))

    summary = {}
    for name, path, x_min, x_max, z_min, z_max, offset, scale in specs:
        dem = DemImage(path, x_min, x_max, z_min, z_max, offset, scale)
        print(f"[flatten:{name}] {dem.w}x{dem.h} @ {dem.px_x:.2f} x "
              f"{dem.px_z:.2f} m/px, x[{x_min:.0f}..{x_max:.0f}] "
              f"z[{z_min:.0f}..{z_max:.0f}]")
        summary[name] = _flatten_dem(dem, water.get("lakes", []), name)
    return summary


def main():
    t_start = time.time()
    parser = argparse.ArgumentParser(
        description="Bake all inland water into the terrain SDF and flatten "
                    "lake basins in the DEM.")
    parser.add_argument(
        "--no-flatten-dem", action="store_true",
        help="skip the DEM lake-basin flattening pass")
    parser.add_argument(
        "--photo-gate", action="store_true",
        help="also gate channel polygons per pixel with the HD ortho water "
             "classifier (off by default: it misreads shadowed/dark water and "
             "punches ragged holes into real channels, e.g. the Soca at Gorizia)")
    args = parser.parse_args()

    meta = json.load(open(os.path.join(MEDIA, "vipava_meta.json"), "r"))
    ortho = json.load(open(os.path.join(MEDIA, "vipava_ortho_meta.json"), "r"))
    water = json.load(open(os.path.join(MEDIA, "vipava_water.json"), "r"))

    # Previous meta lets an idempotent re-bake keep the stats of the pass that
    # actually flattened the basins instead of reporting "0 flattened".
    meta_path = os.path.join(MEDIA, "vipava_water_meta.json")
    prev_meta = {}
    if os.path.exists(meta_path):
        try:
            with open(meta_path, "r") as fh:
                prev_meta = json.load(fh)
        except (OSError, ValueError):
            prev_meta = {}

    # Flatten every lake/reservoir basin FIRST: the single terrain surface is
    # the only water surface left once the runtime mesh is disabled, so the DEM
    # under each baked water polygon must be horizontal at its waterline.
    flatten_summary = flatten_lake_basins(
        meta, water, enabled=not args.no_flatten_dem)

    lat0 = float(meta["lat0"])
    lon0 = float(meta["lon0"])
    m_per_deg_lat = M_PER_DEG_LAT
    m_per_deg_lon = 111412.84 * math.cos(math.radians(lat0))

    dem = WorldDEM(os.path.join(MEDIA, "vipava_dem.png"),
                   -50000.0, 50000.0, -50000.0, 50000.0)
    hd_meta = meta.get("hd")
    hd_dem = None
    if hd_meta and os.path.exists(os.path.join(
            MEDIA, os.path.basename(hd_meta.get("url", "vipava_dem_hd.png")))):
        hd_dem = WorldDEM(
            os.path.join(MEDIA, os.path.basename(
                hd_meta.get("url", "vipava_dem_hd.png"))),
            float(hd_meta["xMin"]), float(hd_meta["xMax"]),
            float(hd_meta["zMin"]), float(hd_meta["zMax"]))
    elevation = FlowElevation(dem, hd_dem, hd_meta)
    print(f"[sdf] water source: {len(water['rivers'])} rivers, "
          f"{len(water['lakes'])} lakes; DEM {dem.w}x{dem.h}"
          f"{' + HD %dx%d' % (hd_dem.w, hd_dem.h) if hd_dem else ''}")

    # One smoothed elevation profile per river: the downstream heading and the
    # slope-driven flow speed are tier-independent, so they are built once.
    t0 = time.time()
    profiles = [FlowProfile(river["pts"], elevation) for river in water["rivers"]]
    speeds = []
    for ri, profile in enumerate(profiles):
        pts = water["rivers"][ri]["pts"]
        for si in range(len(pts) - 1):
            ax, az = pts[si]
            bx, bz = pts[si + 1]
            l = math.hypot(bx - ax, bz - az)
            if l < 1e-6:
                continue
            fx0, fz0 = profile.flow(
                (profile.dist[si] + profile.dist[si + 1]) * 0.5,
                (bx - ax) / l, (bz - az) / l)
            speeds.append(math.hypot(fx0, fz0))
    if speeds:
        speeds.sort()
        n = len(speeds)
        mean_speed = sum(speeds) / n
        print(f"[flow] {n} segments profiled in {time.time() - t0:.1f}s; "
              f"speed mean {mean_speed:.3f} p10 {speeds[n // 10]:.2f} "
              f"p50 {speeds[n // 2]:.2f} p90 {speeds[9 * n // 10]:.2f} "
              f"max {speeds[-1]:.2f}")

    # Boxes from the theatre config: the fixed HD inset and the regional
    # square (its grid keeps ~98 m texels as the square grows).
    theatre = theatre_cfg.load()
    reg_grid = theatre.grid("rivers")
    tiers = [
        ("riversHd", "vipava_rivers_sdf_hd.png", theatre.hd, 4096, 4096),
        ("riversReg", "vipava_rivers_sdf.png", theatre.regional, reg_grid, reg_grid),
    ]
    sand_rings = load_sand_rings()
    hd_ortho = load_ortho_hd()
    ortho_photo = make_photo_water(hd_ortho) if hd_ortho else None
    # One still/river decision per polygon, shared by both tiers.
    still_flags = classify_still(water["lakes"])

    results = {}
    for name, fname, box, width, height in tiers:
        x_min = float(box["xMin"])
        x_max = float(box["xMax"])
        z_min = float(box["zMin"])
        z_max = float(box["zMax"])
        sx = (x_max - x_min) / (width - 1)
        sz = (z_max - z_min) / (height - 1)
        print(f"[{name}] box x[{x_min:.0f}..{x_max:.0f}] "
              f"z[{z_min:.0f}..{z_max:.0f}] {width}x{height} "
              f"({sx:.2f} x {sz:.2f} m/px)")

        xs = [x_min + (i / (width - 1)) * (x_max - x_min) for i in range(width)]
        zs = [z_min + (j / (height - 1)) * (z_max - z_min) for j in range(height)]

        sdf, fx, fz, wn = make_layer(width, height)
        rasterize_rivers(sdf, fx, fz, wn, xs, zs,
                         x_min, x_max, z_min, z_max, width, height,
                         water["rivers"], profiles, elevation, name)
        # Channel gate: OSM shingle/sand always; the HD photo only on the HD tier
        # (the regional ortho cannot resolve a 34 m channel at ~98 m/texel).
        sand = (sand_grid(width, height, x_min, x_max, z_min, z_max, sand_rings)
                if sand_rings else None)
        gate = PhotoGate(width, sand, ortho_photo if (name == "riversHd" and args.photo_gate) else None)
        rasterize_lakes(sdf, fx, fz, wn, xs, zs,
                        x_min, x_max, z_min, z_max, width, height,
                        water["lakes"], name, gate=gate,
                        still_flags=still_flags)
        print(f"[{name}] channel gate: {gate.n_sand} ribbon px on OSM shingle/sand, "
              f"{gate.n_bar} ribbon px not water in the photo -> bank")

        t0 = time.time()
        out_path = os.path.join(MEDIA, fname)
        buf = pack(sdf, fx, fz, wn, width, height, out_path)
        inside, near, lo, hi, wlo, whi, mflow = tier_stats(
            sdf, fx, fz, wn, width * height)
        print(f"[{name}] packed in {time.time() - t0:.1f}s -> {out_path} "
              f"({os.path.getsize(out_path)/1e6:.2f} MB)")
        print(f"[{name}] sdf m: min {lo:.2f} max {hi:.2f}; "
              f"inside-bank px {inside} ({100.0*inside/(width*height):.2f}%), "
              f"near px {near}; width {wlo:.1f}..{whi:.1f} m; "
              f"mean |flow| {mflow:.3f}")

        results[name] = {
            "url": f"./media/{fname}",
            "width": width,
            "height": height,
            "xMin": x_min,
            "xMax": x_max,
            "zMin": z_min,
            "zMax": z_max,
            "pxSizeX": round(sx, 4),
            "pxSizeZ": round(sz, 4),
            "sdfRangeM": SDF_RANGE,
            "largeLakeMinAreaM2": LARGE_LAKE_MIN_AREA_M2,
            "largeLakeMinCompactness": LARGE_LAKE_MIN_COMPACTNESS,
            "channels": {
                "r": "sdfNorm",
                "g": "flowX",
                "b": "flowZ",
                "a": "widthNorm",
            },
            "flow": {
                "decode": "vec2(g, b) * 2.0 - 1.0",
                "direction": "downhill along the river polyline (DEM-smoothed)",
                "speedMin": FLOW_SPEED_MIN,
                "speedMax": FLOW_SPEED_MAX,
                "speedCurve": [[g, v] for g, v in FLOW_SPEED_CURVE],
                "speedWindowM": FLOW_SPEED_WINDOW_M,
                "directionWindowM": FLOW_DIR_WINDOW_M,
                "stillWater": 128,
            },
        }

    with Image.open(os.path.join(MEDIA, "vipava_sea.png")) as _sea_im:
        sea_w, sea_h = _sea_im.size
    sea_px_x = theatre.size_m / (sea_w - 1)
    sea_px_z = theatre.size_m / (sea_h - 1)
    flatten_dem_report = {
        name: {
            "flattened": stats[0],
            "skippedBelowSeaLevel": stats[1],
            "skippedElongated": stats[2],
            "skippedAlreadyFlat": stats[3],
            "interiorPixels": stats[4],
            "shoreRingPixels": stats[5],
        }
        for name, stats in (flatten_summary or {}).items()
    }
    prev_flat = prev_meta.get("lakeBasinFlattening") or {}
    if flatten_summary is None:
        # --no-flatten-dem: the DEM keeps whatever an earlier pass flattened, so
        # republish that pass's report instead of claiming the basins aren't.
        flatten_enabled = bool(prev_flat.get("enabled", False))
        flatten_dem_report = prev_flat.get("dem") or {}
    else:
        flatten_enabled = True
        if (prev_flat.get("enabled")
                and isinstance(prev_flat.get("dem"), dict)
                and all(stats[0] == 0 for stats in flatten_summary.values())):
            # Idempotent re-bake: nothing needed flattening because an earlier
            # pass already did it, so keep that pass's report instead of zeros.
            flatten_dem_report = prev_flat["dem"]

    out = {
        "version": 1,
        "projection": {
            "lat0": lat0,
            "lon0": lon0,
            "mPerDegLat": m_per_deg_lat,
            "mPerDegLon": m_per_deg_lon,
        },
        "sea": {
            "url": "./media/vipava_sea.png",
            "width": sea_w,
            "height": sea_h,
            "xMin": theatre.regional["xMin"],
            "xMax": theatre.regional["xMax"],
            "zMin": theatre.regional["zMin"],
            "zMax": theatre.regional["zMax"],
            "pxSizeX": round(sea_px_x, 4),
            "pxSizeZ": round(sea_px_z, 4),
            "depthMaxM": 35.0,
            "shoreDistMaxM": 250.0,
            "channels": {
                "r": "depthNorm",
                "g": "shoreDistNorm",
                "b": "sediment",
                "a": "seaMask",
            },
        },
        "riversHd": results["riversHd"],
        "riversReg": results["riversReg"],
        "allLakesBaked": True,
        "allRiversBaked": True,
        "lakeBasinFlattening": {
            "enabled": flatten_enabled,
            "minAreaM2": LAKE_FLATTEN_MIN_AREA_M2,
            "minCompactness": LAKE_FLATTEN_MIN_COMPACTNESS,
            "shoreBlendM": LAKE_FLATTEN_SHORE_M,
            "minWaterlineY": LAKE_FLATTEN_MIN_Y,
            "dem": flatten_dem_report,
        },
        "largeLakeMinAreaM2": LARGE_LAKE_MIN_AREA_M2,
        "largeLakeMinCompactness": LARGE_LAKE_MIN_COMPACTNESS,
        "source": {
            "bathymetry": "EMODnet Bathymetry WCS emodnet:mean (EPSG:4326)",
            "dem": "./media/vipava_dem.png",
            "water": "./media/vipava_water.json",
        },
    }
    # Merge, don't replace: bake_coast_sdf.py owns the "coast" section of this
    # same file, so keep every key this bake does not write.
    merged = dict(prev_meta)
    merged.update(out)
    with open(meta_path, "w") as fh:
        json.dump(merged, fh, indent=2)
        fh.write("\n")
    print(f"[sdf] wrote {meta_path}")
    print(f"[sdf] done in {time.time() - t_start:.1f}s")


if __name__ == "__main__":
    main()