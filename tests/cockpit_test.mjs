// Headless acceptance tests for src/aircraft/cockpit.js — Feature 17.
// Run: node tests/cockpit_test.mjs
//
// Verifies the pure computeCockpitIndicators contract: AoA indexer state,
// master caution triggers, night backlight scaling and canopy rain opacity /
// scroll speed. Importing cockpit.js must not require a DOM.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { computeCockpitIndicators, createCockpit } from '../src/aircraft/cockpit.js';
import { CONFIG } from '../src/config.js';

let checks = 0;
const failures = [];
function ok(cond, msg, detail = '') {
  checks++;
  if (!cond) failures.push(msg + (detail ? ' — ' + detail : ''));
}

const D2R = Math.PI / 180;
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

function flight(over = {}) {
  return { aoa: 0, gearPos: 0, stall: false, speed: 0, onGround: false, ...over };
}

// ---------------------------------------------------------------------------
// 1. AoA indexer is dark with gear up or weight-on-wheels
// ---------------------------------------------------------------------------
{
  const gearUp = computeCockpitIndicators(flight({ aoa: 11.5 * D2R, gearPos: 0 }), {});
  ok(gearUp.aoaState === 'off', 'aoaState off when gear up', gearUp.aoaState);

  const onGround = computeCockpitIndicators(flight({ aoa: 2 * D2R, gearPos: 1, onGround: true }), {});
  ok(onGround.aoaState === 'off', 'aoaState off on ground even with gear down', onGround.aoaState);
}

// ---------------------------------------------------------------------------
// 2. AoA indexer fast / on-speed / slow bands (airborne, gear down)
// ---------------------------------------------------------------------------
{
  const aoaCase = (deg) => computeCockpitIndicators(
    flight({ aoa: deg * D2R, gearPos: 1, speed: 120 }), {},
  ).aoaState;
  ok(aoaCase(7) === 'fast', 'aoaState fast at 7 deg', aoaCase(7));
  ok(aoaCase(11.5) === 'onspeed', 'aoaState onspeed at 11.5 deg', aoaCase(11.5));
  ok(aoaCase(15) === 'slow', 'aoaState slow at 15 deg', aoaCase(15));
}

// ---------------------------------------------------------------------------
// 3. Master caution triggers and quiet cruise
// ---------------------------------------------------------------------------
{
  const base = flight({ gearPos: 1, speed: 200 });
  ok(computeCockpitIndicators({ ...base, stall: true }, {}).cautionActive === true, 'caution on stall');

  // 620 kts ≈ 318.96 m/s; 322 m/s ≈ 625.9 kts.
  const over = computeCockpitIndicators(flight({ gearPos: 1, speed: 322 }), {});
  ok(over.cautionActive === true, 'caution on overspeed > 620 kts', String(322 * 1.94384));

  ok(computeCockpitIndicators(base, { lowFuel: true }).cautionActive === true, 'caution on lowFuel');
  ok(computeCockpitIndicators(base, { rwrThreat: true }).cautionActive === true, 'caution on rwrThreat');
  ok(computeCockpitIndicators(base, { flameout: true }).cautionActive === true, 'caution on flameout');

  const cruise = computeCockpitIndicators(base, { night: 0.4, rain: 0.2 });
  ok(cruise.cautionActive === false, 'caution silent in normal cruise');
  ok(cruise.cautionFlash === false, 'cautionFlash false when inactive', String(cruise.cautionFlash));

  const flashing = computeCockpitIndicators({ ...base, stall: true }, { time: 0.4 });
  ok(typeof flashing.cautionFlash === 'boolean', 'cautionFlash boolean when active');
  ok(flashing.cautionFlash === (Math.sin(0.4 * 10) > -0.25), 'cautionFlash follows sin(time*10)');
}

// ---------------------------------------------------------------------------
// 4. Night backlighting increases monotonically with env.night
// ---------------------------------------------------------------------------
{
  let prevPanel = -Infinity;
  let prevFlood = -Infinity;
  let monotonicPanel = true;
  let monotonicFlood = true;
  const sample = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  for (const night of sample) {
    const ind = computeCockpitIndicators(flight({ gearPos: 1, speed: 120 }), { night });
    if (!(ind.panelEmissive > prevPanel)) monotonicPanel = false;
    if (!(ind.floodIntensity > prevFlood)) monotonicFlood = false;
    prevPanel = ind.panelEmissive;
    prevFlood = ind.floodIntensity;
  }
  ok(monotonicPanel, 'panelEmissive increases with night');
  ok(monotonicFlood, 'floodIntensity increases with night');

  const day = computeCockpitIndicators(flight(), { night: 0 });
  ok(close(day.panelEmissive, 0.7), 'panelEmissive base 0.7', String(day.panelEmissive));
  ok(close(day.floodIntensity, 1.6), 'floodIntensity base 1.6', String(day.floodIntensity));

  const full = computeCockpitIndicators(flight(), { night: 1 });
  ok(close(full.panelEmissive, 2.1), 'panelEmissive 2.1 at full night', String(full.panelEmissive));
  ok(close(full.floodIntensity, 4.0), 'floodIntensity 4.0 at full night', String(full.floodIntensity));

  const clamped = computeCockpitIndicators(flight(), { night: 3.5 });
  ok(close(clamped.panelEmissive, 2.1), 'panelEmissive clamps night above 1', String(clamped.panelEmissive));
  const negative = computeCockpitIndicators(flight(), { night: -2 });
  ok(close(negative.panelEmissive, 0.7), 'panelEmissive clamps night below 0', String(negative.panelEmissive));
}

// ---------------------------------------------------------------------------
// 5. Canopy rain opacity threshold and speed-dependent scroll
// ---------------------------------------------------------------------------
{
  ok(computeCockpitIndicators(flight({ speed: 150 }), { rain: 0 }).rainOpacity === 0, 'rainOpacity 0 when clear');
  ok(computeCockpitIndicators(flight({ speed: 150 }), { rain: 0.05 }).rainOpacity === 0, 'rainOpacity 0 at threshold 0.05');
  ok(computeCockpitIndicators(flight({ speed: 150 }), { rain: 0.4 }).rainOpacity > 0, 'rainOpacity positive in rain');
  ok(close(computeCockpitIndicators(flight(), { rain: 1 }).rainOpacity, 0.65), 'rainOpacity caps at 0.65');
  ok(computeCockpitIndicators(flight(), { rain: 1 }).rainOpacity <= 0.65, 'rainOpacity never above cap');

  const still = computeCockpitIndicators(flight({ speed: 0 }), {}).rainScrollSpeed;
  const slow = computeCockpitIndicators(flight({ speed: 100 }), {}).rainScrollSpeed;
  const fast = computeCockpitIndicators(flight({ speed: 300 }), {}).rainScrollSpeed;
  ok(close(still, 0.6), 'rainScrollSpeed baseline 0.6', String(still));
  ok(slow > still && fast > slow, 'rainScrollSpeed increases with airspeed', `${still}/${slow}/${fast}`);
  ok(computeCockpitIndicators(flight({ speed: 4000 }), {}).rainScrollSpeed === 4.1, 'rainScrollSpeed caps at 4.1');
}

// ---------------------------------------------------------------------------
// 6. Contract shape / headless safety
// ---------------------------------------------------------------------------
{
  const ind = computeCockpitIndicators(flight(), {});
  const keys = ['aoaState', 'cautionActive', 'cautionFlash', 'panelEmissive', 'floodIntensity', 'rainOpacity', 'rainScrollSpeed'];
  ok(keys.every((k) => k in ind), 'indicator object has all contract fields', Object.keys(ind).join(','));
  ok(typeof createCockpit === 'function', 'createCockpit still exported');

  const source = readFileSync(fileURLToPath(new URL('../src/aircraft/cockpit.js', import.meta.url)), 'utf8');
  for (const token of ['aoaUp', 'aoaMid', 'aoaDown', 'masterCaution', 'canopyRain', 'depthWrite: false']) {
    ok(source.includes(token), `cockpit.js wires ${token}`);
  }
}

// ---------------------------------------------------------------------------
// 7. Headless geometry build: the rebuilt cockpit must construct in Node, stay
//    inside the 75-mesh budget and keep the placement-accurate layout.
// ---------------------------------------------------------------------------
{
  const cockpit = createCockpit();
  ok(cockpit && cockpit.group && cockpit.group.isObject3D, 'createCockpit() builds headless');

  let meshes = 0;
  let instanced = 0;
  let badShadow = 0;
  cockpit.group.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    if (o.isInstancedMesh) instanced++;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const effect = mats.some((m) => !m || m.transparent
      || m.blending === 2 /* AdditiveBlending */
      || m.isMeshBasicMaterial);
    if (effect && o.castShadow) badShadow++;
  });
  ok(meshes <= 75, 'cockpit mesh count stays inside the 75-mesh budget', String(meshes));
  ok(meshes >= 30, 'cockpit keeps its detail (>= 30 meshes)', String(meshes));
  ok(instanced >= 3, 'repeated parts are still instanced', String(instanced));
  ok(badShadow === 0, 'transparent/additive/basic meshes never cast shadows', String(badShadow));

  for (const name of ['hudGlass', 'aoaUp', 'aoaMid', 'aoaDown', 'masterCaution',
    'canopyRain', 'cockpitSun', 'mfdScreenL', 'mfdScreenR', 'ded', 'icp',
    'mainInstrumentPanel']) {
    ok(!!cockpit.group.getObjectByName(name), `cockpit exposes ${name}`);
  }
  ok(!cockpit.group.getObjectByName('pedestal'), 'the non-authentic EHSI pedestal is gone');

  // Return-shape contract.
  const keys = ['group', 'update', 'hudGlass', 'mfdL', 'mfdR', 'screenL', 'screenR',
    'aoaIndexer', 'aoaUp', 'aoaMid', 'aoaDown', 'masterCaution', 'canopyRain',
    'cockpitSun', '_wasCockpitView'];
  ok(keys.every((k) => k in cockpit), 'createCockpit() keeps its return shape',
    keys.filter((k) => !(k in cockpit)).join(','));
  ok(cockpit.hudGlass === cockpit.group.getObjectByName('hudGlass'),
    'cockpit.hudGlass is the named combiner mesh');

  // Placement (reference layout, refs 12/16): MIP tilted −0.262 at (0, 0.726, −3.22),
  // 0.65 m wide upper field over two knee arches and a centre pedestal.
  const mip = cockpit.group.getObjectByName('mainInstrumentPanel');
  ok(Math.abs(mip.rotation.x + 0.262) < 1e-6, 'MIP tilt is −0.262 rad',
    String(mip.rotation.x));
  ok(close(mip.position.x, 0) && close(mip.position.y, 0.726) && close(mip.position.z, -3.22),
    'MIP sits at (0, 0.726, −3.22)', mip.position.toArray().join(','));
  const sl = cockpit.group.getObjectByName('mfdScreenL');
  const sr = cockpit.group.getObjectByName('mfdScreenR');
  ok(Math.abs(Math.abs(sl.position.x) - 0.180) < 1e-6
    && Math.abs(Math.abs(sr.position.x) - 0.180) < 1e-6,
    'MFDs flank the centre pedestal at x = ±0.180 (measured from refs 12/16)', `${sl.position.x}/${sr.position.x}`);
  {
    const plateBox = cockpit.group.getObjectByName('mipPlate').geometry.boundingBox;
    const w = plateBox.max.x - plateBox.min.x;
    ok(w > 0.62 && w < 0.68, 'MIP plate is ~0.65 m wide', w.toFixed(3));
  }
  const glass = cockpit.group.getObjectByName('hudGlass');
  const hudGroup = cockpit.group.getObjectByName('hud');
  ok(!!hudGroup && close(hudGroup.position.y, 1.24) && close(hudGroup.position.z, -3.15),
    'HUD combiner is at (0, 1.105, −3.150)',
    hudGroup ? hudGroup.position.toArray().join(',') : 'missing');
  ok(glass.parent === hudGroup, 'hudGlass rides the HUD group');
  const ded = cockpit.group.getObjectByName('ded');
  ok(close(ded.position.x, 0.160) && close(ded.position.y, 0.972) && close(ded.position.z, -3.165),
    'DED sits top right of the ICP, above the right MFD (refs 12/16)', ded.position.toArray().join(','));
  const icpGroup = cockpit.group.getObjectByName('icp');
  ok(icpGroup.position.z > mip.position.z + 0.10,
    'ICP stands proud of the main panel, toward the pilot', String(icpGroup.position.z));
  const seat = cockpit.group.getObjectByName('ejectionSeat');
  ok(close(seat.position.y, 0.41) && close(seat.position.z, -2.81),
    'ACES II seat pan is at (0, 0.410, −2.810)', seat.position.toArray().join(','));
  {
    // The headrest is right behind the design eye (it used to be 0.5 m aft).
    seat.updateWorldMatrix(true, true);
    const shell = cockpit.group.getObjectByName('seatShell');
    const p = shell.geometry.attributes.position;
    const eyeY = CONFIG.camera.cockpitEyeY;
    const eyeZ = CONFIG.camera.cockpitEyeZ;
    let nearestBehind = Infinity;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i) + seat.position.y;
      const z = p.getZ(i) + seat.position.z;
      if (Math.abs(y - eyeY) < 0.12 && z > eyeZ) nearestBehind = Math.min(nearestBehind, z - eyeZ);
    }
    ok(nearestBehind > 0.22 && nearestBehind < 0.34,
      'headrest sits 0.22..0.34 m behind the design eye', nearestBehind.toFixed(3));
  }

  // update() must run in headless Node for cockpit and external frames.
  let threw = null;
  try {
    const live = {
      aoa: 0.2, gearPos: 1, speed: 150, throttle: 0.7, stall: false,
      controls: { pitch: 0.1, roll: -0.2, yaw: 0.15 },
      position: { x: 0, y: 900, z: 0 }, verticalSpeed: 1.5, heading: 210,
      rollDeg: 4, pitchDeg: 2, gForce: 1.2,
    };
    for (let i = 0; i < 12; i++) {
      cockpit.update(1 / 60, live, {
        cockpitView: true, night: 0.35, rain: 0.4, time: i / 60,
        sunDir: { x: 0.4, y: 0.8, z: 0.4 }, overcast: 0.1,
      });
    }
    cockpit.update(1 / 60, {}, {});
    cockpit.update(1 / 60, live, { cockpitView: false });
  } catch (e) {
    threw = e;
  }
  ok(!threw, 'update() runs headless in both cockpit and external views',
    threw ? String(threw && threw.message) : '');
}

// ---------------------------------------------------------------------------
// 8. Pilot-eye render regressions: the seven visual bugs found in the live
//    cockpit screenshot must not come back.
// ---------------------------------------------------------------------------
{
  const live = createCockpit();

  // (1) HUD side struts stop on top of the glare shield — nothing may reach
  //     through it (y = 1.02) and dangle in front of the MFDs.
  const frame = live.group.getObjectByName('hudFrame');
  const bb = frame.geometry.boundingBox;
  const c = Math.cos(0.14), s = Math.sin(0.14);
  let strutMinY = Infinity;
  for (const y of [bb.min.y, bb.max.y]) {
    for (const z of [bb.min.z, bb.max.z]) {
      strutMinY = Math.min(strutMinY, live.group.getObjectByName('hud').position.y + y * c - z * s);
    }
  }
  ok(strutMinY >= 1.0095, 'HUD struts bottom out on the glare shield (y ≥ 1.01)',
    strutMinY.toFixed(4));

  // (2) ICP keypad: a painted face plus 20 keycaps standing proud of it.
  const icpFace = live.group.getObjectByName('icpFace');
  const keys = live.group.getObjectByName('icpKeys');
  ok(!!icpFace, 'ICP has a painted keypad face');
  ok(icpFace && close(icpFace.position.z, 0.0272), 'ICP face plane sits at z = +0.0272',
    icpFace ? String(icpFace.position.z) : 'missing');
  ok(keys && keys.count === 20, 'ICP keypad has 20 labelled keys', keys ? String(keys.count) : 'missing');
  if (keys) {
    const im = keys.instanceMatrix.array;
    ok(close(im[14], 0.031) && close(im[10], 0.010),
      'ICP keycaps centre on z = +0.031, 10 mm proud of the plate',
      im[14] + '/' + im[10]);
    ok(im[14] + im[10] / 2 > icpFace.position.z + 0.005,
      'ICP keycaps stand proud of the painted face',
      (im[14] + im[10] / 2).toFixed(4) + ' vs ' + icpFace.position.z.toFixed(4));
  }

  // (3) AR/NWS indexer face rides its own tilted group, proud of the housing.
  const arNws = live.group.getObjectByName('arNwsIndexer');
  ok(arNws && arNws.parent && arNws.parent.name === 'arNwsIndexerGroup',
    'AR/NWS face rides its own tilted group');
  ok(arNws && close(arNws.position.z, 0.0115),
    'AR/NWS face sits 1.5 mm proud of the housing front face',
    arNws ? String(arNws.position.z) : 'missing');
  ok(arNws && arNws.parent && close(arNws.parent.rotation.x, -0.12),
    'AR/NWS group keeps the aoaIndexer −0.12 rad tilt');

  // (4) Gear + CMDS panels bolt flat onto the inner sidewall fairing.
  for (const nm of ['gearPanel', 'cmdsPanel']) {
    const p = live.group.getObjectByName(nm);
    ok(!!p, `cockpit exposes ${nm}`);
    if (!p) continue;
    ok(close(p.rotation.y, Math.PI / 2), `${nm} faces inboard (rot.y = +π/2)`, String(p.rotation.y));
    ok(Math.abs(Math.abs(p.position.x) - 0.4386) < 1e-6,
      `${nm} sits flush on the fairing face (|x| = 0.4386, tub wall at 0.43)`, String(p.position.x));
  }

  // (5)-(7) Source-level contracts for the coaming cheeks, the standby ADI and
  // the re-sculpted grips.
  const src = readFileSync(fileURLToPath(new URL('../src/aircraft/cockpit.js', import.meta.url)), 'utf8');
  for (const token of ['drawStandbyADI', 'drawICPFront', 'stickBoot', 'FAIRING_FACE',
    'forward coaming cheek']) {
    ok(src.includes(token), `cockpit.js wires ${token}`);
  }
  ok(/CapsuleGeometry\(0\.0225/.test(src) && /CapsuleGeometry\(0\.0235/.test(src),
    'throttle and sidestick grips are contoured capsules, not boxes');
}

// ---------------------------------------------------------------------------
if (failures.length) {
  console.error(`\n${failures.length} cockpit check(s) FAILED:`);
  for (const f of failures) console.error('  ✗ ' + f);
  console.error(`\n${checks - failures.length}/${checks} passed`);
  process.exit(1);
}

console.log(`ALL COCKPIT CHECKS PASSED (${checks} checks)`);
process.exit(0);