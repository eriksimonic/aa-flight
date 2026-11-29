#!/usr/bin/env python3
"""Overpass-compatible OSM queries answered from the local .osm.pbf cache.

Every OSM baker used to POST Overpass QL to public mirrors (slow, rate
limited, time-outs on big boxes). This module answers the same queries from
the Geofabrik extracts cached by ``scripts/osm_pbf.py`` in
``theaters/.bake_cache/osm/`` (all ``*.osm.pbf`` there are read; ways and
relations present in two overlapping country extracts are kept once).

It returns the Overpass JSON shape the bakers already parse, so a baker only
swaps its fetch call:

    import osm_local
    data = osm_local.query(
        bbox=(south, west, north, east),
        ways=[[("waterway", {"river", "canal"})], [("natural", {"water"})]],
        relations=[[("landuse", {"forest", "meadow"})]],
    )
    data["elements"]   # Overpass-style list

Filter = list of (key, cond) conditions that must ALL hold (one Overpass
clause); a query is the OR of its filters. ``cond`` is:
    None            key present           ["building"]
    set/frozenset   value in the set      ["highway"~"^(a|b)$"] / ["natural"="water"]
    "!"             key absent            [!"service"]

Output elements (superset of Overpass "out body geom" + ">;out skel qt"):
    way       {"type", "id", "tags", "nodes": [ids], "geometry": [{"lat","lon"}]}
    node      {"type", "id", "lat", "lon"}      for every node of a returned way
              (only when ``way_nodes=True``, the ">;out skel" form)
    relation  {"type", "id", "tags", "members": [{"type": "way", "ref": 0,
              "role": "outer"|"inner", "geometry": [...]}]}  -- multipolygon
              relations assembled by libosmium into closed rings (one member
              per ring), the form "out body geom" consumers join anyway.

Box semantics: an object is kept when its lat/lon envelope overlaps the box
(Overpass keeps "has a node inside"; this superset also keeps objects that
only clip a corner, which no baker minds).

Results are cached as gzip JSON in ``theaters/.bake_cache/osm_local/`` keyed
by the query and the size+mtime of every extract, so a rerun is instant and a
fresh extract download invalidates it.
"""

import gzip
import hashlib
import json
import os
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PBF_DIR = os.path.join(ROOT, "theaters", ".bake_cache", "osm")
CACHE_DIR = os.path.join(ROOT, "theaters", ".bake_cache", "osm_local")
CACHE_VERSION = 1


def cached_pbfs(pbf_dir=PBF_DIR):
    try:
        names = sorted(os.listdir(pbf_dir))
    except OSError:
        return []
    return [os.path.join(pbf_dir, n) for n in names
            if n.endswith(".osm.pbf") and os.path.isfile(os.path.join(pbf_dir, n))]


def require_pbfs(pbf_dir=PBF_DIR):
    pbfs = cached_pbfs(pbf_dir)
    if not pbfs:
        raise SystemExit(
            f"no cached .osm.pbf in {pbf_dir}; run "
            "`python3 scripts/osm_pbf.py --download` first")
    return pbfs


def _norm_filters(filters):
    out = []
    for flt in filters or ():
        conds = []
        for key, cond in flt:
            if cond is None or cond == "!":
                conds.append((str(key), cond))
            elif isinstance(cond, str):
                conds.append((str(key), frozenset([cond])))
            else:
                conds.append((str(key), frozenset(str(v) for v in cond)))
        out.append(conds)
    return out


def _match(tags, filters):
    for conds in filters:
        ok = True
        for key, cond in conds:
            val = tags.get(key)
            if cond is None:
                if val is None:
                    ok = False
                    break
            elif cond == "!":
                if val is not None:
                    ok = False
                    break
            elif val is None or val not in cond:
                ok = False
                break
        if ok:
            return True
    return False


def _filter_keys(filters):
    """Keys whose presence is required by at least one clause of every filter."""
    keys = set()
    for conds in filters:
        req = [k for k, c in conds if c != "!"]
        if not req:
            return None          # a clause with no required key: scan everything
        keys.add(req[0])
    return sorted(keys)


def _overlaps(box, lat_min, lon_min, lat_max, lon_max):
    s, w, n, e = box
    return lat_max >= s and lat_min <= n and lon_max >= w and lon_min <= e


def _cache_key(kind, payload, pbfs):
    meta = [(os.path.basename(p), os.path.getsize(p), int(os.path.getmtime(p))) for p in pbfs]
    # Sets must serialise in a stable order (str hashing is randomised per run).
    blob = json.dumps({"v": CACHE_VERSION, "kind": kind, "q": payload, "pbf": meta},
                      sort_keys=True, default=lambda o: sorted(o))
    return hashlib.sha256(blob.encode()).hexdigest()[:24]


def _cache_load(key):
    path = os.path.join(CACHE_DIR, key + ".json.gz")
    if not os.path.exists(path):
        return None
    with gzip.open(path, "rt") as f:
        return json.load(f)


def _cache_store(key, data):
    os.makedirs(CACHE_DIR, exist_ok=True)
    path = os.path.join(CACHE_DIR, key + ".json.gz")
    tmp = f"{path}.{os.getpid()}.part"
    with gzip.open(tmp, "wt", compresslevel=3) as f:
        json.dump(data, f, separators=(",", ":"))
    os.replace(tmp, path)


def _scan_ways(path, box, filters, way_nodes, out_ways, out_nodes, near_deg=None):
    import osmium

    # Small objects (buildings): reject on the first node before building any
    # geometry. Only valid when no matching way can be longer than near_deg.
    if near_deg is not None:
        ns, nw, nn, ne = box[0] - near_deg, box[1] - near_deg, box[2] + near_deg, box[3] + near_deg

    keys = _filter_keys(filters)
    fp = osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.WAY).with_locations()
    fp = fp.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
    if keys:
        fp = fp.with_filter(osmium.filter.KeyFilter(*keys))
    for w in fp:
        if w.id in out_ways:
            continue
        if near_deg is not None:
            first = w.nodes[0].location if len(w.nodes) else None
            if first is None or not first.valid() or not (
                    ns <= first.lat <= nn and nw <= first.lon <= ne):
                continue
        tags = {t.k: t.v for t in w.tags}
        if not _match(tags, filters):
            continue
        ids, geom = [], []
        lat_min = lon_min = 1e9
        lat_max = lon_max = -1e9
        for nd in w.nodes:
            loc = nd.location
            if not loc.valid():
                continue
            lat, lon = loc.lat, loc.lon
            lat_min = min(lat_min, lat)
            lat_max = max(lat_max, lat)
            lon_min = min(lon_min, lon)
            lon_max = max(lon_max, lon)
            ids.append(nd.ref)
            geom.append({"lat": round(lat, 7), "lon": round(lon, 7)})
        if len(geom) < 2 or not _overlaps(box, lat_min, lon_min, lat_max, lon_max):
            continue
        out_ways[w.id] = {"type": "way", "id": w.id, "tags": tags,
                          "nodes": ids, "geometry": geom}
        if way_nodes:
            for nid, g in zip(ids, geom):
                if nid not in out_nodes:
                    out_nodes[nid] = {"type": "node", "id": nid,
                                      "lat": g["lat"], "lon": g["lon"]}


def _scan_nodes(path, box, filters, out_nodes):
    """Tagged nodes (place names, peaks, ...) inside the box."""
    import osmium

    keys = _filter_keys(filters)
    fp = osmium.FileProcessor(path, osmium.osm.NODE)
    if keys:
        fp = fp.with_filter(osmium.filter.KeyFilter(*keys))
    s, w, n, e = box
    for nd in fp:
        if nd.id in out_nodes or not nd.location.valid():
            continue
        lat, lon = nd.location.lat, nd.location.lon
        if not (s <= lat <= n and w <= lon <= e):
            continue
        tags = {t.k: t.v for t in nd.tags}
        if not _match(tags, filters):
            continue
        out_nodes[nd.id] = {"type": "node", "id": nd.id, "lat": round(lat, 7),
                            "lon": round(lon, 7), "tags": tags}


def _scan_relations(path, box, filters, out_rels):
    """Multipolygon relations -> relation elements with one member per ring."""
    import osmium

    keys = _filter_keys(filters)
    area_filter = osmium.filter.KeyFilter(*keys) if keys else osmium.filter.EmptyTagFilter()
    fp = osmium.FileProcessor(path).with_areas(area_filter)
    fp = fp.with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
    if keys:
        fp = fp.with_filter(osmium.filter.KeyFilter(*keys))
    for a in fp:
        if a.from_way():
            continue
        rid = a.orig_id()
        if rid in out_rels:
            continue
        tags = {t.k: t.v for t in a.tags}
        if not _match(tags, filters):
            continue
        members = []
        lat_min = lon_min = 1e9
        lat_max = lon_max = -1e9
        for outer in a.outer_rings():
            rings = [("outer", outer)] + [("inner", r) for r in a.inner_rings(outer)]
            for role, ring in rings:
                geom = []
                for nd in ring:
                    loc = nd.location
                    if not loc.valid():
                        continue
                    lat, lon = loc.lat, loc.lon
                    if role == "outer":
                        lat_min = min(lat_min, lat)
                        lat_max = max(lat_max, lat)
                        lon_min = min(lon_min, lon)
                        lon_max = max(lon_max, lon)
                    geom.append({"lat": round(lat, 7), "lon": round(lon, 7)})
                if len(geom) >= 4:
                    members.append({"type": "way", "ref": 0, "role": role, "geometry": geom})
        if not members or not _overlaps(box, lat_min, lon_min, lat_max, lon_max):
            continue
        out_rels[rid] = {"type": "relation", "id": rid, "tags": tags, "members": members}


def _job(args):
    path, kind, box, wf, rf, way_nodes, near_deg, nf = args
    w, n, r = {}, {}, {}
    if kind == "ways":
        _scan_ways(path, box, wf, way_nodes, w, n, near_deg)
    elif kind == "nodes":
        _scan_nodes(path, box, nf, n)
    else:
        _scan_relations(path, box, rf, r)
    return w, n, r


def _run_jobs(jobs, box, wf, rf, way_nodes, near_deg=None, nf=()):
    """One worker process per (extract, pass): each scan is single-threaded C++
    plus Python callbacks, so separate processes use separate cores."""
    args = [(p, k, box, wf, rf, way_nodes, near_deg, nf) for p, k in jobs]
    if len(args) > 1:
        try:
            import multiprocessing
            from concurrent.futures import ProcessPoolExecutor
            ctx = multiprocessing.get_context("fork")
            workers = min(len(args), max(1, (os.cpu_count() or 2) - 1))
            with ProcessPoolExecutor(max_workers=workers, mp_context=ctx) as ex:
                return list(ex.map(_job, args))
        except Exception as exc:  # noqa: BLE001 - fall back to a serial scan
            print(f"[osm_local] parallel scan unavailable ({exc}); scanning serially")
    return [_job(a) for a in args]


def query(bbox, ways=(), relations=(), *, way_nodes=False, use_cache=True,
          label="osm", pbf_dir=PBF_DIR, near_deg=None, nodes=()):
    """Answer one Overpass-style query from the cached extracts (see module doc)."""
    box = tuple(float(v) for v in bbox)
    wf = _norm_filters(ways)
    rf = _norm_filters(relations)
    nf = _norm_filters(nodes)
    pbfs = require_pbfs(pbf_dir)
    key = _cache_key("query", {"box": box, "ways": wf, "rels": rf, "nodes": way_nodes,
                               "near": near_deg, "nf": nf}, pbfs)
    if use_cache:
        hit = _cache_load(key)
        if hit is not None:
            print(f"[osm_local:{label}] cache hit ({len(hit['elements'])} elements)")
            return hit
    t0 = time.time()
    out_ways, out_nodes, out_rels = {}, {}, {}
    jobs = ([(p, "ways") for p in pbfs if wf] + [(p, "rels") for p in pbfs if rf]
            + [(p, "nodes") for p in pbfs if nf])
    parts = _run_jobs(jobs, box, wf, rf, way_nodes, near_deg, nf)
    # Merge in extract order: the first extract holding an id wins.
    for (path, kind), (w, n, r) in zip(jobs, parts):
        for k, v in w.items():
            out_ways.setdefault(k, v)
        for k, v in n.items():
            out_nodes.setdefault(k, v)
        for k, v in r.items():
            out_rels.setdefault(k, v)
    elements = ([out_nodes[k] for k in sorted(out_nodes)]
                + [out_ways[k] for k in sorted(out_ways)]
                + [out_rels[k] for k in sorted(out_rels)])
    data = {"version": 0.6, "generator": "falcon osm_local (Geofabrik .osm.pbf)",
            "elements": elements}
    print(f"[osm_local:{label}] {len(out_ways)} ways, {len(out_rels)} relations, "
          f"{len(out_nodes)} nodes from {len(pbfs)} extracts in {time.time() - t0:.1f}s")
    if use_cache:
        _cache_store(key, data)
    return data


class _Slicer:
    """Grid index over one query() result so many sub-box slices are cheap
    (the per-tile building import slices a 4.6M-element result ~80 times)."""

    CELL = 0.05   # degrees

    def __init__(self, data):
        self.nodes = {}
        self.items = []
        self.grid = {}
        c = self.CELL
        for el in data["elements"]:
            t = el["type"]
            if t == "node":
                self.nodes[el["id"]] = el
                continue
            geoms = [el["geometry"]] if t == "way" else [m["geometry"] for m in el.get("members", [])]
            lats = [g["lat"] for gs in geoms for g in gs]
            lons = [g["lon"] for gs in geoms for g in gs]
            if not lats:
                continue
            env = (min(lats), min(lons), max(lats), max(lons))
            idx = len(self.items)
            self.items.append((el, env))
            for i in range(int(env[0] // c), int(env[2] // c) + 1):
                for j in range(int(env[1] // c), int(env[3] // c) + 1):
                    self.grid.setdefault((i, j), []).append(idx)

    def slice(self, bbox):
        s, w, n, e = bbox
        c = self.CELL
        hits = set()
        for i in range(int(s // c), int(n // c) + 1):
            for j in range(int(w // c), int(e // c) + 1):
                hits.update(self.grid.get((i, j), ()))
        out, keep = [], []
        for idx in sorted(hits):
            el, (la0, lo0, la1, lo1) = self.items[idx]
            if la1 < s or la0 > n or lo1 < w or lo0 > e:
                continue
            out.append(el)
            if el["type"] == "way":
                keep.extend(el.get("nodes", ()))
        seen = set()
        nodes = []
        for nid in keep:
            if nid not in seen and nid in self.nodes:
                seen.add(nid)
                nodes.append(self.nodes[nid])
        return {"elements": nodes + out}


_SLICERS = {}


def slice_elements(data, bbox):
    """Elements of a bigger query() result that overlap a sub-box (ways and
    relations by envelope; nodes kept when a kept way references them)."""
    sl = _SLICERS.get(id(data))
    if sl is None or sl[0] is not data:
        sl = (data, _Slicer(data))
        _SLICERS[id(data)] = sl
    return sl[1].slice(bbox)


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--bbox", default="45.85,13.85,45.95,13.95",
                    help="south,west,north,east (default: Ajdovscina)")
    ap.add_argument("--key", default="waterway")
    args = ap.parse_args()
    res = query([float(v) for v in args.bbox.split(",")],
                ways=[[(args.key, None)]], relations=[[(args.key, None)]],
                use_cache=False, label="cli")
    print(json.dumps(res["elements"][:2], indent=1)[:800])
