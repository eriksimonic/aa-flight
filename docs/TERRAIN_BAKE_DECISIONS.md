# Terrain & Landscape Bake Decisions

Architecture decision log for the Vipava theatre (`100 × 100 km` around
`45.8878 N, 13.8869 E`) and the `500 × 500 km` grid around it.

**Status:** accepted and implemented, except where a section is explicitly
marked *Planned next*.
**Scope:** `scripts/bake_*.py` (offline bakes), `scripts/osm_pbf.py` (offline
OSM cache/extractor), `public/road_inspector.html` (2D bake review), plus
`src/world/terrainview.js`,
`src/world/water.js`, `src/world/vegetation.js`, `src/world/traffic_roads.js`,
`src/world/buildings.js` (runtime consumers), `README.md` (licensing).
**Ground rule:** all terrain is baked once into static PNG/JSON assets and is
read at runtime with no per-frame regeneration. A decision is only accepted if
it preserves that rule and stays inside the zero-backend, GitHub-Pages,
60 FPS budget.

This log records *why* each choice was made, not just what the code does, so a
future theatre (or a future grid tile) can be brought up without re-litigating
the same trade-offs.

---

## 0. Decision summary

| # | Area | Decision | Artefact |
| --- | --- | --- | --- |
| D1 | Roads | 4096² HD road SDF; distance-to-edge + `fwidth()` AA | `scripts/bake_road_sdf.py`, `vipava_roads_sdf_hd.png` |
| D2 | Roads | Real Slovenian carriageway widths, class-tag first | `ROAD_CLASS_WIDTH_M`, `legacy_width_m()` |
| D3 | Roads | Bridge approaches stay in the ground SDF; ramps fetched separately | `add_bridge_approaches()`, `_link_query` |
| D4 | Roads | `tunnel=yes` excluded from SDF and from DEM flattening | `is_tunnel_way()` |
| D5 | Roads | DEM corridor flattening with cosine embankments | `--flatten-dem`, `vipava_dem*.png` |
| D6 | Rivers | 4096² river SDF with a minimum half-width continuity floor | `scripts/bake_river_sdf.py` |
| D7 | Rivers | Downhill flow direction + slope-derived flow speed | G/B flow channels, `FLOW_SPEED_CURVE` |
| D8 | Water | No vegetation micro-bump under water or asphalt | `rwDry`, tree exclusion masks |
| D9 | Land use | Cached tiled Overpass baker, 433k polygons over 100 × 100 km | `scripts/bake_landuse.py`, `vipava_landuse*.png` |
| D10 | Land use | Procedural cultivation from class masks (trellis, orchard grid, bands) | `vipava_landuse_hd.png` R channel |
| D11 | Rocks | Domain-warped fracture/strata replaces contour rings | `thRockFracture()` |
| D12 | Night | 4096² night map, dual-scale quadratic falloff | `vipava_city_night_hd.png` |
| D13 | Night | Single-draw-call distant light sprites, capped at 2,000 | `buildUrbanNightLights()` |
| D14 | Trees | Strict SDF-based exclusion from roads, rivers, sea | `src/world/vegetation.js` |
| D15 | Traffic | Lane-coherent, headway-spaced, camera-angle-aware lights | `src/world/traffic_roads.js` |
| D16 | Licensing | ODbL 1.0 attribution; commercial-safe ortho guidance | `README.md` |
| D17 | Scale-out | 5 × 5 / 100 km tile orchestrator for the 500 km box | `scripts/bake_grid_500km.py` |
| D18 | Roads | Gravel/dirt ways in the same RGBA SDF (`0.42` GB tangent), biome-tinted, no verge borders | `bake_road_sdf.py`, `terrainview.js` |
| D19 | Data | Offline Geofabrik `.osm.pbf` cache + single-pass `pyosmium` road extractor | `scripts/osm_pbf.py`, `theaters/.bake_cache/osm/` |

---

## 1. Roads

### 1.1 HD road SDF (D1)

**Decision:** bake the road network into a `4096 × 4096` RGBA signed-distance
field over the HD box, plus a `4096 × 4096` regional tier over the full
100 × 100 km theatre.

At 4096² over the ~40 × 30 km HD box a texel is ~9.8 × 7.3 m, which is the
finest sampling that still fits the asset budget (a few MB per tier after PNG
optimisation). The regional tier used to be 1024² (97.8 m/px): the
min-render-width floor then inflated every carriageway to a 32 m scalloped
blob, most visibly on the A1 east of Razdrto, so it is baked at 4096²
(24.4 m/px) as well. Bilinear filtering of that field reconstructs a continuous
ribbon for every carriageway, so the asphalt is a *texture lookup*, not
geometry: no per-road draw calls, no z-fighting with the terrain, and the same
field feeds headlight stamping, tree exclusion and traffic lane placement.

Channel packing (`vipava_roads_sdf_hd.png`):

| Channel | Meaning |
| --- | --- |
| R | `sdfNorm = clamp(0.5 + 0.5 * edge_m / 60 m, 0, 1)`, signed distance to the asphalt **edge** (0.5 = edge, &lt; 0.5 on it) |
| G | `dirX = tx * 0.5 + 0.5` (canonical tangent X) |
| B | `dirZ = tz * 0.5 + 0.5` (canonical tangent Z) |
| A | `widthNorm = clamp(widthM / 32 m, 0, 1)` |

R is **signed about the edge**, exactly like the river SDF's `0.5 == bank`, so
one decode (`(r - 0.5) * 2 * range`) and one boundary value serve both fields.
It is built as the *unsigned* centreline distance minus the (constant per way)
half width, so it stays continuous and monotone everywhere: a signed
*cross-track* distance would flip sign across bends, switchbacks and junctions,
and bilinear filtering would then interpolate `+d` and `-d` through zero and
weld the two sides of a curve into dark blobs with holes and pinch-offs. Every
way is resampled to a canonical direction (west→east, or north→south) so G/B is
coherent for neighbouring ways, and ends are capped round so a polyline is one
continuous ribbon.

Ways shorter than 8 m and ways that duplicate a wider road already in the set
are dropped before rasterising; they produced stray stubs and doubled ribbons.

### 1.2 Signed distance to the *edge*, with `fwidth()` AA (D1)

**Decision:** R already carries the signed distance to the asphalt edge, so the
runtime decodes it directly and anti-aliases it with its own screen-space
derivative plus a sub-pixel coverage fade.

```glsl
roadEdgeM = (rwTex.r - 0.5) * 2.0 * uRoadSdfRangeM;  // <0 asphalt, 0 edge, >0 shoulder
roadWidthM = rwTex.a * uRoadMaxWidthM;               // 0 .. 32 m
roadDistM  = max(0.0, roadEdgeM + halfW);            // centre dashes / lanes
fw  = fwidth(roadEdgeM);                             // metres of edge per pixel
aa  = max(fw * 0.85, clamp(pxM * 0.25, 0.25, 0.90)); // edge smoothstep half-width
cov = clamp(halfW / max(fw * 0.75, 0.001), 0.18, 1.0); // sub-pixel coverage
roadMask = (1.0 - smoothstep(-aa, aa, roadEdgeM)) * cov;
```

`pxM` is the screen-space pixel footprint (`max(fwidth(terrP.x),
fwidth(terrP.y))`, already in metres). `fwidth(roadEdgeM)` is the pixel's own
step across the edge field (~one pixel footprint on a metric distance field),
so the band is ~1 px at every distance: no scalloped or wavy edge up close, no
stair-stepping on a bend. `cov` is what stops a distant carriageway breaking
into dotted beads: once the road is thinner than a pixel the bilinear field
only samples a fraction of the asphalt, and coverage fades the ribbon
smoothly (floor 0.18) instead of letting it blink between texel centres. A
minimum of ~one render texel width is guaranteed by the bake for every
carriageway.

At 10+ km the asphalt is no longer resolved as a ribbon; the same field drives
the `rwDry` mask and the night-light stamp so distant roads read as
light-coloured corridors and lit strings rather than disappearing.

### 1.3 Asphalt look

**Decision:** darker weathered charcoal asphalt, mottled by the shared 28 m
noise octave, flecked with sub-metre aggregate, with polished wheel tracks and
a darker crumbling edge. Base albedo is `vec3(0.030, 0.031, 0.034)` — never a
light grey. Centre/edge markings are gated to widths ≥ 6.2–7.2 m and to
`pxM < 1.8 m` so paint never shimmers at range.

### 1.4 Real carriageway widths (D2)

**Decision:** width comes from the OSM class, not from the inherited import
widths, which were several times a real Slovenian carriageway.

| Class | Width (m) | Note |
| --- | --- | --- |
| motorway | 8.5 | per **one-way** carriageway; a dual carriageway is 2 × 8.5 m |
| motorway_link | 6.5 | |
| trunk | 10.0 | |
| trunk_link | 7.0 | |
| primary | 8.5 | |
| primary_link | 6.0 | |
| secondary | 7.5 | |
| secondary_link | 5.5 | |
| tertiary | 6.0 | |
| tertiary_link | 4.5 | |
| unclassified | 5.0 | |
| residential | 4.5 | |
| service / other | 4.0 | |

A class tag (`kind`, `hw`, `highway`, `k`, `class`) always wins; otherwise the
legacy `w` value is mapped through `legacy_width_m()`. The payloads themselves
carry no class, so this clamp is the only thing standing between the field and
22 m motorways.

### 1.5 Bridge approaches and `*_link` ramps (D3)

**Decision:** bridge ways stay in the *ground* SDF; only the crossing deck is
lifted to 3D by `roadnet.js`. A `bridge=yes` way that stops at its abutment has
no asphalt between deck and street, so the bake synthesises the missing ground
ramp (`BRIDGE_APPROACH_TOL_M = 3 m`, `BRIDGE_APPROACH_MAX_GAP_M = 75 m`,
alignment cone `cos ≈ 0.62`).

Interchange slip roads are separate OSM ways from every lane class and are
fetched by their own cached pass (`motorway_link` … `tertiary_link`). Without
it every overpass approach and roundabout exit kept a 30–50 m unpaved gap and
the deck looked like it floated off the end of the road. Over water the
terrain shader masks baked asphalt (`rwDry`), so a bridge never shows a
doubled ribbon under its deck.

The imported `<id>_osm.json` also has gaps in the *regional* network (R2-444
Ajdovščina–Vipava–Nova Gorica, Podnanos–Nanos) and carries no class tag, so a
missing stretch was invisible to the bake. `primary` / `secondary` are
therefore fetched from Overpass over the whole theatre in their own cached,
tile-by-tile pass (`<id>_regional_roads.json`); without it every junction on a
missing regional road stayed interrupted in both SDF tiers. The HD local pass
(`tertiary` / `unclassified` / `residential`) is keyed by its class set, so a
changed request refetches instead of silently keeping a stale cache.

### 1.6 `tunnel=yes` exclusion (D4)

**Decision:** ways tagged `tunnel=yes` (or `t == 1`) are dropped before
rasterising and before DEM flattening.

A tunnel bore is under the hillside. Painting its centreline would stamp
asphalt on the ridge above, and flattening its corridor would cut a trench
through the slope. Both are worse than the tunnel being invisible from above,
which is correct.

### 1.7 DEM corridor flattening (D5)

**Decision:** every motorway/trunk/primary/secondary/tertiary centreline
(width ≥ 6 m, no bridge, no tunnel) gets a level cross-section in both DEM
tiers.

Each way is resampled every 12 m, the DEM profile is smoothed, and the whole
corridor is set to that one profile *independently of lateral offset* — so the
carriageway is level across its width instead of tilting with the hillside.
A cosine embankment blends back to the original terrain `20 m` past the
shoulder. Sea pixels (`elev ≤ 1 m`), river beds and airfield pads are never
filled, and consecutive ways pull their shared endpoints back to the raw DEM
value so a junction is never a step.

Consequence: roads sit on the terrain instead of half-buried or floating, and
the flattening is baked, so runtime cost is zero.

### 1.8 Operational invariants

- The SDF bake is idempotent: rerunning `bake_road_sdf.py` rewrites the same
  PNG bytes for the same OSM snapshot.
- Road SDF, DEM flattening and city-night stamping must be produced by the
  same pass, or the night lights lag the asphalt by one OSM update.
- `ROAD_SDF_MAX_DIST = 60 m` is a shader contract (`uRoadSdfRangeM`); changing
  it requires re-baking every theatre.

### 1.9 Gravel / dirt roads in the same RGBA SDF (D18)

**Decision:** `highway=track` and any `unclassified` / `service` /
`residential` / `tertiary` way tagged with an unpaved `surface` (`gravel`,
`fine_gravel`, `compacted`, `unpaved`, `dirt`, `earth`, `ground`,
`pebblestone`, `sand`, `mud`, `rock`, `grass`) are extracted from the local
`.osm.pbf` cache and baked into the existing road SDF — no extra texture.
`tracktype=grade5` and `access=private` tracks are skipped; grade1–grade4 and
untagged tracks are kept.

| Channel | Paved | Gravel / dirt |
| --- | --- | --- |
| R | signed edge distance (unchanged) | signed edge distance |
| G | `dirX * 0.5 + 0.5` (unit tangent) | `dirX * 0.42 * 0.5 + 0.5` |
| B | `dirZ * 0.5 + 0.5` (unit tangent) | `dirZ * 0.42 * 0.5 + 0.5` |
| A | width / 32 m | width / 32 m |

Decode: `gbLength = length(vec2(g, b) * 2 - 1)`; `~1.0` is asphalt and
`~0.42` is gravel, so `gbLength < 0.65` selects the dusty karst palette.
Rasterisation compares edge distance, and when a paved and a gravel way
overlap within `GRAVEL_PAVED_TOL_M` (2 m) the paved way wins, so a track never
repaints a street it crosses. `gravelWays`, `gravelSegments` and `gravelPx`
are recorded in `<id>_landscape_meta.json`.

---

## 2. Rivers and inland water (Soča and tributaries)

### 2.1 4096² river SDF (D6)

**Decision:** bake all inland water — every river, stream, channel polygon,
lake, reservoir and pond — into a `4096 × 4096` HD SDF (40 × 30 km inset) and
a `1024 × 1024` regional tier. The runtime `InlandWaterSystem` runs with
`bakedInTerrain: true` and builds zero overlapping 3D water triangles, so the
baked SDF is the single source of truth.

Channel packing:

| Channel | Meaning |
| --- | --- |
| R | `(signedDistM + 120) / 240`; 0.5 = bank, < 0.5 inside water |
| G | `0.5 + 0.5 * fx` (downstream heading X, scaled by speed) |
| B | `0.5 + 0.5 * fz` (downstream heading Z, scaled by speed) |
| A | `riverWidthM / 80` (0 = no feature) |

The signed distance is exact Euclidean point-to-segment distance minus the
river half width, evaluated only inside each segment's local bounding box.

### 2.2 Minimum half-width continuity (D6)

**Decision:** clamp every segment's half width up to
`MIN_HALF_TEXELS = 0.85` texels of the tier being baked.

This is the fix for the "dotted puddles" artefact. A channel narrower than
about one texel bilinearly samples back *above* the 0.5 bank threshold between
texel centres — worst on diagonal reaches, where the nearest texel centre sits
~0.707 texels off the centreline. 0.85 texels of half width keeps a continuous
channel; at the HD inset's 9.77 m/px that is a ~8.3 m half width (~16.6 m
channel) floor. There is no area or compactness skip: even a 20 m brook is
continuous.

### 2.3 No vegetation micro-bump under water or asphalt (D8)

**Decision:** the terrain shader masks the road/landuse micro-detail where
the pixel is wet or paved (`rwDry` = sea plane + baked river sheet), and the
vegetation pass refuses to place stems there at all.

Otherwise the tree/grass micro-bump normal would show *through* a river
surface as a boiling texture pattern, and asphalt would inherit a soil normal
map under it. Water reads as water, asphalt reads as asphalt; the underlying
land detail stops at the bank/kerb.

### 2.4 Downhill flow direction and slope-derived speed (D7)

**Decision:** bake the flow vector from the DEM rather than trusting OSM way
winding, and encode the speed in the vector length.

Each river polyline is resampled onto an arc-length elevation profile
(5 m step), box-smoothed at two scales: ±45 m for the speed, ±240 m for the
direction (a wide baseline is what stops DEM noise flipping a reach around).
The vector is flipped wherever the smoothed ground rises downstream.

Speed is a piecewise-linear function of grade:

| Grade | Flow speed | Reads as |
| --- | --- | --- |
| 0 % | 0.25 | flat valley drift |
| 0.5 % | 0.55 | gentle reach |
| 2 % | 0.75 | fast reach |
| ≥ 3.5 % | 1.0 | gorge / rapids |
| lake | 0 (bakes 128,128) | still water |

The runtime scrolls ripples at this rate, so the Soča drifts through the
Vipava valley, accelerates through the gorge, and stands still in a lake —
with no extra data beyond the packed vector.

### 2.5 Lake basins stay horizontal

`flatten_lake_basins()` levels the DEM inside every real lake/reservoir
(`area ≥ 15,000 m²`, compactness `4πA/P² ≥ 0.06`) to the median perimeter
waterline, with a 25 m smooth shore ring. The water surface is therefore
horizontal on the one terrain surface, exactly where the SDF paints water.
Sloping river canyons are far more elongated and stay untouched. Lakes at or
below the sea datum are left to the Adriatic plane.

---

## 3. OSM land use and farmland cultivation

### 3.1 Cached tiled Overpass baker (D9)

**Decision:** one dedicated land-use baker (`scripts/bake_landuse.py`) queries
Overpass in 20 km tiles, parses `landuse` / `natural` ways *and* multipolygon
relations, caches parsed world-space rings per tile, and rasterises two tiers.

Measured on the Vipava theatre: **25 Overpass tiles → 433,053 unique
polygons** over the 100 × 100 km box (meadow 112,921; forest 107,259; scrub
98,707; farmland 56,704; orchard 30,088; vineyard 17,728; urban 6,485; rock
2,774; sand 387).

- Tile cache: `theaters/.bake_state/vipava_landuse_osm.json`, one entry per
  tile bbox, written after every tile → an interrupted fetch resumes offline.
- Multipolygon member ways are stitched into rings; chains that cannot close
  within 150 m are dropped rather than drawn as a bogus polygon spanning the
  gap. Holes below 200 m² (two HD pixels) are noise and are skipped.
- Output: `2048²` RGBA over the HD box + `1024²` RGBA over the full theatre +
  `vipava_landuse_meta.json` with per-category coverage.

Channel packing (0 = unclassified):

| Channel | Class values |
| --- | --- |
| R cultivation | 255 vineyard, 192 orchard/nursery/greenhouse, 128 farmland/allotments, 64 meadow/grass/grassland |
| G forest | 255 forest/wood, 160 scrub/heath |
| B rock/bare | 255 bare_rock/scree/cliff/quarry, 160 shingle/sand |
| A urban | 255 residential/industrial/commercial/retail/construction |

Painter priority within a channel runs broad → specific, so a vineyard inside
farmland and a forest over scrub win.

### 3.2 Procedural cultivation from the masks (D10)

**Decision:** the masks are *class fields*, and the shader turns each class
into its characteristic ground pattern instead of tinting a flat polygon:

- **Vineyard** — parallel trellis rows aligned to the parcel's dominant edge,
  with row spacing at real Slovenian density (~2.2–2.6 m), leaf/soil contrast
  between rows.
- **Orchard** — a grid of tree canopies with per-parcel jitter, so neighbouring
  orchards do not form a visible lattice.
- **Farmland** — ploughed bands / strip-crop alternation with soft furrow
  normals.
- **Meadow** — grass tone plus fine mottling, no row structure.
- **Forest / scrub** — canopy tone; 3D trees are placed separately (D14).
- **Rock / scree / quarry / cliff** — bare tone feeding the fracture detail in
  §4.
- **Urban** — suppresses cultivation and feeds the building/night masks.

All patterns are gated by the screen-space footprint (`pxM`) so they fade to
their average tone before they can alias.

### 3.3 Colour harmonisation

**Decision:** harmonise cultivated ground toward olive/earth rather than the
bleached, high-value greens of raw land-use colours.

Vineyards, orchards, farmland and meadow are pulled toward a shared
olive/ochre ladder with limited per-class hue spread, so the valley reads as
one landscape instead of a patchwork of unrelated swatches, and the
orthoimagery underneath stays the dominant albedo signal. The same pass keeps
forest darker and rock neutral, so class boundaries remain legible from
altitude without becoming cartoon edges.

---

## 4. Rocks: fracture and strata instead of contour rings (D11)

**Decision:** remove the contour-ring rock bands and replace them with
multi-octave, domain-warped limestone/karst detail (`thRockFracture()`), and
blend its normal gradient with the OSM rock/quarry masks.

Contour rings read as topographic *lines* painted on the slope — they looked
like a map overlay, not rock. The replacement warps 3–4 noise octaves through a
low-frequency domain warp, then derives a gradient field: joint sets and
bedding planes at metre scale, larger fracture blocks at tens of metres. The
normal is perturbed from that gradient, so the rock catches light like broken
limestone instead of shading like a striped decal.

Blending with the OSM `bare_rock` / `scree` / `cliff` / `quarry` masks keeps the
detail where rock actually exists (karst plateaus, the Soča gorge walls, the
quarries near Ajdovščina) and off meadows and forest floor. Detail amplitude is
Nyquist-gated by `pxM` so distant ridges do not boil.

---

## 5. Night lighting, distant micro-bump and 3D buildings

### 5.1 4096² night map with dual-scale falloff (D12)

**Decision:** bake `vipava_city_night_hd.png` at `4096²` (plus the `2048²`
regional tier) with a two-scale quadratic falloff around every building and
street lamp:

- **core** — `~ 1 / (1 + (d / 1.8 m)²)`: ~1.0 at the wall, gone within a
  couple of metres. This is what makes a village street read as individual lit
  windows and doorways.
- **halo** — `0.10 * (1 - d / 60 m)²`: the soft 5–12 % ambient wash that keeps
  settlements readable from altitude without a flat blob.

A single-scale kernel cannot do both: metres-wide detail needs a tight core,
and 10 km visibility needs a wide wash. Baking both into one texture keeps the
runtime to one fetch. Bridge ways contribute light at their ground approaches,
so a lit road never breaks at an abutment.

### 5.2 Architectural roof micro-bump

The R channel carries `height / 30 m` with a crisp footprint; the G channel
carries the urban/roof mask (footprint + soft town-core halo). The terrain
shader perturbs the roof normal from that bump so roofs catch the night/moon
light and read as built structures rather than flat decals, at zero geometry
cost. `A = max(urbanMask, roadMask)` lets one fetch drive both.

### 5.3 Softer 3D building silhouettes and window bounce

Night-time 3D buildings use a softer silhouette and a dimmer, warmer window
bounce than the daylight facade, so the emissive windows sit inside the baked
halo instead of punching hard rectangles through it. The intent: from 2–10 km
the town reads as a warm glow with structure, not as a grid of bright pixels.

### 5.4 Distant light sprites: one draw call, 2,000 cap (D13)

**Decision:** distant 3D night lights are a single instanced/points draw call
combining pinpoint dots (near buildings) with wide dispersal sprites (distant
clusters), capped at **2,000 sprites including active building facades**
(`buildUrbanNightLights(zones, 2000, buildings)`).

The cap is a hard performance contract: the pass is bounded at ~2,000 sprites
with no measurable frame-time cost even on the medium preset. Sprites are
allocated by settlement importance (metro → town → village) so the budget
always lands on the places a player navigates by, and they fade with distance
before they can alias into a shimmering field.

---

## 6. 3D trees: strict exclusion zones (D14)

**Decision:** a tree stem is only placed if it clears every hard mask:

| Mask | Required clearance |
| --- | --- |
| Road centreline + road SDF | asphalt edge + 4.5 m shoulder **+ the tree's own crown radius** (the signed-edge field makes this a direct `edgeDist <= 4.5 + crownR` test) |
| River / stream SDF | `halfWidth + 6 m` from the centreline (≥ the 5 m bank minimum) |
| Lake / water polygon | 6 m outside the shoreline ring, plus the baked SDF bank margin |
| Sea | rejected when `y ≤ 1.5 m` or the baked sea mask is active |
| Urban / building footprint | rejected inside the footprint |

The road margin includes `crownR` because a trunk that clears the asphalt can
still hang its canopy over the carriageway; from the cockpit that reads as
driving through a tunnel of leaves. The river/lake margin keeps banks readable
and stops trees standing in water when the SDF bank is thin.

The exclusion runs against the *baked* masks, not against re-parsed OSM, so it
is consistent with what is rendered and costs one grid lookup per candidate.
`world.js` exposes the same predicate so other systems (traffic, buildings)
can reuse it.

---

## 7. Road traffic (D15)

**Decision:** traffic is lane-coherent, direction-aware and headway-spaced,
with camera-angle-aware lights.

- Every road carries two pre-offset lane polylines (right-hand traffic,
  `LANE_OFFSETS ≈ 1.5–1.8 m`), so opposing streams never share a line.
- All cars in one lane share one class speed band; density comes from real
  headway (`speed × 7.5 s`, clamped to 130–260 m), not from a fixed count —
  nobody overtakes anybody and headways stay physically plausible.
- Vehicles advance along the packed G/B tangent, so a lane never jumps sides
  at a junction.
- Lighting is per-instance and view dependent: warm-white headlight streaks
  while a car closes on the camera, crimson taillights once it has passed,
  both fading with distance.

Constants live in `src/world/traffic_roads.js`; the vehicle budget is per
quality preset (120 / 220 / 320 instanced vehicles).

---

## 8. Licensing and the commercial path (D16)

**Decision:** ship with explicit attribution and a documented path to a
commercially redistributable build.

- **OpenStreetMap vector data** (buildings, roads, water, land use,
  cultivation): © OpenStreetMap contributors, **ODbL 1.0**. Attribution is in
  `README.md` and must stay in any derived build; a produced database that
  mixes OSM data inherits share-alike obligations.
- **Elevation / bathymetry**: Copernicus DEM, NASA SRTM, EMODnet Bathymetry and
  Slovenia public geodata — attribution required.
- **Ortho / satellite imagery**: commercial redistribution requires
  commercial-safe sources (e.g. Copernicus Sentinel-2, Slovenia GURS DOF), not
  restricted tile providers. The default Esri mosaic is fine for a
  non-commercial, for-fun project and is *not* cleared for a commercial build;
  swapping it for Sentinel-2/GURS is the documented commercial path.
- This repository remains a non-commercial flight-sim project; the guidance
  above exists so a future commercial fork knows exactly what to replace.

---

## 9. 500 × 500 km grid automation (D17)

**Decision:** `scripts/bake_grid_500km.py` orchestrates the 500 km box as a
5 × 5 grid of 100 km tiles, resumably.

- World box `[-250 km, +250 km]` in X and Z; row grows +Z (south), column +X
  (east). Tile centres are recovered with the exact inverse of the
  `bake_landuse.py` projection:
  `lat = lat0 - z / 111132.92`, `lon = lon0 + x / (111412.84 * cos(lat0))`.
- `(row 2, col 2)` is the existing `vipava` theatre and is skipped unless
  `--force`.
- Each outer tile gets `theaters/vipava_r<r>_c<c>.json` (same schema as
  `theaters/vipava.json`: id, name, lat0/lon0, sizeM, macroSizeM, hdBox,
  hasSea, outDir, airports, stages) with a 40 × 40 km HD inset at the same
  ~9.8 m/px density as Vipava. `hasSea` is decided by sampling the shared
  500 km macro DEM; tiles that dip to sea level get `bathymetrySource:
  emodnet:mean`.
- The tile meta scaffold is written as `public/media/<id>_meta.json` with the
  HD box under `hdBox`. That is deliberate: `bake_road_sdf.py` only runs its
  DEM road-corridor flatten pass when the media meta carries `hd`, and that
  pass still opens the literal `vipava_dem*.png` filenames — an outer tile must
  never flatten the shared Vipava DEM with its own roads.
- Per tile: `bake_landuse.py --meta <tile meta>`, then
  `bake_theater.py --config <tile config> --only roads_sdf` once the tile's
  `<id>_osm.json` and `<id>_buildings.bin` exist.
- Progress: `theaters/.bake_state/grid_500km_state.json` records per-step
  timestamps, elapsed seconds, attempts and last error; completion is also
  derived from the output files, so an interrupted run resumes at the first
  missing step. Tiles run strictly sequentially with `--pace` seconds between
  them (Overpass etiquette).
- CLI: `--dry-run`, `--tile R,C`, `--force`, `--skip-landuse`, `--pace S`.

Known constraint: the DEM, ortho, OSM-import and river bakers are still
Vipava-bbox bound (as `bake_theater.py` documents), so outer tiles bake
land-use today and pick up the road SDF as soon as their OSM/building payloads
exist. Parameterising those stages per tile is the gate to a full 500 km bake.

---

## 10. Planned next

1. **In-game land-use / surface repaint brush.** Extend `terrain_edits.js`
   with a brush that repaints the land-use class field (forest ↔ meadow ↔
   farmland ↔ urban) and re-derives the cultivation pattern locally, so a
   player can fix an obviously wrong OSM parcel without a rebake. Must write
   back to the same class encoding the shader already samples.
2. **Non-repetitive OSM-driven city ground textures.** Replace the tiled urban
   ground pattern with a per-settlement texture set derived from OSM
   land-use/street geometry (pavement vs. asphalt vs. yard), varied per town so
   two adjacent cities never share the same ground footprint.
3. **Tile-aware upstream bakers** (`bake_vipava*.py`, `bake_river_sdf.py`,
   `bake_adriatic_sea.py`) so `bake_grid_500km.py` can run the full DAG per
   tile, including DEM flattening with per-tile DEM files.

---

## 11. Verification and invariants

- `npm test && npm run build` must stay green; terrain/vegetation/water/traffic
  suites assert the contracts above.
- `tests/living_vipava_test.mjs` asserts specific window-lighting substrings in
  `BuildingSystem.material.fragmentShader` — do not rename shader uniforms or
  helper functions without updating it.
- `tests/roadnet_test.mjs` asserts a single root mesh (`net.mesh`) on the road
  network; bridge piers and other auxiliary geometry must be children of it.
- Custom `ShaderMaterial`s under `src/world/` must include
  `#include <fog_fragment>`, `#include <tonemapping_fragment>` and
  `#include <colorspace_fragment>` so colours match the ACESFilmic sRGB
  pipeline.
- Modules under `src/world/`, `src/sim/` and `src/aircraft/` are imported
  directly in Node tests with no DOM/WebGL: guard `window`, `document`,
  `camera` and `renderer` access.
- `python3 scripts/bake_grid_500km.py --dry-run` must print all 25 tiles with
  `(2,2)` marked `existing vipava` and write nothing.
- Bake ids, SDF ranges (60 m road / 120 m river), width denominators
  (32 m road / 80 m river) and texture resolutions are cross-file contracts
  between the Python bakers and `terrainview.js`/`water.js`. Change them
  together, and re-bake.

## 12. Risks / open questions

- **Ortho licence:** the default mosaic is the weak link for any commercial
  release; Sentinel-2/GURS must be baked before that happens.
- **Sub-texel roads:** the minimum-width floor keeps a road visible but cannot
  invent detail below ~9.8 m/px; dense old-town lanes will always read as one
  band until a higher-resolution HD tier exists for individual towns.
- **Sea tiles in the 500 km grid:** `hasSea` is sampled from the 500 km macro
  DEM at 7 × 7 points, which is adequate for a boolean but must be re-checked
  when a tile's own DEM is baked.
- **Traffic on tile seams:** lane polylines are built per theatre; a 500 km
  world will need cross-tile stitching or the traffic will stop at every tile
  border.

---

## 13. Offline OSM PBF Pipeline, Gravel Roads & 2D Inspector (2026-11-29)

**Status:** the items below are implemented; the numbered queue at the end is
what remains before the 500 × 500 km bake.

### 13.1 Hard-cached local `.osm.pbf` extracts (done)

Public Overpass mirrors are too slow and rate-limited for iterative
center-tile tuning, let alone a 25-tile bake. `scripts/osm_pbf.py` downloads
Geofabrik regional extracts once into gitignored
**`theaters/.bake_cache/osm/`** (currently `slovenia-latest.osm.pbf`,
301 MiB, and `nord-est-latest.osm.pbf`, 599 MiB; the `grid500km` preset adds
Croatia and Austria). `--status` reports what is cached, `--download` fetches
only the missing files.

`extract_road_sets_from_pbf()` walks each PBF **once** with `pyosmium` and
fills every requested bucket in that pass — regional, `*_link`, local,
gravel-by-track and gravel-by-surface — returning the exact road dicts
`bake_road_sdf.py` consumes (`b`, `t`, `surface`, `tracktype`, `access`
included). Projection constants are shared with `bake_road_sdf.py`, so an
offline extract lands in the same metre plane as the Overpass fetches it
replaces. Measured: ~18 s cold, ~0.05 s cached, no network retries.

### 13.2 Regional roads and 4096² `roadsReg` (done)

`primary` / `secondary` / `*_link` over the whole theatre: **11,346 ways**.
The regional SDF (`vipava_roads_sdf.png`) was re-baked from 1024²
(97.8 m/px) to **4096² (24.42 m/px)**. At 1024² the minimum-width floor
inflated every regional carriageway into a ~32 m scalloped blob (worst on the
A1 east of Razdrto); at 4096² bilinear reconstruction gives a continuous
ribbon.

### 13.3 Gravel / dirt roads, biome blending, no gravel borders (done)

**8,455 accepted ways** (8,800 source): every `highway=track` plus unpaved
`surface=*` on the classes that also carry asphalt, skipping
`tracktype=grade5` and `access=private`. No extra texture: paved ways store a
unit tangent in G/B, gravel stores the same tangent at **0.42**, and
`gbLength < 0.65` selects gravel. Paved wins within `GRAVEL_PAVED_TOL_M`
(2 m), so a track never repaints a street it crosses.

Runtime (`src/world/terrainview.js`):

- The gravel base is the **surrounding albedo lifted ×1.10**, retaining only
  30% of the local hue so grass cannot bleed through as a green stripe.
- A **biome tint** on the green ratio: karst limestone reads faintly silver,
  valley/meadow dust ochre, forest floor muted earthy brown.
- Soft **52%** blend into the ground (paved keeps its hard edge), gentle wheel
  tracks, a 0.78 ceiling against sun-bleached clipping, and **no painted
  markings** on unpaved ways.
- `rwShoulder` is multiplied by `(1 - roadGravel)`, so a gravel track does
  **not** grow the pale paved verge — that was the "borders" artifact.

Statistics land in `<id>_landscape_meta.json` (`gravelWays`, `gravelSegments`,
`gravelPx`) and the source cache in
`theaters/.bake_state/vipava_gravel_roads.json`.

### 13.4 2D Road & Overpass Defect Inspector (done)

`public/road_inspector.html`, served at **`/road_inspector.html`** by the Vite
dev server and preview. It draws the regional and HD ortho, both road SDF
tiers (High Contrast / Asphalt styles), bridges, the HD/Reg seam box and the
10 km **`A1`–`J10`** chunk grid; asphalt and gravel are distinguished from the
baked GB length. The **Final Bake** composite stacks ortho + land-use tint +
rivers + roads, with the **Towns / city footprint** layer as an independent
toggle. Defects are pinned with `Shift+click` and exported as a Markdown
report. All road/ortho tuning is verified here first, in 2D, before a grid
bake.

### 13.5 Remaining center-tile queue (in order)

1. **3D overpass & viaduct fixes** (`src/world/roadnet.js`): proper ~5.5 m
   clearance, a thin concrete deck fascia instead of the 1.6 m hanging asphalt
   skirt, smooth abutment ramps, and no ground-SDF double-baking under bridge
   spans.
2. **Progressive `2K → 4K → 8K` road SDF streaming:** add an `8192×8192` HD
   tier and load `4K` then `8K` progressively, guarded by
   `maxTextureSize >= 8192` so smaller GPUs stay on `2K`/`4K`.
3. **Land-use-aware CIELAB ortho mosaic seam harmonization**
   (`scripts/harmonize_ortho.py`) to remove satellite-pass brightness and
   seasonal seams between mosaic tiles.
4. **Inspect & tune towns / cities** with the Final Bake + Towns layers in
   `road_inspector.html`.
5. **Run the 500 × 500 km 5 × 5 grid bake** (`scripts/bake_grid_500km.py`
   with `scripts/osm_pbf.py --download --preset grid500km`) once the center
   tile is clean.

---

## 13b. Streamed HD ortho tiles: Grado - Ljubljana - Alps - Rijeka (2026-11-29)

**Decision:** the HD imagery tier is a grid of 8 km tiles streamed around the
camera, replacing the single 40 x 30 km `vipava_ortho_hd.jpg` at runtime.

- Grid x -50..+62 km, z -70..+66 km (14 x 17 = 238 tiles, ~69 MB):
  Grado lagoon to east of Ljubljana, Kranjska Gora / Kamnik Alps to Rijeka.
- Tile = 1024 px: 960 px interior (8.33 m/px) + 32 px gutter on every side, so
  bilinear and mips 0..5 never see a tile edge. Source Esri World Imagery z15,
  cached in `theaters/.bake_cache/esri_world_imagery/`.
- Colour: one global gain map (62.5 m cells, ~750 m blur, clamp 0.6..1.4)
  pulls every tile onto what the renderer showed before (macro <- regional <-
  old HD, all Sentinel-2 harmonized), so tiles never step against each other
  or against the regional/macro tiers beyond the grid.
- Runtime (`src/world/terrain/ortho_tiles.js`): one `DataArrayTexture`, N x N
  resident window (desktop 5 = +-16..24 km, phones 3). Tile (tx, tz) lives in
  layer `mod(tx,N) + N*mod(tz,N)`, so no indirection texture; the shader checks
  `uOrthoTileId[layer]` and fades tiles in. One sampler unit, same as the old HD
  tier (the terrain shader has none to spare). Sampled with `textureGrad` from
  world-space derivatives, since the tile uv jumps at tile edges.
- `vipava_ortho_hd.jpg` stays on disk: offline bakes (lake colours) read it.
- Shoreline stone/surf/beach band (ortho.glsl.js 3c-bis) is gated to +-25..60 m
  of the OSM coast SDF: height alone painted Grado's 0..1 m lagoon salt marsh
  as white shingle.

Known gaps: north of z -50 km and east/south of the 100 km box the DEM is the
490 m macro tier (Alps, Rijeka coast mismatch the photo); land-use, roads and
rivers stay at the old extents. Residual Esri survey edges are softened, not
removed.

Rebake: `python3 scripts/bake_ortho_tiles.py` (`--colour` re-colours offline).

## 13c. Every bake reads a local cache (2026-11-30)

**Decision:** no baker talks to a live service during a bake.

- **OSM** comes only from the Geofabrik extracts in `theaters/.bake_cache/osm/`
  (Slovenia, Italy nord-est, Croatia; `scripts/osm_pbf.py --download`).
  `scripts/osm_local.py` answers Overpass-shaped queries from them (ways,
  multipolygon relations assembled by libosmium, `>;out skel` nodes), one
  parallel scan per query (~20-45 s over all extracts), results cached in
  `theaters/.bake_cache/osm_local/`. Ported: `bake_vipava_water.py`,
  `bake_landuse.py` (one query instead of 20 km Overpass tiles),
  `bake_vipava_osm.py` (buildings, bridges, and the base road network, which
  used to be reused from an old import and now comes from the extracts with
  `--area` to widen it), `bake_roads/` (Overpass fallback and
  `bake_roads/overpass.py` removed; road caches bumped to v2). Water now
  keeps multipolygon lakes (Bohinj) and drops tidal lagoons (sea owns them).
- **Web tiles / coverages** (Terrarium DEM, Esri imagery, Sentinel-2,
  EMODnet) go through `scripts/bake_cache.py`: fetched once into
  `theaters/.bake_cache/<source>/`, atomic writes, `FALCON_BAKE_OFFLINE=1`
  turns a cache miss into an error.
- `harmonize_vipava_ortho.py` keeps its pristine tiers in
  `theaters/.bake_cache/ortho_pristine` (was `/tmp`) and refuses to adopt a
  public tier as pristine without `--adopt-current` (the DAG passes it right
  after a fresh ortho bake), so a rerun can never double-darken.

## 13d. One runner, one area setting (2026-11-30)

**Decision:** a bake is `python3 scripts/bake_theater.py --area S,W,N,E`.

- The area (WGS84) is written into `theaters/<id>.json` together with the
  covering origin-centred regional square `sizeM` (rounded up to 10 km); the
  world origin stays at LJAJ so existing coordinates never move.
- Every baker reads it through `scripts/theatre_cfg.py` (the runner exports
  `FALCON_THEATRE_CONFIG`): regional tiers follow `sizeM`, grids follow target
  texel sizes (`RES_M`: DEM 34 m, land use / rivers / sea 98 m, night map and
  regional ortho 49 m, road SDF capped at 4096), OSM roads + bridges, the
  streamed ortho tiles and the building / street town boxes follow the area.
- Town boxes come from OSM place names (`bake_places.py` ->
  `vipava_places.json`): every city / town in the area without a hand-tuned
  box gets one, so buildings, footprints and streets grow with the area. The
  same file feeds the map / kneeboard labels (curated Vipava entries keep
  their positions; villages only show zoomed in).
- Stage order: places, osm, dem, landuse, ortho, polders, sea, coast
  (coast SDF + DEM conditioning), rivers_carve, water_sdf, roads_sdf,
  buildings, lakes, ortho_tiles, manifest. The DEM is edited in place by
  polders / coast / carve / lake basins / road corridors, so once a stage
  runs every later one runs too.
- The coast SDF stays one 4096^2 texture on the Grado-Piran coast
  (`coastBox` in the config); a bigger box would coarsen the showcase coast,
  so Rijeka / Kvarner need a second coast tier (open item).

First area: 45.29392,13.24216 .. 46.51768,14.68638 (Grado - Ljubljana -
Kranjska Gora / Kamnik Alps - Rijeka), regional square 140 km.

## 14. Tools & Commands Quick Reference

All commands run from the repository root. `python3` is `/usr/bin/python3`
(Python 3.14, `osmium` 4.3.2 + Pillow; no `numpy`).

### Build the terrain

```bash
# One-time / refresh offline OSM cache (gitignored, hundreds of MB)
python3 scripts/osm_pbf.py --status
python3 scripts/osm_pbf.py --download --preset vipava
python3 scripts/osm_pbf.py --download --preset grid500km

# Full theatre DAG (dem -> polders -> rivers -> ortho -> osm -> sea ->
# water_sdf -> roads_sdf -> manifest), resumable via .bake_state markers
python3 scripts/bake_theater.py --config theaters/vipava.json
python3 scripts/bake_theater.py --config theaters/vipava.json --dry-run
python3 scripts/bake_theater.py --config theaters/vipava.json \
    --only roads_sdf,manifest
```

Runtime and tests:

```bash
npm run dev                       # http://127.0.0.1:5173
npm test && npm run build         # 33 headless suites + Vite bundle
```

### Data sources & caches

| Path | Contents | Committed |
| --- | --- | --- |
| `theaters/.bake_cache/osm/` | Geofabrik `.osm.pbf` extracts (Slovenia, NE Italy, + Croatia/Austria for the grid) | **no** — gitignored |
| `theaters/.bake_state/` | Per-stage markers, Overpass tile caches, road/gravel/regional source JSON | yes (except the land-use Overpass cache) |
| `public/media/` | Baked artefacts: DEM, ortho tiers, road/river SDFs, land-use, night map, sea, manifests and `*_meta.json` | yes |

### Baker scripts

| Script | Role |
| --- | --- |
| `scripts/osm_pbf.py` | Download/status for the offline PBF cache; single-pass road extractor used by `bake_road_sdf.py` |
| `scripts/bake_road_sdf.py` | 4096² HD + 4096² regional road SDF (signed edge + tangent + width, gravel flag), DEM corridor flattening, city-night stamp. `--config <theater>`, `--[no-]flatten-dem`, `--[no-]city-hd` |
| `scripts/bake_river_sdf.py` | River/water SDF + lake-basin DEM flattening (`--no-flatten-dem` to skip) |
| `scripts/bake_landuse.py` | Tiled OSM land-use bake to `2048²` HD + `1024²` regional class masks (`--meta`, `--force`, `--area`) |
| `scripts/bake_adriatic_sea.py` | Adriatic sea mask / depth texture (`vipava_sea.png`) |
| `scripts/bake_theater.py` | Resumable orchestrator for the whole DAG; `--config`, `--only`, `--skip`, `--force`, `--dry-run` |
| `scripts/bake_grid_500km.py` | 5 × 5 / 100 km tile orchestrator for the 500 km box; `--dry-run`, `--tile R,C`, `--force`, `--skip-landuse`, `--pace S` |

Supporting one-off bakers in the same DAG: `bake_vipava.py` (DEM),
`bake_vipava_macro.py`, `bake_vipava_ortho.py` + `harmonize_vipava_ortho.py`,
`bake_vipava_osm.py`, `bake_vipava_water.py`, `carve_vipava_rivers.py`,
`fix_grado_polders.py`.

### Interactive tools

| Tool | Use |
| --- | --- |
| `public/road_inspector.html` → `/road_inspector.html` | 2D review of ortho, HD/Reg road SDFs, asphalt vs gravel, bridges, HD/Reg seam, `A1`–`J10` chunks, Final Bake + Towns layers, defect pinning and Markdown export |
| In-game `F9` terrain/colour editor | `src/ui/terrain_editor.js`; saves to `public/media/vipava_edits.json` via the dev middleware (localStorage fallback in a static build) |
