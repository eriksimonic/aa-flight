#!/usr/bin/env python3
"""Bake road SDFs, the city bump / night-light maps and flatten the DEM under
the paved network for one theatre grid.

Reads ``theaters/<id>.json`` (default ``theaters/vipava.json``) and writes,
from ``<outDir>``:

  * ``<id>_roads_sdf_hd.png``    4096x4096 RGBA over ``hdBox``
  * ``<id>_roads_sdf.png``       4096x4096 RGBA over ``[-sizeM/2, +sizeM/2]``
  * ``<id>_city_night.png``      2048x2048 RGBA over the regional 100x100 km box
  * ``<id>_city_night_hd.png``   4096x4096 RGBA over ``hdBox``
  * ``<id>_landscape_meta.json`` exact bounds + encoding constants

and rewrites, in place, the 16-bit RG DEMs:

  * ``<id>_dem.png``     (regional) and ``<id>_dem_hd.png`` (HD inset)

Road SDF packing (ground-level roads + the ground approaches of bridge ways;
their crossing decks stay 3D in roadnet.js):
    R  sdfNorm  = clamp(0.5 + 0.5 * edge_m / sdfRangeM, 0, 1)
                  edge_m = dist_m - halfWidth_m: the SIGNED distance to the
                  nearest road EDGE (negative inside the asphalt, 0.0 exactly
                  on the edge, positive on the shoulder / land). Exactly the
                  same 0.5 == boundary convention as ``bake_river_sdf.py``,
                  so one decode (`(r - 0.5) * 2 * range`) serves both fields.
                  It is built from the unsigned centreline distance minus the
                  (constant per way) half width, so it stays continuous and
                  monotone everywhere: unlike a signed cross-track distance it
                  never flips sign across bends, switchbacks and junctions
                  (that sign flip is what made bilinear filtering weld the two
                  sides of a curve together into dark blobs with holes).
    G  dirX     = tx * 0.5 + 0.5                          (unit tangent X)
    B  dirZ     = tz * 0.5 + 0.5                          (unit tangent Z)
    A  widthNorm= clamp(widthM / 32, 0, 1)                (road class / width)

  Gravel / dirt roads share the same four channels, with the tangent scaled
  to 0.42 before packing (``(dir * 0.42 * 0.5 + 0.5)``). The shader decodes
  ``length(vec2(g, b) * 2 - 1)``: ~1.0 is paved asphalt, ~0.42 is gravel /
  dirt, so ``gbLength < 0.65`` selects the karst-gravel palette with zero
  extra textures. R and A keep exactly the same meaning. Paved asphalt wins
  where a gravel track and a street cover the same texel within
  ``GRAVEL_PAVED_TOL_M`` of edge distance.

Continuity rules (they are what keeps the network from cutting off / thinning
into spaghetti under bilinear filtering):

  * Every way is resampled to a canonical direction (west->east, or
    north->south for north-south ways) so the G/B tangent channel points the
    same way for neighbouring ways; the traffic pass advances along it without
    a field-wide sign flip.
  * Segments meet end-to-end and the endpoint caps are round, so a polyline is
    rasterised as one continuous ribbon with no gaps at vertices.
  * A stores the REAL carriageway width (``widthSemantics: "real"``). There is
    no min-render inflation: a 4.5 m residential road is drawn 4.5 m wide, not
    padded to a texel. At 4096 over the HD box (~9.8 x 7.3 m/px) such a road is
    sub-texel, and the shader reconstructs it from the centreline distance
    (R + A/2) with a texel-limited thin-line coverage instead.
  * Ways shorter than ``MIN_WAY_LEN_M`` (8 m) and ways that merely duplicate a
    wider road already in the set are dropped before rasterising -- they were
    the source of stray stubs and doubled ribbons.

City / night packing (same for the regional and the HD map):
    R  height bump         clamp(heightM / 30, 0, 1), crisp footprint
    G  urban / roof mask   footprint + soft town-core halo, 0..1
    B  baked night lights  dual-scale quadratic falloff around every building
                           and street lamp:
                             core   ~ 1 / (1 + (d / 1.8 m)^2)  -> ~1.0 at the
                                    wall, gone within a couple of metres,
                             halo   ~ 0.10 * (1 - d / 60 m)^2  -> the soft
                                    5..12 % ambient wash that keeps villages
                                    readable from altitude without a flat blob.
                           Bridge ways contribute light here (their crossing deck
                           is 3D, but their ground approaches are baked, so the
                           ribbon never breaks at an abutment).
    A  max(urbanMask, roadMask)

DEM road flattening (``--flatten-dem``, on by default): every motorway / trunk
/ primary / secondary / tertiary centreline (width >= 6 m, bridge=yes and
tunnel=yes excluded -- a deck must never flatten the valley floor it flies
over, and a tunnel bore is under the hillside, so it must never cut a trench
through the slope above it) gets a level cross-section. Each way is resampled
every 12 m, its DEM profile
is smoothed, and the corridor is set to that profile *independently of the
lateral offset* -- so the carriageway is level across its width instead of
tilting with the hillside -- with a cosine embankment blend out to
``--flatten-blend-m`` (20 m) past the shoulder. Sea pixels (elev <= 1 m), river
beds and airfield pads are never filled.

Road widths: the OSM payloads in this repo record no road class -- ``roads``
entries are only ``{w, pts[, b]}`` -- and the inherited ``w`` values were the
old import widths (22 m motorway carriageway, 16 m trunk, 12-13 m primary,
9-10 m secondary, 7/5.5/5 m local classes), i.e. several times a real
Slovenian carriageway. ``road_width_m()`` therefore clamps every way to real
asphalt: motorway 8.5 m per one-way carriageway, trunk 10 m, primary 8.5 m,
secondary 7.5 m, tertiary 6 m, unclassified 5 m, residential 4.5 m, service /
other 4 m, gravel track 3.5 m. A class tag (``kind`` / ``hw`` / ``highway`` /
``k`` / ``class``) wins when present; otherwise the legacy ``w`` is mapped
through ``legacy_width_m()``. Ways tagged ``tunnel=yes`` (or ``t == 1``)
are dropped before rasterising, so a bore never paints asphalt over the hill
it tunnels under.

Pure Python + Pillow only -- numpy is deliberately not used.
"""

import argparse
import json
import math
import os
import sys
import time

from bake_roads.common import (
    BRIDGE_APPROACH_ALIGN,
    BRIDGE_APPROACH_CELL_M,
    BRIDGE_APPROACH_MAX_GAP_M,
    BRIDGE_APPROACH_SHORT_ALIGN,
    BRIDGE_APPROACH_SHORT_M,
    BRIDGE_APPROACH_TOL_M,
    BUILDING_CORE_M,
    BUILDING_GLOW_M,
    BUILDING_GLOW_PEAK,
    BUMP_HALO_M,
    CITY_GRID,
    CITY_HD_GRID,
    CLASS_KEYS,
    DEFAULT_CONFIG,
    DUP_OVERLAP_FRAC,
    DUP_OVERLAP_M,
    DUP_SAMPLE_M,
    FBLD_HEADER,
    FBLD_MAGIC,
    FBLD_STRIDE,
    FLATTEN_AIRPORT_KEEPOUT_M,
    FLATTEN_BLEND_M,
    FLATTEN_BORDER_FADE_M,
    FLATTEN_END_BLEND,
    FLATTEN_MAX_LIFT_M,
    FLATTEN_MIN_WIDTH_M,
    FLATTEN_RIVER_KEEPOUT_M,
    FLATTEN_SEA_EPS_M,
    FLATTEN_SHOULDER_M,
    FLATTEN_SMOOTH,
    FLATTEN_STEP_M,
    GRAVEL_ACCESS_EXCLUDE,
    GRAVEL_ALL_WIDTHS,
    GRAVEL_CACHE_VERSION,
    GRAVEL_DIR_LEN,
    GRAVEL_PAVED_TOL_M,
    GRAVEL_TRACK_EXCLUDE_TRACKTYPE,
    GRAVEL_TRACK_WIDTHS,
    GRAVEL_UNPAVED_WIDTHS,
    HD_GRID,
    LEGACY_WIDTH_FLOOR_M,
    LINK_CACHE_VERSION,
    LINK_FETCH_TIMEOUT_S,
    LINK_QUERY_TIMEOUT_S,
    LINK_ROAD_WIDTHS,
    LOCAL_CACHE_VERSION,
    LOCAL_ROAD_WIDTHS,
    MIN_WAY_LEN_M,
    M_PER_DEG_LAT,
    M_PER_DEG_LON_SCALE,
    NIGHT_BLUR_M,
    OSM_USER_AGENT,
    POINT_STEP_MIN_M,
    REGIONAL_CACHE_VERSION,
    REGIONAL_FETCH_TIMEOUT_S,
    REGIONAL_ROAD_WIDTHS,
    REGIONAL_TILE_N,
    REG_GRID,
    ROAD_CLASS_WIDTH_M,
    ROAD_CORE_M,
    ROAD_GLOW_M,
    ROAD_GLOW_PEAK,
    ROAD_MASK_M,
    ROAD_SDF_MAX_DIST,
    ROAD_WIDTH_MAX_M,
    ROOT,
    SERVICE_ROAD_WIDTHS,
    TUNNEL_YES,
    UNPAVED_SURFACES,
    URBAN_HALO_M,
    clamp,
    hd_latlon_bbox,
    is_tunnel_way,
    legacy_width_m,
    load_config,
    load_json,
    load_roads,
    m_per_deg_lon,
    remap_road_widths,
    resample,
    resolve_path,
    road_class_of,
    road_width_m,
    smoothstep,
    theatre_latlon_bbox,
)
from bake_roads.road_sets import (
    _cached_pbfs,
    fetch_gravel_roads,
    fetch_link_roads,
    fetch_local_roads,
    fetch_regional_roads,
    mark_gravel_roads,
    mark_local_tunnels,
)
from bake_roads.cleanup import (
    SegmentHash,
    add_bridge_approaches,
    bridge_count,
    canonicalize,
    clean_roads,
    dedupe_points,
    is_bridge_way,
    iter_segments,
    read_buildings,
    read_footprints,
    way_length,
)
from bake_roads.raster import (
    Grid,
    new_layer,
    pack_road_sdf,
    rasterize_road_sdf,
)
from bake_roads.city import (
    pack_city_night,
    stamp_airports,
    stamp_buildings,
    stamp_road_lights,
)
from bake_roads.settlement_weight import SettlementField, format_stats
from bake_roads.dem_flatten import (
    Dem,
    flatten_dem,
    flatten_dems,
    load_dems,
    road_profile,
    smooth_series,
    wet_mask,
)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="Bake road SDFs, city night-light maps and DEM road "
                    "flattening for a theatre grid config.")
    parser.add_argument("--config", default=DEFAULT_CONFIG,
                        help=f"theatre grid JSON (default {DEFAULT_CONFIG})")
    parser.add_argument("--flatten-dem", dest="flatten_dem", action="store_true",
                        default=True, help="flatten the DEM under paved roads "
                                           "(default on)")
    parser.add_argument("--no-flatten-dem", dest="flatten_dem",
                        action="store_false", help="leave the DEM untouched")
    parser.add_argument("--city-hd", dest="city_hd", action="store_true",
                        default=True,
                        help="also bake the 4096 city/night map (default on)")
    parser.add_argument("--no-city-hd", dest="city_hd", action="store_false",
                        help="skip the 4096 city/night map")
    parser.add_argument("--buildings", choices=("footprints", "fbld"),
                        default="footprints",
                        help="city/night building source: the FPRT footprint "
                             "set over the whole theatre (default) or the "
                             "named-town FBLD set (legacy)")
    parser.add_argument("--city-only", dest="city_only", action="store_true",
                        help="rebake ONLY the city/night maps: skip the road "
                             "SDF rasters, the DEM flattening and the road "
                             "meta; patch cityNight/cityNightHd in the existing "
                             "landscape meta and leave everything else alone")
    args = parser.parse_args()
    if args.city_only:
        args.flatten_dem = False

    t_start = time.time()
    cfg = load_config(args.config)
    theatre_id = cfg["id"]
    out_dir = resolve_path(cfg["outDir"])
    os.makedirs(out_dir, exist_ok=True)

    pbfs_cached = _cached_pbfs("roads")
    if pbfs_cached:
        print(f"[roads:pbf] {len(pbfs_cached)} cached Geofabrik .osm.pbf -> "
              f"offline road extraction (no Overpass)")

    size_m = float(cfg["sizeM"])
    half = size_m * 0.5
    hd = cfg["hdBox"]
    hd_box = (float(hd["xMin"]), float(hd["xMax"]),
              float(hd["zMin"]), float(hd["zMax"]))
    start = cfg.get("stages", {})
    sdf_range = float(start.get("roadSdfRangeM", ROAD_SDF_MAX_DIST))
    height_max_m = float(start.get("cityHeightMaxM", 30.0))

    roads = load_roads(os.path.join(out_dir, f"{theatre_id}_osm.json"))
    major_roads = roads
    local_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_local_roads.json"))
    local_roads = fetch_local_roads(cfg, local_cache)
    link_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_link_roads.json"))
    link_roads, local_tunnel_ways = fetch_link_roads(cfg, link_cache)
    # primary/secondary are fetched separately: the imported payload is missing
    # long stretches of the regional network, and neither class was ever in the
    # HD local set, so nothing filled them in.
    regional_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_regional_roads.json"))
    regional_roads = fetch_regional_roads(cfg, regional_cache)
    # Gravel / dirt tracks and unpaved-surface local roads. They ride in the
    # same SDF: paved asphalt still wins where the two overlap.
    gravel_cache = resolve_path(os.path.join(
        "theaters", ".bake_state", f"{theatre_id}_gravel_roads.json"))
    gravel_roads = fetch_gravel_roads(cfg, gravel_cache)
    # The v1 local cache predates tunnel bookkeeping; the tunnel-only fetch just
    # made retagging it possible without re-downloading the whole network.
    local_roads, retagged_tunnels = mark_local_tunnels(local_roads,
                                                      local_tunnel_ways)
    # Real Slovenian carriageways: the payloads carry only the old import
    # widths (22 m motorway, 16 m trunk, 13 m primary, ...), so every way is
    # clamped to its class width before it can shape the SDF or the DEM
    # corridor. Ways under a tunnel bore are dropped here, before dedupe, so a
    # bore can neither paint asphalt on the ridge nor shadow the real road.
    raw_roads, width_counts, tunnel_ways = remap_road_widths(
        major_roads + local_roads + link_roads + regional_roads + gravel_roads)
    if tunnel_ways:
        print(f"[roads] {tunnel_ways} tunnel=yes ways skipped from the road "
              f"SDF and the DEM flatten pass")
    print("[roads] widths -> " + ", ".join(
        f"{wk:g} m x{cnt}" for wk, cnt in sorted(width_counts.items(),
                                                key=lambda kv: -kv[0])))
    roads, clean_stats = clean_roads(raw_roads)
    # A `bridge=yes` way that stops at its abutment has no asphalt between the
    # deck and the street it serves; synthesise that missing ground ramp.
    roads, approach_ramps = add_bridge_approaches(roads)
    bridges = bridge_count(roads)
    ground_segments = list(iter_segments(roads, want_bridges=False))
    bridge_segments = list(iter_segments(roads, want_bridges=True))
    # Bridge ways DO go into the ground road SDF. roadnet.js lifts only the
    # real crossing span onto a 3D deck; the rest of a `bridge=yes` way (the
    # approach ramps up to the abutments) is ordinary ground asphalt. Dropping
    # the whole way left 30-50 m of unpaved gap at every overpass approach, so
    # the deck appeared to float off the end of the road. The rasteriser keeps
    # the nearest centreline and breaks exact ties in favour of the wider
    # carriageway, so a deck crossing a wider road below never overrides the
    # road it crosses. Over water the terrain shader still masks the baked
    # asphalt (`rwDry`: sea + baked river sheet), so no ground ribbon shows
    # through a river crossing and the deck is never doubled.
    sdf_segments = ground_segments + bridge_segments
    gravel_segments = sum(1 for seg in sdf_segments if len(seg) > 5 and seg[5])
    gravel_kept = sum(1 for road in roads if road.get("gravel"))
    print(f"[roads] {theatre_id}: {len(major_roads)} imported + "
          f"{len(local_roads)} local + {len(link_roads)} ramp/service + "
          f"{len(regional_roads)} regional + {len(gravel_roads)} gravel/dirt "
          f"OSM ways -> {clean_stats['kept']} kept "
          f"({clean_stats['short']} stubs < {MIN_WAY_LEN_M:.0f} m dropped, "
          f"{clean_stats['duplicate']} duplicates dropped) -> "
          f"{len(ground_segments)} ground + {len(bridge_segments)} bridge "
          f"segments in the road SDF ({bridges} bridge ways, decks stay 3D, "
          f"{len(approach_ramps)} synthetic approach ramps, "
          f"{gravel_segments} gravel/dirt segments from {gravel_kept} ways)")
    if local_roads:
        label_of = {v: k for k, v in LOCAL_ROAD_WIDTHS.items()}
        counts = {}
        for road in local_roads:
            key = road_width_m(road)
            counts[key] = counts.get(key, 0) + 1
        print("[roads:local] " + ", ".join(
            f"{label_of.get(wk, '?')} ({wk:g} m): {cnt}"
            for wk, cnt in sorted(counts.items(), key=lambda kv: -kv[0])))
        local_bridges = bridge_count(local_roads)
        if local_bridges:
            print(f"[roads:local] {local_bridges} bridge ways among them "
                  f"(approaches baked into the SDF, decks stay 3D)")
    if link_roads:
        counts = {}
        for road in link_roads:
            cls = road_class_of(road) or "service"
            counts[cls] = counts.get(cls, 0) + 1
        print("[roads:link] " + ", ".join(
            f"{cls} ({ROAD_CLASS_WIDTH_M.get(cls, 0.0):g} m): {cnt}"
            for cls, cnt in sorted(counts.items(),
                                   key=lambda kv: (-kv[1], kv[0]))))
        link_bridges = bridge_count(link_roads)
        if link_bridges:
            print(f"[roads:link] {link_bridges} bridge ways among the ramps "
                  f"(approaches baked into the SDF, decks stay 3D)")
    if regional_roads:
        counts = {}
        for road in regional_roads:
            cls = road_class_of(road) or "other"
            counts[cls] = counts.get(cls, 0) + 1
        print("[roads:regional] " + ", ".join(
            f"{cls} ({ROAD_CLASS_WIDTH_M.get(cls, 0.0):g} m): {cnt}"
            for cls, cnt in sorted(counts.items(),
                                   key=lambda kv: (-kv[1], kv[0]))))

    # -- Road SDFs ----------------------------------------------------------
    tiers = [
        ("roadsHd", f"{theatre_id}_roads_sdf_hd.png",
         Grid(*hd_box, HD_GRID, HD_GRID)),
        ("roadsReg", f"{theatre_id}_roads_sdf.png",
         Grid(-half, half, -half, half, REG_GRID, REG_GRID)),
    ]
    road_meta = {}
    if args.city_only:
        tiers = []
        print("[city-only] road SDF rasters skipped")
    for name, fname, grid in tiers:
        print(f"[roads:{name}] x[{grid.x_min:.0f}..{grid.x_max:.0f}] "
              f"z[{grid.z_min:.0f}..{grid.z_max:.0f}] {grid.w}x{grid.h} "
              f"({grid.sx:.2f} x {grid.sz:.2f} m/px)")
        sdf, dir_x, dir_z, width_m, gravel = rasterize_road_sdf(
            grid, sdf_segments, name, name, sdf_range)
        out_path = os.path.join(out_dir, fname)
        t0 = time.time()
        on_asphalt, near_road, lo, hi, gravel_px = pack_road_sdf(
            sdf, dir_x, dir_z, width_m, gravel, grid, out_path, sdf_range)
        del sdf, dir_x, dir_z, width_m, gravel
        n = grid.w * grid.h
        print(f"[roads:{name}] packed in {time.time() - t0:.1f}s -> "
              f"{fname} ({os.path.getsize(out_path) / 1e6:.2f} MB)")
        print(f"[roads:{name}] asphalt px {on_asphalt} "
              f"({100.0 * on_asphalt / n:.2f}%), gravel/dirt px {gravel_px} "
              f"({100.0 * gravel_px / n:.2f}%), within {sdf_range:.0f} m "
              f"{near_road} ({100.0 * near_road / n:.2f}%), signed edge "
              f"distance {lo:.1f}..{hi:.1f} m")
        road_meta[name] = {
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
            "sdfRangeM": sdf_range,
            "sdfMode": "signedEdge",
            "maxWidthM": ROAD_WIDTH_MAX_M,
            "widthSemantics": "real",
            "widthNote": "A = real carriageway width (no min-render floor); "
                         "sub-texel roads are reconstructed in the shader",
            "bridgeWays": bridges,
            "bridgeWaysInSdf": True,
            "groundSegments": len(ground_segments),
            "bridgeSegments": len(bridge_segments),
            "importedWays": len(major_roads),
            "localWays": len(local_roads),
            "linkWays": len(link_roads),
            "regionalWays": len(regional_roads),
            "gravelWays": gravel_kept,
            "gravelSourceWays": len(gravel_roads),
            "gravelSegments": gravel_segments,
            "gravelPx": gravel_px,
            "bridgeApproachRamps": len(approach_ramps),
            "tunnelWaysSkipped": tunnel_ways,
            "localTunnelsRetagged": retagged_tunnels,
            "roadWidthsM": dict(ROAD_CLASS_WIDTH_M),
            "widthSource": "class-tag-or-legacy-width-ladder",
            "keptWays": clean_stats["kept"],
            "droppedStubWays": clean_stats["short"],
            "droppedDuplicateWays": clean_stats["duplicate"],
            "localRoadWidths": dict(LOCAL_ROAD_WIDTHS),
            "regionalRoadWidths": dict(REGIONAL_ROAD_WIDTHS),
            "channels": {
                "r": "signedEdgeDistNorm",
                "g": "dirX",
                "b": "dirZ",
                "a": "widthNorm",
            },
            "surfaceFlags": {
                "encode": "length(vec2(g, b) * 2 - 1)",
                "pavedDirLen": 1.0,
                "gravelDirLen": GRAVEL_DIR_LEN,
                "gravelThreshold": 0.65,
                "note": "gbLength < 0.65 => gravel/dirt, otherwise paved asphalt",
            },
            "gravelSurfaces": list(UNPAVED_SURFACES),
            "gravelTrackGrades": ["grade1", "grade2", "grade3", "grade4",
                                  "untagged"],
            "gravelTrackExclude": ["tracktype=grade5", "access=private"],
        }

    # -- City bump + night lights ------------------------------------------
    if args.buildings == "footprints":
        bld_name = f"{theatre_id}_footprints.bin"
        buildings = read_footprints(os.path.join(out_dir, bld_name))
    else:
        bld_name = f"{theatre_id}_buildings.bin"
        buildings = read_buildings(os.path.join(out_dir, bld_name))
    print(f"[city] {theatre_id}: {len(buildings)} buildings decoded from "
          f"{bld_name}")

    # Regional night map keeps ~49 m texels as the regional square grows.
    city_grid = max(CITY_GRID, min(4096, int(math.ceil(2.0 * half / 48.8 / 256.0)) * 256))
    # Night emission scales with settlement size (villages dim, cities full).
    settle = SettlementField(buildings)
    print(format_stats(settle.stats()))
    bld_w = settle.building_weights(buildings)
    ground_w = settle.segment_weights(ground_segments)
    bridge_w = settle.segment_weights(bridge_segments)
    city_tiers = [("regional", Grid(-half, half, -half, half,
                                    city_grid, city_grid),
                   f"{theatre_id}_city_night.png")]
    if args.city_hd:
        city_tiers.append(("hd", Grid(*hd_box, CITY_HD_GRID, CITY_HD_GRID),
                           f"{theatre_id}_city_night_hd.png"))

    city_meta = {}
    for label, grid, fname in city_tiers:
        n = grid.w * grid.h
        bump = new_layer(grid)
        urban = new_layer(grid)
        night = new_layer(grid)
        road_mask = new_layer(grid)
        print(f"[city:{label}] x[{grid.x_min:.0f}..{grid.x_max:.0f}] "
              f"z[{grid.z_min:.0f}..{grid.z_max:.0f}] {grid.w}x{grid.h} "
              f"({grid.sx:.2f} x {grid.sz:.2f} m/px)")
        stamp_buildings(grid, buildings, bump, urban, night, height_max_m,
                        emit_weights=bld_w)
        stamp_road_lights(grid, ground_segments, night, road_mask,
                          seg_weights=ground_w)
        stamp_road_lights(grid, bridge_segments, night, None,
                          seg_weights=bridge_w)
        stamp_airports(grid, cfg.get("airports", []), night)

        out_path = os.path.join(out_dir, fname)
        t0 = time.time()
        bump_px, urban_px, night_px, max_night = pack_city_night(
            grid, bump, urban, night, road_mask, out_path, label)
        del bump, urban, night, road_mask
        print(f"[city:{label}] {fname} {grid.w}x{grid.h} packed in "
              f"{time.time() - t0:.1f}s "
              f"({os.path.getsize(out_path) / 1e6:.2f} MB)")
        print(f"[city:{label}] roof-bump px {bump_px} "
              f"({100.0 * bump_px / n:.2f}%), urban px {urban_px} "
              f"({100.0 * urban_px / n:.2f}%), lit px {night_px} "
              f"({100.0 * night_px / n:.2f}%), peak night {max_night:.2f}")
        city_meta[label] = {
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
            "heightMaxM": height_max_m,
            "nightBlurPx": round(NIGHT_BLUR_M / grid.texel_m, 2),
            "nightModel": "dualScaleQuadraticCoreHalo",
            "nightCoreM": BUILDING_CORE_M,
            "nightHaloM": BUILDING_GLOW_M,
            "nightHaloPeak": BUILDING_GLOW_PEAK,
            "buildings": len(buildings),
            "buildingSource": bld_name,
            "nightIncludesBridgeWays": True,
            "channels": {
                "r": "heightBump",
                "g": "urbanMask",
                "b": "nightLights",
                "a": "urbanRoadMask",
            },
        }

    # -- DEM road flattening ------------------------------------------------
    dem_meta = None
    if args.flatten_dem:
        media_dir = out_dir
        media_meta = load_json(os.path.join(media_dir, f"{theatre_id}_meta.json"))
        water = load_json(os.path.join(media_dir, f"{theatre_id}_water.json")) or {}
        if media_meta and "hd" in media_meta:
            flatten_dems(media_dir, media_meta, cfg, roads, water)
            dem_meta = {
                "flattened": True,
                "minWidthM": FLATTEN_MIN_WIDTH_M,
                "blendM": FLATTEN_BLEND_M,
                "shoulderM": FLATTEN_SHOULDER_M,
                "maxLiftM": FLATTEN_MAX_LIFT_M,
                "skips": ["bridge=yes (flattening only)", "tunnel=yes",
                          "elev <= 1.0 m", "riverbeds", "airfield pads"],
            }
        else:
            print(f"[dem] {theatre_id}_meta.json missing -> flattening skipped")
    else:
        print("[dem] road flattening disabled (--no-flatten-dem)")

    # -- Meta --------------------------------------------------------------
    meta_path = os.path.join(out_dir, f"{theatre_id}_landscape_meta.json")
    if args.city_only:
        # Patch only the city/night entries; roads / DEM meta stay as they were.
        meta = load_json(meta_path)
        if not meta:
            raise SystemExit(f"[city-only] {meta_path} missing or unreadable")
        meta["cityNight"] = city_meta["regional"]
        if "hd" in city_meta:
            meta["cityNightHd"] = city_meta["hd"]
        with open(meta_path, "w") as fh:
            json.dump(meta, fh, indent=2)
            fh.write("\n")
        print(f"[city-only] patched cityNight in {meta_path}")
        print(f"[city-only] done in {time.time() - t_start:.1f}s")
        return 0
    meta = {
        "version": 1,
        "id": theatre_id,
        "name": cfg.get("name", theatre_id),
        "sizeM": size_m,
        "sdfMode": "signedEdge",
        "lat0": float(cfg.get("lat0", 0.0)),
        "lon0": float(cfg.get("lon0", 0.0)),
        "roadsHd": road_meta["roadsHd"],
        "roadsReg": road_meta["roadsReg"],
        "cityNight": city_meta["regional"],
        "source": {
            "osm": f"./media/{theatre_id}_osm.json",
            "buildings": f"./media/{bld_name}",
        },
    }
    if "hd" in city_meta:
        meta["cityNightHd"] = city_meta["hd"]
    if dem_meta:
        meta["demFlatten"] = dem_meta

    with open(meta_path, "w") as fh:
        json.dump(meta, fh, indent=2)
        fh.write("\n")
    print(f"[roads] wrote {meta_path}")
    print(f"[roads] done in {time.time() - t_start:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
