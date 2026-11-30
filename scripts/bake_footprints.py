#!/usr/bin/env python3
"""Bake real OSM building footprint polygons for the Vipava theatre (FPRT v1).

Outputs
  public/media/vipava_footprints.bin       -- FPRT v1 binary, every building, tiled
  public/media/vipava_footprints_meta.json -- counts, bbox, format, per-kind counts

Input: the Geofabrik extracts cached by scripts/osm_pbf.py (slovenia + nord-est),
read with pyosmium. Area = the theatre's "area" lat/lon box (theaters/<id>.json,
via scripts/theatre_cfg.py; FALCON_THEATRE_CONFIG). The CORE_BBOX / REGIONAL_BOXES
of scripts/bake_vipava_osm.py only label the per-region stats. Projection, kind
classification and the hash helpers are imported from that module so the two
bakers cannot drift apart.

Selection
  * closed ways with building=* and ways with man_made=tower
  * multipolygon relations with building=* (outer rings only; each outer ring
    becomes its own footprint; inner rings are counted in the stats and set
    flags bit0 on the footprints they belong to)
  * skipped: building=no, any way carrying building:part, location=underground
  * a footprint is kept when its area centroid lies inside the theatre area
  * no budget: every building in the area is kept

Ring cleanup (per footprint)
  closing duplicate dropped, repeated consecutive points dropped, Douglas-Peucker
  0.35 m (closed ring), vertices whose turn is under 2 degrees removed, tolerance
  raised (x1.25 steps, up to 30 m) until <= 48 vertices, rings with area < 12 m^2
  or < 3 vertices dropped. Winding is forced so the shoelace sum is positive:
      A = 1/2 * sum(x_i * z_{i+1} - x_{i+1} * z_i) > 0
  i.e. counter-clockwise in the (x, z) coordinates exactly as stored.

Binary layout (little-endian except the magic, which reads big-endian like FBLD):
  Header (32 B): char[4] 'FPRT'; u32 version=1; u32 buildingCount; u32 tileCount;
                 f32 tileSizeM=500; f32 originX; f32 originZ; u32 reserved=0
  Tile table (16 B each, tileCount entries, sorted by (tz, tx)):
                 i16 tx; i16 tz; u32 firstBuilding; u32 buildingCount; u32 byteOffset
  Records (grouped by tile, in tile order), each:
                 f32 cx; f32 cz; u16 h10; u16 minH10; u8 kind; u8 roofShape;
                 u8 levels; u8 colorSeed; u16 nVerts; u16 flags (bit0 = had inner rings);
                 nVerts x (i16 dx10, i16 dz10) offsets from (cx, cz) in decimetres;
                 zero-padded to a 4-byte boundary (records are already 4-aligned).
  Tile index = floor((cx - originX) / 500), floor((cz - originZ) / 500) of the
  footprint's area centroid. originX/originZ = the 500 m grid corner at or below
  the smallest centroid, so tile indices start at 0.

Usage
  python3 scripts/bake_footprints.py [--cache-dir DIR] [--out FILE] [--meta FILE]
"""

import argparse
import math
import os
import struct
import subprocess
import sys
import time
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import bake_vipava_osm as bvo  # noqa: E402  projection, kinds, hashes, constants
import osm_pbf  # noqa: E402  Geofabrik cache discovery
import theatre_cfg  # noqa: E402  theatre area (FALCON_THEATRE_CONFIG)
import osmium  # noqa: E402

TILE_M = 500.0
VERSION = 1
HEADER = struct.Struct("<4sIIIfffI")
TILE_ENTRY = struct.Struct("<hhIII")
REC_HEAD = struct.Struct("<ffHHBBBBHH")

DP_TOL = 0.35
DP_TOL_MAX = 30.0
COLLINEAR_DEG = 2.0
MAX_VERTS = 48
MIN_AREA = 12.0
MIN_H = 2.5
MAX_H = 200.0
DEFAULT_CACHE_SUBDIR = os.path.join("theaters", ".bake_cache", "osm")
# Preferred order (first extract wins duplicate ids); every other cached
# *.osm.pbf (e.g. croatia-latest for Rijeka / Istria) is read too.
PBF_NAMES = ("slovenia-latest.osm.pbf", "nord-est-latest.osm.pbf", "croatia-latest.osm.pbf")
ROOF_CODES = {"flat": 1, "gabled": 2, "hipped": 3, "pyramidal": 4,
              "skillion": 5, "dome": 6, "onion": 6}
ROOF_OTHER = 7
KIND_NAMES = {0: "other", 1: "apartments", 2: "industrial", 3: "tall",
              4: "church", 5: "shed"}

# Inclusion area = the theatre's lat/lon box ("area" in theaters/<id>.json,
# read through scripts/theatre_cfg.py), the same box every other layer bakes
# over. The named boxes are only labels for the per-region stats: a building
# inside the area but outside every named box is labelled "area".
THEATRE = theatre_cfg.load()
AREA_LL = THEATRE.area_ll          # (south, west, north, east)
NAMED_BOXES = [("core", bvo.CORE_BBOX)] + list(bvo.REGIONAL_BOXES.items())


# ---------------------------------------------------------------------------
# Geometry helpers (pure Python, operate on lists of (x, z) tuples)
# ---------------------------------------------------------------------------

def signed_area(p):
    """Shoelace sum / 2, positive for counter-clockwise (x, z) rings."""
    n = len(p)
    if n < 3:
        return 0.0
    x0, z0 = p[0]
    s = 0.0
    for i in range(n):
        x1, z1 = p[i][0] - x0, p[i][1] - z0
        x2, z2 = p[(i + 1) % n][0] - x0, p[(i + 1) % n][1] - z0
        s += x1 * z2 - x2 * z1
    return 0.5 * s


def centroid(p, a):
    """Area centroid of a ring with signed area `a` (non-zero)."""
    n = len(p)
    x0, z0 = p[0]
    cx = cz = 0.0
    for i in range(n):
        x1, z1 = p[i][0] - x0, p[i][1] - z0
        x2, z2 = p[(i + 1) % n][0] - x0, p[(i + 1) % n][1] - z0
        cr = x1 * z2 - x2 * z1
        cx += (x1 + x2) * cr
        cz += (z1 + z2) * cr
    return x0 + cx / (6.0 * a), z0 + cz / (6.0 * a)


def _dist(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def clean_ring(pts):
    """Drop repeated consecutive points and the closing duplicate."""
    out = []
    for p in pts:
        if not out or _dist(p, out[-1]) > 1e-3:
            out.append(p)
    while len(out) > 1 and _dist(out[-1], out[0]) <= 1e-3:
        out.pop()
    return out


def _rdp_open(pts, tol):
    n = len(pts)
    if n < 3:
        return list(pts)
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, az = pts[a]
        bx, bz = pts[b]
        dx, dz = bx - ax, bz - az
        length = math.hypot(dx, dz)
        best, best_d = -1, -1.0
        for i in range(a + 1, b):
            px, pz = pts[i]
            if length < 1e-12:
                d = math.hypot(px - ax, pz - az)
            else:
                d = abs((px - ax) * dz - (pz - az) * dx) / length
            if d > best_d:
                best_d, best = d, i
        if best_d > tol:
            keep[best] = True
            stack.append((a, best))
            stack.append((best, b))
    return [p for p, k in zip(pts, keep) if k]


def rdp_closed(pts, tol):
    """Douglas-Peucker on a closed ring, split at the vertex farthest from pts[0]."""
    n = len(pts)
    if n <= 3:
        return list(pts)
    p0 = pts[0]
    b = max(range(1, n), key=lambda i: (pts[i][0] - p0[0]) ** 2 + (pts[i][1] - p0[1]) ** 2)
    part1 = _rdp_open(pts[0:b + 1], tol)
    part2 = _rdp_open(pts[b:] + [p0], tol)
    return part1[:-1] + part2[:-1]


def _turn_deg(p, c, q):
    d1x, d1z = c[0] - p[0], c[1] - p[1]
    d2x, d2z = q[0] - c[0], q[1] - c[1]
    ang = math.atan2(d1x * d2z - d1z * d2x, d1x * d2x + d1z * d2z)
    return abs(math.degrees(ang))


def drop_near_collinear(pts, max_deg=COLLINEAR_DEG):
    pts = list(pts)
    i = 0
    stuck = 0
    while len(pts) > 3 and stuck < len(pts):
        n = len(pts)
        i %= n
        if _turn_deg(pts[i - 1], pts[i], pts[(i + 1) % n]) < max_deg:
            del pts[i]
            stuck = 0
        else:
            i += 1
            stuck += 1
    return pts


def simplify(pts, tol):
    return drop_near_collinear(rdp_closed(pts, tol))


def decimate(pts, count):
    """Evenly spaced subset (last-resort cap; counted in the stats)."""
    n = len(pts)
    idx = sorted({int(i * n / count) for i in range(count)})
    return [pts[i] for i in idx]


def _orient(p, q, r):
    return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])


def self_intersects(p):
    n = len(p)
    for i in range(n):
        a, b = p[i], p[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            c, d = p[j], p[(j + 1) % n]
            o1 = _orient(a, b, c)
            o2 = _orient(a, b, d)
            o3 = _orient(c, d, a)
            o4 = _orient(c, d, b)
            if o1 * o2 < 0 and o3 * o4 < 0:
                return True
    return False


def build_polygon(pts, st):
    """Clean one outer ring. Returns CCW vertex list or None (dropped)."""
    ring = clean_ring(pts)
    if len(ring) < 3:
        st["drop_few_verts"] += 1
        return None
    tol = DP_TOL
    simp = simplify(ring, tol)
    raised = False
    while len(simp) > MAX_VERTS and tol < DP_TOL_MAX:
        tol *= 1.25
        raised = True
        simp = simplify(ring, tol)
    if raised:
        st["dp_tol_raised"] += 1
    if len(simp) > MAX_VERTS:
        simp = decimate(simp, MAX_VERTS)
        st["decimated"] += 1
    if len(simp) < 3:
        st["drop_few_verts"] += 1
        return None
    a = signed_area(simp)
    if abs(a) < MIN_AREA:
        st["drop_tiny"] += 1
        return None
    if a < 0:
        simp.reverse()
    return simp


# ---------------------------------------------------------------------------
# Attributes
# ---------------------------------------------------------------------------

def stable_seed(oid, is_rel):
    """colorSeed: stable 0..255 hash of the OSM id (ways and relations differ)."""
    n = (oid * 2654435761 + (7919 if is_rel else 0)) & 0xFFFFFFFF
    n ^= n >> 15
    n = (n * 2246822519) & 0xFFFFFFFF
    n ^= n >> 13
    return n & 0xFF


def roof_code(tags):
    raw = (tags.get("roof:shape") or "").strip().lower()
    if not raw:
        return 0
    return ROOF_CODES.get(raw, ROOF_OTHER)


def footprint_attributes(tags, area, cx, cz, kind):
    height_tag = bvo.parse_float(tags.get("height"))
    levels_f = bvo.parse_float(tags.get("building:levels"))
    levels = min(255, int(levels_f)) if levels_f and levels_f >= 1 else 0
    if height_tag is not None and height_tag > 0:
        h = height_tag
    elif levels > 0:
        h = levels * 3.0 + 1.0
    else:
        lo, hi = bvo.DEFAULT_H[kind]
        h = lo + (hi - lo) * bvo.hash01(cx, cz, 5 + kind)
    h = max(MIN_H, min(MAX_H, h))
    min_h = bvo.parse_float(tags.get("min_height"))
    if min_h is None or min_h < 0:
        min_h = 0.0
    min_h = min(min_h, h - 0.5)
    return h, min_h, levels


# ---------------------------------------------------------------------------
# PBF scan
# ---------------------------------------------------------------------------

_NEAR_PAD = 0.01   # degrees (~1 km): building centroids may sit off the first node


def in_area(lat, lon, pad=0.0):
    s, w, n, e = AREA_LL
    return s - pad <= lat <= n + pad and w - pad <= lon <= e + pad


def near_region(lat, lon):
    return in_area(lat, lon, _NEAR_PAD)


def _scan_one(path):
    """One extract in its own process (fresh state); merged in main()."""
    state = {"buildings": [], "seen_ids": set(), "seen_rings": set(), "stats": Counter()}
    scan_pbf(path, state)
    return state["buildings"], state["stats"]


def scan_all(pbfs):
    """Scan every extract in parallel, then merge in extract order with the
    same first-wins dedupe (entity id, then exact ring) as a serial scan."""
    if len(pbfs) > 1:
        import multiprocessing
        ctx = multiprocessing.get_context("fork")
        with ctx.Pool(len(pbfs)) as pool:
            parts = pool.map(_scan_one, pbfs)
    else:
        parts = [_scan_one(p) for p in pbfs]
    stats = Counter()
    buildings = []
    seen_ids, seen_rings = set(), set()
    for blds, st in parts:
        stats.update(st)
        file_ids = set()
        for b in blds:
            k, rk = b.pop("_k"), b.pop("_rk")
            if k in seen_ids:
                stats["skip_duplicate_id"] += 1
                continue
            if rk in seen_rings:
                stats["skip_duplicate_ring"] += 1
                continue
            file_ids.add(k)
            seen_rings.add(rk)
            buildings.append(b)
        seen_ids |= file_ids
    return buildings, stats


def region_of(lat, lon):
    """Stats label: a named box if the point is in one, else "area"; None
    when the point is outside the theatre area (not kept)."""
    if not in_area(lat, lon):
        return None
    for name, (s, w, n, e) in NAMED_BOXES:
        if s <= lat <= n and w <= lon <= e:
            return name
    return "area"


def ring_points(ring):
    """(refs, [(x, z)]) for a pyosmium ring, closing node dropped, or None."""
    refs = []
    pts = []
    try:
        for nr in ring:
            refs.append(nr.ref)
            pts.append(bvo.ll_to_xz(nr.lat, nr.lon))
    except Exception:  # noqa: BLE001 - missing node locations
        return None
    if len(refs) >= 2 and refs[0] == refs[-1]:
        refs.pop()
        pts.pop()
    return refs, pts


def scan_pbf(path, state):
    t0 = time.time()
    st = state["stats"]
    proc = osmium.FileProcessor(path).with_areas(
        osmium.filter.KeyFilter("building", "man_made"))
    n_areas = 0
    for obj in proc:
        if not obj.is_area():
            continue
        n_areas += 1
        # Cheap reject before any geometry: the first node of the first outer
        # ring must be near a town box (most buildings of the extracts are not).
        first = None
        for oring in obj.outer_rings():
            for nr in oring:
                first = nr.location
                break
            break
        if first is None or not first.valid() or not near_region(first.lat, first.lon):
            st["skip_outside_area"] += 1
            continue
        is_rel = not obj.from_way()
        oid = obj.orig_id()
        tags = dict(obj.tags)
        if "building" not in tags and tags.get("man_made") != "tower":
            st["skip_not_building"] += 1
            continue
        if "building:part" in tags:
            st["skip_building_part"] += 1
            continue
        if (tags.get("building") or "yes").strip().lower() == "no":
            st["skip_building_no"] += 1
            continue
        if (tags.get("location") or "").strip().lower() == "underground":
            st["skip_underground"] += 1
            continue
        key = ("r" if is_rel else "w", oid)
        if key in state["seen_ids"]:
            st["skip_duplicate_id"] += 1
            continue
        state["seen_ids"].add(key)
        st["entities_" + ("relation" if is_rel else "way")] += 1

        for oring in obj.outer_rings():
            inner = 0
            if is_rel:
                inner = sum(1 for _ in obj.inner_rings(oring))
            got = ring_points(oring)
            if got is None:
                st["drop_bad_ring"] += 1
                continue
            refs, pts = got
            ring_key = frozenset(refs)
            if ring_key in state["seen_rings"]:
                st["skip_duplicate_ring"] += 1
                continue
            state["seen_rings"].add(ring_key)
            st["inner_rings_ignored"] += inner
            poly = build_polygon(pts, st)
            if poly is None:
                continue
            a = signed_area(poly)
            cx, cz = centroid(poly, a)
            lat = bvo.LAT0 - cz / bvo.M_PER_DEG_LAT
            lon = bvo.LON0 + cx / bvo.M_PER_DEG_LON
            region = region_of(lat, lon)
            if region is None:
                st["skip_outside_area"] += 1
                continue
            kind, _h, _roof, _asp, _btype = bvo.classify(tags, a, cx, cz)
            h, min_h, levels = footprint_attributes(tags, a, cx, cz, kind)
            if any(abs(x - cx) > 3276.0 or abs(z - cz) > 3276.0 for x, z in poly):
                st["drop_offset_overflow"] += 1
                continue
            if self_intersects(poly):
                st["self_intersecting"] += 1
            state["buildings"].append({
                "_k": key, "_rk": ring_key,
                "cx": cx, "cz": cz, "h": h, "minH": min_h, "kind": kind,
                "roof": roof_code(tags), "levels": levels,
                "seed": stable_seed(oid, is_rel), "flags": 1 if inner else 0,
                "poly": poly, "region": region, "src": "rel" if is_rel else "way",
            })
            st["kept_" + region] += 1
            st["kept_" + ("relation" if is_rel else "way")] += 1
    print(f"[scan] {os.path.basename(path)}: {n_areas} areas in "
          f"{time.time() - t0:.1f} s")


# ---------------------------------------------------------------------------
# Tiling + binary output
# ---------------------------------------------------------------------------

def tile_index(v, origin):
    return int(math.floor((v - origin) / TILE_M))


def build_records(buildings):
    """Return (origin_x, origin_z, tiles, records_bytes_per_tile, order)."""
    min_cx = min(b["cx"] for b in buildings)
    min_cz = min(b["cz"] for b in buildings)
    ox = math.floor(min_cx / TILE_M) * TILE_M
    oz = math.floor(min_cz / TILE_M) * TILE_M
    ox, oz = float(ox), float(oz)
    for seq, b in enumerate(buildings):
        b["tile"] = (tile_index(b["cx"], ox), tile_index(b["cz"], oz))
        b["seq"] = seq
    buildings.sort(key=lambda b: (b["tile"][1], b["tile"][0], b["cz"], b["cx"], b["seq"]))

    groups = {}
    for b in buildings:
        groups.setdefault(b["tile"], []).append(b)
    tile_keys = sorted(groups.keys(), key=lambda t: (t[1], t[0]))
    return ox, oz, tile_keys, groups


def encode_record(b, overflow):
    cx32 = struct.unpack("<f", struct.pack("<f", b["cx"]))[0]
    cz32 = struct.unpack("<f", struct.pack("<f", b["cz"]))[0]
    flat = []
    for x, z in b["poly"]:
        dx = int(round((x - cx32) * 10.0))
        dz = int(round((z - cz32) * 10.0))
        for v in (dx, dz):
            if v < -32768 or v > 32767:
                overflow[0] += 1
                v = max(-32768, min(32767, v))
            flat.append(v)
    n = len(b["poly"])
    head = REC_HEAD.pack(
        cx32, cz32,
        min(65535, int(round(b["h"] * 10.0))),
        min(65535, int(round(b["minH"] * 10.0))),
        b["kind"], b["roof"], b["levels"], b["seed"], n, b["flags"])
    body = struct.pack("<%dh" % len(flat), *flat)
    rec = head + body
    pad = (-len(rec)) % 4
    return rec + b"\x00" * pad


def write_fprt(path, buildings, stats):
    ox, oz, tile_keys, groups = build_records(buildings)
    overflow = [0]
    chunks = {}
    for t in tile_keys:
        chunks[t] = b"".join(encode_record(b, overflow) for b in groups[t])

    tile_count = len(tile_keys)
    table_bytes = TILE_ENTRY.size * tile_count
    offset = HEADER.size + table_bytes
    table = bytearray()
    first = 0
    for t in tile_keys:
        count = len(groups[t])
        table += TILE_ENTRY.pack(t[0], t[1], first, count, offset)
        offset += len(chunks[t])
        first += count
    out = bytearray()
    out += HEADER.pack(b"FPRT", VERSION, len(buildings), tile_count,
                       TILE_M, ox, oz, 0)
    out += table
    for t in tile_keys:
        out += chunks[t]
    with open(path, "wb") as fh:
        fh.write(bytes(out))
    stats["vert_offset_overflow_clamped"] = overflow[0]
    return ox, oz, tile_keys, len(out)


# ---------------------------------------------------------------------------
# Default cache lookup (worktrees do not carry the git-ignored cache)
# ---------------------------------------------------------------------------

def _main_checkout_root():
    try:
        res = subprocess.run(
            ["git", "-C", ROOT, "rev-parse", "--path-format=absolute",
             "--git-common-dir"], capture_output=True, text=True, check=False)
    except OSError:
        return None
    if res.returncode != 0:
        return None
    common = res.stdout.strip()
    return os.path.dirname(common) if os.path.basename(common) == ".git" else None


def find_inputs(cache_dir):
    candidates = []
    if cache_dir:
        candidates.append(cache_dir)
    else:
        candidates.append(os.path.join(ROOT, DEFAULT_CACHE_SUBDIR))
        main = _main_checkout_root()
        if main:
            candidates.append(os.path.join(main, DEFAULT_CACHE_SUBDIR))
    for cand in candidates:
        found = osm_pbf.find_cached_pbfs(cand)
        names = {os.path.basename(p) for p in found}
        if all(n in names for n in PBF_NAMES[:2]):
            order = {n: i for i, n in enumerate(PBF_NAMES)}
            return sorted(found, key=lambda p: (order.get(os.path.basename(p), 99), p))
    sys.exit(f"[footprints] PBF extracts not found in: {', '.join(candidates)}")


def media_path(name):
    local = os.path.join(ROOT, "public", "media", name)
    if os.path.isfile(local):
        return local
    main = _main_checkout_root()
    if main:
        alt = os.path.join(main, "public", "media", name)
        if os.path.isfile(alt):
            return alt
    return local


# ---------------------------------------------------------------------------
# FBLD comparison
# ---------------------------------------------------------------------------

def fbld_positions(path):
    with open(path, "rb") as fh:
        buf = fh.read()
    count, stride = struct.unpack_from("<II", buf, 8)
    out = []
    for i in range(count):
        x, z = struct.unpack_from("<ff", buf, 16 + i * stride)
        out.append((x, z))
    return out


def compare_fbld(buildings):
    path = media_path("vipava_buildings.bin")
    if not os.path.isfile(path):
        print("[compare] FBLD file not found, comparison skipped")
        return None
    fb = fbld_positions(path)
    probes = {"Nova Gorica (-18700,-7500)": (-18700.0, -7500.0),
              "Ajdovscina (0,0)": (0.0, 0.0)}
    print(f"\n[compare] FBLD boxes total: {len(fb)}")
    rows = {}
    for label, (px, pz) in probes.items():
        n_fb = sum(1 for x, z in fb if (x - px) ** 2 + (z - pz) ** 2 <= 1000.0 ** 2)
        n_fp = sum(1 for b in buildings if (b["cx"] - px) ** 2 + (b["cz"] - pz) ** 2 <= 1000.0 ** 2)
        print(f"[compare] within 1 km of {label}: FBLD {n_fb}  footprints {n_fp}")
        rows[label] = {"fbld": n_fb, "footprints": n_fp}
    return rows


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--cache-dir", default=None,
                    help="directory holding the Geofabrik .osm.pbf extracts")
    ap.add_argument("--out", default=os.path.join(ROOT, "public", "media", "vipava_footprints.bin"))
    ap.add_argument("--meta", default=os.path.join(ROOT, "public", "media", "vipava_footprints_meta.json"))
    args = ap.parse_args()

    t_all = time.time()
    pbfs = find_inputs(args.cache_dir)
    print("[footprints] inputs:")
    for p in pbfs:
        print(f"    {p}")

    buildings, st = scan_all(pbfs)
    if not buildings:
        sys.exit("[footprints] no buildings kept")

    t_w = time.time()
    ox, oz, tile_keys, size = write_fprt(args.out, buildings, st)
    print(f"[footprints] wrote {args.out}: {len(buildings)} buildings, "
          f"{len(tile_keys)} tiles, {size} bytes ({time.time() - t_w:.1f} s)")

    kinds = Counter(KIND_NAMES[b["kind"]] for b in buildings)
    regions = Counter(b["region"] for b in buildings)
    roofs = Counter(b["roof"] for b in buildings)
    nverts = Counter(len(b["poly"]) for b in buildings)
    inner_flagged = sum(1 for b in buildings if b["flags"] & 1)
    xs = [b["cx"] for b in buildings]
    zs = [b["cz"] for b in buildings]
    bbox = {"minX": round(min(xs), 1), "maxX": round(max(xs), 1),
            "minZ": round(min(zs), 1), "maxZ": round(max(zs), 1)}

    print("\n[footprints] stats")
    print(f"    buildings kept       : {len(buildings)}")
    print(f"    by region            : " + ", ".join(
        f"{k}={v}" for k, v in sorted(regions.items())))
    print(f"    by source            : way={st['kept_way']} relation={st['kept_relation']}")
    print(f"    per kind             : " + ", ".join(
        f"{k}={kinds.get(k, 0)}" for k in KIND_NAMES.values()))
    print(f"    per roof code        : " + ", ".join(
        f"{k}={roofs.get(k, 0)}" for k in range(8)))
    print(f"    vertices mean/max    : {sum(len(b['poly']) for b in buildings) / len(buildings):.2f} / "
          f"{max(nverts)}")
    print(f"    inner rings ignored  : {st['inner_rings_ignored']} "
          f"({inner_flagged} footprints flagged)")
    print(f"    DP tolerance raised  : {st['dp_tol_raised']}   decimated: {st['decimated']}")
    print(f"    self-intersecting    : {st['self_intersecting']} (kept)")
    print(f"    dropped tiny/few-vtx : {st['drop_tiny']} / {st['drop_few_verts']}")
    print(f"    dropped bad ring     : {st['drop_bad_ring']}  offset overflow: "
          f"{st['drop_offset_overflow']}")
    print(f"    skipped (not bldg/no/part/underground/outside/dup-id/dup-ring): "
          f"{st['skip_not_building']}/{st['skip_building_no']}/{st['skip_building_part']}/"
          f"{st['skip_underground']}/{st['skip_outside_area']}/{st['skip_duplicate_id']}/"
          f"{st['skip_duplicate_ring']}")
    print(f"    vertex offsets clamped: {st['vert_offset_overflow_clamped']}")

    fbld_cmp = compare_fbld(buildings)

    meta = {
        "format": "FPRT v1",
        "file": "vipava_footprints.bin",
        "source": "OpenStreetMap (Geofabrik extracts: slovenia, nord-est)",
        "buildingCount": len(buildings),
        "tileCount": len(tile_keys),
        "tileSizeM": TILE_M,
        "origin": {"x": ox, "z": oz},
        "bbox": bbox,
        "projection": "x=(lon-13.8869)*111412.84*cos(45.8878), z=-(lat-45.8878)*111132.92",
        "winding": "shoelace A=1/2*sum(x_i*z_{i+1}-x_{i+1}*z_i) > 0 (CCW in stored x/z)",
        "maxVertices": MAX_VERTS,
        "perKind": {KIND_NAMES[k]: kinds.get(KIND_NAMES[k], 0) for k in KIND_NAMES},
        "perRegion": dict(sorted(regions.items())),
        "perRoofCode": {str(k): roofs.get(k, 0) for k in range(8)},
        "innerRingsIgnored": st["inner_rings_ignored"],
        "footprintsWithInnerRings": inner_flagged,
        "selfIntersecting": st["self_intersecting"],
        "fbldComparison": fbld_cmp,
    }
    import json
    with open(args.meta, "w") as fh:
        json.dump(meta, fh, indent=2, sort_keys=True)
        fh.write("\n")
    print(f"\n[footprints] wrote {args.meta}")
    print(f"[footprints] total elapsed {time.time() - t_all:.1f} s")


if __name__ == "__main__":
    main()
