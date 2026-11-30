// Node-only acceptance test for the star sky (src/sim/stars.js + public/media/stars.bin).
// Run: node tests/stars_test.mjs
//
// 1. GMST at J2000.0 = 280.46 deg.
// 2. Polaris altitude ~ observer latitude at any time (lat 45.9).
// 3. Sirius from Ljubljana, 2024-01-15 23:00 UTC: south, alt 15-30, az 150-210.
// 4. Limiting magnitude ramp is monotonic and spans 0.5 -> 6.0.
// 5. bvToRgb: -0.3 is bluish, 1.6 is reddish.
// 6. stars.bin: count 8200-8600, size = count*16, Vega and Sirius present,
//    bright entries (Vmag < 0.1) >= 3.
// 7. StarField: the GPU-side rotation (object quaternion) reproduces starDirection.
// Exits 0 and prints ALL STARS CHECKS PASSED.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
  greenwichSiderealDeg,
  localSiderealDeg,
  starDirection,
  bvToRgb,
  limitingMagnitude,
  starDataFromBuffer,
  StarField,
} from '../src/sim/stars.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(here, '..', 'public', 'media', 'stars.bin');
const META = path.join(here, '..', 'public', 'media', 'stars_meta.json');

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}

const LJUBLJANA = { lat: 46.05, lon: 14.51 };

// 1. GMST
{
  const g = greenwichSiderealDeg(new Date(Date.UTC(2000, 0, 1, 12, 0, 0)));
  check(Math.abs(g - 280.46) <= 0.01, `GMST J2000 = ${g.toFixed(4)}, want 280.46 +-0.01`);
}

// 2. Polaris altitude = latitude
{
  const lat = 45.9;
  const dirs = [];
  const base = Date.UTC(2024, 0, 15, 0, 0, 0);
  for (let h = 0; h < 24; h += 3) {
    const d = new Date(base + h * 3600 * 1000);
    const lst = localSiderealDeg(d, 14.5);
    const v = starDirection(37.95, 89.26, lst, lat, [0, 0, 0]);
    const alt = Math.asin(v[1]) * 180 / Math.PI;
    dirs.push(alt);
    check(Math.abs(alt - lat) <= 1, `Polaris alt at ${h}h = ${alt.toFixed(3)}, want ${lat} +-1`);
  }
}

// 3. Sirius from Ljubljana
{
  const d = new Date(Date.UTC(2024, 0, 15, 23, 0, 0));
  const lst = localSiderealDeg(d, LJUBLJANA.lon);
  const v = starDirection(101.29, -16.72, lst, LJUBLJANA.lat, [0, 0, 0]);
  const alt = Math.asin(v[1]) * 180 / Math.PI;
  // az clockwise from north: north = -Z, east = +X
  let az = Math.atan2(v[0], -v[2]) * 180 / Math.PI;
  if (az < 0) az += 360;
  check(alt >= 15 && alt <= 30, `Sirius alt = ${alt.toFixed(2)}, want 15..30`);
  check(az >= 150 && az <= 210, `Sirius az = ${az.toFixed(2)}, want 150..210`);
}

// 4. Limiting magnitude ramp
{
  check(limitingMagnitude(-0.5) === -Infinity, 'no stars above sun -1 deg');
  check(Math.abs(limitingMagnitude(-1.0) - 0.5) < 1e-9, 'limMag at -1 deg = 0.5');
  check(Math.abs(limitingMagnitude(-18.0) - 6.0) < 1e-9, 'limMag at -18 deg = 6.0');
  check(limitingMagnitude(-40) === 6.0, 'limMag stays 6.0 in full dark');
  let prev = -Infinity;
  let monotonic = true;
  for (let s = -1.0; s >= -30; s -= 0.05) {
    const m = limitingMagnitude(s);
    if (m < prev - 1e-12) monotonic = false;
    prev = m;
  }
  check(monotonic, 'limiting magnitude is not monotonic as the sun sets');
  check(limitingMagnitude(-10, 1) < limitingMagnitude(-10, 0), 'full moon lowers limiting magnitude');
}

// 5. Colour from B-V
{
  const blue = bvToRgb(-0.3);
  const red = bvToRgb(1.6);
  check(blue[2] > blue[0], `bvToRgb(-0.3) not bluish: ${blue}`);
  check(red[0] > red[2], `bvToRgb(1.6) not reddish: ${red}`);
  for (const c of [...blue, ...red]) check(c >= 0 && c <= 1, 'bvToRgb out of 0..1');
}

// 6. Catalogue file
let data;
let count;
{
  const buf = fs.readFileSync(BIN);
  ({ data, count } = starDataFromBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
  check(count >= 8200 && count <= 8600, `stars.bin count = ${count}, want 8200..8600`);
  check(buf.byteLength === count * 16, `stars.bin size ${buf.byteLength} != count*16`);
  const meta = JSON.parse(fs.readFileSync(META, 'utf8'));
  check(meta.count === count, `stars_meta count ${meta.count} != ${count}`);
  check(meta.epoch === 'J2000', 'stars_meta epoch is not J2000');

  const nearest = (ra, dec) => {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < count; i++) {
      const dra = (data[i * 4] - ra) * Math.cos(dec * Math.PI / 180);
      const ddec = data[i * 4 + 1] - dec;
      const d = dra * dra + ddec * ddec;
      if (d < bestD) { bestD = d; best = i; }
    }
    return { i: best, sep: Math.sqrt(bestD) };
  };
  const vega = nearest(279.23, 38.78);
  const sirius = nearest(101.29, -16.72);
  check(vega.sep < 0.05 && Math.abs(data[vega.i * 4 + 2] - 0.03) < 0.1, 'Vega missing from stars.bin');
  check(sirius.sep < 0.05 && Math.abs(data[sirius.i * 4 + 2] + 1.46) < 0.1, 'Sirius missing from stars.bin');

  let bright = 0;
  for (let i = 0; i < count; i++) if (data[i * 4 + 2] < 0.1) bright++;
  check(bright >= 3, `only ${bright} stars with Vmag < 0.1`);
}

// 7. StarField: GPU-side rotation matches starDirection
{
  const field = new StarField(THREE, { data, count });
  const when = new Date(Date.UTC(2024, 0, 15, 23, 0, 0));
  field.update(when, LJUBLJANA.lat, LJUBLJANA.lon, -30, { x: 1000, y: 200, z: -500 });
  const obj = field.object3D;
  check(obj.visible === true, 'StarField hidden at sun -30 deg');
  check(obj.position.x === 1000 && obj.position.z === -500, 'StarField not centred on camera');

  const sirius = (() => {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < count; i++) {
      const d = (data[i * 4] - 101.29) ** 2 + (data[i * 4 + 1] + 16.72) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  })();
  const p = new THREE.Vector3().fromBufferAttribute(obj.geometry.attributes.position, sirius);
  p.applyQuaternion(obj.quaternion);
  const expect = starDirection(data[sirius * 4], data[sirius * 4 + 1],
    localSiderealDeg(when, LJUBLJANA.lon), LJUBLJANA.lat, [0, 0, 0]);
  const err = Math.hypot(p.x - expect[0], p.y - expect[1], p.z - expect[2]);
  check(err < 1e-4, `GPU rotation differs from starDirection by ${err}`);

  field.update(when, LJUBLJANA.lat, LJUBLJANA.lon, -10, { x: 0, y: 0, z: 0 });
  check(obj.visible === true, 'StarField hidden at sun -10 deg (should be visible)');
  field.update(when, LJUBLJANA.lat, LJUBLJANA.lon, -0.5, { x: 0, y: 0, z: 0 });
  check(obj.visible === false, 'StarField still visible at sun -0.5 deg');
  field.dispose();
}

// 8. Sky integration (Node: no window, so no catalogue fetch and no star field)
{
  const fieldProbe = new StarField(THREE, { data, count });
  const mat = fieldProbe.material;
  check(mat.depthWrite === false, 'star material must not write depth');
  check(mat.fog === false, 'star material must ignore fog');
  check(mat.toneMapped === false, 'star material must bypass tonemapping');
  check(fieldProbe.object3D.renderOrder < 0, 'stars must draw before clouds (renderOrder < 0)');
  check(/gl_Position\.z = gl_Position\.w;/.test(mat.vertexShader), 'star vertex shader must pin depth to far plane');
  fieldProbe.dispose();

  const { SkySystem } = await import('../src/sim/sky.js');
  const added = [];
  const scene = { add(o) { added.push(o); }, fog: null };
  const sky = new SkySystem(scene, { toneMappingExposure: 1, shadowMap: { autoUpdate: true } });
  check(sky.stars === null, 'sky must not load stars in Node');
  check(!added.some((o) => o && o.name === 'StarField'), 'no StarField added in Node');
  const cam = { position: new THREE.Vector3(0, 300, 0) };
  const weather = { state: { overcast: 0, fog: 0.0002 } };
  let threw = null;
  try {
    sky.update(1 / 60, { dateUTC: (out) => out.setTime(Date.UTC(2026, 10, 30, 22, 0)) }, weather, cam, 0);
  } catch (err) {
    threw = err;
  }
  check(threw === null, `sky.update without stars must not throw (${threw && threw.message})`);
}

if (failures.length) {
  console.error(`STARS CHECKS FAILED (${failures.length}/${checks}):`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`ALL STARS CHECKS PASSED (${checks} checks, ${count} stars)`);
