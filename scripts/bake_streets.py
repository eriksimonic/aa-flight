#!/usr/bin/env python3
"""Bake real-width town/valley street centre lines for the 3D street ribbons.

Streets painted from the 9.8 m/px road SDF cannot be narrower than ~10.7 m, so
a 4.5 m residential street reads as a dark blob that cuts into the houses. The
ribbons draw them from vector centre lines instead, at their real width.

Output (public/media/):
  * vipava_streets.bin       -- "FSTR v1" tiled way records (see below)
  * vipava_streets_meta.json -- counts, coverage vs the 3D RoadNetwork, layout

Source: the cached Geofabrik PBFs (osm_pbf.py), read with pyosmium. One pass
over both extracts; ways are deduplicated by id, so an overlap between the
Slovenia and Nord-Est extracts is kept once.

Area: the theatre's "area" lat/lon box (theaters/<id>.json, via
scripts/theatre_cfg.py; FALCON_THEATRE_CONFIG). Not the hand-picked town boxes.
Kept:   highway in motorway/trunk/primary/secondary/tertiary (+ _link),
        unclassified, residential, living_street, pedestrian, service (not
        parking_aisle, driveway or drive-through). Every paved class the road
        SDF paints is baked here: the SDF paint fades out inside the ribbon
        range (uStreetMeshRange), so a class missing from this file vanishes
        near the camera.
Skipped: tunnels, area=yes, and bridges. The 3D RoadNetwork (src/world/roadnet.js,
        fed by vipava_osm.json) draws bridges, so they are only counted here.
        Ways whose class the RoadNetwork already draws are excluded too (see
        ROADNET_DUPLICATE_CLASSES; `--report` prints the measured overlap).

Width: `width` tag, else lanes * 3.0, else the roadWidthsM ladder in
public/media/vipava_landscape_meta.json (roadsHd).

Projection is identical to the other bakers (bake_vipava_osm.ll_to_xz):
x east, z = -north, metres from (LAT0, LON0).

File format "FSTR v1" (magic big-endian, the rest little-endian):
  header (32 bytes): magic 'FSTR', uint32 version (1), uint32 wayCount (records),
      uint32 tileCount, float32 tileSize (m), float32 originX, float32 originZ,
      uint32 reserved (0)
  tile table, tileCount x 16 bytes: int16 tx, int16 tz, uint32 first (record
      index), uint32 count, uint32 byteOffset (absolute file offset of its records)
  records, in tile order, each:
      float32 x0, float32 z0, uint8 width*10 (dm, clamped to 25.5 m),
      uint8 class, uint8 flags (bit0 unpaved), uint8 pad,
      uint16 nPts, int16 pad,
      nPts x (int16 dx10, int16 dz10) relative to (x0, z0), first point (0, 0)

Ways are split at 500 m tile boundaries (the boundary vertex is duplicated), so
every record lies inside one tile and every offset fits int16 in decimetres.

CLI:
    python3 scripts/bake_streets.py [--cache-dir DIR] [--report] [--preview PNG]
    --cache-dir  directory with the *.osm.pbf extracts (default theaters/.bake_cache/osm)
    --report     print the RoadNetwork overlap per class and write nothing
    --preview    also write a Pillow top-down PNG of the baked centre lines
"""

import argparse
import json
import math
import os
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = Path(__file__).resolve().parent
MEDIA = ROOT / "public" / "media"
OUT_BIN = MEDIA / "vipava_streets.bin"
OUT_META = MEDIA / "vipava_streets_meta.json"
ROADNET_JSON = MEDIA / "vipava_osm.json"
LANDSCAPE_META = MEDIA / "vipava_landscape_meta.json"
DEFAULT_CACHE = ROOT / "theaters" / ".bake_cache" / "osm"

sys.path.insert(0, str(SCRIPTS))
import bake_vipava_osm as bvo  # noqa: E402  (constants + ll_to_xz, no side effects)
import osm_pbf  # noqa: E402
import theatre_cfg  # noqa: E402  theatre area (FALCON_THEATRE_CONFIG)

LAT0 = bvo.LAT0
LON0 = bvo.LON0
M_PER_DEG_LAT = bvo.M_PER_DEG_LAT
M_PER_DEG_LON = bvo.M_PER_DEG_LON

TILE_M = 500.0
SIMPLIFY_TOL_M = 0.5
RN_MATCH_M = 6.0          # a point this close to a RoadNetwork polyline is "drawn by it"
RN_CELL_M = 100.0
SAMPLE_STEP_M = 10.0
WIDTH_CLAMP_M = 25.5
FSTR_MAGIC = b"FSTR"
FSTR_VERSION = 1
HEADER_BYTES = 32
TILE_BYTES = 16
REC_HEADER_BYTES = 16

CLASS_CODES = {
    "primary": 0, "primary_link": 1,
    "secondary": 2, "secondary_link": 3,
    "tertiary": 4, "tertiary_link": 5,
    "unclassified": 6, "residential": 7,
    "living_street": 8, "pedestrian": 9, "service": 10,
    "motorway": 11, "motorway_link": 12,
    "trunk": 13, "trunk_link": 14,
}
CLASS_NAMES = {v: k for k, v in CLASS_CODES.items()}

# Motorway / trunk ways take the road SDF's carriageway width (8.5 m / 10 m)
# instead of lanes * 3.0: a two-lane motorway carriageway is 6 m by lanes, but
# the paint it replaces is 8.5 m, and a width step at the ribbon edge would show.
ROAD_LADDER_CLASSES = ("motorway", "motorway_link", "trunk", "trunk_link")

# Classes the 3D RoadNetwork already draws. Empty since the World builds the
# RoadNetwork in bridges-only mode (src/world/world.js): it draws no ground
# road, so every paved ground way needs its ribbon here. Re-enabling a class
# here drops those ways whose length is already drawn by the RoadNetwork.
ROADNET_DUPLICATE_CLASSES = ()
ROADNET_DUP_FRACTION = 0.8

SKIP_SERVICE = ("parking_aisle", "driveway", "drive-through")
BRIDGE_OFF = ("", "no", "false", "0")
UNPAVED_SURFACES = (
    "gravel", "fine_gravel", "compacted", "unpaved", "dirt", "earth",
    "ground", "pebblestone", "sand", "mud", "rock", "grass",
)


# ---------------------------------------------------------------------------
# Geometry helpers
# ---------------------------------------------------------------------------

def simplify(pts, tol):
    """Douglas-Peucker, iterative (no recursion depth limit on long ways)."""
    n = len(pts)
    if n <= 2:
        return list(pts)
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i0, i1 = stack.pop()
        ax, az = pts[i0]
        bx, bz = pts[i1]
        dx, dz = bx - ax, bz - az
        l2 = dx * dx + dz * dz
        best = -1.0
        bi = -1
        for i in range(i0 + 1, i1):
            px, pz = pts[i]
            if l2 <= 0.0:
                d = math.hypot(px - ax, pz - az)
            else:
                t = ((px - ax) * dx + (pz - az) * dz) / l2
                t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
                d = math.hypot(px - (ax + t * dx), pz - (az + t * dz))
            if d > best:
                best = d
                bi = i
        if best > tol and bi > 0:
            keep[bi] = True
            stack.append((i0, bi))
            stack.append((bi, i1))
    return [p for p, k in zip(pts, keep) if k]


def polyline_length(pts):
    return sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
               for i in range(len(pts) - 1))


def f32(v):
    return struct.unpack("<f", struct.pack("<f", v))[0]


class TileGrid:
    """Tile lattice shared by the bake and the coverage report."""

    def __init__(self, origin_x, origin_z, size):
        self.ox = origin_x
        self.oz = origin_z
        self.size = size

    def tile_of(self, x, z):
        return (int(math.floor((x - self.ox) / self.size)),
                int(math.floor((z - self.oz) / self.size)))

    def split(self, pts):
        """Cut a polyline at tile boundaries. Returns [(tile, [(x, z), ...])].

        Each piece keeps the boundary vertex on both sides, so the pieces join
        seamlessly and every piece lies inside exactly one tile.
        """
        size = self.size
        out = []
        cur_tile = None
        cur = []
        for i in range(len(pts) - 1):
            px, pz = pts[i]
            qx, qz = pts[i + 1]
            ts = [0.0, 1.0]
            if qx != px:
                lo, hi = (px, qx) if px < qx else (qx, px)
                k0 = int(math.floor((lo - self.ox) / size)) + 1
                k1 = int(math.floor((hi - self.ox) / size))
                for k in range(k0, k1 + 1):
                    t = (self.ox + k * size - px) / (qx - px)
                    if 0.0 < t < 1.0:
                        ts.append(t)
            if qz != pz:
                lo, hi = (pz, qz) if pz < qz else (qz, pz)
                k0 = int(math.floor((lo - self.oz) / size)) + 1
                k1 = int(math.floor((hi - self.oz) / size))
                for k in range(k0, k1 + 1):
                    t = (self.oz + k * size - pz) / (qz - pz)
                    if 0.0 < t < 1.0:
                        ts.append(t)
            ts = sorted(set(ts))
            for j in range(len(ts) - 1):
                ta, tb = ts[j], ts[j + 1]
                if tb - ta <= 1e-9:
                    continue
                tm = 0.5 * (ta + tb)
                tile = self.tile_of(px + (qx - px) * tm, pz + (qz - pz) * tm)
                a = (px + (qx - px) * ta, pz + (qz - pz) * ta)
                b = (px + (qx - px) * tb, pz + (qz - pz) * tb)
                if cur_tile is None:
                    cur_tile = tile
                    cur = [a]
                elif tile != cur_tile:
                    if len(cur) >= 2:
                        out.append((cur_tile, cur))
                    cur_tile = tile
                    cur = [a]
                cur.append(b)
        if cur_tile is not None and len(cur) >= 2:
            out.append((cur_tile, cur))
        return out


class RoadNetIndex:
    """Grid index of the 3D RoadNetwork polylines (vipava_osm.json roads)."""

    def __init__(self, roads):
        self.cells = {}
        self.segments = 0
        for road in roads:
            pts = road.get("pts") or []
            for i in range(len(pts) - 1):
                x1, z1 = pts[i]
                x2, z2 = pts[i + 1]
                self.segments += 1
                c0x = int(math.floor((min(x1, x2) - RN_MATCH_M) / RN_CELL_M))
                c1x = int(math.floor((max(x1, x2) + RN_MATCH_M) / RN_CELL_M))
                c0z = int(math.floor((min(z1, z2) - RN_MATCH_M) / RN_CELL_M))
                c1z = int(math.floor((max(z1, z2) + RN_MATCH_M) / RN_CELL_M))
                for cx in range(c0x, c1x + 1):
                    for cz in range(c0z, c1z + 1):
                        self.cells.setdefault((cx, cz), []).append((x1, z1, x2, z2))

    def near(self, x, z):
        key = (int(math.floor(x / RN_CELL_M)), int(math.floor(z / RN_CELL_M)))
        for x1, z1, x2, z2 in self.cells.get(key, ()):
            dx, dz = x2 - x1, z2 - z1
            l2 = dx * dx + dz * dz
            if l2 <= 0.0:
                d = math.hypot(x - x1, z - z1)
            else:
                t = ((x - x1) * dx + (z - z1) * dz) / l2
                t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
                d = math.hypot(x - (x1 + t * dx), z - (z1 + t * dz))
            if d <= RN_MATCH_M:
                return True
        return False

    def covered_length(self, pts):
        """(total_length, length within RN_MATCH_M of a RoadNetwork polyline)."""
        total = 0.0
        covered = 0.0
        for i in range(len(pts) - 1):
            x1, z1 = pts[i]
            x2, z2 = pts[i + 1]
            seg = math.hypot(x2 - x1, z2 - z1)
            if seg <= 0.0:
                continue
            total += seg
            n = max(1, int(math.ceil(seg / SAMPLE_STEP_M)))
            w = seg / n
            for k in range(n):
                t = (k + 0.5) / n
                if self.near(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t):
                    covered += w
        return total, covered


# ---------------------------------------------------------------------------
# Tags
# ---------------------------------------------------------------------------

def _str_tag(tags, key):
    v = tags.get(key)
    return v.strip().lower() if isinstance(v, str) else ""


def parse_width_m(value):
    if not isinstance(value, str):
        return None
    head = value.split(";")[0].strip().lower().replace("m", "").replace(",", ".").strip()
    try:
        w = float(head)
    except ValueError:
        return None
    return w if w > 0.0 else None


def parse_lanes(value):
    if not isinstance(value, str):
        return None
    try:
        n = int(float(value.split(";")[0].strip()))
    except ValueError:
        return None
    return n if n > 0 else None


def way_width(tags, hw, ladder):
    w = parse_width_m(tags.get("width"))
    # A motorway/trunk `width` can be the whole dual carriageway (22 m): only a
    # single-carriageway value (<= 12 m) is trusted for those classes.
    if w is not None and (hw not in ROAD_LADDER_CLASSES or w <= 12.0):
        return w, "tag"
    lanes = parse_lanes(tags.get("lanes"))
    if lanes is not None and hw not in ROAD_LADDER_CLASSES:
        return lanes * 3.0, "lanes"
    return float(ladder.get(hw, ladder.get("other", 4.0))), "ladder"


# ---------------------------------------------------------------------------
# Extraction
# ---------------------------------------------------------------------------

def _area_bounds(boxes):
    """Sorted list of (s, w, n, e) boxes -> bounding box in metres (minX, minZ)."""
    min_x = min(bvo.ll_to_xz(s, w)[0] for s, w, _n, _e in boxes)
    min_z = min(bvo.ll_to_xz(n, w)[1] for _s, w, n, _e in boxes)
    return min_x, min_z


def area_boxes():
    """The theatre's "area" lat/lon box (theaters/<id>.json via theatre_cfg,
    FALCON_THEATRE_CONFIG), the same box every other layer bakes over."""
    return [tuple(theatre_cfg.load().area_ll)]


class StreetCollector:
    """Per-way filter + projection + simplify + tile split, one PBF pass."""

    def __init__(self, grid, boxes, ladder, roadnet):
        self.grid = grid
        self.boxes = boxes
        self.ladder = ladder
        self.roadnet = roadnet
        self.seen = set()
        self.tiles = {}            # (tx, tz) -> [(cls, flags, width_dm, rec_bytes)]
        self.stats = {
            "ways_seen_highway": 0, "dup": 0, "tunnel": 0, "bridge": 0,
            "area": 0, "parking": 0, "outside": 0, "degenerate": 0, "kept_ways": 0,
            "roadnet_dup": 0,
        }
        self.class_stats = {name: {"ways": 0, "pieces": 0, "points": 0,
                                   "length_m": 0.0, "covered_m": 0.0,
                                   "unpaved_ways": 0,
                                   "width_source": {"tag": 0, "lanes": 0, "ladder": 0}}
                            for name in CLASS_CODES}

    def _in_area(self, lat_min, lat_max, lon_min, lon_max):
        for s, w, n, e in self.boxes:
            if lat_min <= n and lat_max >= s and lon_min <= e and lon_max >= w:
                return True
        return False

    def handle_way(self, way):
        tags = way.tags
        hw = tags.get("highway")
        if not isinstance(hw, str) or hw not in CLASS_CODES:
            return
        self.stats["ways_seen_highway"] += 1
        if way.id in self.seen:
            self.stats["dup"] += 1
            return
        self.seen.add(way.id)
        if _str_tag(tags, "tunnel") not in BRIDGE_OFF:
            self.stats["tunnel"] += 1
            return
        bridge = _str_tag(tags, "bridge")
        if bridge not in BRIDGE_OFF:
            self.stats["bridge"] += 1
            return
        if _str_tag(tags, "area") in ("yes", "true", "1"):
            self.stats["area"] += 1
            return
        if hw == "service" and _str_tag(tags, "service") in SKIP_SERVICE:
            self.stats["parking"] += 1
            return

        lat_min = lon_min = float("inf")
        lat_max = lon_max = -float("inf")
        raw = []
        for node in way.nodes:
            loc = node.location
            if not loc.valid():
                continue
            lat, lon = loc.lat, loc.lon
            if lat < lat_min:
                lat_min = lat
            if lat > lat_max:
                lat_max = lat
            if lon < lon_min:
                lon_min = lon
            if lon > lon_max:
                lon_max = lon
            raw.append(((lon - LON0) * M_PER_DEG_LON, -(lat - LAT0) * M_PER_DEG_LAT))
        if len(raw) < 2:
            self.stats["degenerate"] += 1
            return
        if not self._in_area(lat_min, lat_max, lon_min, lon_max):
            self.stats["outside"] += 1
            return

        pts = simplify(raw, SIMPLIFY_TOL_M)
        length = polyline_length(pts)
        if len(pts) < 2 or length < 1.0:
            self.stats["degenerate"] += 1
            return

        cls_name = hw
        cls = CLASS_CODES[cls_name]
        covered = 0.0
        if self.roadnet is not None:
            _total, covered = self.roadnet.covered_length(pts)
            if cls_name in ROADNET_DUPLICATE_CLASSES and covered >= ROADNET_DUP_FRACTION * length:
                self.stats["roadnet_dup"] += 1
                return
        width_m, source = way_width(tags, hw, self.ladder)
        width_dm = max(1, min(255, int(round(width_m * 10.0))))
        surface = _str_tag(tags, "surface")
        unpaved = any(p.strip() in UNPAVED_SURFACES for p in surface.split(";") if p.strip())
        flags = 1 if unpaved else 0

        cs = self.class_stats[cls_name]
        cs["ways"] += 1
        cs["length_m"] += length
        cs["covered_m"] += covered
        cs["width_source"][source] += 1
        if unpaved:
            cs["unpaved_ways"] += 1
        self.stats["kept_ways"] += 1

        for tile, piece in self.grid.split(pts):
            x0 = f32(piece[0][0])
            z0 = f32(piece[0][1])
            n = len(piece)
            if n > 65535:
                continue
            body = []
            for x, z in piece:
                dx = int(round((x - x0) * 10.0))
                dz = int(round((z - z0) * 10.0))
                body.append(max(-32768, min(32767, dx)))
                body.append(max(-32768, min(32767, dz)))
            rec = struct.pack("<ffBBBBHh", x0, z0, width_dm, cls, flags, 0, n, 0)
            rec += struct.pack("<%dh" % len(body), *body)
            self.tiles.setdefault(tile, []).append((cls, flags, width_dm, rec))
            cs["pieces"] += 1
            cs["points"] += n


def run_extraction(pbf_paths, grid, boxes, ladder, roadnet):
    import osmium

    collector = StreetCollector(grid, boxes, ladder, roadnet)

    class _Handler(osmium.SimpleHandler):
        def way(self, w):
            collector.handle_way(w)

    for path in pbf_paths:
        print(f"[streets] scanning {os.path.basename(path)} ...")
        handler = _Handler()
        handler.apply_file(path, locations=True, idx="flex_mem")
    return collector


# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------

def write_fstr(path, tiles, grid):
    keys = sorted(tiles.keys(), key=lambda k: (k[1], k[0]))
    tile_count = len(keys)
    way_count = sum(len(tiles[k]) for k in keys)
    table_bytes = HEADER_BYTES + tile_count * TILE_BYTES
    entries = []
    offset = table_bytes
    first = 0
    for key in keys:
        recs = tiles[key]
        size = sum(len(r[3]) for r in recs)
        entries.append((key[0], key[1], first, len(recs), offset))
        first += len(recs)
        offset += size

    header = FSTR_MAGIC + struct.pack(
        "<IIIfffI", FSTR_VERSION, way_count, tile_count,
        float(grid.size), float(grid.ox), float(grid.oz), 0)
    assert len(header) == HEADER_BYTES
    with open(path, "wb") as fh:
        fh.write(header)
        for tx, tz, first_i, count, byte_off in entries:
            fh.write(struct.pack("<hhIII", tx, tz, first_i, count, byte_off))
        for key in keys:
            for _cls, _flags, _wdm, rec in tiles[key]:
                fh.write(rec)
    return {"wayCount": way_count, "tileCount": tile_count, "bytes": offset}


def write_preview(path, tiles, grid, classes_kept):
    from PIL import Image, ImageDraw
    xs = [k[0] for k in tiles] or [0]
    zs = [k[1] for k in tiles] or [0]
    tx0, tx1, tz0, tz1 = min(xs), max(xs) + 1, min(zs), max(zs) + 1
    scale = 0.1  # px per metre (10 m per px): the whole area fits in a few thousand px
    w = int((tx1 - tx0) * grid.size * scale)
    h = int((tz1 - tz0) * grid.size * scale)
    img = Image.new("RGB", (max(1, w), max(1, h)), (24, 28, 24))
    draw = ImageDraw.Draw(img)
    colours = {0: (230, 120, 90), 1: (230, 120, 90), 2: (240, 180, 80), 3: (240, 180, 80),
               4: (230, 230, 120), 5: (230, 230, 120), 6: (170, 170, 170),
               7: (200, 200, 200), 8: (160, 200, 240), 9: (120, 220, 160), 10: (150, 150, 150),
               11: (255, 90, 90), 12: (255, 90, 90), 13: (255, 140, 60), 14: (255, 140, 60)}
    for key, recs in tiles.items():
        for cls, _flags, _wdm, rec in recs:
            if cls not in classes_kept:
                continue
            x0, z0, _wdm2, _c, _f, _p, n, _pad = struct.unpack_from("<ffBBBBHh", rec, 0)
            pts = []
            for i in range(n):
                dx, dz = struct.unpack_from("<hh", rec, REC_HEADER_BYTES + 4 * i)
                x = x0 + dx * 0.1
                z = z0 + dz * 0.1
                px = (x - grid.ox - tx0 * grid.size) * scale
                pz = (z - grid.oz - tz0 * grid.size) * scale
                pts.append((px, pz))
            if len(pts) >= 2:
                draw.line(pts, fill=colours.get(cls, (255, 255, 255)), width=1)
    img.save(path)
    return {"width": img.width, "height": img.height}


def roadnet_index_from_json():
    try:
        data = json.loads(ROADNET_JSON.read_text())
    except (OSError, ValueError):
        return None
    roads = data.get("roads") or []
    return RoadNetIndex(roads)


def load_ladder():
    try:
        meta = json.loads(LANDSCAPE_META.read_text())
        ladder = meta["roadsHd"]["roadWidthsM"]
        return {str(k): float(v) for k, v in ladder.items()}
    except (OSError, ValueError, KeyError, TypeError):
        return {"motorway": 8.5, "trunk": 10.0, "primary": 8.5, "secondary": 7.5,
                "tertiary": 6.0, "unclassified": 5.0, "residential": 4.5,
                "living_street": 4.0, "service": 4.0, "other": 4.0}


def class_report(collector):
    rows = []
    for name, cs in collector.class_stats.items():
        if cs["ways"] == 0:
            continue
        pct = 100.0 * cs["covered_m"] / cs["length_m"] if cs["length_m"] > 0 else 0.0
        rows.append((name, cs["ways"], cs["length_m"] / 1000.0, pct, cs))
    rows.sort(key=lambda r: -r[2])
    print(f"{'class':<16}{'ways':>8}{'km':>9}{'RN-cover%':>11}")
    for name, ways, km, pct, _cs in rows:
        print(f"{name:<16}{ways:>8}{km:>9.1f}{pct:>10.1f}%")
    return {name: {"ways": ways, "lengthKm": round(km, 3),
                   "roadNetCoveragePct": round(pct, 1)}
            for name, ways, km, pct, _cs in rows}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--cache-dir", default=str(DEFAULT_CACHE))
    ap.add_argument("--out", default=str(OUT_BIN))
    ap.add_argument("--meta", default=str(OUT_META))
    ap.add_argument("--report", action="store_true",
                    help="print the RoadNetwork overlap per class; write nothing")
    ap.add_argument("--preview", default=None, help="optional Pillow PNG of the centre lines")
    args = ap.parse_args(argv)

    pbfs = osm_pbf.find_cached_pbfs(args.cache_dir)
    if not pbfs:
        print(f"[streets] no *.osm.pbf in {args.cache_dir}; run osm_pbf.py --download",
              file=sys.stderr)
        return 1

    boxes = area_boxes()
    min_x, min_z = _area_bounds(boxes)
    origin_x = math.floor(min_x / TILE_M) * TILE_M
    origin_z = math.floor(min_z / TILE_M) * TILE_M
    grid = TileGrid(origin_x, origin_z, TILE_M)
    ladder = load_ladder()
    roadnet = roadnet_index_from_json()
    if roadnet is not None:
        print(f"[streets] RoadNetwork index: {roadnet.segments} segments")

    collector = run_extraction(pbfs, grid, boxes, ladder, roadnet)
    print(f"[streets] ways: {collector.stats}")
    report = class_report(collector)
    if args.report:
        return 0

    kept_tiles = collector.tiles
    kept_classes = {c for recs in kept_tiles.values() for c, _f, _w, _r in recs}
    layout = write_fstr(args.out, kept_tiles, grid)
    print(f"[streets] wrote {args.out}: {layout['wayCount']} records in "
          f"{layout['tileCount']} tiles, {layout['bytes']} bytes")

    if args.preview:
        pv = write_preview(args.preview, kept_tiles, grid, kept_classes)
        print(f"[streets] preview {args.preview} {pv['width']}x{pv['height']}")

    meta = {
        "format": "FSTR v1",
        "version": FSTR_VERSION,
        "tileSizeM": TILE_M,
        "originX": origin_x,
        "originZ": origin_z,
        "lat0": LAT0,
        "lon0": LON0,
        "mPerDegLat": M_PER_DEG_LAT,
        "mPerDegLon": M_PER_DEG_LON,
        "simplifyToleranceM": SIMPLIFY_TOL_M,
        "classCodes": CLASS_CODES,
        "roadNetDuplicateClasses": list(ROADNET_DUPLICATE_CLASSES),
        "roadNetDupFraction": ROADNET_DUP_FRACTION,
        "unpavedSurfaces": list(UNPAVED_SURFACES),
        "areaBoxes": [list(b) for b in boxes],
        "sources": [os.path.basename(p) for p in pbfs],
        "wayCount": layout["wayCount"],
        "tileCount": layout["tileCount"],
        "bytes": layout["bytes"],
        "skipped": collector.stats,
        "classes": report,
    }
    with open(args.meta, "w") as fh:
        json.dump(meta, fh, indent=1, sort_keys=True)
        fh.write("\n")
    print(f"[streets] wrote {args.meta}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
