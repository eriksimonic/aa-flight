#!/usr/bin/env python3
"""Snap the configured airports in ``theaters/<id>.json`` to their real runways.

The hand-typed ``airports`` entries drift from the real fields (LJAJ sat ~0.5 km
off its grass strip). This reads the cached Geofabrik extracts through
``osm_local`` (no network), finds the OSM aeroway features inside the theatre
area and, for every airport ALREADY LISTED in the config, replaces its position,
heading, length, width and surface with the matching runway:

  * the aerodrome = the feature tagged ``icao`` == the config ``code``
    (node, closed way or multipolygon relation) -- the anchor point;
  * candidate runways = ``aeroway=runway`` ways whose centre lies inside that
    aerodrome outline, else within ``--radius`` m (default 3000) of the anchor;
  * among candidates the one whose centre is nearest the aerodrome anchor wins
    (only matters for fields with several strips; the hand-typed position is
    deliberately NOT used, since it is the thing being corrected).

Derived values (runway = first to last node of the way):
  x, z     midpoint of the end points, world metres (theatre_cfg projection)
  heading  bearing of the runway axis in the runtime convention, 0..179,
           i.e. the direction (sin h, -cos h) -- the same frame airports.js
           uses for ``group.rotation.y = PI/2 - heading``
  length   polyline length of the way (the OSM ``length`` tag is ignored)
  width    OSM ``width`` tag, else the configured width is kept
  surface  OSM ``surface`` tag (asphalt / grass / paved / ...) when present

``elevation``, ``id``, ``code`` and ``name`` are never touched, and no airport
is added or removed.

Usage:
  python3 scripts/fix_airports_from_osm.py                  # dry run: table only
  python3 scripts/fix_airports_from_osm.py --write          # update the config
  python3 scripts/fix_airports_from_osm.py --config theaters/other.json
"""

import argparse
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import osm_local  # noqa: E402
import theatre_cfg  # noqa: E402

AERO_KEYS = {"runway", "aerodrome"}


# --- geometry helpers --------------------------------------------------------

def to_xz(theatre, lat, lon):
    return theatre.to_world(lat, lon)


def polyline_len(pts):
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))


def point_in_poly(px, pz, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % n]
        if (z1 > pz) != (z2 > pz):
            xc = x1 + (pz - z1) * (x2 - x1) / (z2 - z1)
            if px < xc:
                inside = not inside
    return inside


def centroid(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def element_points(theatre, e):
    """World-metre polyline/ring for a node, way or relation element."""
    if e["type"] == "node":
        return [to_xz(theatre, e["lat"], e["lon"])]
    if e["type"] == "relation":
        pts = []
        for m in e.get("members", []):
            pts.extend(to_xz(theatre, p["lat"], p["lon"]) for p in m.get("geometry", []))
        return pts
    return [to_xz(theatre, p["lat"], p["lon"]) for p in e.get("geometry", [])]


def runway_of(theatre, e):
    pts = element_points(theatre, e)
    if len(pts) < 2:
        return None
    (x0, z0), (x1, z1) = pts[0], pts[-1]
    dx, dz = x1 - x0, z1 - z0
    heading = math.degrees(math.atan2(dx, -dz)) % 180.0   # 0..180
    if heading >= 179.5:
        heading = 0.0
    tags = e.get("tags", {})
    width = tags.get("width", "").split()[0] if tags.get("width") else None
    try:
        width = float(width) if width else None
    except ValueError:
        width = None
    return {
        "id": e["id"],
        "ref": tags.get("ref", ""),
        "x": (x0 + x1) / 2.0,
        "z": (z0 + z1) / 2.0,
        "heading": heading,
        "length": polyline_len(pts),
        "width": width,
        "surface": tags.get("surface"),
        "pts": pts,
    }


# --- matching ---------------------------------------------------------------

def load_features(theatre):
    box = theatre.area_ll  # south, west, north, east
    data = osm_local.query(
        box,
        ways=[[("aeroway", {"runway", "aerodrome"})]],
        relations=[[("aeroway", {"aerodrome"})]],
        nodes=[[("aeroway", {"aerodrome"})]],
        label="fix_airports",
    )
    aerodromes, runways = {}, []
    for e in data["elements"]:
        t = e.get("tags", {})
        if t.get("aeroway") == "aerodrome" and t.get("icao"):
            aerodromes.setdefault(t["icao"].upper(), e)
        elif t.get("aeroway") == "runway" and e["type"] == "way":
            r = runway_of(theatre, e)
            if r:
                runways.append(r)
    return aerodromes, runways


def match(theatre, ap, aerodromes, runways, radius):
    code = (ap.get("code") or ap.get("id") or "").upper()
    aero = aerodromes.get(code)
    if aero is None:
        return None, "no aerodrome with icao=%s in the area" % code, []
    pts = element_points(theatre, aero)
    anchor = centroid(pts)
    ring = pts if aero["type"] != "node" and len(pts) >= 3 else None
    cand = []
    for r in runways:
        inside = bool(ring) and point_in_poly(r["x"], r["z"], ring)
        d = math.hypot(r["x"] - anchor[0], r["z"] - anchor[1])
        if inside or d <= radius:
            cand.append((r, inside, d))
    if not cand:
        return None, "no runway within %d m of %s" % (radius, code), []
    inside_cand = [c for c in cand if c[1]]
    pool = inside_cand or cand
    # Tie-break on the ICAO reference point, NOT the hand-typed position (that
    # is the thing being corrected). Only matters for fields with several strips.
    pool.sort(key=lambda c: c[2])
    best = pool[0][0]
    how = "inside %s outline" % code if inside_cand else "nearest within %d m" % radius
    return best, how, [c[0]["ref"] or c[0]["id"] for c in cand]


# --- main -------------------------------------------------------------------

def main():
    ap_cli = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap_cli.add_argument("--config", default=None, help="theatre config (default: theaters/vipava.json)")
    ap_cli.add_argument("--radius", type=float, default=3000.0, help="runway search radius (m)")
    ap_cli.add_argument("--write", action="store_true", help="update the config file in place")
    args = ap_cli.parse_args()

    theatre = theatre_cfg.load(args.config)
    with open(theatre.path) as f:
        cfg = json.load(f)
    airports = cfg.get("airports") or []
    if not airports:
        print("no airports in %s" % theatre.path)
        return 1

    aerodromes, runways = load_features(theatre)
    print("%d aerodromes with ICAO, %d runway ways in the theatre area" % (len(aerodromes), len(runways)))
    print()

    hdr = ("%-6s %-22s | %8s %8s | %6s %6s | %6s | %5s %5s | %6s %6s | %-8s | %s"
           % ("code", "name", "old x", "old z", "new x", "new z", "moved",
              "old h", "new h", "old L", "new L", "surface", "match"))
    print(hdr)
    print("-" * len(hdr))
    notes = []
    changed = 0
    for ap in airports:
        code = ap.get("code") or ap.get("id")
        run, how, cands = match(theatre, ap, aerodromes, runways, args.radius)
        if run is None:
            print("%-6s %-22s  SKIPPED: %s" % (code, ap.get("name", "")[:22], how))
            notes.append("%s kept as configured (%s)" % (code, how))
            continue
        ox, oz = float(ap["x"]), float(ap["z"])
        nx, nz = round(run["x"], 1), round(run["z"], 1)
        nh = int(round(run["heading"])) % 180
        nl = int(round(run["length"]))
        nw = int(round(run["width"])) if run["width"] else int(ap.get("width", 45))
        moved = math.hypot(nx - ox, nz - oz)
        dh = (nh - float(ap["heading"]) + 90) % 180 - 90
        dl = nl - float(ap["length"])
        surf = run["surface"] or "?"
        print("%-6s %-22s | %8.0f %8.0f | %6.0f %6.0f | %6.0f | %5s %5s | %6s %6s | %-8s | %s ref=%s cands=%s"
              % (code, ap.get("name", "")[:22], ox, oz, nx, nz, moved,
                 ap["heading"], nh, ap["length"], nl, surf, how, run["ref"] or "-", ",".join(map(str, cands))))
        flags = []
        if moved > 200:
            flags.append("moved %.0f m" % moved)
        if abs(dh) > 5:
            flags.append("heading %+.0f deg" % dh)
        if abs(dl) > 200:
            flags.append("length %+d m" % dl)
        if flags:
            notes.append("%s: %s (ref %s, OSM tags surface=%s)" % (code, ", ".join(flags), run["ref"] or "-", surf))
        ap.update({"x": nx, "z": nz, "heading": nh, "length": nl, "width": nw})
        if run["surface"]:
            ap["surface"] = run["surface"]
        changed += 1

    print()
    for n in notes:
        print("NOTE " + n)
    if args.write:
        with open(theatre.path, "w") as f:
            json.dump(cfg, f, indent=2, ensure_ascii=False)
            f.write("\n")
        print("\nwrote %d airports to %s" % (changed, theatre.path))
    else:
        print("\ndry run (no --write): %s unchanged" % theatre.path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
