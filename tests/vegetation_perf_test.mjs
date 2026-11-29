// Node-only acceptance test for PKT-01 (PERF-01, PERF-02, PERF-05, PERF-06) and
// PKT-11 (PERF-10).
// Run: node tests/vegetation_perf_test.mjs
//
// Verifies, headlessly (no DOM, no WebGL):
//   1. The near broadleaf canopy is welded: <= 168 vertices, 320 tris.
//   2. The far broadleaf canopy is the low-poly 4-lobe crown: 80 tris.
//   3. VegetationSystem(null, QUALITY.high) + rebuild() runs without a DOM.
//   4. Total + species counts match the radial nearest-first walk
//      (18,000 trees at (0, 500, 0), broadleaf + conifer split, and the exact
//      same forest on every repeated rebuild).
//   5. Every near instance is within VEG_NEAR_R of the camera, every far
//      instance is beyond it.
//   6. Trunks exist only under near crowns.
//   7. Near crowns cast shadows, far crowns and trunks do not.
//   8. instanceMatrix upload ranges cover count * 16 floats, not the pool.
//   9. The per-cell cache replays bit-identical instance matrices at the same
//      camera with zero terrainHeight calls, samples < 25% of a cold rebuild
//      after a 400 m move, and never exceeds MAX_CELL_CACHE.
//  10. Line-of-sight stability: flying forward never despawns a tree ahead of
//      the camera, and rotating in place never triggers a rebuild.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { VegetationSystem, VEG_NEAR_R, MAX_CELL_CACHE, ROAD_SHOULDER_MARGIN, WATER_BANK_MARGIN, SEA_MAX_TREE_Y } from '../src/world/vegetation.js';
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

// ------------------------------------------------------- snapshot helpers
const MESHES = ['trunks', 'leavesNear', 'leavesFar', 'conifersNear', 'conifersFar'];
const CROWN_POOLS = ['leavesNear', 'leavesFar', 'conifersNear', 'conifersFar'];

/** Deep copy of the live instance data of all five pools. */
function snapshotInstances(s) {
  const out = {};
  for (const name of MESHES) {
    const mesh = s[name];
    out[name] = {
      count: mesh.count,
      matrix: mesh.instanceMatrix.array.slice(0, mesh.count * 16),
      color: mesh.instanceColor ? mesh.instanceColor.array.slice(0, mesh.count * 3) : null,
    };
  }
  return out;
}

/** First differing element between two snapshots, or '' when bit-identical. */
function firstDifference(a, b) {
  for (const name of MESHES) {
    if (a[name].count !== b[name].count) return `${name} count ${a[name].count} != ${b[name].count}`;
    const ma = a[name].matrix;
    for (let i = 0; i < ma.length; i++) {
      if (ma[i] !== b[name].matrix[i]) return `${name} instanceMatrix[${i}] ${ma[i]} != ${b[name].matrix[i]}`;
    }
    const ca = a[name].color;
    const cb = b[name].color;
    if (!ca !== !cb) return `${name} instanceColor presence`;
    if (ca && cb) {
      for (let i = 0; i < ca.length; i++) {
        if (ca[i] !== cb[i]) return `${name} instanceColor[${i}] ${ca[i]} != ${cb[i]}`;
      }
    }
  }
  return '';
}

const _snapM = new THREE.Matrix4();
const _snapV = new THREE.Vector3();

/** Set of every emitted crown position, keyed by rounded (x, z). */
function emittedPositions(s) {
  const keys = new Set();
  for (const name of CROWN_POOLS) {
    const mesh = s[name];
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, _snapM);
      _snapV.setFromMatrixPosition(_snapM);
      keys.add(`${Math.round(_snapV.x)},${Math.round(_snapV.z)}`);
    }
  }
  return keys;
}

/** Stub camera that also answers getWorldDirection (looking straight ahead on -Z). */
function lookCamera(x, y, z, fx = 0, fz = -1) {
  return {
    position: new THREE.Vector3(x, y, z),
    getWorldDirection(target) {
      target.set(fx, 0, fz);
      return target;
    },
  };
}

// ------------------------------------------------------------ 1. no DOM
check(typeof globalThis.document === 'undefined', 'test must run without a DOM');
check(typeof globalThis.window === 'undefined', 'test must run without a window');

// --------------------------------------------------- 2. system + geometry
const sys = new VegetationSystem(null, QUALITY.high);

const nearGeo = sys.leavesNear.geometry;
const farGeo = sys.leavesFar.geometry;

const nearVerts = nearGeo.getAttribute('position').count;
const nearIndices = nearGeo.index ? nearGeo.index.count : 0;
check(nearVerts <= 168, `near canopy must have <= 168 vertices (got ${nearVerts})`);
checkEqual(nearIndices, 960, 'near canopy index count (320 triangles)');
checkEqual(nearIndices / 3, 320, 'near canopy triangle count');

const farVerts = farGeo.getAttribute('position').count;
const farIndices = farGeo.index ? farGeo.index.count : 0;
checkEqual(farIndices, 240, 'far canopy index count (80 triangles)');
checkEqual(farIndices / 3, 80, 'far canopy triangle count');
check(farVerts <= 48, `far canopy must be welded to <= 48 vertices (got ${farVerts})`);
check(nearVerts > farVerts, 'near canopy must be more detailed than the far canopy');

// Conifer geometry is shared by both conifer pools.
check(sys.conifersNear.geometry === sys.conifersFar.geometry, 'conifer pools share one geometry');
check(sys.leavesNear.geometry !== sys.leavesFar.geometry, 'broadleaf pools use different LODs');

// Pool sizes: each pool is sized to the species cap so a live quality switch
// can never overflow.
checkEqual(sys.leavesNear.instanceMatrix.count, sys.broadCap, 'leavesNear pool cap');
checkEqual(sys.leavesFar.instanceMatrix.count, sys.broadCap, 'leavesFar pool cap');
checkEqual(sys.conifersNear.instanceMatrix.count, sys.coniferCap, 'conifersNear pool cap');
checkEqual(sys.conifersFar.instanceMatrix.count, sys.coniferCap, 'conifersFar pool cap');

// Backwards-compatible aliases.
check(sys.leaves === sys.leavesNear, 'this.leaves must alias leavesNear');
check(sys.conifers === sys.conifersNear, 'this.conifers must alias conifersNear');

// Names and parenting: World.setTheater hides vegetation.group, so every pool
// must be a child of it.
checkEqual(sys.leavesNear.name, 'vegetation-leaves-near', 'leavesNear name');
checkEqual(sys.leavesFar.name, 'vegetation-leaves-far', 'leavesFar name');
checkEqual(sys.conifersNear.name, 'vegetation-conifers-near', 'conifersNear name');
checkEqual(sys.conifersFar.name, 'vegetation-conifers-far', 'conifersFar name');
for (const mesh of [sys.trunks, sys.leavesNear, sys.leavesFar, sys.conifersNear, sys.conifersFar]) {
  check(mesh.parent === sys.group, `${mesh.name || 'mesh'} must be a child of this.group`);
  check(mesh.frustumCulled === false, `${mesh.name || 'mesh'} must keep frustumCulled = false`);
}

// Shadow flags.
checkEqual(sys.leavesNear.castShadow, true, 'leavesNear.castShadow');
checkEqual(sys.leavesNear.receiveShadow, true, 'leavesNear.receiveShadow');
checkEqual(sys.conifersNear.castShadow, true, 'conifersNear.castShadow');
checkEqual(sys.conifersNear.receiveShadow, true, 'conifersNear.receiveShadow');
checkEqual(sys.leavesFar.castShadow, false, 'leavesFar.castShadow');
checkEqual(sys.leavesFar.receiveShadow, false, 'leavesFar.receiveShadow');
checkEqual(sys.conifersFar.castShadow, false, 'conifersFar.castShadow');
checkEqual(sys.conifersFar.receiveShadow, false, 'conifersFar.receiveShadow');
checkEqual(sys.trunks.castShadow, false, 'trunks.castShadow');
checkEqual(sys.trunks.receiveShadow, false, 'trunks.receiveShadow');

// ------------------------------------------------ 3. rebuild at (0,500,0)
const camPos = new THREE.Vector3(0, 500, 0);
const camera = { position: camPos };
sys.rebuild(camera);

const nearBroad = sys.leavesNear.count;
const farBroad = sys.leavesFar.count;
const nearConifer = sys.conifersNear.count;
const farConifer = sys.conifersFar.count;
const totalTrees = nearBroad + farBroad + nearConifer + farConifer;

checkEqual(totalTrees, 18000, 'total emitted trees at (0, 500, 0)');
checkEqual(nearBroad + farBroad + nearConifer + farConifer, totalTrees, 'pool counts must sum to the total');
check(nearBroad + farBroad > 0, 'the walk must emit broadleaf trees');
check(nearConifer + farConifer > 0, 'the walk must emit conifer trees');
checkEqual(nearBroad + farBroad + nearConifer + farConifer, 18000, 'broadleaf + conifer counts must sum to 18,000');

// The radial walk is a pure function of the camera position: a repeated rebuild
// must produce the exact same forest, instance for instance.
{
  const first = snapshotInstances(sys);
  sys.rebuild(camera);
  const repeatDiff = firstDifference(first, snapshotInstances(sys));
  check(repeatDiff === '', `repeated rebuilds at the same camera must be bit-identical (${repeatDiff})`);
}

// Near/far split is actually exercised: both rings are populated.
check(nearBroad > 0 && farBroad > 0, 'broadleaf must be split into near and far pools');
check(nearConifer > 0 && farConifer > 0, 'conifer must be split into near and far pools');
check(farBroad > nearBroad, 'most broadleaf trees are far from the camera');

// ------------------------------------------------- 4. distance invariants
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const R2 = VEG_NEAR_R * VEG_NEAR_R;

function instanceDistanceSq(mesh, i) {
  mesh.getMatrixAt(i, _m);
  _v.setFromMatrixPosition(_m);
  const dx = _v.x - camPos.x;
  const dz = _v.z - camPos.z;
  return dx * dx + dz * dz;
}

for (const mesh of [sys.leavesNear, sys.conifersNear]) {
  let worst = 0;
  for (let i = 0; i < mesh.count; i++) worst = Math.max(worst, instanceDistanceSq(mesh, i));
  check(worst <= R2, `${mesh.name}: every instance must be within ${VEG_NEAR_R} m (worst ${Math.sqrt(worst).toFixed(2)} m)`);
}

for (const mesh of [sys.leavesFar, sys.conifersFar]) {
  let closest = Infinity;
  for (let i = 0; i < mesh.count; i++) closest = Math.min(closest, instanceDistanceSq(mesh, i));
  check(closest > R2, `${mesh.name}: every instance must be beyond ${VEG_NEAR_R} m (closest ${Math.sqrt(closest).toFixed(2)} m)`);
}

// ------------------------------------------------------- 5. trunk coverage
checkEqual(sys.trunks.count, sys.leavesNear.count + sys.conifersNear.count, 'trunks exist only under near crowns');
check(sys.trunks.count < totalTrees, 'far trees must not emit trunks');

// ------------------------------------------- 6. partial instance uploads
for (const mesh of [sys.trunks, sys.leavesNear, sys.leavesFar, sys.conifersNear, sys.conifersFar]) {
  const attr = mesh.instanceMatrix;
  const expected = mesh.count * 16;
  const ranges = attr.updateRanges || [];
  check(ranges.length === 1, `${mesh.name}: instanceMatrix must upload exactly one range (got ${ranges.length})`);
  if (ranges.length === 1) {
    checkEqual(ranges[0].start, 0, `${mesh.name}: upload range must start at 0`);
    checkEqual(
      ranges[0].count,
      expected,
      `${mesh.name}: upload range must cover count * 16 floats, not the pool`,
    );
  }
  check(expected < attr.count * 16, `${mesh.name}: upload must be smaller than the full pool`);
  if (mesh.instanceColor) {
    const cr = mesh.instanceColor.updateRanges || [];
    check(cr.length === 1, `${mesh.name}: instanceColor must upload exactly one range`);
    if (cr.length === 1) {
      checkEqual(cr[0].count, mesh.count * 3, `${mesh.name}: colour upload must cover count * 3 floats`);
    }
  }
}

// --------------------------------- 7. update() rebuilds on a 360 m move
{
  const lastX = sys._lastX;
  const lastZ = sys._lastZ;
  // < 360 m: no rebuild.
  const nearCamera = { position: new THREE.Vector3(lastX + 350, 500, lastZ) };
  sys.update(1 / 60, nearCamera, null);
  checkEqual(sys._lastX, lastX, 'update() must not rebuild within 360 m (x)');
  checkEqual(sys._lastZ, lastZ, 'update() must not rebuild within 360 m (z)');

  // > 360 m: rebuild.
  const farCamera = { position: new THREE.Vector3(lastX, 500, lastZ + 5000) };
  sys.update(1 / 60, farCamera, null);
  checkEqual(sys._lastZ, lastZ + 5000, 'update() must rebuild beyond 360 m');
  checkEqual(
    sys.leavesNear.count + sys.leavesFar.count + sys.conifersNear.count + sys.conifersFar.count,
    18000,
    'rebuild after a move keeps the tree count',
  );
}

// ------------------------------------------------------- 8. dispose cleanly
{
  const scene = { added: [], add(o) { this.added.push(o); }, remove(o) { this.added = this.added.filter((x) => x !== o); } };
  const s2 = new VegetationSystem(scene, QUALITY.low);
  checkEqual(scene.added.length, 1, 'constructor adds the group to the scene once');
  s2.rebuild({ position: new THREE.Vector3(125000, 300, -42000) });
  const lowTotal = s2.leavesNear.count + s2.leavesFar.count + s2.conifersNear.count + s2.conifersFar.count;
  check(lowTotal > 0 && lowTotal <= QUALITY.low.treeLimit, `low preset emits within its treeLimit (${lowTotal})`);
  s2.dispose();
  checkEqual(scene.added.length, 0, 'dispose() removes the group from the scene');
  checkEqual(s2.group.children.length, 0, 'dispose() clears the group');
}

// ---------------------------------------- 9. PKT-11 deterministic cell cache
const cacheCam = () => ({ position: new THREE.Vector3(0, 500, 0) });
const movedCam = () => ({ position: new THREE.Vector3(400, 500, 0) });

{
  check(MAX_CELL_CACHE > 0 && MAX_CELL_CACHE <= 40000, `cache bound must be <= 40,000 cells (got ${MAX_CELL_CACHE})`);

  const veg = new VegetationSystem(null, QUALITY.high);

  // Cold rebuild: every accepted stem costs one terrainHeight sample.
  veg.rebuild(cacheCam());
  const coldSamples = veg._heightSamples;
  const coldSnap = snapshotInstances(veg);
  checkEqual(
    veg.leavesNear.count + veg.leavesFar.count + veg.conifersNear.count + veg.conifersFar.count,
    18000,
    'cold rebuild keeps the exact 18,000 tree baseline',
  );
  check(coldSamples >= 18000, `a cold rebuild must sample terrain per tree (got ${coldSamples})`);
  check(veg._cellCache.size > 0, 'the cell cache is populated by a rebuild');
  check(veg._cellCache.size <= MAX_CELL_CACHE, `cache size ${veg._cellCache.size} must respect MAX_CELL_CACHE`);
  let emptyCells = 0;
  for (const entry of veg._cellCache.values()) if (entry === null) emptyCells++;
  check(emptyCells > 0, 'non-wooded cells must be cached as null and skipped for free');

  // Second rebuild, same camera: pure replay, bit-identical, zero samples.
  veg.rebuild(cacheCam());
  checkEqual(veg._heightSamples, 0, 'rebuilding at the same camera must make zero terrainHeight calls');
  const replayDiff = firstDifference(coldSnap, snapshotInstances(veg));
  check(replayDiff === '', `cached replay must be bit-identical to the cold rebuild (${replayDiff})`);

  // Third rebuild, 400 m east: only the new edge cells may be sampled.
  veg.rebuild(movedCam());
  const movedSamples = veg._heightSamples;
  check(
    movedSamples * 4 < coldSamples,
    `a 400 m move must sample < 25% of a cold rebuild (${movedSamples} vs ${coldSamples})`,
  );
  checkEqual(
    veg.leavesNear.count + veg.leavesFar.count + veg.conifersNear.count + veg.conifersFar.count,
    18000,
    'a 400 m move keeps the exact tree baseline',
  );
  const movedSnap = snapshotInstances(veg);
  check(veg._cellCache.size <= MAX_CELL_CACHE, `cache size ${veg._cellCache.size} must respect MAX_CELL_CACHE after a move`);

  // The cache is a memo, not a different code path: a cold rebuild at the moved
  // camera must agree with the warm one instance for instance.
  const fresh = new VegetationSystem(null, QUALITY.high);
  fresh.rebuild(movedCam());
  const freshDiff = firstDifference(movedSnap, snapshotInstances(fresh));
  check(freshDiff === '', `warm cache must match a cold rebuild at (400, 500, 0) (${freshDiff})`);

  // Presets only change treeRadius / treeLimit, never per-cell sampling, so a
  // cached region stays free across a quality switch.
  veg.preset = QUALITY.low;
  veg.rebuild(movedCam());
  checkEqual(veg._heightSamples, 0, 'switching preset must reuse the cached cells');
  check(
    veg.leavesNear.count + veg.leavesFar.count + veg.conifersNear.count + veg.conifersFar.count <= QUALITY.low.treeLimit,
    'switching preset still respects the new treeLimit',
  );
  veg.preset = QUALITY.high;
  veg.rebuild(movedCam());
  checkEqual(veg._heightSamples, 0, 'switching back to high must also reuse the cached cells');

  // Explicit invalidation re-samples and must reproduce the same forest.
  const beforeClear = snapshotInstances(veg);
  veg.clearCellCache();
  checkEqual(veg._cellCache.size, 0, 'clearCellCache() empties the cache');
  veg.rebuild(movedCam());
  check(veg._heightSamples > 0, 'a rebuild after clearCellCache() re-samples terrain');
  const clearedDiff = firstDifference(beforeClear, snapshotInstances(veg));
  check(clearedDiff === '', `a re-sampled rebuild must match the cached one (${clearedDiff})`);

  // A long teleport must not grow the cache without bound.
  veg.rebuild({ position: new THREE.Vector3(120000, 500, -90000) });
  check(veg._cellCache.size <= MAX_CELL_CACHE, `cache size ${veg._cellCache.size} must respect MAX_CELL_CACHE after a teleport`);

  // Species-cap saturation (broadleaf-heavy low ground) must stay deterministic
  // too: the cap picks the crown geometry, never the cached cell record.
  const capped = new VegetationSystem(null, QUALITY.high);
  const cappedCam = () => ({ position: new THREE.Vector3(30000, 300, 0) });
  capped.rebuild(cappedCam());
  const cappedBroad = capped.leavesNear.count + capped.leavesFar.count;
  const cappedConifer = capped.conifersNear.count + capped.conifersFar.count;
  check(cappedBroad <= capped.broadCap, 'broadleaf pool never exceeds its cap');
  check(cappedConifer <= capped.coniferCap, 'conifer pool never exceeds its cap');
  checkEqual(cappedBroad + cappedConifer, 18000, 'a saturated camera still spends the whole tree budget');
  const cappedSnap = snapshotInstances(capped);
  capped.rebuild(cappedCam());
  checkEqual(capped._heightSamples, 0, 'a saturated camera replays from the cache');
  const cappedDiff = firstDifference(cappedSnap, snapshotInstances(capped));
  check(cappedDiff === '', `capped replay must be bit-identical (${cappedDiff})`);
  capped.dispose();

  // dispose() drops the cache together with the geometry.
  veg.dispose();
  checkEqual(veg._cellCache.size, 0, 'dispose() drops the cell cache');
  fresh.dispose();
}

sys.dispose();

// ------------------------------- 10. line-of-sight stability (zero popping)
//
// The aircraft flies forward along -Z. Every tree the pilot can see ahead
// inside the near 360° protection zone (VEG_NEAR_R = 2,400 m) must survive each
// 400 m rebuild untouched: no despawn, no respawn, same (x, z). This is the
// regression guard against the old grid-relative coprime shuffle, which
// re-scrambled the cell order (and therefore the `treeLimit` cut-off) on every
// rebuild, popping trees right in front of the camera.
{
  const los = new VegetationSystem(null, QUALITY.high);
  los.rebuild(lookCamera(0, 500, 0));

  const losTotal = los.leavesNear.count + los.leavesFar.count + los.conifersNear.count + los.conifersFar.count;
  checkEqual(losTotal, 18000, 'the forward-looking camera keeps the 18,000 tree baseline');

  const before = emittedPositions(los);

  // Trees recorded in the 2,500 m cone straight ahead (z < 0, looking -Z).
  let ahead = 0;
  for (const key of before) {
    const [x, z] = key.split(',').map(Number);
    if (z < 0 && Math.hypot(x, z) <= 2500) ahead++;
  }
  check(ahead > 1000, `the camera must be looking at a forested 2,500 m cone ahead (${ahead} trees)`);

  // The subset at [400 .. 2,400] m is the hard case: after a 400 m forward move
  // it sits at [0 .. 2,000] m, i.e. inside the near protection zone.
  const lineOfSight = [];
  for (const key of before) {
    const [x, z] = key.split(',').map(Number);
    const d = Math.hypot(x, z);
    if (z < 0 && d >= 400 && d <= VEG_NEAR_R) lineOfSight.push(key);
  }
  check(lineOfSight.length > 500, `the [400 .. 2,400] m line-of-sight band must be populated (${lineOfSight.length} trees)`);

  // Count of line-of-sight trees missing from `set`, plus a few examples for
  // the failure message.
  function vanished(set) {
    let count = 0;
    const examples = [];
    for (const key of lineOfSight) {
      if (set.has(key)) continue;
      count++;
      if (examples.length < 5) examples.push(key);
    }
    return { count, examples };
  }

  // 400 m forward.
  los.rebuild(lookCamera(0, 500, -400));
  checkEqual(
    los.leavesNear.count + los.leavesFar.count + los.conifersNear.count + los.conifersFar.count,
    18000,
    'the forward-looking camera keeps the tree budget after a 400 m move',
  );
  const at400 = vanished(emittedPositions(los));
  checkEqual(at400.count, 0, `no line-of-sight tree may despawn after a 400 m forward move (lost: ${at400.examples.join(' ')})`);

  // Another 400 m forward: the same original trees are now up to 800 m behind.
  los.rebuild(lookCamera(0, 500, -800));
  checkEqual(
    los.leavesNear.count + los.leavesFar.count + los.conifersNear.count + los.conifersFar.count,
    18000,
    'the forward-looking camera keeps the tree budget after an 800 m move',
  );
  const at800 = vanished(emittedPositions(los));
  checkEqual(at800.count, 0, `no line-of-sight tree may despawn after an 800 m forward move (lost: ${at800.examples.join(' ')})`);

  // Rotating in place must never rebuild: that is the other half of the flicker.
  let rebuilds = 0;
  const realRebuild = los.rebuild.bind(los);
  los.rebuild = (cam) => {
    rebuilds++;
    return realRebuild(cam);
  };
  los.update(1 / 60, lookCamera(0, 500, -800), null); // same spot, same heading
  los.update(1 / 60, lookCamera(0, 500, -800, 1, 0), null); // same spot, 90° yaw
  checkEqual(rebuilds, 0, 'rotating the camera in place must never trigger a rebuild');
  checkEqual(los._lastZ, -800, 'a rotation must not move the last rebuild position');

  // ... but a > 360 m translation still rebuilds.
  los.update(1 / 60, lookCamera(0, 500, -400, 1, 0), null);
  checkEqual(rebuilds, 1, 'a > 360 m translation must rebuild exactly once');

  // The walk is direction-aware but still camera-position deterministic.
  const yawSnap = snapshotInstances(los);
  los.rebuild(lookCamera(0, 500, -400, 1, 0));
  checkEqual(los._heightSamples, 0, 'a repeat rebuild from the cache samples no terrain');
  const yawDiff = firstDifference(yawSnap, snapshotInstances(los));
  check(yawDiff === '', `a repeat rebuild with the same heading must be bit-identical (${yawDiff})`);

  // A different heading may re-prioritise the far field, but it must never punch
  // a hole in the near zone: everything within VEG_NEAR_R survives a 90° yaw.
  const nearBefore = [];
  for (const key of emittedPositions(los)) {
    const [x, z] = key.split(',').map(Number);
    if (Math.hypot(x - 0, z + 400) <= VEG_NEAR_R) nearBefore.push(key);
  }
  los.rebuild(lookCamera(0, 500, -400, 0, 1)); // look backwards
  const nearAfter = emittedPositions(los);
  let nearLost = 0;
  for (const key of nearBefore) if (!nearAfter.has(key)) nearLost++;
  checkEqual(nearLost, 0, 'every tree within the near protection zone must survive a 180° turn');

  los.dispose();
}

// ---------------------------- 11. All-Water-in-Terrain tree exclusion
//
// The baked Vipava extract is installed with `setWaterData()`, which must keep
// every tree out of every lake bed (Vogrscek) and river channel, including the
// 6 m shoreline margin, without disturbing the deterministic 18,000 baseline.
{
  const here = dirname(fileURLToPath(import.meta.url));
  const raw = JSON.parse(readFileSync(
    join(here, '..', 'public', 'media', 'vipava_water.json'), 'utf8'));

  const insideRing = (x, z, pts) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0];
      const zi = pts[i][1];
      const xj = pts[j][0];
      const zj = pts[j][1];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };

  const ringDistance = (x, z, pts) => {
    let best = Infinity;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const ax = pts[j][0];
      const az = pts[j][1];
      const bx = pts[i][0];
      const bz = pts[i][1];
      const dx = bx - ax;
      const dz = bz - az;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      best = Math.min(best, Math.hypot(x - (ax + t * dx), z - (az + t * dz)));
    }
    return best;
  };

  // Locate Vogrscek: the OSM ring whose centroid is nearest (-11645, -2041).
  let lake = null;
  let lakeCX = 0;
  let lakeCZ = 0;
  let lakeDist = Infinity;
  for (const ring of raw.lakes) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    let sx = 0;
    let sz = 0;
    for (const p of ring) { sx += p[0]; sz += p[1]; }
    const cx = sx / ring.length;
    const cz = sz / ring.length;
    const d = Math.hypot(cx + 11645, cz + 2041);
    if (d < lakeDist) { lakeDist = d; lake = ring; lakeCX = cx; lakeCZ = cz; }
  }
  check(!!lake && lakeDist < 100, `Vogrscek polygon found (dist ${lakeDist.toFixed(1)} m)`);

  const watermark = { rivers: raw.rivers, lakes: raw.lakes };
  const lakeCam = () => ({ position: new THREE.Vector3(lakeCX, 500, lakeCZ) });
  const _wm = new THREE.Matrix4();
  const _wv = new THREE.Vector3();

  /** Count emitted crowns (near + far, both species) passing `predicate`. */
  function countCrowns(system, predicate) {
    let n = 0;
    for (const name of CROWN_POOLS) {
      const mesh = system[name];
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, _wm);
        _wv.setFromMatrixPosition(_wm);
        if (predicate(_wv.x, _wv.z)) n++;
      }
    }
    return n;
  }

  // Baseline without the mask: trees really do grow on the Vogrscek bed, which
  // proves the exclusion check below is not vacuous.
  const dryLake = new VegetationSystem(null, QUALITY.high);
  dryLake.rebuild(lakeCam());
  const baselineInLake = countCrowns(dryLake, (x, z) => insideRing(x, z, lake));
  check(baselineInLake > 0,
    `baseline must plant trees on the Vogrscek bed (${baselineInLake})`);
  dryLake.dispose();

  // With the mask installed: zero crowns inside the lake, zero within 6 m of
  // the shoreline, and the deterministic walk still spends the whole budget.
  const wetLake = new VegetationSystem(null, QUALITY.high);
  wetLake.setWaterData(watermark);
  check(wetLake.isWater(lakeCX, lakeCZ), 'isWater() reports the Vogrscek centre as water');
  check(!wetLake.isWater(123456, -98765), 'isWater() stays false far outside the extract');
  check(wetLake._waterStats.lakes === raw.lakes.length,
    `every lake polygon is indexed (${wetLake._waterStats.lakes}/${raw.lakes.length})`);
  check(wetLake._waterStats.riverSegments > 0, 'river segments are indexed');

  wetLake.rebuild(lakeCam());
  const inLake = countCrowns(wetLake, (x, z) => insideRing(x, z, lake));
  checkEqual(inLake, 0, `no tree may spawn inside the Vogrscek lake bed (${inLake})`);
  const nearShore = countCrowns(
    wetLake, (x, z) => ringDistance(x, z, lake) <= 6);
  checkEqual(nearShore, 0, `no tree may spawn within 6 m of the Vogrscek shoreline (${nearShore})`);
  const wetTotal = wetLake.leavesNear.count + wetLake.leavesFar.count
    + wetLake.conifersNear.count + wetLake.conifersFar.count;
  checkEqual(wetTotal, 18000, 'water exclusion keeps the 18,000 tree budget');
  check(wetLake._cellCache.size > 0, 'water-aware cells are cached');

  // Determinism: same camera, same mask => bit-identical replay from cache.
  const wetSnap = snapshotInstances(wetLake);
  wetLake.rebuild(lakeCam());
  checkEqual(wetLake._heightSamples, 0, 'water-aware rebuild replays from the cache');
  const wetDiff = firstDifference(wetSnap, snapshotInstances(wetLake));
  check(wetDiff === '', `water-aware replay must be bit-identical (${wetDiff})`);

  // Clearing the mask restores the dry walk exactly.
  wetLake.setWaterData(null);
  checkEqual(wetLake.isWater(lakeCX, lakeCZ), false, 'setWaterData(null) clears the mask');
  wetLake.rebuild(lakeCam());
  checkEqual(
    countCrowns(wetLake, (x, z) => insideRing(x, z, lake)),
    baselineInLake,
    'clearing the mask restores the baseline lake-bed forest',
  );
  wetLake.dispose();

  // River channels: a synthetic 20 m wide reach through the forested flats at
  // (30000, 0) must remove every crown inside halfWidth + 6 m.
  const riverCam = () => ({ position: new THREE.Vector3(30000, 300, 0) });
  const inRiverBand = (x, z) => Math.abs(x - 30000) <= 16 && Math.abs(z) <= 3000;

  const dryRiver = new VegetationSystem(null, QUALITY.high);
  dryRiver.rebuild(riverCam());
  const baselineInChannel = countCrowns(dryRiver, inRiverBand);
  check(baselineInChannel > 0,
    `baseline must plant trees in the river channel (${baselineInChannel})`);
  dryRiver.dispose();

  const wetRiver = new VegetationSystem(null, QUALITY.high);
  wetRiver.setWaterData({
    rivers: [{ w: 20, pts: [[30000, -3000], [30000, 3000]] }],
    lakes: [],
  });
  check(wetRiver.isWater(30000, 0) && wetRiver.isWater(30010, 1200),
    'river centreline and half-width are water');
  check(!wetRiver.isWater(30017, 1200), 'outside halfWidth + 6 m is dry land');
  wetRiver.rebuild(riverCam());
  checkEqual(countCrowns(wetRiver, inRiverBand), 0,
    'no tree may spawn in a river channel (halfWidth + 6 m)');
  const riverTotal = wetRiver.leavesNear.count + wetRiver.leavesFar.count
    + wetRiver.conifersNear.count + wetRiver.conifersFar.count;
  checkEqual(riverTotal, 18000, 'river exclusion keeps the 18,000 tree budget');
  wetRiver.dispose();

  // Empty / malformed payloads are tolerated by the headless mask builder.
  const empty = new VegetationSystem(null, QUALITY.high);
  empty.setWaterData({});
  check(!empty.isWater(0, 0), 'empty water payload leaves a dry mask');
  empty.setWaterData({ lakes: [null, [[0, 0]], [[0, 0], [1, 1], [NaN, 2]]], rivers: [{}] });
  check(!empty.isWater(0, 0), 'malformed water payload is ignored safely');
  empty.dispose();
}

// ----------------- 12. strict 3D road / river / sea exclusion zones
//
// No 3D tree may stand on a road, in a river/lake, or in the sea:
//   * vector OSM roads -- halfWidth + 4.5 m from the centreline (+ crown radius);
//   * baked road SDF    -- same rule, sampled from the packed raster;
//   * baked river SDF   -- bank margin 5 m outside the waterline;
//   * sea               -- y <= 1.5 m or an active baked sea-mask texel.
// Every masked walk must still spend the exact 18,000-tree budget.
{
  const cam = () => ({ position: new THREE.Vector3(30000, 300, 0) });
  const _xm = new THREE.Matrix4();
  const _xv = new THREE.Vector3();

  /** Count emitted crowns (near + far, both species) passing `predicate`. */
  function crowns(system, predicate) {
    let n = 0;
    for (const name of CROWN_POOLS) {
      const mesh = system[name];
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, _xm);
        _xv.setFromMatrixPosition(_xm);
        if (predicate(_xv.x, _xv.z)) n++;
      }
    }
    return n;
  }

  const total = (system) => system.leavesNear.count + system.leavesFar.count
    + system.conifersNear.count + system.conifersFar.count;

  /**
   * Build a packed r=,a= SDF raster over the given world box. `mode` mirrors
   * the bake: 'unsigned' = clamp(d / sdfRangeM) (legacy roads, 0 == centreline),
   * 'signedEdge' / 'signed' = clamp((d + sdfRangeM) / (2 * sdfRangeM))
   * (roads: 0.5 == asphalt edge, rivers: 0.5 == bank).
   */
  function sdfRaster({ xMin, xMax, zMin, zMax, sdfRangeM, widthMaxM, res, mode = 'signed', sdfAt, widthAt }) {
    const data = new Uint8Array(res * res * 2);
    for (let j = 0; j < res; j++) {
      const z = zMin + ((j + 0.5) / res) * (zMax - zMin);
      for (let i = 0; i < res; i++) {
        const x = xMin + ((i + 0.5) / res) * (xMax - xMin);
        const k = (j * res + i) * 2;
        const s = sdfAt(x, z);
        const r = Math.round((mode === 'unsigned'
          ? s / sdfRangeM
          : (s + sdfRangeM) / (2 * sdfRangeM)) * 255);
        const a = Math.round((widthAt(x, z) / widthMaxM) * 255);
        data[k] = r < 0 ? 0 : (r > 255 ? 255 : r);
        data[k + 1] = a < 0 ? 0 : (a > 255 ? 255 : a);
      }
    }
    return {
      width: res, height: res, xMin, xMax, zMin, zMax,
      sdfRangeM, widthMaxM,
      sdfMode: mode === 'unsigned' ? 'unsigned'
        : (mode === 'signedEdge' ? 'signedEdge' : 'signedCrossTrack'),
      stride: 2, rOff: 0, aOff: 1, data,
    };
  }

  checkEqual(SEA_MAX_TREE_Y, 1.5, 'sea tree datum must be 1.5 m');
  checkEqual(ROAD_SHOULDER_MARGIN, 4.5, 'road shoulder margin must be 4.5 m');
  check(WATER_BANK_MARGIN >= 5.0, 'water bank margin must be at least 5.0 m');

  // Baseline: the forested flats at (30000, 300, 0) really do plant trees on
  // the corridor each exclusion case carves out, so none of the zeros below
  // can be vacuous.
  const dry = new VegetationSystem(null, QUALITY.high);
  dry.rebuild(cam());
  const baselineRoadBand = crowns(dry, (x, z) => Math.abs(x - 30000) <= 10.5 && Math.abs(z) <= 2400);
  const baselineBankBand = crowns(dry, (x, z) => Math.abs(x - 30000) <= 13 && Math.abs(z) <= 2400);
  const baselineSeaBox = crowns(dry, (x, z) => x >= 30090 && x <= 30420 && Math.abs(z) <= 400);
  check(baselineRoadBand > 0, `baseline must plant trees on the road corridor (${baselineRoadBand})`);
  check(baselineBankBand > 0, `baseline must plant trees on the river bank band (${baselineBankBand})`);
  check(baselineSeaBox > 0, `baseline must plant trees in the sea-mask box (${baselineSeaBox})`);
  dry.dispose();

  // -- 12a. vector OSM road centrelines ------------------------------------
  {
    const s = new VegetationSystem(null, QUALITY.high);
    s.setRoadData({ roads: [{ w: 12, pts: [[30000, -3000], [30000, 3000]] }] });
    check(!!s._roadStats && s._roadStats.segments > 0, 'road vector extract is indexed');
    check(s.isRoad(30000, 0), 'isRoad() reports the carriageway centreline');
    check(s.isRoad(30010, 900), 'isRoad() covers halfWidth + 4.5 m of shoulder');
    check(!s.isRoad(30017, 900), 'isRoad() is false beyond the shoulder');
    s.rebuild(cam());
    checkEqual(crowns(s, (x, z) => Math.abs(x - 30000) <= 10.5 && Math.abs(z) <= 2400), 0,
      'no tree may spawn within halfWidth + 4.5 m of a road centreline');
    checkEqual(total(s), 18000, 'vector road exclusion keeps the 18,000 tree budget');
    const snap = snapshotInstances(s);
    s.rebuild(cam());
    checkEqual(s._heightSamples, 0, 'road-excluded rebuild replays from the cache');
    const diff = firstDifference(snap, snapshotInstances(s));
    check(diff === '', `road-excluded replay must be bit-identical (${diff})`);
    // Clearing the extract restores the baseline forest.
    s.setRoadData(null);
    check(!s.isRoad(30000, 0), 'setRoadData(null) clears the road mask');
    s.dispose();
  }

  // -- 12b. baked road SDF (vipava_roads_sdf_hd.png packing) ----------------
  // The bake stores the SIGNED distance to the asphalt edge (0.5 == edge), so
  // the synthetic field is |x - 30000| - halfW (halfW = 5 m of a 10 m way).
  {
    const s = new VegetationSystem(null, QUALITY.high);
    const raster = sdfRaster({
      xMin: 29500, xMax: 30500, zMin: -500, zMax: 500,
      sdfRangeM: 60, widthMaxM: 32, res: 256, mode: 'signedEdge',
      sdfAt: (x) => Math.abs(x - 30000) - 5,
      widthAt: () => 10,
    });
    s.setBakedMasks({ roads: [raster] });
    check(s.isRoad(30000, 0), 'baked road SDF reports the centreline');
    check(s.isRoad(30009, 0), 'baked road SDF reports the 4.5 m shoulder');
    check(!s.isRoad(30010, 0), 'baked road SDF stops at the asphalt edge + 4.5 m');
    check(!s.isRoad(30017, 0), 'baked road SDF is clear beyond the shoulder');
    check(!s.isRoad(31000, 0), 'baked road SDF is inert outside its box');
    s.rebuild(cam());
    checkEqual(crowns(s, (x, z) => Math.abs(x - 30000) <= 9.5 && Math.abs(z) <= 490), 0,
      'no tree may spawn on a baked road SDF carriageway');
    checkEqual(total(s), 18000, 'baked road exclusion keeps the 18,000 tree budget');
    s.dispose();
  }

  // -- 12c. baked river/lake SDF (vipava_rivers_sdf_hd.png packing) ---------
  {
    const s = new VegetationSystem(null, QUALITY.high);
    const raster = sdfRaster({
      xMin: 29500, xMax: 30500, zMin: -500, zMax: 500,
      sdfRangeM: 120, widthMaxM: 80, res: 256,
      sdfAt: (x) => Math.abs(x - 30000) - 8, // 16 m channel, negative in water
      widthAt: () => 16,
    });
    s.setBakedMasks({ rivers: [raster] });
    check(s.isRiver(30000, 0), 'baked river SDF reports the channel');
    check(s.isRiver(30012, 0), 'baked river SDF honours the 5 m bank margin');
    check(!s.isRiver(30015, 0), 'baked river SDF is dry beyond the bank margin');
    s.rebuild(cam());
    checkEqual(crowns(s, (x, z) => Math.abs(x - 30000) <= 13 && Math.abs(z) <= 490), 0,
      'no tree may spawn in a baked river channel or its bank margin');
    checkEqual(total(s), 18000, 'river SDF exclusion keeps the 18,000 tree budget');
    s.dispose();
  }

  // -- 12d. sea mask --------------------------------------------------------
  {
    const s = new VegetationSystem(null, QUALITY.high);
    const res = 64;
    const data = new Uint8Array(res * res);
    for (let j = 0; j < res; j++) {
      for (let i = 0; i < res; i++) {
        const x = 29500 + ((i + 0.5) / res) * 1000;
        data[j * res + i] = x >= 30080 ? 255 : 0;
      }
    }
    s.setBakedMasks({
      sea: {
        width: res, height: res, xMin: 29500, xMax: 30500, zMin: -500, zMax: 500,
        stride: 1, rOff: 0, aOff: 0, data,
      },
    });
    check(s.isSea(30300, 0), 'sea mask reports open water');
    check(!s.isSea(30000, 0), 'sea mask stays dry on land');
    s.rebuild(cam());
    checkEqual(crowns(s, (x, z) => x >= 30090 && x <= 30420 && Math.abs(z) <= 400), 0,
      'no tree may spawn under an active sea-mask texel');
    checkEqual(total(s), 18000, 'sea-mask exclusion keeps the 18,000 tree budget');
    s.dispose();
  }

  // Malformed rasters / road payloads are tolerated by the headless builders.
  const empty = new VegetationSystem(null, QUALITY.high);
  empty.setRoadData({});
  empty.setRoadData({ roads: [null, { pts: [[0, 0]] }, { pts: [[0, 0], [NaN, 2]] }] });
  empty.setBakedMasks({ roads: [null, { width: 0 }], rivers: 'nope', sea: {} });
  check(!empty.isRoad(0, 0), 'malformed road payload leaves a dry road mask');
  check(!empty.isRiver(0, 0), 'malformed SDF payload leaves a dry river mask');
  check(!empty.isSea(0, 0), 'malformed sea payload leaves a dry sea mask');
  empty.dispose();
}

// ------------------------------------------------------------------ result
if (failures.length) {
  console.error(`\n${failures.length} of ${checks} vegetation perf checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(`all ${checks} vegetation perf checks passed`);