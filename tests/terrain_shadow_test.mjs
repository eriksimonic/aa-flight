// Headless test for the CPU mountain self-shadow map (src/world/terrain/terrain_shadow.js).
// Run: node tests/terrain_shadow_test.mjs
//
// No DOM and no WebGL: the sweep, the time budgets and the window logic are
// all plain JS over a synthetic heightAt.

import { TerrainShadow } from '../src/world/terrain/terrain_shadow.js';

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}

const SIZE = 768;
const TEXEL = 64;
const SPAN = SIZE * TEXEL;          // 49152 m
const HALF = SPAN / 2;

// Sun at elevation/azimuth in degrees; azimuth 0 = +x (east), 90 = +z.
function sunAt(elevDeg, azDeg) {
  const e = elevDeg * Math.PI / 180;
  const a = azDeg * Math.PI / 180;
  return { x: Math.cos(e) * Math.cos(a), y: Math.sin(e), z: Math.cos(e) * Math.sin(a) };
}
function angleDeg(a, b) {
  const d = a.x * b.x + a.y * b.y + a.z * b.z;
  return Math.acos(Math.min(1, Math.max(-1, d))) * 180 / Math.PI;
}

const flat = () => 0;
// 1000 m north-south wall, 200 m wide, centred on x = 0.
const ridge = (x) => (Math.abs(x) <= 100 ? 1000 : 0);

// Run update() with an unlimited budget until the shadow is committed and idle.
function settle(ts, cam, sun, maxCalls = 50) {
  for (let i = 0; i < maxCalls; i++) {
    ts.update(cam, sun, 1e9);
    if (ts.ready && !ts.busy) return true;
  }
  return false;
}

// Texel value at world (x, z) of the window currently in the texture.
function texelAt(ts, x, z) {
  const xMin = ts.bounds.x;
  const zMin = ts.bounds.y;
  const i = Math.floor((x - xMin) / TEXEL);
  const j = Math.floor((z - zMin) / TEXEL);
  return ts.texture.image.data[j * SIZE + i];
}

// Count texels on the row z=0 whose centre lies in [x0, x1] that fail pred.
function scanRow(ts, x0, x1, pred) {
  let bad = 0;
  let n = 0;
  for (let x = x0; x <= x1; x += TEXEL) {
    n++;
    if (!pred(texelAt(ts, x, 0))) bad++;
  }
  return { bad, n };
}

// 1. Flat terrain: every texel is lit.
{
  const ts = new TerrainShadow({ heightAt: flat, size: SIZE, texelM: TEXEL });
  const sun = sunAt(11.3, 0);
  check(settle(ts, { x: 0, z: 0 }, sun), 'flat: shadow never became ready');
  const data = ts.texture.image.data;
  let unlit = 0;
  for (let i = 0; i < data.length; i++) if (data[i] !== 255) unlit++;
  check(unlit === 0, `flat terrain: ${unlit} texels are not fully lit`);
}

// 2. North-south ridge, sun low from the east: shadow falls west of the ridge.
{
  const ts = new TerrainShadow({ heightAt: ridge, size: SIZE, texelM: TEXEL });
  const sun = { x: 1, y: 0.2, z: 0 };
  const n = Math.hypot(1, 0.2);
  sun.x /= n; sun.y /= n;
  check(settle(ts, { x: 0, z: 0 }, sun), 'ridge east: shadow never became ready');

  const shadowed = scanRow(ts, -1500, -400, (v) => v < 40);
  check(shadowed.bad === 0,
    `ridge east: ${shadowed.bad}/${shadowed.n} texels west of the ridge (x -1500..-400) are not shadowed`);
  const lit = scanRow(ts, 128, 1500, (v) => v > 240);
  check(lit.bad === 0,
    `ridge east: ${lit.bad}/${lit.n} texels east of the ridge are not lit`);
  const beyond = scanRow(ts, -HALF + TEXEL, -5500, (v) => v > 240);
  check(beyond.bad === 0,
    `ridge east: ${beyond.bad}/${beyond.n} texels beyond the shadow length (x < -5500) are not lit again`);
}

// 3. Sun from the west mirrors the result: shadow falls east of the ridge.
{
  const ts = new TerrainShadow({ heightAt: ridge, size: SIZE, texelM: TEXEL });
  const n = Math.hypot(1, 0.2);
  const sun = { x: -1 / n, y: 0.2 / n, z: 0 };
  check(settle(ts, { x: 0, z: 0 }, sun), 'ridge west: shadow never became ready');
  const shadowed = scanRow(ts, 400, 1500, (v) => v < 40);
  check(shadowed.bad === 0,
    `ridge west: ${shadowed.bad}/${shadowed.n} texels east of the ridge (x 400..1500) are not shadowed`);
  const lit = scanRow(ts, -1500, -128, (v) => v > 240);
  check(lit.bad === 0,
    `ridge west: ${lit.bad}/${lit.n} texels west of the ridge are not lit`);
}

// 4. Sun below the horizon: all lit, even over the ridge.
{
  const ts = new TerrainShadow({ heightAt: ridge, size: SIZE, texelM: TEXEL });
  const sun = { x: 1, y: -0.1, z: 0 };
  check(settle(ts, { x: 0, z: 0 }, sun), 'sun down: never became ready');
  const data = ts.texture.image.data;
  let unlit = 0;
  for (let i = 0; i < data.length; i++) if (data[i] !== 255) unlit++;
  check(unlit === 0, `sun down: ${unlit} texels are not fully lit`);
}

// 5. Re-sweep only when the sun moves more than 0.3 degrees.
{
  const ts = new TerrainShadow({ heightAt: ridge, size: SIZE, texelM: TEXEL });
  const cam = { x: 0, z: 0 };
  const sunA = sunAt(11.3, 0);
  check(settle(ts, cam, sunA), 're-sweep: first shadow never became ready');
  const c0 = ts.sweepCount;
  check(c0 >= 1, 're-sweep: sweepCount did not count the first sweep');

  const sunSame = sunAt(11.3, 0);
  for (let i = 0; i < 30; i++) ts.update(cam, sunSame, 1e9);
  check(ts.sweepCount === c0 && !ts.busy, 're-sweep: an unchanged sun triggered a sweep');

  const sunSmall = sunAt(11.3, 0.2);      // ~0.2 deg away
  check(angleDeg(sunSmall, sunA) < 0.3, 're-sweep: test setup, small move must be < 0.3 deg');
  for (let i = 0; i < 30; i++) ts.update(cam, sunSmall, 1e9);
  check(ts.sweepCount === c0 && !ts.busy, 're-sweep: a 0.2 deg sun move triggered a sweep');

  const sunBig = sunAt(11.3, 0.5);        // ~0.5 deg away
  check(angleDeg(sunBig, sunA) > 0.3, 're-sweep: test setup, large move must be > 0.3 deg');
  check(settle(ts, cam, sunBig), 're-sweep: a 0.5 deg sun move never finished');
  check(ts.sweepCount === c0 + 1, `re-sweep: expected exactly one new sweep, got ${ts.sweepCount - c0}`);
}

// 6. Recentre after the camera moves 15 km; bounds change only with the upload.
{
  const ts = new TerrainShadow({ heightAt: flat, size: SIZE, texelM: TEXEL });
  const sun = sunAt(11.3, 0);
  check(settle(ts, { x: 0, z: 0 }, sun), 'recentre: initial shadow never became ready');
  const bx0 = ts.bounds.x;
  const v0 = ts.texture.version;
  check(bx0 === -HALF, `recentre: initial bounds.x should be ${-HALF}, got ${bx0}`);

  const cam = { x: 15000, z: 0 };
  let changedAt = -1;
  let mismatch = 0;
  let lastBx = bx0;
  let lastV = v0;
  for (let i = 0; i < 200; i++) {
    ts.update(cam, sun, 2.5);
    const bxNow = ts.bounds.x;
    const vNow = ts.texture.version;
    const boundsChanged = bxNow !== lastBx;
    const uploaded = vNow !== lastV;
    if (boundsChanged !== uploaded) mismatch++;
    if (boundsChanged && changedAt < 0) changedAt = i;
    lastBx = bxNow;
    lastV = vNow;
    if (changedAt >= 0 && !ts.busy) break;
  }
  check(mismatch === 0, `recentre: bounds changed without a texture upload (or vice versa) ${mismatch} time(s)`);
  check(changedAt >= 0, 'recentre: camera moved 15 km but the window never recentred');
  const expectX = Math.round(15000 / TEXEL) * TEXEL - HALF;
  check(ts.bounds.x === expectX, `recentre: bounds.x should be ${expectX}, got ${ts.bounds.x}`);
  check(ts.bounds.y === -HALF, `recentre: bounds.y (zMin) should be ${-HALF}, got ${ts.bounds.y}`);
  check(Math.abs(ts.bounds.z - 1 / SPAN) < 1e-12 && Math.abs(ts.bounds.w - 1 / SPAN) < 1e-12,
    'recentre: bounds.zw should hold 1/span on both axes');
}

// 7. Time budget: a deliberately slow heightAt must not push one update() past ~10 ms.
{
  const slow = (x, z) => {
    let s = 0;
    for (let k = 0; k < 40; k++) s += Math.sin(x * 1e-4 + k) * Math.cos(z * 1e-4 - k);
    // s is consumed so the loop cannot be optimised away.
    return (Math.abs(x) <= 100 ? 1000 : 0) + s * 0;
  };
  const ts = new TerrainShadow({ heightAt: slow, size: SIZE, texelM: TEXEL });
  const cam = { x: 0, z: 0 };
  const sun = sunAt(11.3, 0);
  let maxMs = 0;
  let calls = 0;
  while (calls < 5000) {
    const a = performance.now();
    ts.update(cam, sun, 2.5);
    const dt = performance.now() - a;
    if (dt > maxMs) maxMs = dt;
    calls++;
    if (ts.ready && !ts.busy) break;
  }
  check(ts.ready, 'budget: shadow never became ready under the slow heightAt');
  check(maxMs <= 10, `budget: one update() took ${maxMs.toFixed(2)} ms (limit 10 ms)`);
  check(calls > 1, 'budget: the work was not spread over several calls');
}

// 8. Disabled instance does no work and leaves the texture untouched.
{
  let calls = 0;
  const ts = new TerrainShadow({ heightAt: () => { calls++; return 0; }, size: SIZE, texelM: TEXEL });
  ts.enabled = false;
  for (let i = 0; i < 5; i++) ts.update({ x: 0, z: 0 }, sunAt(11.3, 0), 2.5);
  check(calls === 0 && !ts.ready && ts.texture === null, 'disabled: update() did work while enabled=false');
}

if (failures.length) {
  console.error(`terrain_shadow_test: ${failures.length} of ${checks} checks failed`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`terrain_shadow_test: ${checks} checks passed`);
