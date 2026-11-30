// Node-only acceptance test for the treeline (no trees above ~1500 m).
// Run: node tests/treeline_test.mjs
//
// Drives VegetationSystem._sampleCell directly over a synthetic height field
// (a mock DEM installed through setActiveDEM), so no DOM or WebGL is needed.
//   1. The treeline constants have their specified values.
//   2. A plane at 800 m is forested.
//   3. A plane at 1700 m has no trees at all (conifer ramp ends at 1550 + 90 m jitter).
//   4. A 1000 -> 1800 m slope thins out across the ramp and is empty above ~1640 m,
//      and conifers in the ramp are stunted.
//   5. Generation is deterministic (two runs are bit-identical).
//   6. Lowland output is unchanged: with the treeline disabled a 300 m plane and
//      the 1000 m-and-below part of the slope produce identical trees.
//   7. The treeline only removes stems: every tree kept on the slope exists at the
//      same position in the treeline-free run, and nothing below 1100 m is lost.
//   8. Broadleaf stops on its own, lower ramp: a 1450 m plane has no broadleaf.

import assert from 'node:assert/strict';
import { VegetationSystem } from '../src/world/vegetation.js';
import { setActiveDEM, setCustomAirports } from '../src/world/terrain.js';
import {
  TREELINE_START_M,
  TREELINE_END_M,
  TREELINE_JITTER_M,
  BROADLEAF_TREELINE_START_M,
  BROADLEAF_TREELINE_END_M,
} from '../src/world/vegetation/constants.js';
import { QUALITY } from '../src/config.js';

const failures = [];
let checks = 0;

function check(cond, msg) {
  checks++;
  try {
    assert.ok(cond, msg);
  } catch (err) {
    failures.push(msg);
  }
}

function checkEqual(actual, expected, msg) {
  checks++;
  try {
    assert.equal(actual, expected, `${msg} (expected ${expected}, got ${actual})`);
  } catch (err) {
    failures.push(`${msg} (expected ${expected}, got ${actual})`);
  }
}

const TREE_STRIDE = 13;
const CELL = 95;
// Cell window: about 4.9 km square around the origin.
const CX0 = -26;
const CX1 = 26;

const PLANE = (h) => () => h;
// 1000 m at x = -2400, 1800 m at x = +2400.
const SLOPE = (x) => 1000 + (x + 2400) / 6;

/**
 * Sample every cell in the window on terrain `H`. `treeline` optionally
 * overrides the ramp on the instance (tests only); null keeps the defaults.
 * Returns a flat array of tree records.
 */
// An empty list would fall back to the procedural airport grid, which flattens
// pads near the origin. One airport 1,000 km away keeps the window airport-free.
const NO_AIRPORT_NEARBY = [{ id: 'TEST', x: 1e6, z: 1e6, elevation: 0, length: 2000 }];

function grow(H, treeline = null) {
  setActiveDEM({ sampleWithFallback: (x, z) => ({ height: H(x, z), weight: 1 }) });
  setCustomAirports(NO_AIRPORT_NEARBY);
  try {
    const sys = new VegetationSystem(null, QUALITY.high);
    if (treeline) sys._treeline = treeline;
    const trees = [];
    for (let cx = CX0; cx < CX1; cx++) {
      for (let cz = CX0; cz < CX1; cz++) {
        const packed = sys._sampleCell(cx, cz);
        if (!packed) continue;
        const baseX = cx * CELL + CELL * 0.5;
        const baseZ = cz * CELL + CELL * 0.5;
        for (let t = 0; t < packed.length; t += TREE_STRIDE) {
          trees.push({
            x: baseX + packed[t],
            z: baseZ + packed[t + 1],
            y: packed[t + 2],
            conifer: packed[t + 9] > 0.5,
            crownH: packed[t + 6],
            raw: packed.subarray(t, t + TREE_STRIDE),
          });
        }
      }
    }
    sys.dispose?.();
    return trees;
  } finally {
    setActiveDEM(null);
    setCustomAirports(null);
  }
}

// A ramp that never bites: every stem keeps with probability 1.
const TREELINE_OFF = {
  start: 1e9,
  end: 1e9 + 1,
  jitter: 0,
  broadStart: 1e9,
  broadEnd: 1e9 + 1,
};

const keyOf = (t) => `${t.x}|${t.z}|${t.y}`;
const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
const inBand = (trees, lo, hi) => trees.filter((t) => t.y >= lo && t.y < hi);

// ------------------------------------------------------------ 1. constants
checkEqual(TREELINE_START_M, 1350, 'TREELINE_START_M');
checkEqual(TREELINE_END_M, 1550, 'TREELINE_END_M');
checkEqual(TREELINE_JITTER_M, 90, 'TREELINE_JITTER_M');
checkEqual(BROADLEAF_TREELINE_START_M, 1250, 'BROADLEAF_TREELINE_START_M');
checkEqual(BROADLEAF_TREELINE_END_M, 1350, 'BROADLEAF_TREELINE_END_M');

// ------------------------------------------------------------- 2. lowland
const forest800 = grow(PLANE(800));
check(forest800.length > 0, `a plane at 800 m must have trees (got ${forest800.length})`);
check(forest800.every((t) => t.y === 800), 'plane tree heights must be the plane height');

// ------------------------------------------------------- 3. above treeline
const alpine1700 = grow(PLANE(1700));
checkEqual(alpine1700.length, 0, 'a plane at 1700 m must have zero trees');

// ------------------------------------------------------------ 4. slope ramp
const slope = grow(SLOPE);
const low = inBand(slope, 1000, 1100);
const ramp = inBand(slope, 1450, 1550);
check(low.length > 0, `slope must have trees at 1000-1100 m (got ${low.length})`);
check(ramp.length < low.length, `tree count must fall across the ramp (1450-1550 m: ${ramp.length}, 1000-1100 m: ${low.length})`);
const aboveRamp = slope.filter((t) => t.y > TREELINE_END_M + TREELINE_JITTER_M);
checkEqual(aboveRamp.length, 0, 'no tree may stand above TREELINE_END_M + jitter');

const conifLow = low.filter((t) => t.conifer);
const conifRamp = ramp.filter((t) => t.conifer);
check(conifLow.length > 0 && conifRamp.length > 0, 'slope must have conifers in both the low band and the ramp');
if (conifLow.length && conifRamp.length) {
  check(mean(conifRamp.map((t) => t.crownH)) < mean(conifLow.map((t) => t.crownH)),
    'conifers inside the ramp must be stunted (mean crown height lower than below the treeline)');
}

// ----------------------------------------------------------- 5. determinism
const slopeAgain = grow(SLOPE);
let identical = slopeAgain.length === slope.length;
for (let i = 0; identical && i < slope.length; i++) {
  const a = slope[i].raw;
  const b = slopeAgain[i].raw;
  for (let k = 0; k < TREE_STRIDE; k++) {
    if (a[k] !== b[k]) {
      identical = false;
      break;
    }
  }
}
check(identical, 'two runs over the same slope must produce identical trees');

// ----------------------------------------------- 6. lowland is unchanged
const plane300 = grow(PLANE(300));
const plane300Off = grow(PLANE(300), TREELINE_OFF);
let plane300Same = plane300.length === plane300Off.length && plane300.length > 0;
for (let i = 0; plane300Same && i < plane300.length; i++) {
  for (let k = 0; k < TREE_STRIDE; k++) {
    if (plane300[i].raw[k] !== plane300Off[i].raw[k]) {
      plane300Same = false;
      break;
    }
  }
}
check(plane300Same, 'a 300 m plane must be bit-identical with and without the treeline');

const slopeOff = grow(SLOPE, TREELINE_OFF);
const slopeLowDefault = slope.filter((t) => t.y < 1100).map(keyOf).sort();
const slopeLowOff = slopeOff.filter((t) => t.y < 1100).map(keyOf).sort();
checkEqual(slopeLowDefault.length, slopeLowOff.length, 'trees below 1100 m must be kept by the treeline');
check(slopeLowDefault.every((k, i) => k === slopeLowOff[i]),
  'trees below 1100 m must be identical in position and height to the treeline-free run');

// -------------------------------------------- 7. treeline only removes stems
const offKeys = new Set(slopeOff.map(keyOf));
check(slope.every((t) => offKeys.has(keyOf(t))),
  'every tree kept by the treeline must exist at the same place in the treeline-free run');
check(slope.length < slopeOff.length,
  `the treeline must remove some trees on the slope (${slope.length} kept of ${slopeOff.length})`);

// --------------------------------------------------- 8. broadleaf ramp
const plane1450 = grow(PLANE(1450));
checkEqual(plane1450.filter((t) => !t.conifer).length, 0, 'a 1450 m plane must have no broadleaf');
check(plane1450.some((t) => t.conifer), 'a 1450 m plane should still carry some (stunted) conifers');

// ------------------------------------------------------------------ result
if (failures.length) {
  console.error(`\n${failures.length} of ${checks} treeline checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(`all ${checks} treeline checks passed`);
