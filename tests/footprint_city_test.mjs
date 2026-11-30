// Node-only test for footprint-extruded 3D towns (src/world/footprint_city/).
// Run: node tests/footprint_city_test.mjs
//
// 1. Rectangle + gabled roof: ridge runs along the long axis at the expected
//    height; walls face outward; stored normals agree with winding.
// 2. L-shape (low rectangularity) -> hip-by-distance roof stays within the
//    footprint (plus the 0.3 m overhang) and between eave and max inscribed rise.
// 3. Large rectangle -> flat roof at eave height with a 0.6 m parapet wall top.
// 4. Sloped ground: wall bases sit 1 m under the terrain at every sample.
// 5. Random 3..48-vertex polygons: all values finite, vertex count bounded.
// 6. Deep-water footprints are skipped like the box buildings.
// 7. FootprintCity streaming on a synthetic FPRT buffer: tiles build near the
//    camera, isCovered flips as the camera moves, suppressBox hides footprints.

import * as THREE from 'three';
import { parseFootprintsBinary } from '../src/world/dem/footprints_bin.js';
import {
  analyseFootprint, buildTile, eaveLift, emitBuilding, GeomBuf, FLOATS_PER_VERT, OVERHANG_M,
} from '../src/world/footprint_city/geometry.js';
import { planRoof, FLAT_PARAPET_M } from '../src/world/footprint_city/roof_rules.js';
import { FootprintCity, FP_NEAR, FP_FAR, FP_FAR_FADE_M, isLandmarkRecord } from '../src/world/footprint_city/system.js';
import { pointInPolygon, distanceToBoundary } from '../src/world/footprint_city/poly.js';
import { BuildingSystem } from '../src/world/buildings.js';
import { QUALITY } from '../src/config.js';

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}
const near = (a, b, eps) => Math.abs(a - b) <= eps;
const FLAT_GROUND = () => 50;

function rec(pts, over = {}) {
  let sx = 0, sz = 0;
  const n = pts.length / 2;
  for (let i = 0; i < n; i++) { sx += pts[2 * i]; sz += pts[2 * i + 1]; }
  return {
    cx: sx / n, cz: sz / n, h: 6, minH: 0, kind: 0, roof: 0, levels: 0,
    colorSeed: 42, flags: 0, pts: Float32Array.from(pts), ...over,
  };
}

function trisOf(buf) {
  const d = buf.data;
  const out = [];
  for (let v = 0; v < buf.count; v += 3) {
    const vs = [0, 1, 2].map((k) => {
      const o = (v + k) * FLOATS_PER_VERT;
      return {
        x: d[o], y: d[o + 1], z: d[o + 2],
        nx: d[o + 3], ny: d[o + 4], nz: d[o + 5],
        u: d[o + 6], v: d[o + 7], cx: d[o + 8], cz: d[o + 9],
        seed: d[o + 10], code: d[o + 11], r: d[o + 12], g: d[o + 13], b: d[o + 14],
      };
    });
    out.push(vs);
  }
  return out;
}

function build(pts, over, ground = FLAT_GROUND) {
  const r = rec(pts, over);
  const an = analyseFootprint(r.pts);
  const plan = planRoof(r, an);
  const buf = new GeomBuf(256);
  const ok = emitBuilding(buf, r, an, plan, ground);
  return { r, an, plan, buf, ok, tris: trisOf(buf) };
}

// Geometric face normal vs stored normal must agree for every triangle.
function windingOk(tris) {
  let bad = 0;
  for (const [a, b, c] of tris) {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * a.nx + ny * a.ny + nz * a.nz < 0) bad++;
  }
  return bad;
}

// ---------------------------------------------------------------------------
// 1. Rectangle + gable: ridge along long axis, outward walls, winding.
// ---------------------------------------------------------------------------
{
  // 10 m (x) by 6 m (z), CCW, so the ridge runs along x at z = 3.
  const pts = [0, 0, 10, 0, 10, 6, 0, 6];
  const { r, plan, ok, tris, buf } = build(pts, { roof: 2 });
  check(ok, 'gable rectangle: emitBuilding returned false');
  check(plan.shape === 'gable', `gable rectangle: expected gable plan, got ${plan.shape}`);
  check(windingOk(tris) === 0, 'gable rectangle: winding disagrees with stored normals');
  const topY = 50 + r.h + eaveLift(r);
  const expectRidge = topY + 3 * Math.tan(plan.pitch);
  let maxY = -Infinity;
  // Chimney boxes (code bit 64) rise above the ridge on purpose: leave them out.
  for (const [a, b, c] of tris) for (const v of [a, b, c]) if (v.y > maxY && v.code < 64) maxY = v.y;
  check(near(maxY, expectRidge, 0.25), `gable ridge height ${maxY.toFixed(2)} != ${expectRidge.toFixed(2)}`);
  // Ridge vertices (near max height) must sit along z ~ 3 (the middle of the short axis).
  let ridgeOff = 0, ridgeN = 0;
  for (const [a, b, c] of tris) for (const v of [a, b, c]) {
    if (v.code < 64 && v.y > maxY - 0.05) { ridgeOff = Math.max(ridgeOff, Math.abs(v.z - 3)); ridgeN++; }
  }
  check(ridgeN > 0 && ridgeOff < 0.6, `gable ridge not along the long axis (max |z-3| = ${ridgeOff.toFixed(2)})`);
  // Every wall triangle faces away from the footprint centre.
  let wallOut = 0, wallIn = 0;
  for (const [a, b, c] of tris) {
    if (Math.abs(a.ny) > 1e-6 || Math.abs(a.nx) + Math.abs(a.nz) < 1e-6) continue;
    if (a.code >= 64) continue; // chimney faces point away from the chimney, not the building
    const mx = (a.x + b.x + c.x) / 3 - 5, mz = (a.z + b.z + c.z) / 3 - 3;
    if (mx * a.nx + mz * a.nz > 0) wallOut++; else wallIn++;
  }
  check(wallOut > 0 && wallIn === 0, `gable walls not outward (out ${wallOut}, in ${wallIn})`);
  // Roof triangles all face up (walls have ny = 0, so any ny < 0 is a down face).
  let roofDown = 0;
  for (const [a] of tris) if (a.ny < -1e-6) roofDown++;
  check(roofDown === 0, 'roof normals point down');
  // Gable ends fill: the wall top reaches the ridge at a gable-end mid point.
  let endTop = -Infinity;
  for (const [a, b, c] of tris) for (const v of [a, b, c]) {
    // Walls are nudged 2-10 cm outward (geometry.js), so the end sits at |x| <= 0.1.
    if (Math.abs(v.x) <= 0.1 && Math.abs(v.z - 3) < 1e-6) endTop = Math.max(endTop, v.y);
  }
  check(near(endTop, expectRidge, 0.05), `gable end wall top ${endTop.toFixed(2)} != ridge ${expectRidge.toFixed(2)}`);
  check(buf.count < 400, `gable rectangle vertex count too high (${buf.count})`);
}

// ---------------------------------------------------------------------------
// 1b. Analytic hip on a rectangle and pyramid on a square.
// ---------------------------------------------------------------------------
{
  const hipRect = build([0, 0, 12, 0, 12, 6, 0, 6], { roof: 3 });
  check(hipRect.plan.shape === 'hip' && windingOk(hipRect.tris) === 0, 'analytic hip: shape or winding wrong');
  const tanH = Math.tan(hipRect.plan.pitch);
  let hipMax = -Infinity;
  for (const [a, b, c] of hipRect.tris) for (const v of [a, b, c]) if (v.ny > 0.1) hipMax = Math.max(hipMax, v.y);
  // ridge over the inner box: height = halfW * tan at the ridge line.
  const hipTop = 50 + 6 + eaveLift(hipRect.r);
  check(near(hipMax, hipTop + 3 * tanH, 0.1), `analytic hip ridge ${hipMax.toFixed(2)} != ${(hipTop + 3 * tanH).toFixed(2)}`);

  const pyr = build([0, 0, 8, 0, 8, 8, 0, 8], { roof: 4 });
  check(windingOk(pyr.tris) === 0, 'pyramid winding wrong');
  let apex = -Infinity;
  for (const [a, b, c] of pyr.tris) for (const v of [a, b, c]) if (v.ny > 0.1) apex = Math.max(apex, v.y);
  check(near(apex, 50 + 6 + eaveLift(pyr.r) + 4 * Math.tan(pyr.plan.pitch), 0.1), `pyramid apex ${apex.toFixed(2)} wrong`);
}

// ---------------------------------------------------------------------------
// 2. L-shape -> hip by distance, bounded by the inscribed distance.
// ---------------------------------------------------------------------------
{
  const pts = [0, 0, 12, 0, 12, 4, 4, 4, 4, 10, 0, 10];
  const { r, plan, ok, tris } = build(pts, {});
  check(ok, 'L-shape: emitBuilding returned false');
  check(plan.shape === 'hip', `L-shape: expected hip plan, got ${plan.shape}`);
  check(windingOk(tris) === 0, 'L-shape: winding disagrees with stored normals');
  const topY = 50 + r.h + eaveLift(r);
  const tanP = Math.tan(plan.pitch);
  // Max inscribed distance of the L arms is 2 m (4 m wide arms).
  const maxRise = 2.0 * tanP + 0.05;
  let minH = Infinity, maxH = -Infinity, outside = 0;
  for (const [a, b, c] of tris) {
    for (const v of [a, b, c]) {
      if (v.ny > 0.1) { // roof triangles only (walls have ny = 0)
        minH = Math.min(minH, v.y);
        maxH = Math.max(maxH, v.y);
        const inside = pointInPolygon(v.x, v.z, pts);
        const dist = inside ? distanceToBoundary(v.x, v.z, pts) : 0;
        if (!inside && dist > OVERHANG_M + 0.05) outside++;
      }
    }
  }
  // The eave overhang falls OVERHANG_M * tan(pitch) below the wall top; nothing lower.
  check(minH >= topY - OVERHANG_M * tanP - 1e-3, `L-shape roof dips below the eave overhang (${minH} < ${topY})`);
  check(maxH <= topY + maxRise, `L-shape roof above inscribed rise (${maxH.toFixed(2)} > ${(topY + maxRise).toFixed(2)})`);
  check(maxH > topY + 0.3, `L-shape hip roof is flat (max ${maxH.toFixed(2)})`);
  check(outside === 0, `L-shape roof vertices outside footprint + overhang: ${outside}`);
}

// ---------------------------------------------------------------------------
// 3. Large rectangle -> flat roof at eave height, 0.6 m parapet wall top.
// ---------------------------------------------------------------------------
{
  const pts = [0, 0, 30, 0, 30, 25, 0, 25];
  const { r, plan, ok, tris } = build(pts, { kind: 1, h: 12 });
  check(ok, 'flat rectangle: emitBuilding returned false');
  check(plan.shape === 'flat' && near(plan.parapet, FLAT_PARAPET_M, 1e-9), `flat rectangle: got ${plan.shape}`);
  const topY = 50 + r.h + eaveLift(r);
  let roofYs = new Set(), wallTop = -Infinity;
  for (const [a, b, c] of tris) {
    for (const v of [a, b, c]) {
      if (v.ny > 0.1) roofYs.add(v.y.toFixed(4));
      else wallTop = Math.max(wallTop, v.y);
    }
  }
  check(roofYs.size === 1 && near(parseFloat([...roofYs][0]), topY, 1e-3), `flat roof not at eave ${topY}: ${[...roofYs].join(',')}`);
  check(near(wallTop, topY + FLAT_PARAPET_M, 1e-3), `parapet top ${wallTop.toFixed(3)} != ${(topY + FLAT_PARAPET_M).toFixed(3)}`);
  check(windingOk(tris) === 0, 'flat rectangle: winding disagrees with stored normals');
}

// ---------------------------------------------------------------------------
// 4. Sloped ground: wall skirts sit 1 m under the terrain at every sample.
// ---------------------------------------------------------------------------
{
  const slope = (x) => 0.25 * x + 40;
  const pts = [0, 0, 16, 0, 16, 8, 0, 8];
  const { tris } = build(pts, { roof: 1 }, (x) => slope(x));
  let worst = 0;
  for (const [a, b, c] of tris) {
    for (const v of [a, b, c]) {
      if (Math.abs(v.ny) > 1e-6) continue;
      if (v.v < 0) worst = Math.max(worst, Math.abs(v.y - (slope(v.x) - 1.0)));
    }
  }
  check(worst < 0.02, `slope skirt off by ${worst.toFixed(3)} m`);
}

// ---------------------------------------------------------------------------
// 5. Random polygons: finite output, bounded vertex counts.
// ---------------------------------------------------------------------------
{
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  let worstVerts = 0;
  let nonFinite = 0;
  for (let trial = 0; trial < 120; trial++) {
    const n = 3 + Math.floor(rnd() * 46); // 3..48
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const rad = 5 + rnd() * 6;
      pts.push(Math.round(Math.cos(a) * rad * 10) / 10, Math.round(Math.sin(a) * rad * 10) / 10);
    }
    const r = rec(pts, { h: 3 + rnd() * 9, roof: Math.floor(rnd() * 7), kind: Math.floor(rnd() * 6), colorSeed: Math.floor(rnd() * 256) });
    const res = buildTile([r], { ground: (x, z) => 20 + 0.1 * x + 0.05 * z });
    const buf = res.buf;
    worstVerts = Math.max(worstVerts, buf.count);
    for (let i = 0; i < buf.count * FLOATS_PER_VERT; i++) if (!Number.isFinite(buf.data[i])) { nonFinite++; break; }
  }
  check(nonFinite === 0, `non-finite output for ${nonFinite} random footprints`);
  check(worstVerts < 9000, `vertex count unbounded for 48-vertex footprints (${worstVerts})`);
}

// ---------------------------------------------------------------------------
// 6. Deep water skipped, tiny footprints skipped.
// ---------------------------------------------------------------------------
{
  const pts = [0, 0, 10, 0, 10, 10, 0, 10];
  const res = buildTile([rec(pts)], { ground: () => -5 });
  check(res.buildings === 0 && res.skipped === 1, 'deep-water footprint not skipped');
  const tiny = buildTile([rec([0, 0, 2, 0, 2, 2, 0, 2])], { ground: FLAT_GROUND });
  check(tiny.buildings === 0, 'tiny footprint not skipped');
}

// ---------------------------------------------------------------------------
// 6b. Overlapping outlines at the same height keep only the larger; different
// heights and touching walls keep both.
// ---------------------------------------------------------------------------
{
  const big = rec([0, 0, 10, 0, 10, 10, 0, 10], { h: 6 });
  const inner = rec([5, 5, 15, 5, 15, 15, 5, 15], { h: 6, colorSeed: 9 });
  const same = buildTile([big, inner], { ground: FLAT_GROUND });
  check(same.buildings === 1 && same.skipped === 1, `same-height overlap kept ${same.buildings} buildings`);
  const tall = buildTile([big, { ...inner, h: 9 }], { ground: FLAT_GROUND });
  check(tall.buildings === 2, `different-height overlap should keep both (kept ${tall.buildings})`);
  const touching = buildTile([big, rec([10, 0, 20, 0, 20, 10, 10, 10], { h: 6 })], { ground: FLAT_GROUND });
  check(touching.buildings === 2, `touching footprints should both be kept (kept ${touching.buildings})`);
}

// ---------------------------------------------------------------------------
// 7. Streaming on a synthetic FPRT payload.
// ---------------------------------------------------------------------------
function encodeFprt(tiles) {
  const ORIGIN = { x: -40000, z: -35000 };
  const recs = [];
  for (const t of tiles) {
    const bytes = [];
    for (const b of t.buildings) {
      const n = b.pts.length / 2;
      const buf = Buffer.alloc(20 + n * 4);
      buf.writeFloatLE(b.cx, 0);
      buf.writeFloatLE(b.cz, 4);
      buf.writeUInt16LE(Math.round(b.h * 10), 8);
      buf.writeUInt16LE(0, 10);
      buf.writeUInt8(b.kind ?? 0, 12);
      buf.writeUInt8(b.roof ?? 0, 13);
      buf.writeUInt8(0, 14);
      buf.writeUInt8(b.seed ?? 7, 15);
      buf.writeUInt16LE(n, 16);
      buf.writeUInt16LE(0, 18);
      for (let i = 0; i < n; i++) {
        buf.writeInt16LE(Math.round((b.pts[2 * i] - b.cx) * 10), 20 + 4 * i);
        buf.writeInt16LE(Math.round((b.pts[2 * i + 1] - b.cz) * 10), 22 + 4 * i);
      }
      bytes.push(buf);
    }
    recs.push({ tile: t, parts: bytes });
  }
  const headerBytes = 32 + tiles.length * 16;
  let offset = headerBytes;
  let first = 0;
  const tableParts = [];
  const recParts = [];
  for (const { tile, parts } of recs) {
    const tb = Buffer.alloc(16);
    tb.writeInt16LE(tile.tx, 0);
    tb.writeInt16LE(tile.tz, 2);
    tb.writeUInt32LE(first, 4);
    tb.writeUInt32LE(parts.length, 8);
    tb.writeUInt32LE(offset, 12);
    tableParts.push(tb);
    for (const p of parts) { recParts.push(p); offset += p.length; }
    first += parts.length;
  }
  const head = Buffer.alloc(32);
  head.write('FPRT', 0, 'latin1');
  head.writeUInt32LE(1, 4);
  head.writeUInt32LE(first, 8);
  head.writeUInt32LE(tiles.length, 12);
  head.writeFloatLE(500, 16);
  head.writeFloatLE(ORIGIN.x, 20);
  head.writeFloatLE(ORIGIN.z, 24);
  head.writeUInt32LE(0, 28);
  const all = Buffer.concat([head, ...tableParts, ...recParts]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength);
}

{
  const ORIGIN = { x: -40000, z: -35000 };
  const squareAt = (x0, z0) => [x0, z0, x0 + 8, z0, x0 + 8, z0 + 6, x0, z0 + 6];
  const tileA = { tx: 40, tz: 40, buildings: [
    { cx: ORIGIN.x + 40 * 500 + 4, cz: ORIGIN.z + 40 * 500 + 3, h: 6, pts: squareAt(ORIGIN.x + 40 * 500 + 0.5, ORIGIN.z + 40 * 500 + 0.5) },
    { cx: ORIGIN.x + 40 * 500 + 104, cz: ORIGIN.z + 40 * 500 + 103, h: 7, pts: squareAt(ORIGIN.x + 40 * 500 + 100.5, ORIGIN.z + 40 * 500 + 100.5) },
  ] };
  // Far tile: 60 km away, never inside the ring.
  const tileB = { tx: 160, tz: 40, buildings: [
    { cx: ORIGIN.x + 160 * 500 + 4, cz: ORIGIN.z + 40 * 500 + 3, h: 6, pts: squareAt(ORIGIN.x + 160 * 500 + 0.5, ORIGIN.z + 40 * 500 + 0.5) },
  ] };
  const parsed = parseFootprintsBinary(encodeFprt([tileA, tileB]));
  check(parsed && parsed.count === 3, 'synthetic FPRT payload did not parse');

  const scene = new THREE.Scene();
  const fc = new FootprintCity(scene, { ground: FLAT_GROUND });
  fc.setData(parsed);
  const camA = { position: new THREE.Vector3(ORIGIN.x + 40 * 500 + 250, 200, ORIGIN.z + 40 * 500 + 250) };
  const camB = { position: new THREE.Vector3(ORIGIN.x + 160 * 500 + 250, 200, ORIGIN.z + 40 * 500 + 250) };

  check(!fc.isCovered(camA.position.x, camA.position.z), 'tile covered before any update');
  let changed = false;
  for (let i = 0; i < 4; i++) changed = fc.update(camA) || changed;
  check(changed, 'update near tile A reported no change');
  check(fc.isCovered(camA.position.x, camA.position.z), 'tile A not covered after streaming');
  check(!fc.isCovered(camB.position.x, camB.position.z), 'far tile B covered while far away');
  check(fc.stats.buildings === 2, `expected 2 buildings in ring, got ${fc.stats.buildings}`);
  check(scene.getObjectByName('footprints-40,40') !== undefined, 'tile A mesh missing from the scene');

  // Suppress the first building (destroyed box): its footprint is hidden.
  fc.suppressBox({ x: ORIGIN.x + 40 * 500 + 4.5, z: ORIGIN.z + 40 * 500 + 3.5, w: 12, d: 10, rot: 0 });
  for (let i = 0; i < 3; i++) fc.update(camA);
  check(fc.stats.buildings === 1, `suppression did not hide the footprint (buildings ${fc.stats.buildings})`);
  fc.clearSuppression();
  for (let i = 0; i < 3; i++) fc.update(camA);
  check(fc.stats.buildings === 2, `clearSuppression did not restore the footprint (buildings ${fc.stats.buildings})`);

  // Move the camera 60 km east: tile A retires and B streams in.
  for (let i = 0; i < 4; i++) fc.update(camB);
  check(!fc.isCovered(camA.position.x, camA.position.z), 'tile A still covered after leaving the ring');
  check(fc.isCovered(camB.position.x, camB.position.z), 'tile B not covered after streaming in');
  check(!scene.getObjectByName('footprints-40,40'), 'tile A mesh not removed from the scene');
  check(FP_NEAR === 1800, 'FP_NEAR changed; update the brief and the tests together');

  // Null payload: no meshes, no coverage, no throw.
  fc.setData(null);
  check(fc.update(camA) === false && !fc.isCovered(camA.position.x, camA.position.z), 'null data still covered');
  fc.dispose();
}

// Far landmark layer: tank-sized rounds and tall stacks stay visible out to
// FP_FAR as one merged mesh per tile; houses never enter it; nothing beyond FP_FAR;
// the far mesh is dropped when the tile is taken over by the near ring.
{
  const ORIGIN = { x: -40000, z: -35000 };
  const TILE = 500;
  const at = (tx, tz) => ({ x: ORIGIN.x + tx * TILE, z: ORIGIN.z + tz * TILE });
  const circle = (cx, cz, r, n = 24) => {
    const out = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      out.push(cx + r * Math.cos(a), cz + r * Math.sin(a));
    }
    return out;
  };
  const squareAt = (cx, cz, w, d) => [cx - w / 2, cz - d / 2, cx + w / 2, cz - d / 2, cx + w / 2, cz + d / 2, cx - w / 2, cz + d / 2];
  const centre = (tx, tz) => ({ x: at(tx, tz).x + 250, z: at(tx, tz).z + 250 });

  // Camera tile (40,40); tank tile (56,40) is ~7.7 km away; far tile (80,40) is ~19.7 km away.
  const own = centre(40, 40), tc = centre(56, 40), fc2 = centre(80, 40);
  const ownHouse = { cx: own.x + 150, cz: own.z, h: 6, pts: squareAt(own.x + 150, own.z, 8, 6) };
  const tank = { cx: tc.x, cz: tc.z, h: 18, pts: circle(tc.x, tc.z, 38) };
  const house = { cx: tc.x + 150, cz: tc.z, h: 6, pts: squareAt(tc.x + 150, tc.z, 8, 6) };
  const tankFar = { cx: fc2.x, cz: fc2.z, h: 18, pts: circle(fc2.x, fc2.z, 38) };
  const parsed = parseFootprintsBinary(encodeFprt([
    { tx: 40, tz: 40, buildings: [ownHouse] },
    { tx: 56, tz: 40, buildings: [tank, house] },
    { tx: 80, tz: 40, buildings: [tankFar] },
  ]));
  check(parsed && parsed.count === 4, 'far-layer FPRT payload did not parse');
  check(FP_FAR - FP_FAR_FADE_M >= 12000, 'far fade starts before 12 km (high preset needs 12 km)');
  check(isLandmarkRecord(tank) && !isLandmarkRecord(house), 'landmark predicate mis-classifies tank / house');

  const scene = new THREE.Scene();
  const fc = new FootprintCity(scene, { ground: FLAT_GROUND });
  fc.setData(parsed);
  const camAt = (p) => ({ position: new THREE.Vector3(p.x, 200, p.z) });
  for (let i = 0; i < 20; i++) fc.update(camAt(own));
  check(fc.farTiles.has('56,40'), 'tank tile ~7.7 km out has no far entry');
  check(scene.getObjectByName('footprints-far-56,40') !== undefined, 'far tank mesh missing from the scene');
  check(!scene.getObjectByName('footprints-56,40'), 'far tile ~7.7 km out also built as near tile');
  check(fc.stats.farBuildings === 1, `expected 1 far building (tank only), got ${fc.stats.farBuildings}`);
  check(!fc.farTiles.has('80,40'), 'far tile beyond FP_FAR was streamed');

  // Camera moves onto the tank tile: it is now inside the near ring, so the far mesh goes.
  for (let i = 0; i < 20; i++) fc.update(camAt(tc));
  check(!fc.farTiles.has('56,40'), 'far entry kept after tile moved into the near ring');
  check(!scene.getObjectByName('footprints-far-56,40'), 'far mesh not removed on near handoff');
  fc.dispose();
}

{
  // 8. The far-LOD footprint material (farMaterial) must be driven by the same
  // sky uniforms as the near material, or distant blocks render as midday at night.
  const stubScene = { add() {}, remove() {} };
  const bs = new BuildingSystem(stubScene, QUALITY.medium);
  const fc = bs.footprintCity;
  check(!!fc && !!fc.farMaterial && !!fc.material, 'BuildingSystem has no footprint near/far materials');
  const camera = { position: new THREE.Vector3(0, 200, 0) };
  const sameUniforms = (tag) => {
    const near = fc.material.uniforms, far = fc.farMaterial.uniforms;
    check(far.uNight.value === near.uNight.value, `${tag}: uNight far ${far.uNight.value} != near ${near.uNight.value}`);
    check(far.uLightOn.value === near.uLightOn.value, `${tag}: uLightOn far ${far.uLightOn.value} != near ${near.uLightOn.value}`);
    check(far.uSunColor.value.equals(near.uSunColor.value), `${tag}: uSunColor differs between far and near`);
    check(far.uSunDir.value.equals(near.uSunDir.value), `${tag}: uSunDir differs between far and near`);
    check(far.uAmbient.value.equals(near.uAmbient.value), `${tag}: uAmbient differs between far and near`);
    check(far.uSkyColor.value.equals(near.uSkyColor.value), `${tag}: uSkyColor differs between far and near`);
  };
  const nightSky = {
    sunDir: new THREE.Vector3(0.3, -0.2, 0.2).normalize(), sunElevation: -0.2,
    sunColor: new THREE.Color(0xfff2d8), moonDir: new THREE.Vector3(0.2, 0.7, 0.6).normalize(),
    skyColor: new THREE.Color(0x0a1020), night: 1, lightLevel: 1,
  };
  bs.update(0.016, camera, nightSky);
  check(fc.farMaterial.uniforms.uNight.value === 1, 'night: farMaterial uNight not driven');
  sameUniforms('night');
  const daySky = {
    sunDir: new THREE.Vector3(0.3, 0.8, 0.2).normalize(), sunElevation: 0.6,
    sunColor: new THREE.Color(0xfff2d8), moonDir: new THREE.Vector3(0.2, -0.7, 0.6).normalize(),
    skyColor: new THREE.Color(0x8fb4c8), night: 0, lightLevel: 0,
  };
  bs.update(0.016, camera, daySky);
  check(fc.farMaterial.uniforms.uNight.value === 0, 'day: farMaterial uNight not driven');
  sameUniforms('day');
  bs.dispose?.();
}

if (failures.length) {
  console.error(`FOOTPRINT CITY CHECKS FAILED (${failures.length}/${checks}):`);
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
console.log(`ALL FOOTPRINT CITY CHECKS PASSED (${checks} checks)`);
