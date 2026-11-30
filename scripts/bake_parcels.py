#!/usr/bin/env python3
"""Bake the Vipava field-parcel map (I-A42 / fp2).

Pure Python + PIL (numpy is not used). Reads the cached Esri World Imagery z15
tiles only and never downloads. Run from the worktree root:

    python3 scripts/bake_parcels.py [--cache DIR] [--windows podraga,podnanos,ajdovscina] [--no-output]

Writes:
  public/media/vipava_parcels.png        512x512 RGBA8, Podraga window
  public/media/vipava_parcels_meta.json  window, channel layout, calibration, stats
  .temp/tasks/fp2/overlay_<window>.png   segmentation overlays (not shipped)

Channel layout of vipava_parcels.png (row 0 = north edge z0, column 0 = west edge x0):
  R  parcel variant hash 1..255 (0 = no parcel)
  G  class: 0 none, 64 green, 128 ripe/ploughed bare, 255 open land, unclassed
  B  distance to parcel edge, metres, 0..16 mapped to 0..255
  A  major-axis bearing, degrees clockwise from north mod 180, mapped to 0..255
"""
import argparse
import json
import math
import os
import subprocess
import sys
import time
from collections import deque

from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT_PNG = os.path.join(ROOT, 'public', 'media', 'vipava_parcels.png')
OUT_META = os.path.join(ROOT, 'public', 'media', 'vipava_parcels_meta.json')
OVERLAY_DIR = os.path.join(ROOT, '.temp', 'tasks', 'fp2')
LANDUSE_PNG = os.path.join(ROOT, 'public', 'media', 'vipava_landuse_hd.png')

# Projection: same constants as scripts/bake_vipava_ortho.py (keep in sync by hand).
LAT0 = 45.8878
LON0 = 13.8869
M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON = 111412.84 * math.cos(math.radians(LAT0))
ZOOM = 15
TILE = 256

# Land-use HD raster extent (public/media/vipava_landuse_meta.json), 2048 texels.
LU_X0, LU_Z0, LU_W, LU_H = -25000.0, -15000.0, 40000.0, 30000.0
LU_N = 2048
LU_URBAN_T = 96   # A channel >= this: urban, excluded from open land
LU_ROCK_T = 96    # B channel >= this: bare rock, excluded from open land

OUT_RES = 512
WIN_SIZE = 1600.0          # metres, square
EDGE_T = 9                 # gradient threshold (fp1 prototype)
COL_T = 22                 # colour-jump threshold (fp1 prototype)
MIN_PX = 60                # minimum parcel, native pixels (~0.07 ha)
AREA_CAP_M2 = 40000.0      # components above this are re-split (leak control)
SPLIT_DEPTH = 3
DIST_INTERIOR = 3          # features are sampled >= 3 px from the parcel edge
EDGE_M_MAX = 16.0

MARKS = {1: (5825, 8873), 2: (6071, 8906), 3: (5580, 8688), 4: (5113, 7743), 5: (5823, 9112)}
MARK_LABEL = {1: 'ripe', 2: 'ripe', 3: 'ripe', 4: 'ripe', 5: 'green'}

# Calibration. Filled in from the feature table printed by a run (see meta.calibration).
EXG_GREEN = 0.04           # green if exG > this AND gmr > GMR_GREEN
GMR_GREEN = 0.02           # (G-R)/sum
RB_RIPE = 0.04             # ripe/ploughed if (R-B)/sum > this and lum > LUM_OPEN_MIN
LUM_DARK = 55              # darker than this: none (woodland, shadow)
LUM_OPEN_MIN = 85

CLASS_CODE = {'none': 0, 'green': 64, 'ripe': 128, 'unknown': 255}
CLASS_COL = {'none': (60, 60, 60), 'green': (60, 200, 60), 'ripe': (230, 150, 40), 'unknown': (120, 120, 255)}

# Named windows: (x0, z0) north-west corner, metres. Podnanos centre (8164, 10712) and
# Ajdovscina centre (45.8857 N, 13.9094 E, approximate) are centred in the window.
AJD_LAT, AJD_LON = 45.8857, 13.9094


def latlon_to_world(lat, lon):
    return (lon - LON0) * M_PER_DEG_LON, -(lat - LAT0) * M_PER_DEG_LAT


def windows():
    ajd_x, ajd_z = latlon_to_world(AJD_LAT, AJD_LON)
    h = WIN_SIZE / 2
    return {
        'podraga': (4850.0, 7600.0),       # covers all five marks with 40-120 m margin
        'podnanos': (8164.0 - h, 10712.0 - h),
        'ajdovscina': (ajd_x - h, ajd_z - h),
    }


def world_to_pxglobal(x, z):
    lat = LAT0 - z / M_PER_DEG_LAT
    lon = LON0 + x / M_PER_DEG_LON
    n = 2.0 ** ZOOM
    xt = (lon + 180.0) / 360.0 * n
    yt = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return xt * TILE, yt * TILE


def find_cache(explicit):
    cands = [explicit] if explicit else []
    cands.append(os.path.join(ROOT, 'theaters', '.bake_cache'))
    try:
        common = subprocess.run(['git', 'rev-parse', '--git-common-dir'], cwd=ROOT,
                                capture_output=True, text=True, check=True).stdout.strip()
        main_root = os.path.dirname(os.path.abspath(os.path.join(ROOT, common)))
        cands.append(os.path.join(main_root, 'theaters', '.bake_cache'))
    except (OSError, subprocess.CalledProcessError):
        pass
    for c in cands:
        if c and os.path.isdir(os.path.join(c, 'esri_world_imagery', str(ZOOM))):
            return c
    sys.exit('no Esri z%d cache found; tried: %s' % (ZOOM, cands))


def load_window(cache, x0, z0, size):
    xa, ya = world_to_pxglobal(x0, z0)
    xb, yb = world_to_pxglobal(x0 + size, z0 + size)
    gx0, gy0 = int(math.floor(xa)), int(math.floor(ya))
    gx1, gy1 = int(math.ceil(xb)), int(math.ceil(yb))
    tx0, tx1 = gx0 // TILE, (gx1 - 1) // TILE
    ty0, ty1 = gy0 // TILE, (gy1 - 1) // TILE
    canvas = Image.new('RGB', ((tx1 - tx0 + 1) * TILE, (ty1 - ty0 + 1) * TILE), (128, 128, 128))
    missing = []
    ntiles = 0
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            f = os.path.join(cache, 'esri_world_imagery', str(ZOOM), str(ty), '%d.jpg' % tx)
            if not os.path.isfile(f):
                missing.append('%d/%d' % (ty, tx))
                continue
            canvas.paste(Image.open(f).convert('RGB'), ((tx - tx0) * TILE, (ty - ty0) * TILE))
            ntiles += 1
    if missing:
        sys.exit('missing cached tiles (no download allowed): %s' % missing)
    crop = canvas.crop((gx0 - tx0 * TILE, gy0 - ty0 * TILE, gx1 - tx0 * TILE, gy1 - ty0 * TILE))
    return crop, ntiles


def orient(pix, W):
    n = len(pix)
    mx = sum(i % W for i in pix) / n
    my = sum(i // W for i in pix) / n
    cxx = cyy = cxy = 0.0
    for i in pix:
        dx = (i % W) - mx
        dy = (i // W) - my
        cxx += dx * dx
        cyy += dy * dy
        cxy += dx * dy
    cxx /= n
    cyy /= n
    cxy /= n
    th = 0.5 * math.atan2(2 * cxy, cxx - cyy)
    bearing = math.degrees(math.atan2(math.cos(th), -math.sin(th))) % 180
    tr = cxx + cyy
    det = cxx * cyy - cxy * cxy
    disc = math.sqrt(max(tr * tr / 4 - det, 0.0))
    l1, l2 = tr / 2 + disc, tr / 2 - disc
    elong = math.sqrt(l1 / l2) if l2 > 1e-9 else 99.0
    return bearing, elong, mx, my


def classify(exg, gmr, rbn, lum):
    if lum < LUM_DARK:
        return 'none'
    if exg > EXG_GREEN and gmr > GMR_GREEN:
        return 'green'
    if rbn > RB_RIPE and lum > LUM_OPEN_MIN:
        return 'ripe'
    return 'unknown'


def segment(crop, x0, z0, size, lu):
    W, H = crop.size
    N = W * H
    mpx_x = size / W
    mpx_z = size / H
    mpx = (mpx_x + mpx_z) / 2.0
    area_px = mpx_x * mpx_z

    blur = crop.filter(ImageFilter.GaussianBlur(1.2))
    buf = blur.tobytes()
    R = list(buf[0::3])
    G = list(buf[1::3])
    B = list(buf[2::3])

    # Open-land mask from the land-use raster (nearest texel). Urban and rock are excluded.
    lup = lu.load()
    op = bytearray(N)
    n_open = 0
    for j in range(H):
        z = z0 + (j + 0.5) * mpx_z
        row = min(max(int((z - LU_Z0) / LU_H * LU_N), 0), LU_N - 1)
        for i in range(W):
            x = x0 + (i + 0.5) * mpx_x
            col = min(max(int((x - LU_X0) / LU_W * LU_N), 0), LU_N - 1)
            _, _, lb, la = lup[col, row]
            if la < LU_URBAN_T and lb < LU_ROCK_T:
                op[j * W + i] = 1
                n_open += 1

    # Edge measures: luminance gradient and colour jump (right and down neighbours).
    L = [(R[i] * 3 + G[i] * 6 + B[i]) // 10 for i in range(N)]
    grad = [999] * N
    cdif = [999] * N
    for y in range(1, H - 1):
        for x in range(1, W - 1):
            i = y * W + x
            grad[i] = abs(L[i + 1] - L[i - 1]) + abs(L[i + W] - L[i - W])
            cdif[i] = (abs(R[i + 1] - R[i]) + abs(G[i + 1] - G[i]) + abs(B[i + 1] - B[i])
                       + abs(R[i + W] - R[i]) + abs(G[i + W] - G[i]) + abs(B[i + W] - B[i]))

    def ok(i, te, tc):
        return op[i] and grad[i] <= 2 * te and cdif[i] <= tc

    def nbrs(i):
        x = i % W
        y = i // W
        out = []
        if x + 1 < W:
            out.append(i + 1)
        if x > 0:
            out.append(i - 1)
        if y + 1 < H:
            out.append(i + W)
        if y > 0:
            out.append(i - W)
        return out

    def components(cands, te, tc):
        member = None if cands is None else set(cands)
        seen = set()
        out = []
        for s in (range(N) if cands is None else cands):
            if s in seen or not ok(s, te, tc):
                continue
            seen.add(s)
            comp = [s]
            q = deque([s])
            while q:
                i = q.popleft()
                for j in nbrs(i):
                    if j in seen or (member is not None and j not in member):
                        continue
                    if ok(j, te, tc):
                        seen.add(j)
                        comp.append(j)
                        q.append(j)
            out.append(comp)
        return out

    split_stats = {'big_components': 0, 'remaining_over_cap': 0}

    def refine(pix, depth):
        if len(pix) * area_px <= AREA_CAP_M2 or depth >= SPLIT_DEPTH:
            if len(pix) * area_px > AREA_CAP_M2:
                split_stats['remaining_over_cap'] += 1
            return [pix]
        f = 0.75 ** (depth + 1)
        out = []
        for sp in components(pix, EDGE_T * f, COL_T * f):
            out.extend(refine(sp, depth + 1))
        return out

    final = []
    for c in components(None, EDGE_T, COL_T):
        if len(c) < MIN_PX:
            continue
        if len(c) * area_px > AREA_CAP_M2:
            split_stats['big_components'] += 1
            pieces = refine(c, 0)
        else:
            pieces = [c]
        final.extend(p for p in pieces if len(p) >= MIN_PX)

    pid = [0] * N
    for k, p in enumerate(final, 1):
        for i in p:
            pid[i] = k

    # Distance (px, 4-connected, within a parcel) to the parcel edge.
    dist = [-1] * N
    q = deque()
    for i in range(N):
        p = pid[i]
        if not p:
            continue
        nb = nbrs(i)
        if len(nb) < 4 or any(pid[j] != p for j in nb):
            dist[i] = 0
            q.append(i)
    while q:
        i = q.popleft()
        for j in nbrs(i):
            if dist[j] < 0 and pid[j] == pid[i]:
                dist[j] = dist[i] + 1
                q.append(j)

    parcels = []
    for k, p in enumerate(final, 1):
        inner = [i for i in p if dist[i] >= DIST_INTERIOR] or p
        m = len(inner)
        sr = sum(R[i] for i in inner) / m
        sg = sum(G[i] for i in inner) / m
        sb = sum(B[i] for i in inner) / m
        tot = sr + sg + sb + 1e-6
        feat = {
            'r': round(sr, 1), 'g': round(sg, 1), 'b': round(sb, 1),
            'exg': round((2 * sg - sr - sb) / tot, 4),
            'gmr': round((sg - sr) / tot, 4),
            'rbn': round((sr - sb) / tot, 4),
            'lum': round(tot / 3, 1),
        }
        bearing, elong, mx, my = orient(p, W)
        parcels.append({
            'id': k,
            'cls': classify(feat['exg'], feat['gmr'], feat['rbn'], feat['lum']),
            'areaM2': round(len(p) * area_px),
            'bearingDeg': round(bearing, 1),
            'elong': round(elong, 2),
            'cxM': round(x0 + mx * mpx_x),
            'czM': round(z0 + my * mpx_z),
            'feat': feat,
        })

    return {
        'W': W, 'H': H, 'mpxX': mpx_x, 'mpxZ': mpx_z, 'mpx': mpx,
        'R': R, 'G': G, 'B': B, 'pid': pid, 'dist': dist, 'parcels': parcels,
        'open_frac': round(n_open / N, 3), 'split': split_stats,
        'x0': x0, 'z0': z0, 'size': size,
    }


def mark_info(res):
    W, H = res['W'], res['H']
    out = {}
    for k, (mx, mz) in MARKS.items():
        i0 = int((mx - res['x0']) / res['mpxX'])
        j0 = int((mz - res['z0']) / res['mpxZ'])
        exact = j0 * W + i0
        if 0 <= i0 < W and 0 <= j0 < H and res['pid'][exact] and res['dist'][exact] >= DIST_INTERIOR:
            best = exact
        else:
            best = None
            for dj in range(-6, 7):
                for di in range(-6, 7):
                    i, j = i0 + di, j0 + dj
                    if 0 <= i < W and 0 <= j < H:
                        kk = j * W + i
                        if res['pid'][kk] and (best is None or res['dist'][kk] > res['dist'][best]):
                            best = kk
        if best is None:
            out[k] = {'x': mx, 'z': mz, 'parcel': None}
            continue
        pr = res['parcels'][res['pid'][best] - 1]
        out[k] = {'x': mx, 'z': mz, 'label': MARK_LABEL[k], 'parcelId': pr['id'],
                  'cls': pr['cls'], 'areaM2': pr['areaM2'], 'feat': pr['feat'],
                  'bearingDeg': pr['bearingDeg'], 'elong': pr['elong']}
        out[k]['pxXY'] = ((mx - res['x0']) / res['mpxX'], (mz - res['z0']) / res['mpxZ'])
    return out


def overlay(path, res, marks=None):
    W, H, pid = res['W'], res['H'], res['pid']
    crop = res['crop']
    ov = crop.copy()
    px = ov.load()
    parcels = res['parcels']
    for j in range(H):
        for i in range(W):
            k = j * W + i
            p = pid[k]
            if not p:
                continue
            r, g, b = px[i, j]
            c = CLASS_COL[parcels[p - 1]['cls']]
            r, g, b = (r + c[0]) // 2, (g + c[1]) // 2, (b + c[2]) // 2
            edge = False
            if i + 1 < W and pid[k + 1] != p: edge = True
            if i > 0 and pid[k - 1] != p: edge = True
            if j + 1 < H and pid[k + W] != p: edge = True
            if j > 0 and pid[k - W] != p: edge = True
            px[i, j] = (0, 0, 0) if edge else (r, g, b)
    big = ov.resize((W * 2, H * 2), Image.NEAREST)
    d = ImageDraw.Draw(big)
    cx, cy = W, H
    d.line((cx - 8, cy, cx + 8, cy), fill=(255, 255, 255))
    d.line((cx, cy - 8, cx, cy + 8), fill=(255, 255, 255))
    if marks:
        for k, m in marks.items():
            x, y = m['pxXY'][0] * 2, m['pxXY'][1] * 2
            d.ellipse((x - 6, y - 6, x + 6, y + 6), outline=(255, 255, 0), width=2)
            d.text((x + 9, y - 9), '%d %s' % (k, m.get('cls', '-')), fill=(255, 255, 0))
    big.save(path)


def encode_output(res):
    W, H, pid, dist = res['W'], res['H'], res['pid'], res['dist']
    parcels = res['parcels']
    buf = bytearray(OUT_RES * OUT_RES * 4)
    for v in range(OUT_RES):
        j = min(H - 1, int((v + 0.5) * H / OUT_RES))
        for u in range(OUT_RES):
            i = min(W - 1, int((u + 0.5) * W / OUT_RES))
            k = j * W + i
            p = pid[k]
            if not p:
                continue
            pr = parcels[p - 1]
            o = (v * OUT_RES + u) * 4
            buf[o] = (((p * 2654435761) >> 11) & 0xFF) or 1
            buf[o + 1] = CLASS_CODE[pr['cls']]
            d = max(dist[k], 0) * res['mpx']
            buf[o + 2] = int(round(min(d, EDGE_M_MAX) / EDGE_M_MAX * 255))
            buf[o + 3] = int(round(pr['bearingDeg'] / 180.0 * 255)) % 256
    return bytes(buf)


def quartiles(vals):
    s = sorted(vals)
    if not s:
        return None
    return [s[len(s) * q // 4 if q < 4 else -1] for q in (1, 2, 3)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache', default=None)
    ap.add_argument('--windows', default='podraga,podnanos,ajdovscina')
    ap.add_argument('--no-output', action='store_true')
    args = ap.parse_args()

    cache = find_cache(args.cache)
    lu = Image.open(LANDUSE_PNG).convert('RGBA')
    os.makedirs(OVERLAY_DIR, exist_ok=True)
    wdefs = windows()
    results = {}
    timing = {}
    t_all = time.time()
    for name in args.windows.split(','):
        x0, z0 = wdefs[name]
        t0 = time.time()
        crop, ntiles = load_window(cache, x0, z0, WIN_SIZE)
        res = segment(crop, x0, z0, WIN_SIZE, lu)
        res['crop'] = crop
        res['tiles'] = ntiles
        timing[name] = round(time.time() - t0, 1)
        marks = mark_info(res) if name == 'podraga' else None
        overlay(os.path.join(OVERLAY_DIR, 'overlay_%s.png' % name), res, marks)
        bycls = {}
        for pr in res['parcels']:
            bycls[pr['cls']] = bycls.get(pr['cls'], 0) + 1
        areas = sorted(pr['areaM2'] for pr in res['parcels'])
        print('%s: origin x%.0f z%.0f  native %dx%d  tiles %d  open %.1f%%' % (
            name, x0, z0, res['W'], res['H'], ntiles, res['open_frac'] * 100))
        print('  parcels %d  by class %s  split %s  secs %s' % (
            len(res['parcels']), bycls, res['split'], timing[name]))
        if areas:
            print('  area m2 p10 %d median %d p90 %d' % (areas[len(areas) // 10], areas[len(areas) // 2], areas[9 * len(areas) // 10]))
        if marks:
            for k in sorted(marks):
                m = marks[k]
                print('  mark %d (%s): %s' % (k, MARK_LABEL[k], json.dumps({kk: vv for kk, vv in m.items() if kk != 'pxXY'})))
        results[name] = res

    print('total secs %.1f' % (time.time() - t_all))

    if args.no_output or 'podraga' not in results:
        return
    res = results['podraga']
    data = encode_output(res)
    img = Image.frombytes('RGBA', (OUT_RES, OUT_RES), data)
    os.makedirs(os.path.dirname(OUT_PNG), exist_ok=True)
    img.save(OUT_PNG, optimize=True)

    marks = mark_info(res)
    meta = {
        'schema': 'vipava_parcels/1',
        'source': 'Esri World Imagery z15 (local bake cache), land-use HD raster for open-land mask',
        'window': {'x0': res['x0'], 'z0': res['z0'], 'sizeM': res['size'],
                   'centreX': res['x0'] + res['size'] / 2, 'centreZ': res['z0'] + res['size'] / 2,
                   'orientation': 'row 0 = north edge (z0), column 0 = west edge (x0), +X east, +Z south'},
        'res': OUT_RES,
        'texelM': res['size'] / OUT_RES,
        'nativeM': [round(res['mpxX'], 3), round(res['mpxZ'], 3)],
        'channels': {
            'R': 'parcel variant hash 1..255, 0 = no parcel',
            'G': 'class code: 0 none, 64 green, 128 ripe/ploughed bare, 255 open land unclassed',
            'B': 'distance to parcel edge, metres 0..16 mapped to 0..255 (4-connected px distance)',
            'A': 'major-axis bearing, deg clockwise from north mod 180, mapped to 0..255',
        },
        'classCodes': CLASS_CODE,
        'openLandMask': {'landuseUrbanMinA': LU_URBAN_T, 'landuseRockMinB': LU_ROCK_T, 'openFrac': res['open_frac']},
        'segmentation': {'edgeT': EDGE_T, 'colourT': COL_T, 'minPx': MIN_PX,
                         'areaCapM2': AREA_CAP_M2, 'splitDepth': SPLIT_DEPTH, 'split': res['split']},
        'calibration': {'exgGreen': EXG_GREEN, 'gmrGreen': GMR_GREEN, 'rbRipe': RB_RIPE,
                        'lumDark': LUM_DARK, 'lumOpenMin': LUM_OPEN_MIN,
                        'fitNote': 'five labelled marks only (four ripe, one green); thresholds are not a general fit'},
        'marks': {str(k): {kk: vv for kk, vv in m.items() if kk != 'pxXY'} for k, m in marks.items()},
        'stats': {'parcels': len(res['parcels']),
                  'byClass': {c: sum(1 for p in res['parcels'] if p['cls'] == c) for c in CLASS_CODE},
                  'areaM2Quartiles': quartiles([p['areaM2'] for p in res['parcels']])},
        'bake': {'nativePx': [res['W'], res['H']], 'tiles': res['tiles'], 'secs': timing['podraga']},
        'parcels': [{k: p[k] for k in ('id', 'cls', 'areaM2', 'bearingDeg', 'cxM', 'czM')} for p in res['parcels']],
    }
    with open(OUT_META, 'w') as f:
        json.dump(meta, f, separators=(',', ':'))
    print('wrote', OUT_PNG, os.path.getsize(OUT_PNG), 'bytes')
    print('wrote', OUT_META, os.path.getsize(OUT_META), 'bytes')


if __name__ == '__main__':
    main()
