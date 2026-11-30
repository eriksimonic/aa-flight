# 48 — Near ortho tier (I-C38)

A sparse near ortho tier sits between the streamed far HD tiles and the ground. It gives
sharper fields around Ajdovščina / Vipava at low AGL, using cached Esri z15 imagery
re-baked at 3.33 m/px. Only fields get the sharp imagery; forest, rock and urban cover
keep the far tier's look.

## Data

- `scripts/bake_ortho_near.py` writes `public/media/ortho_near/{c}_{r}.jpg` and
  `public/media/vipava_ortho_near.json`.
- Meta: `version 1`, `x0 -25600`, `z0 -16000`, `tileM 3200`, `cols 13`, `rows 10`,
  `tilePx 1024`, `gutterPx 32`, `blendM 1500`, `minField 0.25`, `matchSigmaM 30`,
  `present`, `bytes`. Tile id = `c + r*cols`. Tile entries are `{id, c, r, field}`.
- Field mask (I-C38, nt1b). Each near tile is colour-matched to the far tier, then
  `m = bake_field_mask.field_mask(matched, 3.33 m/px, x0, z0)` is computed from the
  imagery: field = 1 − tree cover, with speckle and local-mean filtering, an OSM urban/rock
  veto, morphology and a 1 px feather. The tile is baked as:

  `out = m * matched + (1 − m) * far_up`

  where `far_up` is the far 8 km tile bicubic-resampled onto the near footprint. Non-field
  pixels therefore show the far tier exactly, and no blocky land-use mask is needed.
- Keep rule. The field fraction is the mean of `m` over the interior (960 px, gutter
  excluded). A tile is kept when that fraction is ≥ `--min-field` (default 0.25). Each
  tile's fraction is printed during the bake and stored as `field`. Tiles that are not kept
  are removed from `ortho_near/` and from the meta. Tiles whose far coverage is incomplete
  are skipped rather than blended with black.
- Debug dumps for the world points (1200, 1600) (tile 8_5) and (5800, 8900) (tile 9_7) go to
  `.temp/tasks/nt1b/`: `*_mask.png`, `*_mask_overlay.png`, `*_far_up.png`, `*_out.png`.
- Colour matching: `near + lowpass(far) − lowpass(near)`, sigma 30 m (validated over
  25–40 m), so near means match the far tier.
- Bake result: 48 tiles, 11,370,041 bytes, minField 0.25.

## Runtime (`src/world/terrain/ortho_tiles.js`)

- The near meta is optional. `ORTHO_NEAR_META_URL` is fetched beside the far meta in
  `view_textures.js`. If it is missing or `orthoNearCompatible()` fails, the tier is
  inert and the far-only path runs unchanged.
- One `DataArrayTexture` (`uOrthoTiles`) holds the far layers first, then the near
  layers: `N*N` far + `K*K` near, with `K = 3`, so 34 layers when near is present.
  `ORTHO_LAYER_SLOTS = 45` is the uniform array size.
- Far layer: `(tx mod N) + N*(tz mod N)`. Near layer:
  `N*N + (tx mod K) + K*(tz mod K)`. The near window is centred on the camera tile with
  `tx0 = cx - 1`.
- Uploads are one per frame, far before near. `busy()` includes near. Queued keys are far
  id and `-2 - id` for near.

## Shader (`src/world/terrain/shaders/`)

- `fragment_pars.glsl.js` declares `uOrthoTileId[45]`, `uOrthoTileFade[45]` and the
  `uOrthoNear*` uniforms, including `uOrthoNearLanduseMask`.
- `albedo/base.glsl.js` computes the near weight:
  `nearW = footW * nWinW * nOk * cultM * luGate * strength`.
  - `footW = 1 - smoothstep(fpLo, fpHi, footprint)`. Footprint is
    `max(length(dFdx(terrP)), length(dFdy(terrP)))` in metres per pixel. Fine detail
    fades out as the footprint grows.
  - `nWinW = smoothstep(0, 300, …)` is the tile-window fade.
  - `cultMRaw = smoothstep(maskLo, maskHi, luTex.r) * (1 - clamp(g+b+a, 0, 1))` is the old
    land-use gate. `cultM = mix(1.0, cultMRaw, landuseMask)`, so by default the gate is off
    and the baked field mask alone decides where near imagery shows. `luGate` is kept.
- `albedo/ortho.glsl.js` samples with `textureGrad` and tile gradients scaled by
  `exp2(distMipBias * 0.85)`, using the same shimmer convention as the far HD tile.

## Tunables (`src/core/tunables.js`, group `ortho.near`)

| id | default | range | step |
|---|---|---|---|
| `ortho.near.enabled` | 1 | 0–1 | 1 |
| `ortho.near.fpLo` | 3.5 | 0.5–30 | 0.1 |
| `ortho.near.fpHi` | 9 | 0.5–40 | 0.1 |
| `ortho.near.strength` | 1 | 0–1 | 0.01 |
| `ortho.near.maskLo` | 0.10 | 0–1 | 0.01 |
| `ortho.near.maskHi` | 0.16 | 0–1 | 0.01 |
| `ortho.near.landuseMask` | 0 | 0–1 | 0.01 |

`maskLo`/`maskHi` only matter when `landuseMask` is above 0. `landuseMask = 1` restores
the old land-use gate on top of the field mask. The defaults and ranges for these knobs
are the worker's choices, not values from the brief. The user should set final values in
the tune panel and save them.

Note: the footprint fade is written as `1 - smoothstep(fpLo, fpHi, …)`, not
`smoothstep(fpHi, fpLo, …)`. GLSL leaves the latter undefined when edge0 ≥ edge1.

## Tests

`tests/ortho_near_test.mjs`, appended to the `npm test` script. Covers tunable defaults
(including `landuseMask = 0`), uniform sizing, meta compatibility, inert-when-absent, layer
toroidality, the near window, and the bundled meta. The fixture uses `field:` tile entries.

## Open items

- The field mask is verified only by the overlay and crop dumps in `.temp/tasks/nt1b/`.
  Visual verification in game (screenshots at low AGL) has not been done.
- The landuse row convention (row 0 = zMin) is assumed and not yet verified visually.
