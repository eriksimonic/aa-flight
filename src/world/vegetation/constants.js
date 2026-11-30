// Exported tuning constants, private constants, shared scratch objects and radial-bucket constants.
// Split from vegetation.js (pure move, no behaviour change).

import * as THREE from 'three';

// Trees within this horizontal distance of the camera land in a near pool and
// keep their shadow + trunk; everything further away gets the far LOD. 2,400 m
// covers the sun shadow box corner (1,980 m) plus most of the 360 m rebuild
// step (PERF-01).
export const VEG_NEAR_R = 2400;

// Per-cell sampling grid (PKT-11). Cell content is a pure function of `(cx, cz)`
// on this spacing, which is what makes the cache in `_cellCache` exact.
export const VEG_CELL = 95;

// Hard bound on the deterministic per-cell cache. A walk covers about 20,500
// cells, and the radius prune below keeps the steady-state set near the streamed
// neighborhood, so this only bites on very long teleports.
export const MAX_CELL_CACHE = 40000;

// Coarse water-mask spatial hash: 500 m cells index every lake AABB and river
// micro-segment, so `VegetationSystem.isWater()` only tests the handful of
// features crossing the queried cell. 6 m is the shoreline margin every tree
// must keep clear (crown trunks included), and river ways are cut into 200 m
// pieces so a long straight OSM reach registers only the cells it crosses.
export const WATER_GRID_CELL = 500;

export const WATER_SHORE_MARGIN = 6;

export const RIVER_WATER_STEP_M = 200;

// Strict 3D surface exclusion. Every stem must clear a feature by these
// margins, measured from the feature EDGE (half-width for a road/river
// centreline), and the trunk is additionally pushed out by its own crown
// radius so no canopy ever overhangs asphalt or hangs over open water:
//   * roads  -- halfWidth + 4.5 m from the centreline (+ crown radius);
//   * rivers -- halfWidth + 6 m from the centreline (>= the required 5 m);
//   * lakes  -- 6 m outside the shoreline ring (+ baked SDF bank margin);
//   * sea    -- y <= 1.5 m or an active baked sea-mask texel.
export const ROAD_SHOULDER_MARGIN = 4.5;

export const WATER_BANK_MARGIN = 5.0;

export const SEA_MAX_TREE_Y = 1.5;

// Treeline. Conifer density ramps from full at TREELINE_START_M to zero at
// TREELINE_END_M, measured on a ground height jittered by up to
// +/- TREELINE_JITTER_M (smooth ~300 m value noise, so the edge is ragged
// rather than a contour). Conifers inside the ramp (keep < 0.6) are stunted to
// 45..100 % of their height. Broadleaf (beech) ends lower, on its own ramp.
export const TREELINE_START_M = 1350;

export const TREELINE_END_M = 1550;

export const TREELINE_JITTER_M = 90;

export const BROADLEAF_TREELINE_START_M = 1250;

export const BROADLEAF_TREELINE_END_M = 1350;

export const TREELINE_STUNT_KEEP = 0.6;

export const TREELINE_STUNT_MIN = 0.45;

// Conservative upper bound on any emitted crown radius (conifer crownW tops
// out at ~11 m, broadleaf at ~7.3 m). Only used to size the road-mask spatial
// hash; the per-stem test uses the exact crown width.
export const ROAD_CROWN_MARGIN = 8.0;

// A raster texel only counts as a carriageway / channel above this full width.
// Below it the bake has no feature there (the neutral A channel is 0).
export const ROAD_MIN_WIDTH_M = 1.5;

export const RIVER_MIN_WIDTH_M = 1.0;

// Sea mask alpha (0..255) at/above which a texel is open water.
export const SEA_MASK_ALPHA = 51; // 0.2 * 255

// Projected-size fade. A tree's on-screen height in pixels is
//   hPx = treeHeightM / (dist * 2 * tan(fov / 2)) * viewportHeightPx
// and the vertex shader scales it toward its base: fully visible at
// VEG_FADE_PX_FULL, gone (scale 0) at VEG_FADE_PX_GONE, smoothstep between.
// Sub-pixel crowns only add speckle/aliasing; the terrain fur carries the forest.
export const VEG_FADE_PX_FULL = 10.0; // user: distant trees add nothing over the terrain forest shading

export const VEG_FADE_PX_GONE = 4.0;

// Default camera / viewport used until the caller reports real values.
export const VEG_DEFAULT_FOV_DEG = 60;

export const VEG_DEFAULT_VIEWPORT_PX = 1080;

// Trunk instances carry trunkH (~0.22-0.42 of the tree), not the tree height,
// so bark fades on trunkH * this factor (its owning tree's height estimate).
export const VEG_BARK_TO_TREE_H = 3.0;

// Per-tree cache payload, packed into one Float32Array:
//   [0] dx (cell-relative)   [1] dz (cell-relative)   [2] y
//   [3] crownY               [4] trunkH               [5] trunk thickness
//   [6] crownH               [7] crownW               [8] rotation
//   [9] species (1 conifer)  [10..12] linear rgb
// Positions are stored relative to the cell centre so Float32 keeps sub-mm
// precision; the instance matrices themselves are Float32 anyway.
export const TREE_STRIDE = 13;

// Collision-free signed cell key: `(cx, cz)` are biased into [0, 2^21) and
// packed into one safe integer (exact while |cx|, |cz| < 2^20 cells ~ 99,600 km).
export const CELL_KEY_BIAS = 1 << 20;

export const CELL_KEY_SPAN = 1 << 21;

export const _m = new THREE.Matrix4();

export const _p = new THREE.Vector3();

export const _q = new THREE.Quaternion();

export const _s = new THREE.Vector3();

export const _e = new THREE.Euler();

export const _c = new THREE.Color();

export const _fwd = new THREE.Vector3();

// sRGB hexes, linearised ONCE by THREE.Color.setHex at placement time (do not
// chain convertSRGBToLinear again: that crushed albedo to ~0.003-0.04 and made
// crowns render black). Target linear albedo ~0.04-0.15: deep summer-green
// broadleaf canopies and dark spruce / pine conifers, sunlit mid-dark green.
export const BROADLEAF_COLORS = [0x4d6a2e, 0x587a35, 0x46603a, 0x5e7538, 0x6a7a3c];

export const CONIFER_COLORS = [0x3f5a3a, 0x486a40, 0x34503a, 0x4f6640];

// ---------------------------------------------------------------------------
// Radial walk buckets
// ---------------------------------------------------------------------------
// The rebuild walk sorts cells by a *score* (horizontal distance, plus an
// out-of-FOV penalty behind the camera) and emits them nearest-first. The score
// is quantised into VEG_BUCKET_M buckets so the cut-off at `treeLimit` can only
// ever land inside the single outermost bucket; every cell in an earlier bucket
// is emitted before any cell in a later one, which is what makes the forest
// stable under camera movement (no popping). Width matches
// (treeRadius 6,800 + cell + 2,600 max penalty) / 128 ~= 75 m, so the outermost
// bucket never overflows.
export const VEG_BUCKETS = 128;

export const VEG_BUCKET_M = 75;

// Ordering pack: `bucket * CELL_KEY_AREA + cellKey(cx, cz)` is a single exact
// float64 (bucket < 128 => value < 128 * 2^42 = 2^49 < 2^53) that sorts
// bucket-major and, inside a bucket, by the camera-independent world cell key.
export const CELL_KEY_AREA = CELL_KEY_SPAN * CELL_KEY_SPAN;
