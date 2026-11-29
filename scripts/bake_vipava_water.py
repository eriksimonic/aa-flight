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
    ways=[[("waterway", {"river", "canal"})],
          [("natural", {"water"})],
          [("waterway", {"riverbank"})]],
    relations=[[("natural", {"water"})], [("waterway", {"riverbank"})]],
    way_nodes=True, label="water")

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
        # Each outer ring of a multipolygon lake becomes one closed polygon
        # (inner islands dropped, as for plain way lakes).
        for k, m in enumerate(el.get("members", [])):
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

def poly_area(pts):
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        a += x1 * z2 - x2 * z1
    return abs(a) * 0.5

for w in ways:
    tags = w.get("tags", {})
    nds = w.get("nodes", [])
    pts = [ll_to_xz(*nodes[nid]) for nid in nds if nid in nodes]
    if len(pts) < 2:
        continue
    ww = tags.get("waterway", "")
    nat = tags.get("natural", "")
    if ww in ("river", "canal"):
        name = tags.get("name", "")
        width = 34 if ("Soča" in name or "Isonzo" in name) else 22 if ("Vipava" in name or "Idrijca" in name) else 15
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
        if area < 2500:  # skip tiny ponds < 50x50 m
            continue
        simp = [ring[0]]
        for p in ring[1:]:
            if math.hypot(p[0] - simp[-1][0], p[1] - simp[-1][1]) >= 25:
                simp.append(p)
        if len(simp) >= 3:
            lakes.append({"pts": simp, "area": round(area)})

# Keep largest 350 lakes/riverbanks so JSON stays compact and fast
if len(lakes) > args.max_lakes:
    lakes.sort(key=lambda l: -l["area"])
    lakes = lakes[:args.max_lakes]
lakes_out = [l["pts"] for l in lakes]

out = {"rivers": rivers, "lakes": lakes_out}
with open(args.out, "w") as f:
    json.dump(out, f, separators=(",", ":"))

print(f"Baked {args.out}: {len(rivers)} river ways, {len(lakes_out)} lakes/riverbanks!")
