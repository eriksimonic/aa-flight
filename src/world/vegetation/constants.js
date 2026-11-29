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

// sRGB hexes, linearised at placement time. Sun-baked Mediterranean yellow-olive
// / dry oak / golden sage / dusty olive-brown: dry-summer canopies read warm and
// low-saturation up close instead of cartoon mid-green; deep Alpine spruce and
// dark Mediterranean pine stay dark and slightly warm for the conifer belt.
export const BROADLEAF_COLORS = [0x6b6a37, 0x5c6032, 0x4f5634, 0x7a7040, 0x826f44];

export const CONIFER_COLORS = [0x354430, 0x3e4b34, 0x2c392a, 0x444b33];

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
