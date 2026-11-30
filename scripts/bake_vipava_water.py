"""Bake public/media/vipava_water.json: OSM rivers/canals and inland lakes.

Reads the local Geofabrik .osm.pbf cache through scripts/osm_local.py (no
Overpass). Lakes include multipolygon relations (Vogrscek, Cerknica), which
used to be added by hand after the Overpass bake.

    python3 scripts/bake_vipava_water.py [--bbox S,W,N,E] [--max-lakes N]
"""
import argparse, json, math, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import osm_local  # noqa: E402
import theatre_cfg  # noqa: E402

LAT0 = 45.8878
LON0 = 13.8869
M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON = 111412.84 * math.cos(math.radians(LAT0))

ap = argparse.ArgumentParser()
# Default: the theatre's regional square (theaters/<id>.json).
ap.add_argument("--bbox", default=None, help="south,west,north,east")
ap.add_argument("--max-lakes", type=int, default=None,
                help="largest N lakes kept (default 350 per 100x100 km, scaled with the area)")
ap.add_argument("--out", default="public/media/vipava_water.json")
args = ap.parse_args()
BBOX = (tuple(float(v) for v in args.bbox.split(",")) if args.bbox
        else tuple(theatre_cfg.load().regional_ll))
if args.max_lakes is None:
    args.max_lakes = int(round(350 * (theatre_cfg.load().size_m / 100000.0) ** 2))

def ll_to_xz(lat, lon):
    return round((lon - LON0) * M_PER_DEG_LON, 1), round(-(lat - LAT0) * M_PER_DEG_LAT, 1)

osm = osm_local.query(
    BBOX,
    ways=[[("waterway", {"river", "canal", "stream"})],
          [("natural", {"water"})],
          [("waterway", {"riverbank"})],
          # Islands mapped as their own closed way (not a multipolygon inner
          # ring): subtracted from any lake/riverbank polygon they sit in.
          [("natural", {"island"})],
          [("place", {"islet", "island"})]],
    relations=[[("natural", {"water"})], [("waterway", {"riverbank"})]],
    way_nodes=True, label="water")

def poly_area(pts):
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        a += x1 * z2 - x2 * z1
    return abs(a) * 0.5

# Islands (multipolygon inner rings + natural=island / place=islet|island closed
# ways). Islands under ~100 m^2 are not worth a hole in the lake polygon.
ISLAND_MIN_AREA = 100.0
island_rings = []

nodes = {}
ways = []
for el in osm.get("elements", []):
    if el["type"] == "node":
        nodes[el["id"]] = (el["lat"], el["lon"])
    elif el["type"] == "way":
        ways.append(el)
    elif el["type"] == "relation":
        # Tidal lagoons (Laguna di Grado/Marano) are sea: the coast SDF and the
        # sea bake own them; as a "lake" they would flood the lagoon islands.
        rt = el.get("tags", {})
        if rt.get("water") == "lagoon" or rt.get("tidal") == "yes":
            continue
        # Each outer ring of a multipolygon lake becomes one closed polygon.
        # Inner rings are islands: collected here, subtracted from the lake
        # they sit in (keyhole) after the polygons are built.
        for k, m in enumerate(el.get("members", [])):
            if m.get("role") == "inner":
                ring = [ll_to_xz(g["lat"], g["lon"]) for g in m.get("geometry", [])]
                if len(ring) >= 4 and ring[0] == ring[-1]:
                    ring = ring[:-1]
                if len(ring) >= 3 and poly_area(ring) >= ISLAND_MIN_AREA:
                    island_rings.append({"pts": ring, "area": poly_area(ring)})
                continue
            if m.get("role") != "outer":
                continue
            ids = []
            for j, g in enumerate(m["geometry"]):
                nid = ("r", el["id"], k, j)
                nodes[nid] = (g["lat"], g["lon"])
                ids.append(nid)
            ways.append({"type": "way", "tags": el.get("tags", {}), "nodes": ids})

rivers = []
lakes = []
# Streams are noise unless they are named, width-tagged or long enough to read
# on the regional map (a bare unnamed 4 m ditch every few hundred metres is not
# a feature). Counts are printed so the threshold can be revisited.
STREAM_MIN_LEN_M = 1500.0
stream_stats = {"named": 0, "width": 0, "long": 0, "dropped": 0,
                "named_km": 0.0, "width_km": 0.0, "long_km": 0.0, "dropped_km": 0.0}
# Riverbank / water=river polygons are never capped or area-filtered: they are
# the channel itself. Only ponds and lakes share the --max-lakes budget.
lake_river = []

for w in ways:
    tags = w.get("tags", {})
    nds = w.get("nodes", [])
    pts = [ll_to_xz(*nodes[nid]) for nid in nds if nid in nodes]
    if len(pts) < 2:
        continue
    ww = tags.get("waterway", "")
    nat = tags.get("natural", "")
    if nat == "island" or tags.get("place") in ("islet", "island"):
        if len(pts) >= 4 and pts[0] == pts[-1]:
            ring = pts[:-1]
            if len(ring) >= 3 and poly_area(ring) >= ISLAND_MIN_AREA:
                island_rings.append({"pts": ring, "area": poly_area(ring)})
        continue
    if ww in ("river", "canal", "stream"):
        # Width: OSM width tag (metres, "12" or "12 m"), else per-class default.
        width = None
        raw_w = str(tags.get("width", "")).strip().lower().replace("m", "").strip()
        try:
            width = min(80.0, max(1.0, float(raw_w)))
        except ValueError:
            width = None
        if width is None:
            width = {"river": 25.0, "canal": 15.0, "stream": 4.0}[ww]
        length_m = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
                       for i in range(len(pts) - 1))
        if ww == "stream":
            named = bool(tags.get("name"))
            widthed = bool(str(tags.get("width", "")).strip())
            long_ = length_m >= STREAM_MIN_LEN_M
            if not (named or widthed or long_):
                stream_stats["dropped"] += 1
                stream_stats["dropped_km"] += length_m / 1000.0
                continue
            key = "named" if named else ("width" if widthed else "long")
            stream_stats[key] += 1
            stream_stats[key + "_km"] += length_m / 1000.0
        simp = [pts[0]]
        for p in pts[1:-1]:
            if math.hypot(p[0] - simp[-1][0], p[1] - simp[-1][1]) >= 35:
                simp.append(p)
        simp.append(pts[-1])
        if len(simp) >= 2:
            rivers.append({"w": width, "pts": simp})
    elif (nat == "water" or ww == "riverbank") and len(pts) >= 4:
        # Remove closing duplicate vertex for polygon triangulation
        ring = pts[:-1] if pts[0] == pts[-1] else pts
        if len(ring) < 3:
            continue
        area = poly_area(ring)
        is_channel = ww == "riverbank" or tags.get("water") == "river"
        if not is_channel and area < 2500:  # skip tiny ponds < 50x50 m
            continue
        simp = [ring[0]]
        for p in ring[1:]:
            if math.hypot(p[0] - simp[-1][0], p[1] - simp[-1][1]) >= 25:
                simp.append(p)
        if len(simp) >= 3:
            (lake_river if is_channel else lakes).append({"pts": simp, "area": round(area)})

# Ponds and lakes: keep the largest --max-lakes by area so the JSON stays compact.
# Riverbank / river polygons are always kept (lake_river is never capped).
n_lakes_all = len(lakes)
if len(lakes) > args.max_lakes:
    lakes.sort(key=lambda l: -l["area"])
    lakes = lakes[:args.max_lakes]
def point_in_ring(pt, ring):
    """Even-odd ray cast: is pt inside the closed ring (list of (x, z))?"""
    x, z = pt
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside

def keyhole(outer, hole):
    """Join hole to outer with a zero-width bridge so one ring encloses both.

    Keeps the single-ring schema (every consumer fills polygons with even-odd
    or polygon fill), so the hole reads as unfilled land.
    """
    best = None
    for i, (ox, oz) in enumerate(outer):
        for j, (hx, hz) in enumerate(hole):
            d = (ox - hx) ** 2 + (oz - hz) ** 2
            if best is None or d < best[0]:
                best = (d, i, j)
    _, i, j = best
    return outer[:i + 1] + hole[j:] + hole[:j] + [hole[j]] + outer[i:]

# Subtract islands that sit inside a lake/riverbank polygon. Keyhole holes are
# applied to the polygon's (already simplified and capped) outer ring.
all_polys = lake_river + lakes
holes_applied = 0
polys_with_holes = 0
for poly in all_polys:
    mine = [h for h in island_rings
            if h["area"] < poly["area"] and point_in_ring(h["pts"][0], poly["pts"])]
    if not mine:
        continue
    polys_with_holes += 1
    ring = poly["pts"]
    for h in mine:
        ring = keyhole(ring, h["pts"])
        holes_applied += 1
    poly["pts"] = ring
lakes_out = [p["pts"] for p in all_polys]

out = {"rivers": rivers, "lakes": lakes_out}
with open(args.out, "w") as f:
    json.dump(out, f, separators=(",", ":"))

print(f"[water] streams kept: named {stream_stats['named']} ({stream_stats['named_km']:.1f} km), "
      f"width-tagged {stream_stats['width']} ({stream_stats['width_km']:.1f} km), "
      f"long>={STREAM_MIN_LEN_M:.0f} m {stream_stats['long']} ({stream_stats['long_km']:.1f} km); "
      f"dropped unnamed short {stream_stats['dropped']} ({stream_stats['dropped_km']:.1f} km)")
print(f"[water] ponds/lakes: {n_lakes_all} candidates, cap {args.max_lakes}, kept {len(lakes)}; "
      f"riverbank/river polygons kept {len(lake_river)}")
print(f"[water] islands: {len(island_rings)} candidates (>= {ISLAND_MIN_AREA:.0f} m^2); "
      f"kept {holes_applied} inside {polys_with_holes} lakes/riverbanks as holes")
print(f"Baked {args.out}: {len(rivers)} river ways, {len(lakes_out)} lakes/riverbanks!")
