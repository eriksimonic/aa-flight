# Falcon Infinite — TODO

Ordered. Do not start a phase until the previous one is green
(`npm test && npm run build` + screenshot diff where noted).
Implementation goes to Haiku workers (`scripts/agents/haiku_task.sh`, AGENTS.md §1b);
the primary agent plans, reviews `git diff`, runs the gate and looks at shots.

## Definition of Done

**Product DoD (user, 2026-11-29)** — the visual work is done when:
1. **Tree lines look good, pseudo-real** — forest edges, hedgerows and tree rows read as natural
   lines; no black-dot trees at distance.
2. **Towns look good** — built from the OSM building footprints: near (≲3 km) real footprint
   meshes with per-footprint roof shapes/materials; far, footprints baked into the city map
   (roof albedo + height → normal/parallax in the terrain shader), replacing the pink roof grid.
3. **Coastline renders as a clean line**, not "a mesh of problems". Architecture decision: the sea
   is baked into the **base terrain mesh** (sea vertices at SEA_LEVEL), waves are **shader-only**,
   nothing ever goes below 0 m. Remove the overlapping `terrain/water_surface.js` ocean plane +
   the `discard` below -0.24 m in `terrain/shaders/albedo/base.glsl.js`; coast shape from a baked
   high-res coastline SDF.
Visual items need the user's sign-off on before/after shots (or a live `scripts/grab_view.mjs` grab).

**Per-change DoD:** `npm test && npm run build` green · headless-Node invariants (AGENTS.md §2) ·
primary agent reviewed the diff · committed · TODO ticked. Refactors additionally: shader hashes
identical, `freeid.cjs` clean, 11-view diff < 0.2 mean. Visual changes: before/after shots of the
baseline views + the item's repro views. (Proposed, awaiting user OK: frame-time gate ≤ +10%.)

## Phase 0 — Tooling ✅ (2026-11-29)
- [x] MCP bridge: `set_camera` (place / x,z / agl / heading / pitch / fov), `wait_for_idle`,
      `capture_screenshot {hud:false}`, `set_environment {theater:'vipava'}`
- [x] `scripts/shot.mjs` headless-Chrome (NVIDIA via ANGLE/Vulkan) view runner + `views_baseline.json` (11 views)
- [x] `scripts/img_diff.py` (Pillow) — noise floor between identical runs ≈ 0.04 mean
- [x] `scripts/agents/haiku_task.sh` worker launcher
- [x] Capture the full 11-view **pre-refactor baseline** (`.temp/shots/baseline`, from `f166508`):
      `node scripts/shot.mjs --views scripts/shots/views_baseline.json --out .temp/shots/baseline`
      (keep it — every refactor step diffs against it; `.temp/` is gitignored and survives reboots; re-capture from the
      Phase-0 commit if needed)
- [x] Quality preset check: added `quality` to `set_environment` / shot views. Stripes do **not**
      reproduce headless at low/medium/high nor at 09:00/13:00/17:30 → need the user's camera
      position/altitude, display DPR or GPU to reproduce (ask)
- [x] `scripts/dump_shaders.mjs --check .temp/shader_hashes_baseline.txt` — byte-identical shader gate

## Phase 1 — Refactor into small modules (pure moves, zero visual change)
Rule per step: one file per worker, no behaviour change, tests + build green, all 11 views
mean diff < 0.2 vs baseline. Target: no source file > ~800 lines.

1. [x] `src/world/terrainview.js` (4157 → 211; `terrain/` + `terrain/shaders/` + mixins) →
   - `src/world/terrain/shaders/` — one module per GLSL chunk: `vertex.glsl.js` (DETAIL_VERTEX_*),
     `fragment_pars.glsl.js` (108–492), `water.glsl.js` (493–775), `albedo/*.glsl.js`
     (DETAIL_ALBEDO 776–1934 is itself ~1150 lines — split by its numbered passes: base/ortho,
     fields, urban, roads/gravel, rivers, open-land splat, edits/chroma guard), `normal.glsl.js`,
     `sheen.glsl.js`
   - `terrain/palettes.js` (PALETTES, TERRAIN_DETAILS, vertexColor)
   - `terrain/textures.js` (tier tables, *_META_URL, neutral*Texture, bounds helpers)
   - `terrain/night_lights.js` (buildUrbanNightLights)
   - `terrain/water_surface.js` (WaterSurface)
   - `terrainview.js` keeps `TerrainView` only, re-exports the old public names
   - ⚠ `tests/living_vipava_test.mjs` and other tests grep shader substrings — the assembled
     shader strings must stay byte-identical
2. [x] `src/world/buildings.js` (2948 → 416; `buildings/` helpers + damage/streaming/rebuild mixins) → materials (building/plinth/roof + GLSL), roof geometry,
   procedural textures, LOD/streaming, destruction/craters, quays
3. [x] `src/main.js` (2959 → 546; `src/app/*.js` mixins) → `app/boot.js`, `app/theater.js`, `app/freecam_mode.js`,
   `app/settings_persist.js`, `app/flight_loop.js`, input bindings
4. [ ] `scripts/bake_road_sdf.py` (2823) → `scripts/bake/` package: config/constants, OSM loading,
   SDF raster, flatten, city/night bake, CLI
5. [ ] Then, as needed (done: `vfx.js` → `sim/vfx/`, `vegetation.js` → `world/vegetation/`, `dem.js` → `world/dem/`): `cockpit.js`, `f16.js`, `tactical.js`, `hud.js`,
   `mcp_bridge.js`, `terrain_editor.js`, `bake_river_sdf.py`, `dem.js`, `settlements.js`

## Phase 2 — Visual realism (each item: before/after shots from views_baseline + new views)
Target: as photoreal as possible, cinematic, mostly low level; 8 GB GPU / WebGL2 budget.

1. [ ] **Kill the global pattern artifacts** (cheapest, biggest win)
   - **grid/stripe lattice over everything = terrain SHADOW ACNE** (diagnosed 2026-11-29 from a
     live grab of the user's tab, `scripts/grab_view.mjs`): strong on `high` at 15:58, faint on
     `medium`, ~gone at 13:00; worst from altitude looking down (shadow frustum → big texels).
     Repro: `node scripts/shot.mjs --views scripts/shots/views_artifacts.json --width 1610 --height 1198`.
     Fix candidates: shadow bias/normalBias per preset, terrain receive-only with slope-scaled bias,
     tighter/cascaded shadow frustum, fade terrain self-shadow with distance (sky.js setShadowQuality)
   - cobblestone-like cellular pattern on meadows/forest floor (visible in `village_branik_low`)
   - pale blotches on hillsides
2. [ ] **Towns** — remove the pink tiled-roof grid stamped on the urban mask; urban ground =
   ortho + asphalt/courtyard/garden mix driven by building + road SDF; better building
   materials (wall/roof variation, real roof shapes per footprint, LiDAR heights later)
3. [ ] **Roads** — near-black ribbons → real asphalt albedo / wear / verge blending
4. [ ] **Imagery** — fetch Slovenian GURS DOF orthophoto (0.25–0.5 m) for the HD tier, Italian
   AGEA/Regione FVG ortho for the west; cache in `theaters/.bake_cache/` (gitignored);
   harmonize seams (existing `harmonize_vipava_ortho.py` / planned CIELAB pass)
5. [ ] **Farmland** — per-parcel detail from OSM landuse + ortho: furrow direction per parcel,
   crop-type colour, field edges/hedgerows, no global lattice
6. [ ] **Trees** — no black-dot billboards at distance (lighting/alpha/LOD), canopy height
   from ARSO LiDAR CHM (cached), species/colour variation, forest-edge transition
7. [ ] **Night** — street-light networks along roads, warm/cool town mix, light pools on
   ground, distant town glow, moonlit terrain readability (current: very dark ground,
   bluish urban wash)
8. [ ] **Volumetric clouds redesign** (`src/sim/clouds.js`) — user: "the design is bad";
   evaluate a true raymarched volumetric layer (low-res + temporal upscale) vs current puffs

## Phase 3 — F-16 cockpit rebuild (user, 2026-11-29: "not finished, half-baked mess")
Do after Phase 1 has split `src/aircraft/cockpit.js` (2464 lines) and `f16.js` (1675).
⚠ `tests/cockpit_test.mjs` and `tests/f16_spec_test.mjs` grep the **source text** of these
files; update those assertions deliberately when code moves.
1. [ ] Audit: capture cockpit-view shots (add a `camera:'cockpit'` view to the shot runner),
       list what is missing/broken/placeholder vs. a real F-16C Block 50 pit
2. [ ] Agree scope with the user (geometry fidelity, which displays/gauges are live,
       interactivity, night lighting) before implementing
3. [ ] Implement in small modules (panels, MFDs, HUD glass, canopy/frame, lighting)

## Backlog carried over from previous handoffs
- [ ] 3D overpass/viaduct fixes (`roadnet.js`): 5.5 m clearance, deck fascia, abutment ramps
- [ ] Progressive 2K→4K→8K road SDF streaming (guard `maxTextureSize >= 8192`)
- [ ] 500×500 km 5×5 grid bake once centre tile is tuned
- [ ] Shoreline foam, harbour boats; river/gorge water contact; canopy rain
