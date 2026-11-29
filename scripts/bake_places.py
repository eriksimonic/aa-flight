#!/usr/bin/env python3
"""Bake OSM place names for the theatre: public/media/vipava_places.json.

Cities, towns and villages (``place=city|town|village``) over the theatre's
regional square, from the local .osm.pbf cache (scripts/osm_local.py). Feeds:
  * the in-game map / kneeboard labels (src/app/theater.js), and
  * the building / street town regions (scripts/bake_vipava_osm.py adds a box
    around every city and town of the bake area that has none yet).

Record: {"name", "kind": city|town|village, "x", "z", "pop"}; world metres
(+X east, +Z south from lat0/lon0), names in the local form (``name``).

    python3 scripts/bake_places.py [--config theaters/vipava.json]
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import osm_local  # noqa: E402
import theatre_cfg  # noqa: E402

KINDS = ("city", "town", "village")
OUT = os.path.join(theatre_cfg.ROOT, "public", "media", "vipava_places.json")


def _pop(tags):
    raw = str(tags.get("population", "")).replace(".", "").replace(",", "").strip()
    return int(raw) if raw.isdigit() else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--config", default=None)
    ap.add_argument("--out", default=OUT)
    args = ap.parse_args()
    th = theatre_cfg.load(args.config)
    data = osm_local.query(th.regional_ll, nodes=[[("place", set(KINDS))]], label="places")
    places = []
    for el in data["elements"]:
        tags = el.get("tags") or {}
        name = tags.get("name")
        kind = tags.get("place")
        if not name or kind not in KINDS:
            continue
        x, z = th.to_world(el["lat"], el["lon"])
        places.append({"name": name, "kind": kind, "x": round(x, 1), "z": round(z, 1),
                       "pop": _pop(tags)})
    order = {k: i for i, k in enumerate(KINDS)}
    places.sort(key=lambda p: (order[p["kind"]], -p["pop"], p["name"]))
    area = th.area_world
    payload = {
        "version": 1,
        "source": "OpenStreetMap place nodes (local Geofabrik .osm.pbf), ODbL 1.0",
        "area": {k: round(v, 1) for k, v in area.items()},
        "places": places,
    }
    with open(args.out, "w") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    counts = {k: sum(1 for p in places if p["kind"] == k) for k in KINDS}
    print(f"[places] wrote {args.out}: {counts}")


if __name__ == "__main__":
    main()
