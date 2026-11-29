#!/usr/bin/env python3
"""Bake OSM land-use / cultivation masks for the Vipava theatre.

Reads the projection from ``public/media/vipava_meta.json`` (``lat0``, ``lon0``,
``sizeM`` and the ``hd`` box), queries Overpass for ``landuse`` / ``natural``
ways and multipolygon relations over the whole theatre, caches the parsed
polygons in ``theaters/.bake_state/vipava_landuse_osm.json`` and writes:

  * ``public/media/vipava_landuse_hd.png``  2048x2048 RGBA over the HD box
                                            (x -25000..15000, z -15000..15000)
  * ``public/media/vipava_landuse.png``     1024x1024 RGBA over the full
                                            -50000..50000 theatre box
  * ``public/media/vipava_landuse_meta.json``

Channel packing (quantized classes, 0 = none / unclassified):

  R  cultivation        255 vineyard
                        192 orchard | plant_nursery | greenhouse_horticulture
                        128 farmland | allotments
                         64 meadow | grass | natural=grassland
  G  forest / wood      255 landuse=forest | natural=wood
                        160 natural=scrub | heath
  B  rock / bare        255 natural=bare_rock | scree | cliff | landuse=quarry
                        160 natural=shingle | sand
  A  urban              255 landuse=residential | industrial | commercial |
                            retail | construction

Rows follow the rest of the pipeline: image row 0 is ``zMin`` (north), the last
row is ``zMax`` (south), so ``uv = (x - xMin) / spanX, (z - zMin) / spanZ``
samples the mask directly with ``flipY = false``.

The Overpass layer is tiled at 20 km, retries across mirrors and caches each
finished tile, so a re-run is offline and an interrupted bake resumes. Re-run
with ``--force`` to refetch everything.

Attribution: (c) OpenStreetMap contributors, ODbL 1.0.
"""

import argparse
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_META = ROOT / "public" / "media" / "vipava_meta.json"
CACHE_PATH = ROOT / "theaters" / ".bake_state" / "vipava_landuse_osm.json"
CACHE_VERSION = 1

M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON = 111412.84
HD_GRID = 2048
REG_GRID = 1024
SUPERSAMPLE = 2
TILE_M = 20000.0            # Overpass tile edge (100x100 km -> 5x5 tiles)

OVERPASS_MIRRORS = (
    ("https://overpass-api.de/api/interpreter", 240),
    ("https://overpass.kumi.systems/api/interpreter", 180),
    ("https://maps.mail.ru/osm/tools/overpass/api/interpreter", 120),
)
USER_AGENT = "falcon-infinite-landuse-baker/1.0 (+vipava)"

MIN_RING_AREA_M2 = 20.0     # drop degenerate slivers
MIN_HOLE_AREA_M2 = 200.0    # holes below two HD pixels are noise

# key -> (channel index, value, draw priority, description)
# Priority is the painter order inside one channel: broad land cover first,
# the more specific / more valuable class last, so a vineyard inside farmland
# or a forest over scrub wins.
CATEGORIES = {
    "meadow":   (0, 64, 10, "landuse=meadow|grass, natural=grassland"),
    "farmland": (0, 128, 20, "landuse=farmland|allotments"),
    "orchard":  (0, 192, 30,
                 "landuse=orchard|plant_nursery|greenhouse_horticulture"),
    "vineyard": (0, 255, 40, "landuse=vineyard"),
    "scrub":    (1, 160, 50, "natural=scrub|heath"),
    "forest":   (1, 255, 60, "landuse=forest, natural=wood"),
    "sand":     (2, 160, 70, "natural=shingle|sand"),
    "rock":     (2, 255, 80, "natural=bare_rock|scree|cliff, landuse=quarry"),
    "urban":    (3, 255, 90,
                 "landuse=residential|industrial|commercial|retail|construction"),
}

LANDUSE_TAGS = {
    "meadow": "meadow", "grass": "meadow",
    "farmland": "farmland", "allotments": "farmland",
    "orchard": "orchard", "plant_nursery": "orchard",
    "greenhouse_horticulture": "orchard",
    "vineyard": "vineyard",
    "forest": "forest",
    "quarry": "rock",
    "residential": "urban", "industrial": "urban", "commercial": "urban",
    "retail": "urban", "construction": "urban",
}
NATURAL_TAGS = {
    "grassland": "meadow",
    "wood": "forest",
    "scrub": "scrub", "heath": "scrub",
    "bare_rock": "rock", "scree": "rock", "cliff": "rock",
    "shingle": "sand", "sand": "sand",
}


def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


# ---------------------------------------------------------------------------
# Projection / config
# ---------------------------------------------------------------------------

def load_meta(path):
    with open(path) as fh:
        meta = json.load(fh)
    for key in ("lat0", "lon0", "sizeM"):
        if key not in meta:
            raise SystemExit(f"[landuse] meta missing '{key}': {path}")
    hd = meta.get("hd") or meta.get("hdBox")
    if not hd:
        raise SystemExit(f"[landuse] meta missing 'hd' box: {path}")
    for key in ("xMin", "xMax", "zMin", "zMax"):
        if key not in hd:
            raise SystemExit(f"[landuse] hd box missing '{key}': {path}")
    return meta, hd


class Projection:
    def __init__(self, lat0, lon0):
        self.lat0 = float(lat0)
        self.lon0 = float(lon0)
        self.m_lon = M_PER_DEG_LON * math.cos(math.radians(self.lat0))

    def xz(self, lat, lon):
        return ((lon - self.lon0) * self.m_lon,
                -(lat - self.lat0) * M_PER_DEG_LAT)

    def latlon_box(self, x0, x1, z0, z1):
        """World box -> WGS84 (south, west, north, east) for Overpass."""
        return (self.lat0 - z1 / M_PER_DEG_LAT,
                self.lon0 + x0 / self.m_lon,
                self.lat0 - z0 / M_PER_DEG_LAT,
                self.lon0 + x1 / self.m_lon)


# ---------------------------------------------------------------------------
# Overpass access: mirrors, retries, per-tile cache
# ---------------------------------------------------------------------------

_last_request = [0.0]


def _polite_sleep():
    dt = time.time() - _last_request[0]
    if dt < 0.6:
        time.sleep(0.6 - dt)
    _last_request[0] = time.time()


def _query_text(bbox):
    s, w, n, e = bbox
    box = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    lu = "|".join(sorted(LANDUSE_TAGS))
    na = "|".join(sorted(NATURAL_TAGS))
    return (
        "[out:json][timeout:180];("
        f'way["landuse"~"^({lu})$"]({box});'
        f'way["natural"~"^({na})$"]({box});'
        f'relation["landuse"~"^({lu})$"]({box});'
        f'relation["natural"~"^({na})$"]({box});'
        ");out body geom;"
    )


def _fatal_remark(data):
    remark = str(data.get("remark", "")).lower()
    return "timed out" in remark or "error" in remark or "out of memory" in remark


def post_overpass(bbox):
    """One tiled query with mirror failover; parsed JSON or None."""
    payload = urllib.parse.urlencode({"data": _query_text(bbox)}).encode("utf-8")
    for attempt in range(3):
        for url, timeout in OVERPASS_MIRRORS:
            _polite_sleep()
            try:
                req = urllib.request.Request(
                    url, data=payload, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                if "elements" not in data or _fatal_remark(data):
                    print(f"    mirror {url.split('/')[2]}: incomplete payload")
                    continue
                return data
            except Exception as exc:  # noqa: BLE001 - mirrors fail in many ways
                print(f"    mirror {url.split('/')[2]} failed: "
                      f"{type(exc).__name__}: {str(exc)[:120]}")
        time.sleep(2.0 + attempt * 2.0)
    return None


# ---------------------------------------------------------------------------
# Parsing OSM elements into world-space rings
# ---------------------------------------------------------------------------

def _pt_key(pt):
    return (round(pt[0], 1), round(pt[1], 1))


def _ring_from_geometry(geom, proj):
    """Node list -> world-space ring, keeping the closing node if present."""
    pts = []
    for node in geom or []:
        try:
            lat = float(node["lat"])
            lon = float(node["lon"])
        except (KeyError, TypeError, ValueError):
            continue
        x, z = proj.xz(lat, lon)
        pt = (int(round(x)), int(round(z)))
        if pts and _pt_key(pt) == _pt_key(pts[-1]):
            continue
        pts.append(pt)
    return pts


def ring_area(ring):
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, z1 = ring[i]
        x2, z2 = ring[(i + 1) % n]
        s += x1 * z2 - x2 * z1
    return abs(s) * 0.5


def ring_gap(ring):
    """Distance between the two endpoints of an open chain (metres)."""
    return math.hypot(ring[-1][0] - ring[0][0], ring[-1][1] - ring[0][1])


MAX_CLOSE_GAP_M = 150.0


def stitch_rings(pieces):
    """Join multipolygon member ways into closed rings.

    Member ways of a multipolygon are frequently split at shared nodes; walk
    from one endpoint to the next until the ring closes over. Chains that
    cannot be closed (rare broken data) are dropped rather than drawn as a
    bogus polygon spanning the gap.
    """
    pieces = [p for p in pieces if len(p) >= 2]
    if not pieces:
        return []
    by_end = defaultdict(list)
    for idx, piece in enumerate(pieces):
        by_end[_pt_key(piece[0])].append(idx)
        by_end[_pt_key(piece[-1])].append(idx)

    used = [False] * len(pieces)
    rings = []
    dropped = 0
    for start in range(len(pieces)):
        if used[start]:
            continue
        used[start] = True
        first = pieces[start]
        if _pt_key(first[0]) == _pt_key(first[-1]):
            ring = first[:-1]
            if len(ring) >= 3:
                rings.append(ring)
            continue

        ring = list(first)
        guard = 0
        while guard <= len(pieces):
            guard += 1
            key = _pt_key(ring[-1])
            nxt = None
            for cand in by_end.get(key, ()):
                if not used[cand]:
                    nxt = cand
                    break
            if nxt is None:
                break
            used[nxt] = True
            piece = pieces[nxt]
            if _pt_key(piece[0]) == key:
                ring.extend(piece[1:])
            else:
                ring.extend(reversed(piece[:-1]))
            if _pt_key(ring[-1]) == _pt_key(ring[0]):
                break

        if _pt_key(ring[0]) == _pt_key(ring[-1]):
            ring.pop()
        elif ring_gap(ring) > MAX_CLOSE_GAP_M:
            dropped += 1
            continue
        if len(ring) >= 3:
            rings.append(ring)
    if dropped:
        print(f"    [landuse] dropped {dropped} unclosable ring(s)")
    return rings


def point_in_ring(px, pz, ring):
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > pz) != (zj > pz):
            x_cross = xi + (pz - zi) * (xj - xi) / (zj - zi)
            if px < x_cross:
                inside = not inside
        j = i
    return inside


def _assign_holes(hole, outers):
    """Attach one inner ring to the smallest enclosing outer ring."""
    px, pz = hole[0]
    candidates = [o for o in outers if point_in_ring(px, pz, o["ring"])]
    if not candidates:
        return False
    candidates.sort(key=lambda o: ring_area(o["ring"]))
    candidates[0]["holes"].append(hole)
    return True


def _classify(tags):
    lu = (tags.get("landuse") or "").strip().lower()
    na = (tags.get("natural") or "").strip().lower()
    if lu in LANDUSE_TAGS:
        return LANDUSE_TAGS[lu]
    if na in NATURAL_TAGS:
        return NATURAL_TAGS[na]
    return None


def parse_elements(elements, proj, seen):
    """Overpass elements -> list of {id, cat, outer, holes} world polygons."""
    out = []
    for el in elements:
        etype = el.get("type")
        if etype not in ("way", "relation"):
            continue
        eid = f"{etype[0]}{el.get('id')}"
        if eid in seen:
            continue
        tags = el.get("tags") or {}
        cat = _classify(tags)
        if cat is None:
            continue
        if etype == "way":
            ring = _ring_from_geometry(el.get("geometry"), proj)
            if len(ring) >= 2 and _pt_key(ring[0]) == _pt_key(ring[-1]):
                ring.pop()
            elif ring and ring_gap(ring) > MAX_CLOSE_GAP_M:
                continue
            if len(ring) < 3 or ring_area(ring) < MIN_RING_AREA_M2:
                continue
            out.append({"id": eid, "cat": cat, "outer": ring, "holes": []})
            seen.add(eid)
            continue

        members = el.get("members") or []
        if not members:
            continue
        outer_pieces, inner_pieces = [], []
        for member in members:
            if member.get("type") != "way":
                continue
            ring = _ring_from_geometry(member.get("geometry"), proj)
            if len(ring) < 2:
                continue
            role = (member.get("role") or "outer").strip().lower()
            if role == "inner":
                inner_pieces.append(ring)
            else:
                outer_pieces.append(ring)
        outer_rings = [r for r in stitch_rings(outer_pieces)
                       if ring_area(r) >= MIN_RING_AREA_M2]
        if not outer_rings:
            continue
        inner_rings = [r for r in stitch_rings(inner_pieces)
                       if ring_area(r) >= MIN_HOLE_AREA_M2]
        entries = [{"ring": r, "holes": []} for r in outer_rings]
        for ring in inner_rings:
            _assign_holes(ring, entries)
        for entry in entries:
            out.append({"id": eid, "cat": cat,
                        "outer": entry["ring"], "holes": entry["holes"]})
            seen.add(eid)
    return out


# ---------------------------------------------------------------------------
# Theatre tiling + cache
# ---------------------------------------------------------------------------

def tile_grid(x0, x1, z0, z1, step):
    tiles = []
    x = x0
    while x < x1 - 1e-6:
        nx = min(x + step, x1)
        z = z0
        while z < z1 - 1e-6:
            nz = min(z + step, z1)
            tiles.append((x, nx, z, nz))
            z = nz
        x = nx
    return tiles


def load_cache():
    if not CACHE_PATH.exists():
        return {"version": CACHE_VERSION, "tiles": {}}
    try:
        with open(CACHE_PATH) as fh:
            cache = json.load(fh)
        if cache.get("version") != CACHE_VERSION:
            return {"version": CACHE_VERSION, "tiles": {}}
        cache.setdefault("tiles", {})
        return cache
    except Exception as exc:  # noqa: BLE001 - corrupt cache just refetches
        print(f"[landuse] ignoring unreadable cache: {exc}")
        return {"version": CACHE_VERSION, "tiles": {}}


def save_cache(cache):
    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = CACHE_PATH.with_suffix(".tmp")
    with open(tmp, "w") as fh:
        json.dump(cache, fh, separators=(",", ":"))
    os.replace(tmp, CACHE_PATH)


def _tile_key(box):
    return ",".join(f"{v:.5f}" for v in box)


def fetch_area(proj, x0, x1, z0, z1, cache, force):
    """Fetch every 20 km tile, reusing cached tiles; returns merged polygons."""
    tiles = tile_grid(x0, x1, z0, z1, TILE_M)
    print(f"[landuse] {len(tiles)} Overpass tiles of {TILE_M / 1000:.0f} km")
    polygons = []
    fetched = reused = failed = 0
    for i, (tx0, tx1, tz0, tz1) in enumerate(tiles, 1):
        bbox = proj.latlon_box(tx0, tx1, tz0, tz1)
        key = _tile_key(bbox)
        label = (f"tile {i}/{len(tiles)} x[{tx0:.0f}..{tx1:.0f}] "
                 f"z[{tz0:.0f}..{tz1:.0f}]")
        if not force and key in cache["tiles"]:
            polys = cache["tiles"][key]
            reused += 1
            print(f"[landuse] {label}: {len(polys)} cached polygons")
        else:
            t0 = time.time()
            data = post_overpass(bbox)
            if data is None:
                failed += 1
                print(f"[landuse] {label}: FAILED (left out of the cache)")
                continue
            seen = set()
            polys = parse_elements(data["elements"], proj, seen)
            cache["tiles"][key] = polys
            save_cache(cache)
            fetched += 1
            print(f"[landuse] {label}: {len(polys)} polygons from "
                  f"{len(data['elements'])} elements "
                  f"({time.time() - t0:.0f}s)")
        polygons.extend(polys)

    # Tiles overlap slightly at shared edges (ways/relations crossing a tile
    # boundary come back from both tiles) -> dedupe by OSM id, keeping the
    # first (lowest-priority-order) copy.
    merged = []
    seen_ids = set()
    for poly in polygons:
        pid = poly["id"]
        if pid in seen_ids:
            continue
        seen_ids.add(pid)
        merged.append(poly)
    print(f"[landuse] merged {len(merged)} unique polygons "
          f"({fetched} tiles fetched, {reused} cached, {failed} failed)")
    if failed:
        print("[landuse] WARNING: some tiles failed - the mask is incomplete "
              "and the failing tiles stay uncached for the next run")
    return merged


# ---------------------------------------------------------------------------
# Rasterisation
# ---------------------------------------------------------------------------

class Grid:
    """Pixel-centre mapping shared with dem.js / bake_road_sdf.py."""

    def __init__(self, x_min, x_max, z_min, z_max, width, height):
        self.x_min = float(x_min)
        self.x_max = float(x_max)
        self.z_min = float(z_min)
        self.z_max = float(z_max)
        self.w = int(width)
        self.h = int(height)
        self.sx = (self.x_max - self.x_min) / self.w
        self.sz = (self.z_max - self.z_min) / self.h


def _to_px(ring, grid, scale):
    """World metres -> supersampled pixel coords (pixel-centre convention)."""
    inv_x = grid.w * scale / (grid.x_max - grid.x_min)
    inv_z = grid.h * scale / (grid.z_max - grid.z_min)
    ox = grid.x_min
    oz = grid.z_min
    return [((x - ox) * inv_x - 0.5, (z - oz) * inv_z - 0.5) for x, z in ring]


def rasterize(polys, grid, label):
    scale = SUPERSAMPLE
    w, h = grid.w * scale, grid.h * scale
    layers = [Image.new("L", (w, h), 0) for _ in range(4)]
    draws = [ImageDraw.Draw(layer) for layer in layers]

    ordered = sorted(polys, key=lambda p: CATEGORIES[p["cat"]][2])
    drawn = skipped = 0
    t0 = time.time()
    for poly in ordered:
        cat = CATEGORIES[poly["cat"]]
        layer_idx, value = cat[0], cat[1]
        outer = poly["outer"]
        xs = [pt[0] for pt in outer]
        zs = [pt[1] for pt in outer]
        if (max(xs) < grid.x_min or min(xs) > grid.x_max
                or max(zs) < grid.z_min or min(zs) > grid.z_max):
            skipped += 1
            continue
        draw = draws[layer_idx]
        draw.polygon(_to_px(outer, grid, scale), fill=value)
        for hole in poly["holes"]:
            draw.polygon(_to_px(hole, grid, scale), fill=0)
        drawn += 1

    small = [layer.resize((grid.w, grid.h), Image.Resampling.NEAREST)
             for layer in layers]
    img = Image.merge("RGBA", small)
    print(f"[landuse:{label}] rasterised {drawn} polygons "
          f"({skipped} outside the tier) in {time.time() - t0:.1f}s")
    return img


def coverage(img, cat):
    """Fraction (0..1) of the tier covered by one category."""
    channel, value = CATEGORIES[cat][0], CATEGORIES[cat][1]
    hist = img.getchannel(channel).histogram()
    return hist[value] / float(img.width * img.height)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(
        description="Bake OSM land-use / cultivation masks for the Vipava "
                    "theatre (HD + regional PNG + meta).")
    ap.add_argument("--meta", default=str(DEFAULT_META),
                    help=f"theatre meta JSON (default {DEFAULT_META})")
    ap.add_argument("--force", action="store_true",
                    help="ignore the local Overpass tile cache and refetch")
    ap.add_argument("--area", default=None,
                    help="debug: bake only this world box "
                         "'xMin,xMax,zMin,zMax' (default: whole theatre)")
    args = ap.parse_args()

    t_start = time.time()
    meta_path = Path(args.meta).resolve()
    meta, hd = load_meta(meta_path)
    out_dir = meta_path.parent
    proj = Projection(meta["lat0"], meta["lon0"])
    size_m = float(meta["sizeM"])
    half = size_m * 0.5

    if args.area:
        vals = [float(v) for v in args.area.split(",")]
        if len(vals) != 4:
            raise SystemExit("[landuse] --area needs xMin,xMax,zMin,zMax")
        ax0, ax1, az0, az1 = vals
    else:
        ax0, ax1, az0, az1 = -half, half, -half, half

    theatre_id = meta.get("id") or meta_path.stem.split("_")[0]
    if args.area:
        print(f"[landuse] DEBUG --area {args.area}: outputs will be "
              f"partial and are not a shippable bake")
    cache = load_cache()
    if args.force:
        cache = {"version": CACHE_VERSION, "tiles": {}}
        print("[landuse] --force: Overpass tile cache cleared")

    polys = fetch_area(proj, ax0, ax1, az0, az1, cache, args.force)

    hd_grid = Grid(float(hd["xMin"]), float(hd["xMax"]),
                   float(hd["zMin"]), float(hd["zMax"]), HD_GRID, HD_GRID)
    reg_grid = Grid(-half, half, -half, half, REG_GRID, REG_GRID)

    tiers = [
        ("landuseHd", f"{theatre_id}_landuse_hd.png", hd_grid),
        ("landuseReg", f"{theatre_id}_landuse.png", reg_grid),
    ]
    tier_meta = {}
    counts_by_cat = {}
    for poly in polys:
        counts_by_cat[poly["cat"]] = counts_by_cat.get(poly["cat"], 0) + 1

    for name, fname, grid in tiers:
        print(f"[landuse:{name}] x[{grid.x_min:.0f}..{grid.x_max:.0f}] "
              f"z[{grid.z_min:.0f}..{grid.z_max:.0f}] {grid.w}x{grid.h} "
              f"({grid.sx:.2f} x {grid.sz:.2f} m/px)")
        img = rasterize(polys, grid, name)
        out_path = out_dir / fname
        img.save(out_path, format="PNG", optimize=True)

        cov = {cat: coverage(img, cat) for cat in CATEGORIES}
        print(f"[landuse:{name}] wrote {fname} "
              f"({out_path.stat().st_size / 1e6:.2f} MB)")
        print("[landuse:%s] coverage: %s" % (name, ", ".join(
            f"{cat} {100.0 * cov[cat]:.2f}%" for cat in CATEGORIES)))

        tier_meta[name] = {
            "file": fname,
            "url": f"./media/{fname}",
            "width": grid.w,
            "height": grid.h,
            "xMin": grid.x_min,
            "xMax": grid.x_max,
            "zMin": grid.z_min,
            "zMax": grid.z_max,
            "pxSizeX": round(grid.sx, 4),
            "pxSizeZ": round(grid.sz, 4),
            "channels": {
                "r": "cultivation",
                "g": "forestWood",
                "b": "rockBare",
                "a": "urban",
            },
            "categories": {
                cat: {
                    "channel": "rgba"[CATEGORIES[cat][0]],
                    "value": CATEGORIES[cat][1],
                    "description": CATEGORIES[cat][3],
                    "polygons": counts_by_cat.get(cat, 0),
                    "coveragePct": round(100.0 * cov[cat], 3),
                }
                for cat in CATEGORIES
            },
        }

    missing = [cat for cat in CATEGORIES
               if tier_meta["landuseHd"]["categories"][cat]["coveragePct"] <= 0.0]
    if missing:
        print(f"[landuse] WARNING: no HD coverage for: {', '.join(missing)}")

    meta_out = {
        "version": 1,
        "id": theatre_id,
        "name": meta.get("name", theatre_id),
        "lat0": proj.lat0,
        "lon0": proj.lon0,
        "sizeM": size_m,
        "landuseHd": tier_meta["landuseHd"],
        "landuseReg": tier_meta["landuseReg"],
        "polygons": {
            cat: counts_by_cat.get(cat, 0) for cat in CATEGORIES
        },
        "source": {
            "type": "OpenStreetMap Overpass API",
            "attribution": "(c) OpenStreetMap contributors, ODbL 1.0",
            "cache": str(CACHE_PATH.relative_to(ROOT)),
            "queriedAreaM": [ax0, ax1, az0, az1],
            "tiles": len(cache["tiles"]),
        },
    }
    meta_path_out = out_dir / f"{theatre_id}_landuse_meta.json"
    with open(meta_path_out, "w") as fh:
        json.dump(meta_out, fh, indent=2)
        fh.write("\n")
    print(f"[landuse] wrote {meta_path_out}")
    print(f"[landuse] done in {time.time() - t_start:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())