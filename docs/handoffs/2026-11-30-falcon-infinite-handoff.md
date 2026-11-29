# Falcon Infinite — handoff 2026-11-30 (night)

Session goal (user): HD-photo landscape well beyond the Vipava valley —
"Grado, Ljubljana, the Alps, Rijeka" — with every bake driven from local
caches by ONE runner that takes an area, using the whole machine.

## What landed

| Commit | What |
|---|---|
| `a5ad9f7` | Streamed HD ortho tiles (238 × 8 km, Esri z15 → 8.3 m/px) over Grado – Ljubljana – Alps – Rijeka; runtime streamer `src/world/terrain/ortho_tiles.js` (one `DataArrayTexture`, toroidal 5×5 window, phones 3×3, `textureGrad`); shoreline cobble band gated to the OSM coast SDF (Grado lagoon no longer white); old F9 Grado edits discarded. |
| `d4485ba` | Every OSM bake reads the local Geofabrik `.osm.pbf` cache (`scripts/osm_local.py`); web sources (Terrarium, Esri, Sentinel-2, EMODnet) go through `scripts/bake_cache.py`; Overpass code removed. |
| this commit | `bake_theater.py` = THE bake tool: `--area S,W,N,E`, config-driven area/grids for every baker (`scripts/theatre_cfg.py`), full 15-stage DAG, dependency-parallel scheduler, per-stage logs; parallel inner loops (DEM rows, land-use parsing, footprint scan, ortho tiles, OSM slicing); OSM place names (`bake_places.py`) for map labels + town building/street regions; the new 140 km bake of all layers. |

## How to bake now

```bash
python3 scripts/bake_theater.py --area 45.29392,13.24216,46.51768,14.68638   # writes area into theaters/vipava.json, bakes
python3 scripts/bake_theater.py --dry-run          # plan (what is up to date, what re-runs)
python3 scripts/bake_theater.py --only manifest    # one stage
python3 scripts/bake_theater.py --force --jobs 6   # everything, 6 stages at once
```

* Area → `theaters/vipava.json` `"area"` + covering origin-centred square `"sizeM"` (here 140 km). World origin stays LJAJ, so coordinates never move.
* Grids follow texel targets in `scripts/theatre_cfg.py` `RES_M` (DEM 34 m → 4096², land use/rivers/sea 98 m → 1536², night map + regional ortho 49 m → 3072², road SDF capped 4096 → 34 m).
* Stage logs: `.temp/bake_logs/vipava_<stage>.log`. Markers: `theaters/.bake_state/`.
* Dependencies (`build_stages` → `deps`): dem / ortho / landuse / places→osm / ortho_tiles / lakes run side by side; the DEM chain polders → sea → coast → rivers_carve → water_sdf → roads_sdf → buildings stays serial (each edits the DEM in place). A stage re-runs whenever one of its inputs re-runs.
* Caches (all git-ignored, `theaters/.bake_cache/`): `osm/` (Slovenia, Italy nord-est, Croatia `.osm.pbf`), `osm_local/` (query results), `terrarium/`, `esri_world_imagery/`, `s2cloudless_2024/`, `emodnet/`, `ortho_pristine/`, `dem_pristine/`, `ortho_tiles_raw/` (keyed by world origin). `FALCON_BAKE_OFFLINE=1` makes any cache miss an error.

## Timings (full bake, 140 km area, warm caches)

| Stage | Serial (first run) | Parallel runner |
|---|---|---|
| osm | 192 s | 34 s (grid-indexed slicing) |
| dem | 115 s | 17 s (row workers; byte-identical output) |
| landuse | 157 s | 28 s (parallel parse, sand-only cache, no DEM dependency) |
| buildings (footprints + streets) | 307 s | 102 s (per-extract processes + early reject) |
| ortho_tiles | ~150 s cold / 8 s warm | 9 s (process pool) |
| roads_sdf | 122 s | 97 s (still single-core — next target) |
| coast | 52 s | 56 s (now also reads Croatia) |
| **total wall** | **~17 min** | **~5.6 min** (independent stages overlap) |

Critical path now: osm → polders → sea → coast → rivers_carve → water_sdf → roads_sdf → buildings.

## Verified

* `npm test` (all suites) + `npm run build` green after the final bake.
* Parallel DEM resampling is byte-identical to the serial output (4096² compared).
* Screenshots `.temp/shots/region_final/` (`views_region.json`): Ljubljana shows 3D buildings + streets, Triglav ridges from the 34 m DEM, Rijeka has buildings and its coast now matches the photo (no dark strip), Ajdovščina/Vipava unchanged.
* Bake result: 280k footprint buildings (Ljubljana 54k, Rijeka 23k, Kranj 15k), 2,703 rivers, 686 lakes (cap scales with area), 58 cities/towns + villages for the map.

## Fixes made on the way (worth knowing)

* `bake_footprints.py` / `bake_coast_sdf.py` only read the Slovenia + Italy extracts → Croatia (Rijeka, Savudrija/Umag coast) was missing. Now every cached extract is read.
* Runtime: all custom buildings live in one settlement whose radius was a fixed 52 km → buildings past it (Rijeka) were unreachable for hit tests. Radius now covers the farthest building (`src/world/buildings/streaming.js`).
* `fix_grado_polders.py` kept its pristine DEM in `/tmp` and reused a stale copy after a fresh DEM bake → now `theaters/.bake_cache/dem_pristine/`, `--fresh` from the runner.
* Tests that pinned 100 km-dataset constants (DEM grid 2048 / sizeM 100 km, "<= 31 lakes", 52 km settlement) now check the config / the real intent.
* The runner's `dem` stage runs its two scripts in order: `bake_vipava_macro.py` adds its block to the `vipava_meta.json` that `bake_vipava.py` writes (running them together lost it).

## Open items (next session)

1. **Accurate elevation.** The regional DEM is now 34 m on Terrarium z13 (SRTM/EU-DEM class, a few m vertical error). Real gains need better sources: GURS DMV / ARSO LiDAR DMR (bare earth, Slovenia), TINITALY 10 m (Italy), Copernicus GLO-30 (Croatia; it is a DSM — forests read 10–20 m high, needs care). Add as `bake_cache` sources feeding `bake_vipava.py`.
2. **Rijeka / Kvarner coast SDF.** The coast SDF is one 4096² texture on Grado–Piran (`coastBox`, 11.5 m texels). Rijeka has only the 98 m sea map → needs a second coast tier (atlas in the same sampler, like the ortho tiles).
3. **HD insets elsewhere.** HD DEM / road SDF / land use / rivers exist only for the 40×30 km Vipava box; Ljubljana, Bled, Rijeka use the regional tiers (34 m DEM, 34 m roads, 91 m land use).
4. **Colour casts** from matching tiles to the old harmonized tiers: Alps rock pinkish, Rijeka hills orange. Relax the gain (or match to Sentinel-2) outside the Vipava core.
5. **Licence.** Ortho = Esri World Imagery bulk-cached (~23k z15 tiles): fine for a personal project, not for redistribution. Swap in GURS DOF (Slovenia, open) / national orthos later.
6. **Phones.** Regional DEM is 4096² (CPU float grid ~67 MB); check memory on the touch path.
7. **Airports.** Ljubljana (LJLJ) is inside the area but not in the airport list (`bake_vipava.py`, `theaters/vipava.json`).
8. `bake_vipava.py` / `bake_vipava_macro.py` bake on import (no `__main__` guard) — never import them.
9. Road SDF stage (~2 min) is the remaining single-core hotspot (tiers could rasterise in separate processes).

## Notes

* The working tree had pre-existing modified `scripts/bake_roads/__pycache__/*.pyc` (tracked); left uncommitted on purpose.
* Other sessions may work in this checkout; the push went straight from `main` because nothing else was dirty.
