# Grid and road SDF rasterisation / packing for the road bake.
# Split from scripts/bake_road_sdf.py (pure move).

from PIL import Image
import math
import time
from array import array

from .common import (
    GRAVEL_DIR_LEN,
    GRAVEL_PAVED_TOL_M,
    MIN_RENDER_EXTRA_M,
    MIN_RENDER_TEXELS,
    ROAD_SDF_MAX_DIST,
    ROAD_WIDTH_MAX_M,
    clamp,
)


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
