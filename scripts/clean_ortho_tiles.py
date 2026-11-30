"""Per-tile cleanup of the raw Esri-derived ortho tiles (Pillow only).

Runs between bake_raw() and the colour pass in scripts/bake_ortho_tiles.py.
Three steps per raw tile, each reporting what it did:

1. Seam detection + correction. A straight N-S step between two source
   captures shows as a column where the luminance/colour jumps consistently
   over the whole tile height. Detected against the harmonized reference
   (the composited macro/regional/HD tiers on the cell grid): the side whose
   colour deviates more from the reference gets a gain that ramps back to 1
   over +-600 m (cosine). Only the deviating side is touched.

2. Cloud / haze detection. Bright, low-saturation, low-texture, neutral-tinted
   (B >= R - small, so warm limestone is protected) cells on a 256^2 grid,
   connected blobs larger than 2 ha. Blobs are filled from the harmonized
   reference resampled to the tile frame, colour-matched to a 20 px ring
   around each blob, and feathered over ~60 m (~7 px).

3. Debug masks / reports are written to .temp/ortho_cleanup/.

Deblocking: the 8-px grid probe (.temp/tasks/diag_periodicity.py) found no
fixed output-grid block pattern in the raw tiles, so no deblock is applied
here. The source JPEG grid of Esri z15 is resampled to ~3.2 output px and
can only be removed at the source (bake_vipava_ortho.EsriMosaic).

CLI (debug + report only, does not write the tile JPEGs):
    python3 scripts/clean_ortho_tiles.py --tiles 8_8,8_9
"""

import json
import math
import os
import sys
import time
from collections import deque

from PIL import Image, ImageChops, ImageFilter, ImageStat

TILE_PX = 1024
GUTTER_PX = 32
INNER_PX = TILE_PX - 2 * GUTTER_PX
TILE_M = 8000.0
PX_M = TILE_M / INNER_PX
CELL_PX = 128                       # reference cells per tile

SEAM_MIN_SUM = 12.0                 # summed |dRGB| step across the seam
SEAM_MIN_EXCESS = 20.0              # raw step minus reference step (summed |dRGB|)
SEAM_REF_MAX_RATIO = 0.25           # reference step must be this small vs raw step
SEAM_BANDS = 8                      # row bands that must agree on the sign
SEAM_BAND_AGREE = 7
SEAM_WIN = 6                        # px either side for the step estimate
SIDE_WIN = 40                       # px either side for the ref comparison
RAMP_M = 600.0
GAIN_MIN, GAIN_MAX = 0.60, 1.25      # seam gain clamp (fill_clouds has its own)

CLOUD_GRID = 256
CLOUD_L_MIN = 140                   # absolute floor (cells this dark are never haze)
CLOUD_L_REL = 20                    # luma above local background
CLOUD_S_REL = 12                    # HSV saturation below local background
CLOUD_REF_DIFF = 18                 # luma above the cloud-free reference
CLOUD_BG_CELLS = 10                 # background blur radius (~310 m)
CLOUD_MIN_HA = 2.0
CLOUD_BLOB_L_MIN = 140              # blob mean luma floor
CLOUD_BLOB_S_MAX = 60               # blob mean saturation ceiling
CLOUD_BLOB_REF_DIFF = 18            # blob mean luma above reference
# User-marked haze regions (tile -> raw px boxes [x0,y0,x1,y1] in the 1024 px
# tile). Cloud fill only runs inside these unless --auto-clouds is given.
CLOUD_ZONES = {
    (2, 6): [(668, 236, 728, 292)],   # Kozbana haze, user mark ~ x -28.4 km z -20.1 km
}
FEATHER_M = 60.0
RING_PX = 20

DEBUG_DIR = os.path.join(".temp", "ortho_cleanup")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _edge_pad(img, m):
    """Pad by m px on every side, replicating the edge pixels (no black border)."""
    W, H = img.size
    out = Image.new("RGB", (W + 2 * m, H + 2 * m))
    out.paste(img, (m, m))
    out.paste(img.crop((0, 0, 1, H)).resize((m, H), Image.Resampling.NEAREST), (0, m))
    out.paste(img.crop((W - 1, 0, W, H)).resize((m, H), Image.Resampling.NEAREST), (W + m, m))
    out.paste(out.crop((0, m, W + 2 * m, m + 1)).resize((W + 2 * m, m), Image.Resampling.NEAREST), (0, 0))
    out.paste(out.crop((0, H + m - 1, W + 2 * m, H + m)).resize((W + 2 * m, m), Image.Resampling.NEAREST),
              (0, H + m))
    return out


def tile_ref(ref_small, c, r, cell_px=CELL_PX):
    """Reference crop for tile (c, r) incl. gutter, resampled to 1024 tile px."""
    g = GUTTER_PX * cell_px / INNER_PX
    pad = int(math.ceil(g)) + 2
    padded = _edge_pad(ref_small, pad)
    box = (c * cell_px - g + pad, r * cell_px - g + pad,
           (c + 1) * cell_px + g + pad, (r + 1) * cell_px + g + pad)
    return padded.resize((TILE_PX, TILE_PX), Image.Resampling.BILINEAR, box=box)


def column_profile(img, rows):
    """Per-column channel sums over the given rows (list of 3 lists, length W)."""
    w = img.width
    px = img.tobytes()
    acc = [[0.0] * w for _ in range(3)]
    for y in rows:
        row = px[y * w * 3:(y + 1) * w * 3]
        for c in range(3):
            ch = row[c::3]
            acc[c] = [a + b for a, b in zip(acc[c], ch)]
    return acc


def window_mean(acc, a, b, n):
    return [sum(acc[c][a:b]) / ((b - a) * n) for c in range(3)]


# ---------------------------------------------------------------------------
# 1. Seams
# ---------------------------------------------------------------------------

def detect_seams(raw, ref):
    """Find column steps that are consistent over the tile and absent in the ref."""
    w, h = raw.size
    rows_all = list(range(GUTTER_PX, h - GUTTER_PX, 2))
    n_all = len(rows_all)
    acc = column_profile(raw, rows_all)
    racc = column_profile(ref, rows_all)
    lo, hi = GUTTER_PX + SIDE_WIN, w - GUTTER_PX - SIDE_WIN

    def step(prof, x, n):
        L = window_mean(prof, x - SEAM_WIN, x, n)
        R = window_mean(prof, x, x + SEAM_WIN, n)
        return [R[c] - L[c] for c in range(3)]

    best = None
    for x in range(lo, hi):
        d = step(acc, x, n_all)
        s = sum(d)
        if best is None or abs(s) > abs(best[1]):
            best = (x, s)
    if best is None or abs(best[1]) < SEAM_MIN_SUM:
        return []
    x = best[0]

    # Row-band consistency: the step must keep its sign across the tile height.
    band_h = (h - 2 * GUTTER_PX) // SEAM_BANDS
    agree = 0
    band_steps = []
    for b in range(SEAM_BANDS):
        rows = list(range(GUTTER_PX + b * band_h, GUTTER_PX + (b + 1) * band_h, 2))
        bacc = column_profile(raw, rows)
        d = sum(step(bacc, x, len(rows)))
        band_steps.append(round(d, 1))
        if d * best[1] > 0 and abs(d) >= SEAM_MIN_SUM / 2:
            agree += 1
    if agree < SEAM_BAND_AGREE:
        return []

    # Deviation from the reference on each side of the step.
    rawL = window_mean(acc, x - SIDE_WIN, x, n_all)
    rawR = window_mean(acc, x, x + SIDE_WIN, n_all)
    refL = window_mean(racc, x - SIDE_WIN, x, n_all)
    refR = window_mean(racc, x, x + SIDE_WIN, n_all)
    gL = [min(GAIN_MAX, max(GAIN_MIN, (refL[c] + 2) / (rawL[c] + 2))) for c in range(3)]
    gR = [min(GAIN_MAX, max(GAIN_MIN, (refR[c] + 2) / (rawR[c] + 2))) for c in range(3)]
    devL = sum(abs(g - 1.0) for g in gL)
    devR = sum(abs(g - 1.0) for g in gR)
    side = "left" if devL > devR else "right"
    # A real seam is a raw step the (smooth) reference does not have. If the
    # reference shows the same step, it is terrain (ridge, forest edge, rock).
    raw_s = sum(rawR[c] - rawL[c] for c in range(3))
    ref_s = sum(refR[c] - refL[c] for c in range(3))
    if abs(raw_s - ref_s) < SEAM_MIN_EXCESS or abs(ref_s) > SEAM_REF_MAX_RATIO * abs(raw_s):
        return []
    return [{
        "x": x,
        "delta": [round(v, 1) for v in step(acc, x, n_all)],
        "band_deltas": band_steps,
        "side": side,
        "gain": [round(v, 3) for v in (gL if side == "left" else gR)],
        "ref_step": [round(refR[c] - refL[c], 1) for c in range(3)],
        "raw_step": [round(rawR[c] - rawL[c], 1) for c in range(3)],
    }]


def correct_seams(raw, seams):
    """Apply the deviating side's gain, cosine-ramped to 1 over RAMP_M."""
    if not seams:
        return raw
    w, h = raw.size
    px = bytearray(raw.tobytes())
    for s in seams:
        x0 = s["x"]
        left = s["side"] == "left"
        ramp_px = int(math.ceil(RAMP_M / PX_M))
        xs = range(max(0, x0 - ramp_px), x0) if left else range(x0, min(w, x0 + ramp_px))
        lut = {}
        for x in xs:
            d_m = abs(x - x0 + (0.5 if x >= x0 else -0.5)) * PX_M
            wt = 0.5 + 0.5 * math.cos(math.pi * min(1.0, d_m / RAMP_M))
            lut[x] = [1.0 + (s["gain"][c] - 1.0) * wt for c in range(3)]
        for y in range(h):
            base = y * w * 3
            for x, g in lut.items():
                i = base + x * 3
                for c in range(3):
                    v = px[i + c] * g[c]
                    px[i + c] = 255 if v > 255 else int(v + 0.5)
    return Image.frombytes("RGB", (w, h), bytes(px))


# ---------------------------------------------------------------------------
# 2. Clouds / haze
# ---------------------------------------------------------------------------

def detect_clouds(raw, ref=None, zones=None):
    """Return (blob list, 256^2 mask image L) of cloud/haze blobs > CLOUD_MIN_HA.

    A haze cell must be (a) brighter and less saturated than its own local
    background, and (b) brighter than the cloud-free harmonized reference at
    the same spot by CLOUD_REF_DIFF. (b) is what separates haze from bare
    limestone: rock matches the reference, haze does not. Without (b) the
    relative test alone flagged most of the Nanos slopes.
    """
    L = raw.convert("L").resize((CLOUD_GRID, CLOUD_GRID), Image.Resampling.BOX)
    S = raw.convert("HSV").getchannel("S").resize((CLOUD_GRID, CLOUD_GRID), Image.Resampling.BOX)
    bgL = L.filter(ImageFilter.GaussianBlur(CLOUD_BG_CELLS)).tobytes()
    bgS = S.filter(ImageFilter.GaussianBlur(CLOUD_BG_CELLS)).tobytes()
    lum_c = L.tobytes()
    sat_c = S.tobytes()
    refL = (ref.convert("L").resize((CLOUD_GRID, CLOUD_GRID), Image.Resampling.BOX).tobytes()
            if ref is not None else None)
    n = CLOUD_GRID * CLOUD_GRID
    cand = bytearray(n)
    for i in range(n):
        if (lum_c[i] >= CLOUD_L_MIN and lum_c[i] - bgL[i] >= CLOUD_L_REL
                and sat_c[i] <= bgS[i] - CLOUD_S_REL
                and (refL is None or lum_c[i] - refL[i] >= CLOUD_REF_DIFF)):
            cand[i] = 1
    cell_m = TILE_M / CLOUD_GRID
    min_cells = int(math.ceil(CLOUD_MIN_HA * 10000.0 / (cell_m * cell_m)))
    seen = bytearray(n)
    blobs = []
    out = bytearray(n)
    for start in range(n):
        if not cand[start] or seen[start]:
            continue
        q = deque([start])
        seen[start] = 1
        comp = []
        while q:
            i = q.popleft()
            comp.append(i)
            y, x = divmod(i, CLOUD_GRID)
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < CLOUD_GRID and 0 <= nx < CLOUD_GRID:
                    j = ny * CLOUD_GRID + nx
                    if cand[j] and not seen[j]:
                        seen[j] = 1
                        q.append(j)
        if len(comp) < min_cells:
            continue
        # Blob-level gate: per-cell thresholds let textured limestone through
        # on individual cells; a real haze blob is bright, low-saturation and
        # sits clearly above the reference across its whole area on average.
        m = len(comp)
        mL = sum(lum_c[i] for i in comp) / m
        mS = sum(sat_c[i] for i in comp) / m
        mD = (sum(lum_c[i] - refL[i] for i in comp) / m) if refL is not None else CLOUD_REF_DIFF
        if mL < CLOUD_BLOB_L_MIN or mS > CLOUD_BLOB_S_MAX or mD < CLOUD_BLOB_REF_DIFF:
            continue
        ys = [divmod(i, CLOUD_GRID)[0] for i in comp]
        xs = [divmod(i, CLOUD_GRID)[1] for i in comp]
        px_box = [min(xs) * 4, min(ys) * 4, (max(xs) + 1) * 4, (max(ys) + 1) * 4]
        if zones is not None:
            cx = (px_box[0] + px_box[2]) / 2.0
            cy = (px_box[1] + px_box[3]) / 2.0
            if not any(z[0] <= cx <= z[2] and z[1] <= cy <= z[3] for z in zones):
                continue
        for i in comp:
            out[i] = 255
        blobs.append({
            "cells": m,
            "ha": round(m * cell_m * cell_m / 10000.0, 2),
            "px_box": px_box,
            "meanL": round(mL, 1), "meanS": round(mS, 1), "meanRefDiff": round(mD, 1),
        })
    return blobs, Image.frombytes("L", (CLOUD_GRID, CLOUD_GRID), bytes(out))


def fill_clouds(raw, grid_mask, ref_tile):
    """Replace blob pixels with colour-matched reference, feathered ~60 m."""
    mask = grid_mask.resize((TILE_PX, TILE_PX), Image.Resampling.BILINEAR)
    mask = mask.point(lambda v: 255 if v >= 128 else 0).filter(ImageFilter.MaxFilter(9))
    ring = ImageChops.subtract(mask.filter(ImageFilter.MaxFilter(2 * RING_PX + 1)), mask)
    rawm = ImageStat.Stat(raw, mask=ring).mean
    fillm = ImageStat.Stat(ref_tile, mask=ring).mean
    gains = [min(1.4, max(0.7, (rawm[c] + 2) / (fillm[c] + 2))) for c in range(3)]
    fill = ref_tile.split()
    fill = [ch.point(lambda v, g=gains[c]: min(255, int(v * g + 0.5))) for c, ch in enumerate(fill)]
    fill = Image.merge("RGB", fill)
    feather_px = FEATHER_M / PX_M
    soft = mask.filter(ImageFilter.GaussianBlur(feather_px / 2.0))
    return Image.composite(fill, raw, soft), gains


# ---------------------------------------------------------------------------
# Per tile entry point
# ---------------------------------------------------------------------------

def clean_tile(raw, c, r, ref_small, debug_prefix=None, auto_clouds=False):
    """Returns (cleaned RGB tile, report dict).

    Cloud fill is restricted to CLOUD_ZONES unless auto_clouds is set: the
    automatic detector cannot separate haze from bright limestone (Nanos).
    """
    t0 = time.time()
    raw = raw.convert("RGB")
    ref = tile_ref(ref_small, c, r)
    seams = detect_seams(raw, ref)
    img = correct_seams(raw, seams)
    zones = None if auto_clouds else CLOUD_ZONES.get((c, r), [])
    blobs, grid_mask = detect_clouds(img, ref, zones=zones)
    if blobs:
        img, gains = fill_clouds(img, grid_mask, ref)
    else:
        gains = None
    if debug_prefix:
        os.makedirs(DEBUG_DIR, exist_ok=True)
        grid_mask.resize((CLOUD_GRID * 2, CLOUD_GRID * 2), Image.Resampling.NEAREST).save(
            os.path.join(DEBUG_DIR, f"{debug_prefix}_cloudmask.png"))
    report = {"tile": f"{c}_{r}", "seams": seams, "clouds": blobs,
              "fill_gain": [round(g, 3) for g in gains] if gains else None,
              "seconds": round(time.time() - t0, 2)}
    return img, report


def main(argv):
    import bake_ortho_tiles as bot  # noqa: E402  (grid constants + reference)
    tiles = None
    if "--tiles" in argv:
        spec = argv[argv.index("--tiles") + 1]
        tiles = [tuple(int(v) for v in t.split("_")) for t in spec.split(",")]
    else:
        tiles = [(c, r) for r in range(bot.ROWS) for c in range(bot.COLS)]
    t0 = time.time()
    W, H = bot.COLS * CELL_PX, bot.ROWS * CELL_PX
    ref_small = bot.build_reference(W, H)
    reports = []
    for c, r in tiles:
        raw = Image.open(bot.raw_path(c, r))
        _, rep = clean_tile(raw, c, r, ref_small, debug_prefix=f"{c}_{r}",
                            auto_clouds="--auto-clouds" in argv)
        reports.append(rep)
        if rep["seams"] or rep["clouds"]:
            print(json.dumps(rep))
    os.makedirs(DEBUG_DIR, exist_ok=True)
    with open(os.path.join(DEBUG_DIR, "report.json"), "w") as f:
        json.dump(reports, f, indent=1)
    print(f"[clean] {len(tiles)} tiles in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main(sys.argv[1:])
