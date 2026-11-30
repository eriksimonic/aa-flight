#!/usr/bin/env python3
"""Open-land mask from Esri World Imagery z15 texture (I-C38 / fp3b).

Produces a soft mask (0 = keep the old imagery, 255 = sharp near-tier imagery)
at the z15 native pixel size (~3.33 m/px) for the near ortho tier. The mask is
1 - TREE COVER: every cultivated open-land class (fields, meadows, vineyards,
orchards) is field; only tree cover (forest, tree lines, hedges, woodland) is
non-field, because that keeps the bump-map detail of the old imagery.
Uses the cached z15 tiles only (never downloads). Pure Python + PIL (numpy is
not installed).

Core:  field_mask(rgb, px_m, x0=None, z0=None) -> PIL 'L' image
       Importable from scripts/bake_ortho_near.py; no extra texture is needed at
       runtime: the bake does near*mask + far*(1-mask).

Method (see .temp/tasks/fp3.report.md, section fp3b):
  1. Speckle: |L - median3(L)|, box-blurred. Canopy, hedges and tree lines score high.
  2. Local mean: L box-blurred over about 10 m (two passes of radius 1).
     Tree cover = speckle high AND local mean dark. Vineyard and orchard rows are
     speckled too, but the soil or grass between the rows keeps the local mean bright.
  3. Non-field = tree cover, or very dark (L < dark_L, shadow), or very bright
     (L > bright_L, roofs, bare chalk), or urban/rock in the OSM land-use raster
     when the world origin is known (urban and rock are never open land).
  4. Morphology: open and close (1 px), drop field components below
     min_field_m2, and drop small field specks (< small_field_m2) whose 30 m ring
     is mostly tree cover (dark canopy blobs inside forest). Fill small non-field
     holes only when they hold no tree cover and no OSM veto.
  5. A 1-px Gaussian feather.

Run from the worktree root:
    python3 scripts/bake_field_mask.py [--windows 3to,podraga,forest_edge,vineyard] [--out .temp/tasks/fp3]
    python3 scripts/bake_field_mask.py --selftest
"""
import argparse
import json
import math
import os
import sys
import time
from collections import deque

from PIL import Image, ImageChops, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import bake_parcels as bp  # noqa: E402  (z15 loader + projection helpers, not copied)

OUT_DIR = os.path.join(ROOT, '.temp', 'tasks', 'fp3')
LANDUSE_PNG = bp.LANDUSE_PNG

# Thresholds. Recorded verbatim in meta.json.
THRESH = {
    'speckle_blur_px': 1,        # box blur radius of the median residual (px)
    'speckle_tree': 6.0,         # speckle level (0..255) above which a dark area is tree cover
    'mean_blur_px': 1,           # box radius of one local-mean pass (px); applied twice (~10 m)
    'tree_mean_L': 95,           # local mean L below this (with high speckle): tree cover
    'tree_dark_mean_L': 60,      # local mean L below this (any speckle): deep-shadow tree cover
    'dark_L': 40,                # L below this: non-field (deep shadow)
    'bright_L': 225,             # L above this: non-field (roofs, bare chalk)
    'landuse_veto': True,        # OSM urban/rock veto when the window origin is known
    'open_px': 1,                # opening radius (px) on the field mask
    'close_px': 1,               # closing radius (px) on the field mask
    'min_field_m2': 1500.0,      # field components smaller than this: non-field
    'small_field_m2': 2500.0,    # field specks below this are dropped when surrounded by trees
    'ring_m': 30.0,              # ring width (m) around a speck for the tree-surround test
    'ring_tree_frac': 0.5,       # ring tree-cover fraction above which a speck is dropped
    'min_hole_m2': 1500.0,       # non-field holes smaller than this: field (if no tree/veto)
    'feather_px': 1.0,           # Gaussian feather sigma (px), ~1-2 px soft edge
}

WINDOWS = {
    # name: (x0, z0, w, h) world metres, NW corner, +x east, +z south
    '3to': (0.0, 800.0, 3200.0, 1600.0),
    'podraga': (4850.0, 7600.0, 1600.0, 1600.0),
    # Picked from the OSM land-use raster (25% forest, 70% cultivated, <1% urban/rock,
    # 1600 m grid search, see .temp/tasks/fp3/pick_forest_edge.py): a valley-floor
    # field block that meets forest on the west/north hill slopes.
    'forest_edge': (-4600.0, 1000.0, 1600.0, 1600.0),
    # fp3b: vineyard-rich block with forest next to it (land-use R = 255 vineyard,
    # 54% vineyard, 32% forest, 1.1% urban/rock; .temp/tasks/fp3b_pick_vineyard.py).
    'vineyard': (-19200.0, -2800.0, 1600.0, 1600.0),
}

CLASS_COL_FIELD = (60, 220, 60)
CLASS_COL_NON = (230, 50, 50)


def _rgb_to_L(rgb):
    return rgb.convert('L')


def _speckle(L, t):
    med = L.filter(ImageFilter.MedianFilter(3))
    res = ImageChops.difference(L, med)
    if t['speckle_blur_px'] > 0:
        res = res.filter(ImageFilter.BoxBlur(t['speckle_blur_px']))
    return res


def _local_mean(L, t):
    """Box-blurred L over about 10 m (two passes of radius mean_blur_px)."""
    out = L
    for _ in range(2):
        out = out.filter(ImageFilter.BoxBlur(t['mean_blur_px']))
    return out


def _landuse_veto_map(px_m, W, H, x0, z0, lu):
    """Boolean bytes (1 = urban or rock, veto) at native px, nearest OSM texel."""
    lup = lu.load()
    out = bytearray(W * H)
    for j in range(H):
        z = z0 + (j + 0.5) * px_m
        row = min(max(int((z - bp.LU_Z0) / bp.LU_H * bp.LU_N), 0), bp.LU_N - 1)
        for i in range(W):
            x = x0 + (i + 0.5) * px_m
            col = min(max(int((x - bp.LU_X0) / bp.LU_W * bp.LU_N), 0), bp.LU_N - 1)
            _, _, lb, la = lup[col, row]
            if la >= bp.LU_URBAN_T or lb >= bp.LU_ROCK_T:
                out[j * W + i] = 1
    return out


def _components(mask, W, H, value=255):
    """4-connected components of pixels == value. Returns list of pixel-index lists."""
    seen = bytearray(W * H)
    comps = []
    for s in range(W * H):
        if mask[s] != value or seen[s]:
            continue
        seen[s] = 1
        comp = [s]
        q = deque([s])
        while q:
            i = q.popleft()
            x = i % W
            y = i // W
            for j in ((i - 1) if x > 0 else -1, (i + 1) if x + 1 < W else -1,
                      (i - W) if y > 0 else -1, (i + W) if y + 1 < H else -1):
                if j >= 0 and not seen[j] and mask[j] == value:
                    seen[j] = 1
                    comp.append(j)
                    q.append(j)
        comps.append(comp)
    return comps


def _drop_small(mask_bytes, W, H, min_px, from_value, to_value):
    for comp in _components(mask_bytes, W, H, from_value):
        if len(comp) < min_px:
            for i in comp:
                mask_bytes[i] = to_value
    return mask_bytes


def _drop_tree_surrounded(field, tree, W, H, px_m, t):
    """Drop small field specks whose ring (ring_m wide) is mostly tree cover.

    field, tree: bytearrays (255 = set). Field specks below small_field_m2 are
    cleared in `field` when tree cover makes up more than ring_tree_frac of the ring.
    """
    area = px_m * px_m
    max_px = int(t['small_field_m2'] / area)
    r = max(1, int(round(t['ring_m'] / px_m)))
    k = 2 * r + 1
    dropped = 0
    for comp in _components(field, W, H, 255):
        if len(comp) >= max_px:
            continue
        xs = [i % W for i in comp]
        ys = [i // W for i in comp]
        x0, x1 = max(min(xs) - r - 1, 0), min(max(xs) + r + 2, W)
        y0, y1 = max(min(ys) - r - 1, 0), min(max(ys) + r + 2, H)
        cw, ch = x1 - x0, y1 - y0
        cbuf = bytearray(cw * ch)
        tbuf = bytearray(cw * ch)
        for i in comp:
            cbuf[(i // W - y0) * cw + (i % W - x0)] = 255
        for j in range(ch):
            base = (y0 + j) * W + x0
            tbuf[j * cw:(j + 1) * cw] = tree[base:base + cw]
        cimg = Image.frombytes('L', (cw, ch), bytes(cbuf))
        timg = Image.frombytes('L', (cw, ch), bytes(tbuf))
        dil = cimg.filter(ImageFilter.MaxFilter(k))
        ring = ImageChops.subtract(dil, cimg)
        ring_tree = ImageChops.multiply(ring, timg)
        n_ring = ring.histogram()[255]
        n_tree = ring_tree.histogram()[255]
        if n_ring > 0 and n_tree / n_ring > t['ring_tree_frac']:
            for i in comp:
                field[i] = 0
            dropped += 1
    return field, dropped


def field_mask(rgb, px_m, x0=None, z0=None, thresh=None, debug=None):
    """Soft open-land mask (PIL 'L', 0 = tree cover / non-field, 255 = open land).

    rgb: PIL RGB image at native z15 resolution, px_m: metres per pixel.
    x0, z0: world metres of the crop's NW corner (optional; enables the OSM veto).
    debug: optional dict; intermediate images are stored into it when given.
    """
    t = dict(THRESH)
    if thresh:
        t.update(thresh)
    rgb = rgb.convert('RGB')
    W, H = rgb.size
    L = _rgb_to_L(rgb)
    spk = _speckle(L, t)
    Lm = _local_mean(L, t)
    sb = spk.tobytes()
    Lb = L.tobytes()
    Mb = Lm.tobytes()
    veto = bytearray(W * H)
    if t['landuse_veto'] and x0 is not None and z0 is not None and os.path.isfile(LANDUSE_PNG):
        veto = _landuse_veto_map(px_m, W, H, x0, z0, Image.open(LANDUSE_PNG).convert('RGBA'))
    # tree cover: speckled AND dark local mean (canopy with shadow gaps)
    # tree cover: speckled canopy with a dark local mean, OR a very dark local mean
    # (smooth deep-shadow forest interior, which has no speckle)
    tree = bytearray(W * H)
    for i in range(W * H):
        if (sb[i] > t['speckle_tree'] and Mb[i] < t['tree_mean_L']) or Mb[i] < t['tree_dark_mean_L']:
            tree[i] = 255
    # 255 = open-land candidate: not tree, not too dark/bright, not urban/rock
    m = bytearray(W * H)
    for i in range(W * H):
        if tree[i] or veto[i]:
            continue
        if Lb[i] < t['dark_L'] or Lb[i] > t['bright_L']:
            continue
        m[i] = 255
    if debug is not None:
        debug['spk'] = spk
        debug['tree'] = Image.frombytes('L', (W, H), bytes(tree))
        debug['raw'] = Image.frombytes('L', (W, H), bytes(m))
    img = Image.frombytes('L', (W, H), bytes(m))
    if t['open_px'] > 0:
        k = 2 * t['open_px'] + 1
        img = img.filter(ImageFilter.MinFilter(k)).filter(ImageFilter.MaxFilter(k))
    if t['close_px'] > 0:
        k = 2 * t['close_px'] + 1
        img = img.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(k))
    m = bytearray(img.tobytes())
    area = px_m * px_m
    m = _drop_small(m, W, H, max(1, int(t['min_field_m2'] / area)), 255, 0)
    m, n_drop = _drop_tree_surrounded(m, tree, W, H, px_m, t)
    # fill small non-field holes that hold no tree cover and no OSM veto
    inv = bytearray(255 - v for v in m)
    hole_max = max(1, int(t['min_hole_m2'] / area))
    for comp in _components(inv, W, H, 255):
        if len(comp) >= hole_max:
            continue
        if any(tree[i] or veto[i] for i in comp):
            continue
        for i in comp:
            inv[i] = 0
    m = bytearray(255 - v for v in inv)
    out = Image.frombytes('L', (W, H), bytes(m))
    if t['feather_px'] > 0:
        out = out.filter(ImageFilter.GaussianBlur(t['feather_px']))
    if debug is not None:
        debug['clean'] = out
        debug['ring_dropped'] = n_drop
    return out


def overlay(rgb, mask, path):
    """Open land green / tree cover red at 40 % over the rgb crop."""
    W, H = rgb.size
    green = Image.new('RGB', (W, H), CLASS_COL_FIELD)
    red = Image.new('RGB', (W, H), CLASS_COL_NON)
    tint = Image.composite(green, red, mask)
    out = Image.blend(rgb.convert('RGB'), tint, 0.4)
    out.save(path)


def window_crop(name, t_path=None):
    x0, z0, w, h = WINDOWS[name]
    cache = bp.find_cache(None)
    size = max(w, h)
    crop, ntiles = bp.load_window(cache, x0, z0, size)
    mpx = (156543.03392 * math.cos(math.radians(bp.LAT0))) / (2 ** bp.ZOOM)
    W = int(round(w / mpx))
    H = int(round(h / mpx))
    crop = crop.crop((0, 0, W, H))
    return crop, mpx, ntiles


def run_window(name, out_dir, thresh=None):
    t0 = time.time()
    rgb, mpx, ntiles = window_crop(name)
    dbg = {}
    x0, z0, _, _ = WINDOWS[name]
    mask = field_mask(rgb, mpx, x0=x0, z0=z0, thresh=thresh, debug=dbg)
    secs = time.time() - t0
    W, H = rgb.size
    area_km2 = W * H * mpx * mpx / 1e6
    frac = sum(mask.tobytes()) / (255.0 * W * H)
    tree_frac = dbg['tree'].histogram()[255] / float(W * H)
    rgb.save(os.path.join(out_dir, '%s_rgb.png' % name))
    mask.save(os.path.join(out_dir, '%s_mask.png' % name))
    overlay(rgb, mask, os.path.join(out_dir, '%s_overlay.png' % name))
    dbg['spk'].save(os.path.join(out_dir, '%s_speckle.png' % name))
    dbg['raw'].save(os.path.join(out_dir, '%s_raw.png' % name))
    dbg['tree'].save(os.path.join(out_dir, '%s_tree.png' % name))
    return {
        'window': {'x0': x0, 'z0': z0, 'w': WINDOWS[name][2], 'h': WINDOWS[name][3]},
        'px': [W, H], 'mpx': round(mpx, 4), 'tiles': ntiles,
        'fieldPct': round(100 * frac, 1),
        'treePctRaw': round(100 * tree_frac, 1),
        'ringDropped': dbg.get('ring_dropped', 0),
        'secs': round(secs, 2),
        'secsPerKm2': round(secs / area_km2, 2) if area_km2 > 0 else None,
    }


def selftest():
    """Synthetic: flat strips (field), noisy dark blob (tree), striped vineyard (field)."""
    import random
    W, H = 320, 200
    img = Image.new('RGB', (W, H), (90, 150, 70))
    d = ImageDraw.Draw(img)
    for k, x in enumerate(range(0, 120, 24)):
        c = (150, 170, 80) if k % 2 == 0 else (120, 160, 70)
        d.rectangle((x, 0, x + 23, H - 1), fill=c)
    for k, x in enumerate(range(120, 200, 24)):
        c = (190, 160, 90) if k % 2 == 0 else (170, 150, 80)
        d.rectangle((x, 0, x + 23, H - 1), fill=c)
    # vineyard: bright soil base with 1-px dark rows every 4 px (speckled, bright mean)
    d.rectangle((200, 0, 319, H - 1), fill=(170, 165, 120))
    for x in range(200, 320, 4):
        d.line((x, 0, x, H - 1), fill=(70, 95, 50))
    rnd = random.Random(7)
    px = img.load()
    for y in range(60, 140):
        for x in range(60, 180):
            if (x - 120) ** 2 / 45 ** 2 + (y - 100) ** 2 / 35 ** 2 < 1:
                r = rnd.randint(0, 255)
                px[x, y] = (30 + r // 8, 60 + r // 3, 25 + r // 10)
    dbg = {}
    m = field_mask(img, 3.33, thresh={'min_field_m2': 50, 'min_hole_m2': 50}, debug=dbg)
    mb = m.tobytes()

    def frac(x0, y0, x1, y1):
        vals = [mb[y * W + x] for y in range(y0, y1) for x in range(x0, x1)]
        return sum(vals) / (255.0 * len(vals))
    strips = frac(8, 8, 52, 52)           # flat strips, left
    strips2 = frac(128, 8, 168, 52)       # flat strips, right
    vine = frac(208, 8, 248, 52)          # striped vineyard
    blob = frac(85, 85, 155, 115)         # noisy dark blob = tree cover
    print('selftest field fraction: strips %.2f  strips_right %.2f  vineyard %.2f  noisy_blob %.2f'
          % (strips, strips2, vine, blob))
    ok = strips > 0.8 and strips2 > 0.8 and vine > 0.8 and blob < 0.2
    print('SELFTEST', 'OK' if ok else 'FAIL')
    return 0 if ok else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--windows', default='3to,podraga,forest_edge,vineyard')
    ap.add_argument('--out', default=OUT_DIR)
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--meta', default=None)
    args = ap.parse_args()
    if args.selftest:
        sys.exit(selftest())
    os.makedirs(args.out, exist_ok=True)
    meta = {'schema': 'field_mask/fp3b', 'thresholds': THRESH, 'windows': {}}
    for name in args.windows.split(','):
        if WINDOWS.get(name) is None:
            sys.exit('window %s has no bounds' % name)
        r = run_window(name, args.out)
        meta['windows'][name] = r
        print(name, json.dumps(r))
    with open(args.meta or os.path.join(args.out, 'meta.json'), 'w') as f:
        json.dump(meta, f, indent=1)


if __name__ == '__main__':
    main()
