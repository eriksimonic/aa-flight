# 47 — Field parcel map (I-A42)

Status: bake and test landed; runtime use not wired yet.

## What it is

`public/media/vipava_parcels.png` is a 512×512 RGBA8 map over a 1600 m square window
(x 4850–6450, z 7600–9200, row 0 = north edge, column 0 = west edge). It is baked from the
local Esri World Imagery z15 cache by `scripts/bake_parcels.py`. The sidecar
`vipava_parcels_meta.json` holds the window, channel layout, calibration values, the five
labelled marks, and per-parcel stats.

## Channels

| Ch | Meaning |
|---|---|
| R | parcel variant hash 1..255 (0 = no parcel) |
| G | class: 0 none, 64 green, 128 ripe/ploughed bare, 255 open land, unclassed |
| B | distance to parcel edge, 0..16 m mapped to 0..255 |
| A | major-axis bearing, degrees clockwise from north mod 180, mapped to 0..255 |

## Method

1. Read the cached z15 tiles (never downloads; resolves the cache in the worktree first, then
   the main checkout via `git rev-parse --git-common-dir`). Native grid ≈ 3.3 m/px, 482² px.
2. Gaussian blur 1.2. Boundaries: luminance gradient and colour jump (EDGE_T 9, COL_T 22).
3. Open-land mask from `public/media/vipava_landuse_hd.png`: texels with urban (A ≥ 96) or
   rock (B ≥ 96) are excluded from segmentation.
4. 4-connected labelling, MIN_PX 60 native px (~0.07 ha).
5. Leak control: components above 4 ha are re-split recursively (3 levels) with thresholds
   scaled by 0.75 per level.
6. Class from interior-sampled features (pixels ≥ 3 px from the edge): green if exG > 0.04 and
   (G−R)/sum > 0.02; ripe/ploughed if (R−B)/sum > 0.04 and luminance > 85; dark (< 55) = none;
   otherwise unclassed.
7. Orientation from second moments; edge distance by BFS inside each parcel.

## Calibration (honest status)

The five labelled marks are the only calibration set. Thresholds were chosen by hand from the
mark features, not fitted. Result on the marks:

| Mark | Label | Baked class | Note |
|---|---|---|---|
| 1 | ripe | ripe | 3.5k m² parcel |
| 2 | ripe | ripe | 21.5k m² parcel; large, may include neighbouring field |
| 3 | ripe | ripe | 6.4k m² parcel |
| 4 | ripe | **green** | 31k m² parcel; exG 0.19 — known miss |
| 5 | green | green | 26k m² parcel |

Agreement 4/5. Mark 4 was not forced to match: the feature is clearly green in the imagery
(exG 0.19), so a threshold change to catch it would be overfitting five points.

## Window overlays

- `.temp/tasks/fp2/overlay_podraga.png`: field structure reads well; ripe (orange) and
  green fields separate visually across most of the window. Marks are labelled.
- `.temp/tasks/fp2/overlay_podnanos.png`: 200 parcels, mostly open land; urban and forest
  edges are handled by the open-land mask.
- `.temp/tasks/fp2/overlay_ajdovscina.png`: **not a flat-field window.** The centre is the
  town of Ajdovščina; only 33% of texels pass the open-land mask, and the overlay shows
  almost no parcels in the built-up area, as intended. Use a valley-floor window for flat
  field checks.

## Numbers (Podraga window)

- 189 parcels: green 84, ripe 82, unclassed 2, none 21 (none = dark pixels, mostly woodland).
- Area median 3 013 m², p10 935 m², p90 19 474 m².
- Run time: about 0.3 s per window, 1.0 s for all three; PNG 73 KB, meta 17 KB.
- 8 components exceeded the 4 ha cap; 0 remained over the cap after re-splitting in Podraga.

## Known limits

- Leaks remain: some large green parcels (mark 4 region) are likely merged fields.
- Five labels are a small calibration set; class boundaries are not general.
- The land-use mask is 19.5 m/texel, so it only removes large urban/rock blocks.
- Forest is not a hard mask: mark 5 sits on forest overlap.

## Tests

`tests/parcels_test.mjs` (in the `npm test` chain) checks the PNG container (512², RGBA8,
inflated length), filter-decoded channel values (G in {0, 64, 128, 255}; R = 0 implies
G = B = 0; edge distance reaches the interior), and meta consistency (five marks, all inside
the window).

## Related

- Planned consumer: generated fill variants per parcel (design in I-A42 notes, not implemented here).
- `scripts/bake_vipava_ortho.py` — projection constants, replicated here on purpose.
