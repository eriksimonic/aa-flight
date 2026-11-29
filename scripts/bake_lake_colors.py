#!/usr/bin/env python3
"""Bake the per-lake photo colour + clarity/reservoir map (task L1).

Outputs (public/media):
  * vipava_lakes.png       RGBA, 4096 x 3072, on the HD ortho grid
  * vipava_lakes_meta.json box, texel size, encoding and per-lake stats

Grid / uv convention (identical to vipava_ortho_hd.jpg, flipY = false):
  uv = ((x - xMin) / spanX, (z - zMin) / spanZ); row 0 is zMin (north).
  Texel column i is centred at x = xMin + (i + 0.5) * spanX / W (same for rows).

RGBA packing
  R, G, B  the lake's own sRGB colour, sampled from the HD ortho: texels inside
           the polygon eroded ~29 m, local outliers rejected (glint, boats,
           vegetation), normalised-convolution smoothed (sigma ~49 m) so the
           lighter shallow arm survives but speckle does not. Filled over the
           whole polygon and dilated ~59 m outward so bilinear filtering never
           mixes in land. Lakes without a usable photo take the override
           fallback colour (or a neutral grey-green).
  A        0 = not a still lake (outside every lake/reservoir).
           Otherwise  A = low7 + 128 * reservoir  with
           low7 = 64 + round(clarity * 63)   (64..127).
           low7 >= 64 keeps the browser premultiplied-alpha round trip within
           about +-2 levels of the colour channels. The shader samples A at the
           texel centre (nearest) so two lakes never blend their parameters.

The lake set is exactly the still-water set that bake_river_sdf.py rasterises
(its polygon_area / polygon_perimeter helpers and its compactness rule are
reused). Elongated river-channel polygons are not still water and are skipped.

Pure Python + Pillow, like bake_river_sdf.py (no numpy). Writes only into the
project's public/media directory.
"""

import json
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)
import bake_river_sdf as brs  # noqa: E402  (pure helpers + still-water rule)

ROOT = os.path.dirname(SCRIPT_DIR)
MEDIA = os.path.join(ROOT, "public", "media")

ORTHO_FILE = "vipava_ortho_hd.jpg"
WATER_FILE = "vipava_water.json"
OUT_PNG = "vipava_lakes.png"
OUT_META = "vipava_lakes_meta.json"

BOX = {"xMin": -25000.0, "xMax": 15000.0, "zMin": -15000.0, "zMax": 15000.0}
W, H = 4096, 3072

LAT0 = 45.8878
LON0 = 13.8869
M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON = 111412.84 * math.cos(math.radians(LAT0))

ERODE_SIZES = (7, 5, 3)   # MinFilter sizes tried in order (7 px -> ~29 m radius 3 px)
DILATE_SIZE = 13          # MaxFilter size: 6 px = ~59 m outward
SIGMA_LOCAL = 6.0         # px, local reference for outlier rejection (~59 m)
SIGMA_FINAL = 5.0         # px, final lake colour smoothing (~49 m)
PAD = 30                  # px of context around each lake crop
WEIGHT_MIN = 24           # blurred weight (0..255) below which colour is untrusted
MIN_PHOTO_PX = 40         # fewer kept photo texels than this -> fallback colour
ANCHOR_MAX_M = 150.0      # override anchor must lie this close to the polygon

DEFAULT_CLARITY = 0.5
DEFAULT_RESERVOIR = False
DEFAULT_FALLBACK = (72, 96, 92)

# Per-lake override table, keyed by name. The lake is matched through an anchor
# point (the OSM names are not in vipava_water.json). `anchor` is in metres
# (x east, z = -north). `fallback` is used when the HD photo has no usable
# texels for the lake.
LAKE_OVERRIDES = {
    # Dark, muddy/olive-green turbid reservoir. Colour comes from the photo.
    "Vogršček": {
        "anchor": (-12487.0, -1990.0),   # dam
        "clarity": 0.15,
        "reservoir": True,
        "fallback": (46, 68, 52),
    },
    # Placeholders (not in the HD box yet, no photo). Enable when data arrives:
    # "Bohinjsko jezero": {               # emerald blue, clear (approx. anchor)
    #     "anchor_ll": (46.2820, 13.8800),
    #     "clarity": 0.8,
    #     "reservoir": False,
    #     "fallback": (24, 118, 116),
    # },
    # "Cerkniško jezero": {               # blue-green, moderately clear (approx.)
    #     "anchor_ll": (45.7930, 14.3560),
    #     "clarity": 0.5,
    #     "reservoir": False,
    #     "fallback": (46, 110, 116),
    # },
}


def ll_to_xz(lat, lon):
    return ((lon - LON0) * M_PER_DEG_LON, -(lat - LAT0) * M_PER_DEG_LAT)


def point_segment_dist(px, pz, ax, az, bx, bz):
    dx, dz = bx - ax, bz - az
    l2 = dx * dx + dz * dz
    t = 0.0 if l2 <= 1e-12 else max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
    return math.hypot(px - (ax + t * dx), pz - (az + t * dz))


def point_in_poly(px, pz, pts):
    inside = False
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        if (z1 > pz) != (z2 > pz) and px < x1 + (pz - z1) * (x2 - x1) / (z2 - z1):
            inside = not inside
    return inside


def dist_to_poly(px, pz, pts):
    best = float("inf")
    n = len(pts)
    for i in range(n):
        ax, az = pts[i]
        bx, bz = pts[(i + 1) % n]
        best = min(best, point_segment_dist(px, pz, ax, az, bx, bz))
    return best


def is_still(pl):
    """Still-water set, matching the SDF's neutral-flow lakes.

    bake_river_sdf.rasterize_lakes uses compactness >= 0.18 for "still" large
    polygons, which drops Vogrscek (0.085) even though its SDF texels carry no
    flow (G = B = 128). The flatten pass's real-lake floor (0.06, the
    LAKE_FLATTEN_* rule) is the criterion that matches the water the player
    sees, so large polygons use that floor here. Elongated river channels
    (compactness < 0.06) stay excluded.
    """
    area = brs.polygon_area(pl)
    if area < 4.0:
        return False
    if area >= brs.LARGE_LAKE_MIN_AREA_M2:
        return brs.polygon_compactness(pl) >= brs.LAKE_FLATTEN_MIN_COMPACTNESS
    return True


def resolve_overrides(still):
    """Map override names to still-lake indices (nearest polygon to the anchor)."""
    matched = {}
    for name, spec in LAKE_OVERRIDES.items():
        if "anchor" in spec:
            ax, az = spec["anchor"]
        elif "anchor_ll" in spec:
            ax, az = ll_to_xz(*spec["anchor_ll"])
        else:
            continue
        best_i, best_d = None, float("inf")
        for i, pl in still:
            d = 0.0 if point_in_poly(ax, az, pl) else dist_to_poly(ax, az, pl)
            if d < best_d:
                best_i, best_d = i, d
        if best_i is None or best_d > ANCHOR_MAX_M:
            print(f"[lakes] override '{name}': no still lake within {ANCHOR_MAX_M:.0f} m "
                  f"of its anchor (nearest {best_d:.0f} m) -- not applied")
            continue
        print(f"[lakes] override '{name}' -> lake #{best_i} (anchor {best_d:.0f} m away)")
        matched[best_i] = (name, spec)
    return matched


def count(mask):
    return mask.histogram()[255]


def norm_blur(rgb, valid, sigma):
    """Normalised convolution: blur(colour * valid) and blur(valid)."""
    black = Image.new("RGB", rgb.size, (0, 0, 0))
    masked = Image.composite(rgb, black, valid)
    return (masked.filter(ImageFilter.GaussianBlur(sigma)),
            valid.filter(ImageFilter.GaussianBlur(sigma)))


def median(values):
    s = sorted(values)
    return s[len(s) // 2] if s else 0


def clamp8(v):
    return 0 if v < 0 else (255 if v > 255 else int(round(v)))


def low7_from_clarity(clarity):
    return 64 + int(round(max(0.0, min(1.0, clarity)) * 63.0))


def bake_lake(ortho, pl, spec, name):
    """Return (rgb_crop, a_value, dil_mask, box, stats) or None if off-grid."""
    sx = (BOX["xMax"] - BOX["xMin"]) / W
    sz = (BOX["zMax"] - BOX["zMin"]) / H
    pts = [((x - BOX["xMin"]) / sx - 0.5, (z - BOX["zMin"]) / sz - 0.5) for x, z in pl]
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    x0 = max(0, int(math.floor(min(xs))) - PAD)
    y0 = max(0, int(math.floor(min(ys))) - PAD)
    x1 = min(W, int(math.ceil(max(xs))) + PAD + 1)
    y1 = min(H, int(math.ceil(max(ys))) + PAD + 1)
    if x1 <= x0 or y1 <= y0 or max(xs) < 0 or max(ys) < 0 or min(xs) >= W or min(ys) >= H:
        return None
    size = (x1 - x0, y1 - y0)
    npix = size[0] * size[1]

    rgb = ortho.crop((x0, y0, x1, y1))
    local = [(px - x0, py - y0) for px, py in pts]
    full = Image.new("L", size, 0)
    ImageDraw.Draw(full).polygon(local, fill=255)
    n_full = count(full)
    if n_full == 0:
        print(f"[lakes] {name}: polygon covers no HD texel -- skipped")
        return None

    eroded = full
    for k in ERODE_SIZES:
        cand = full.filter(ImageFilter.MinFilter(k))
        if count(cand) >= max(40, 0.25 * n_full):
            eroded = cand
            break
    n_ero = count(eroded)

    # -- local outlier rejection (glint, boats, vegetation) -------------------
    e_b = eroded.tobytes()
    rgb_b = rgb.tobytes()
    idx = [i for i in range(npix) if e_b[i]]
    bc1, bw1 = norm_blur(rgb, eroded, SIGMA_LOCAL)
    c_b = bc1.tobytes()
    w_b = bw1.tobytes()
    resid = []
    judged = []
    for i in idx:
        w = w_b[i]
        if w < WEIGHT_MIN:
            continue
        k = 3 * i
        s = 255.0 / w
        lum_local = (0.2126 * c_b[k] + 0.7152 * c_b[k + 1] + 0.0722 * c_b[k + 2]) * s
        lum_px = 0.2126 * rgb_b[k] + 0.7152 * rgb_b[k + 1] + 0.0722 * rgb_b[k + 2]
        resid.append(abs(lum_px - lum_local))
        judged.append(i)
    keep_bytes = bytearray(e_b)
    if resid:
        med_r = median(resid)
        scale = max(1.4826 * med_r, 2.0)
        thr = max(3.5 * scale, 10.0)
        keep_bytes = bytearray(npix)
        for i, r in zip(judged, resid):
            keep_bytes[i] = 255 if r <= thr else 0
        for i in idx:
            if w_b[i] < WEIGHT_MIN:
                keep_bytes[i] = 255   # thin edge texels: no reference, keep
        if sum(1 for i in idx if keep_bytes[i]) < 0.2 * len(idx):
            keep_bytes = bytearray(e_b)
    valid = Image.frombytes("L", size, bytes(keep_bytes))
    kept_idx = [i for i in range(npix) if keep_bytes[i]]
    n_kept = len(kept_idx)

    photo_ok = n_kept >= MIN_PHOTO_PX
    sample_r = [rgb_b[3 * i] for i in kept_idx]
    sample_g = [rgb_b[3 * i + 1] for i in kept_idx]
    sample_b = [rgb_b[3 * i + 2] for i in kept_idx]
    med_rgb = (median(sample_r), median(sample_g), median(sample_b)) if kept_idx else None

    fallback = spec.get("fallback") if spec else None
    if not photo_ok:
        fb = fallback or med_rgb or DEFAULT_FALLBACK
        print(f"[lakes] {name}: only {n_kept} usable HD texels -- fallback colour {fb}")
        colour = bytearray(bytes(fb) * npix)
        source = "fallback"
        med_out = tuple(fb)
    else:
        # -- normalised-convolution smoothing of the kept photo colour ----------
        bc2, bw2 = norm_blur(rgb, valid, SIGMA_FINAL)
        c2 = bc2.tobytes()
        w2 = bw2.tobytes()
        fb = med_rgb
        colour = bytearray(3 * npix)
        for i in range(npix):
            w = w2[i]
            k = 3 * i
            if w >= WEIGHT_MIN:
                s = 255.0 / w
                colour[k] = clamp8(c2[k] * s)
                colour[k + 1] = clamp8(c2[k + 1] * s)
                colour[k + 2] = clamp8(c2[k + 2] * s)
            else:
                colour[k], colour[k + 1], colour[k + 2] = fb
        source = "photo"
        med_out = med_rgb

    rgb_out = Image.frombytes("RGB", size, bytes(colour))
    dil = full.filter(ImageFilter.MaxFilter(DILATE_SIZE))

    clarity = spec["clarity"] if spec else DEFAULT_CLARITY
    reservoir = bool(spec["reservoir"]) if spec else DEFAULT_RESERVOIR
    a_val = low7_from_clarity(clarity) + (128 if reservoir else 0)

    stats = {
        "source": source,
        "medianSRGB": [int(v) for v in med_out],
        "polygonTexels": n_full,
        "erodedTexels": n_ero,
        "keptTexels": n_kept,
        "rejectedPct": round(100.0 * (n_ero - n_kept) / max(1, n_ero), 1),
        "clarity": round(clarity, 3),
        "reservoir": reservoir,
        "aByte": a_val,
    }
    return rgb_out, a_val, dil, (x0, y0, x1, y1), stats


def main():
    ortho_path = os.path.join(MEDIA, ORTHO_FILE)
    ortho = Image.open(ortho_path).convert("RGB")
    if ortho.size != (W, H):
        raise SystemExit(f"{ORTHO_FILE} is {ortho.size}, expected {(W, H)}")

    water = json.load(open(os.path.join(MEDIA, WATER_FILE), "r"))
    still = []
    for i, pl in enumerate(water["lakes"]):
        if is_still(pl):
            still.append((i, pl))
    print(f"[lakes] {len(still)} still-water polygons (of {len(water['lakes'])} water polygons)")

    overrides = resolve_overrides(still)

    out_rgb = Image.new("RGB", (W, H), (0, 0, 0))
    out_a = Image.new("L", (W, H), 0)

    # Largest first: smaller lakes paint over any shared shore ring.
    order = sorted(still, key=lambda t: -brs.polygon_area(t[1]))
    lakes_meta = []
    n_baked = 0
    for i, pl in order:
        bx = [p[0] for p in pl]
        bz = [p[1] for p in pl]
        if max(bx) < BOX["xMin"] - 500 or min(bx) > BOX["xMax"] + 500 \
                or max(bz) < BOX["zMin"] - 500 or min(bz) > BOX["zMax"] + 500:
            continue
        name, spec = overrides[i] if i in overrides else (f"lake#{i}", None)
        res = bake_lake(ortho, pl, spec, name)
        if res is None:
            continue
        rgb_crop, a_val, dil, box, stats = res
        out_rgb.paste(rgb_crop, (box[0], box[1]), mask=dil)
        out_a.paste(a_val, box, mask=dil)
        n_baked += 1
        area_ha = brs.polygon_area(pl) / 1e4
        lakes_meta.append({"name": name, "index": i, "areaHa": round(area_ha, 2), **stats})
        print(f"[lakes] {name:<18} {area_ha:8.1f} ha  {stats['source']:<8} "
              f"median sRGB {tuple(stats['medianSRGB'])}  texels {stats['polygonTexels']}/"
              f"{stats['erodedTexels']}/{stats['keptTexels']} (rej {stats['rejectedPct']}%)  "
              f"clarity {stats['clarity']}  reservoir {int(stats['reservoir'])}")

    r, g, b = out_rgb.split()
    out = Image.merge("RGBA", (r, g, b, out_a))
    out_path = os.path.join(MEDIA, OUT_PNG)
    out.save(out_path, optimize=True)
    print(f"[lakes] {n_baked} lakes baked -> {out_path} ({os.path.getsize(out_path) / 1e6:.2f} MB)")

    sx = (BOX["xMax"] - BOX["xMin"]) / W
    sz = (BOX["zMax"] - BOX["zMin"]) / H
    meta = {
        "url": "./media/" + OUT_PNG,
        "xMin": BOX["xMin"], "xMax": BOX["xMax"],
        "zMin": BOX["zMin"], "zMax": BOX["zMax"],
        "width": W, "height": H,
        "pxSizeX": round(sx, 4), "pxSizeZ": round(sz, 4),
        "channels": {
            "rgb": "lake colour, sRGB-encoded (decode to linear in the shader)",
            "a": "0 = not a still lake; else low7 = A*255 mod 128 -> clarity = (low7 - 64) / 63; "
                 "reservoir = A*255 >= 128",
        },
        "sampling": "rgb bilinear; a nearest (texel centre)",
        "projection": {"lat0": LAT0, "lon0": LON0, "mPerDegLat": M_PER_DEG_LAT,
                       "mPerDegLon": round(M_PER_DEG_LON, 2), "zAxis": "z = -north"},
        "lakes": lakes_meta,
    }
    meta_path = os.path.join(MEDIA, OUT_META)
    with open(meta_path, "w") as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print(f"[lakes] meta -> {meta_path}")


if __name__ == "__main__":
    main()
