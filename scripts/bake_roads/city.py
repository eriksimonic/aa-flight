# City bump, street-light and airport night-light stamping for the road bake.
# Split from scripts/bake_road_sdf.py (pure move).

from PIL import Image, ImageFilter
import math
import time

from .common import (
    BUILDING_CORE_M,
    BUILDING_GLOW_M,
    BUILDING_GLOW_PEAK,
    BUMP_HALO_M,
    NIGHT_BLUR_M,
    ROAD_CORE_M,
    ROAD_GLOW_M,
    ROAD_GLOW_PEAK,
    ROAD_MASK_M,
    URBAN_HALO_M,
    clamp,
)


# ---------------------------------------------------------------------------
# City bump + urban mask + night lights
# ---------------------------------------------------------------------------

def stamp_buildings(grid, buildings, bump, urban, night, height_max_m,
                    emit_weights=None):
    """Slab-stamp every FBLD footprint into the three float layers.

    ``emit_weights`` (optional, aligned with ``buildings``) scales only the
    night-light emission by settlement size; bump and urban stay unchanged.
    """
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

    for bi, (x, z, bw, bd, bh, rot) in enumerate(buildings):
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
        if emit_weights is not None:
            ew = emit_weights[bi]
            core_peak *= ew
            amb_peak *= ew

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


def stamp_road_lights(grid, segments, night, road_mask, seg_weights=None):
    """Continuous warm streetlight ribbons + the A-channel road-density mask.

    ``road_mask`` may be None when the pass only adds light (bridge decks are
    lit at night but their asphalt stays 3D in roadnet.js). ``seg_weights``
    (optional, aligned with ``segments``) scales only the light strength.
    """
    w, h = grid.w, grid.h
    x0, z0 = grid.x_min, grid.z_min
    inv_sx, inv_sz = 1.0 / grid.sx, 1.0 / grid.sz
    xs, zs = grid.xs, grid.zs
    nseg = 0
    t0 = time.time()
    inv_core = 1.0 / ROAD_CORE_M
    inv_glow = 1.0 / ROAD_GLOW_M

    for si, seg in enumerate(segments):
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
        if seg_weights is not None:
            strength *= seg_weights[si]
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
