#!/usr/bin/env python3
"""Copy the theatre config's airports into ``public/media/vipava_meta.json``.

``scripts/bake_vipava.py`` writes the airport list the game loads, but a full
bake re-runs the DEM / ortho pipeline (minutes, network). After a config edit
(e.g. ``scripts/fix_airports_from_osm.py --write``) this script patches only the
``airports`` array of the existing meta from ``theaters/<id>.json``. Every other
meta field is left as it is, and the key order of existing airport entries is
kept (new keys such as ``surface`` are appended).

Field mapping (config -> meta):
  id, code, name, heading, length, width, x, z, elevation  -> same names
  surface (default 'asphalt')                              -> surface

Usage:
  python3 scripts/sync_airports_meta.py            # patch public/media/vipava_meta.json
  python3 scripts/sync_airports_meta.py --dry-run  # print the diff summary only
  python3 scripts/sync_airports_meta.py --config theaters/other.json --meta public/media/x.json
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import theatre_cfg  # noqa: E402

ROOT = theatre_cfg.ROOT
DEFAULT_META = os.path.join(ROOT, "public", "media", "vipava_meta.json")
FIELDS = ("id", "code", "name", "heading", "length", "width", "x", "z", "elevation")


def config_airport_to_meta(cfg_ap, old=None):
    """Build one meta airport entry. ``old`` (existing meta entry) fixes key order."""
    values = {k: cfg_ap[k] for k in FIELDS if k in cfg_ap}
    values.setdefault("code", cfg_ap["id"])
    values["surface"] = cfg_ap.get("surface", "asphalt")
    if old is None:
        return values
    out = {}
    for k in old:                       # keep existing key order
        if k in values:
            out[k] = values[k]
    for k in values:                    # append anything new (e.g. surface)
        if k not in out:
            out[k] = values[k]
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", default=None, help="theatre config (default theaters/vipava.json)")
    ap.add_argument("--meta", default=DEFAULT_META, help="meta json to patch")
    ap.add_argument("--dry-run", action="store_true", help="do not write, only report")
    args = ap.parse_args()

    theatre = theatre_cfg.load(args.config)
    cfg_airports = theatre.cfg.get("airports", [])
    if not cfg_airports:
        sys.exit(f"no airports in {theatre.path}")

    with open(args.meta) as f:
        meta = json.load(f)
    old_by_id = {a.get("id"): a for a in meta.get("airports", [])}

    new_list = [config_airport_to_meta(c, old_by_id.get(c["id"])) for c in cfg_airports]

    for entry in new_list:
        old = old_by_id.get(entry["id"])
        if old is None:
            print(f"  + {entry['id']} (new)")
            continue
        changed = [k for k in entry if old.get(k) != entry[k]]
        print(f"  {entry['id']}: " + (", ".join(f"{k} {old.get(k)} -> {entry[k]}" for k in changed) or "unchanged"))
    dropped = set(old_by_id) - {e["id"] for e in new_list}
    for d in sorted(dropped):
        print(f"  - {d} (removed from config)")

    if args.dry_run:
        print("dry run: meta not written")
        return

    meta["airports"] = new_list
    with open(args.meta, "w") as f:
        json.dump(meta, f, indent=2)
    print(f"wrote {args.meta} ({len(new_list)} airports)")


if __name__ == "__main__":
    main()
