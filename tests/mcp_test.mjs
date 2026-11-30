// Feature 11 acceptance test — local MCP server + browser bridge.
//
//   node tests/mcp_test.mjs
//
// Part A exercises src/core/mcp_bridge.js headlessly against a fake app.
// Part B boots mcp/server.mjs over stdio, speaks MCP initialize / tools/list /
// tools/call and drives a simulated browser client over the 127.0.0.1 HTTP
// bridge. No browser, no npm dependencies beyond the repo.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { McpBridge, attachMcpBridge, buildTelemetry, viewOf } from '../src/core/mcp_bridge.js';
import { FreeCamController } from '../src/aircraft/weapon_cam.js';
import { GameBridge, TOOLS, executeTool } from '../mcp/bridge_core.mjs';
import { falconDevBridgePlugin } from '../mcp/vite_plugin.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'mcp', 'server.mjs');

let checks = 0;
const failures = [];
function ok(cond, msg, detail = '') {
  checks++;
  if (!cond) failures.push(msg + (detail ? ' — ' + detail : ''));
}
function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}
function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const REQUIRED_TELEMETRY = [
  'kts', 'mach', 'altFt', 'aglFt', 'heading', 'pitch', 'roll', 'throttle',
  'afterburner', 'g', 'aoa', 'fuelLb', 'windDir', 'windKts', 'mode', 'mission',
  'targets', 'rwrContacts', 'ammo', 'fps',
];

// ===========================================================================
// Part A — browser bridge semantics (headless fake app)
// ===========================================================================

class V3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
  copy(v) {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }
  clone() {
    return new V3(this.x, this.y, this.z);
  }
  addScaledVector(v, s) {
    this.x += v.x * s;
    this.y += v.y * s;
    this.z += v.z * s;
    return this;
  }
  multiplyScalar(s) {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }
  length() {
    return Math.hypot(this.x, this.y, this.z);
  }
}

function makeQuaternion() {
  return {
    x: 0,
    y: 0,
    z: 0,
    w: 1,
    setFromAxisAngle(axis, angle) {
      const s = Math.sin(angle / 2);
      this.x = axis.x * s;
      this.y = axis.y * s;
      this.z = axis.z * s;
      this.w = Math.cos(angle / 2);
      return this;
    },
  };
}

function makeFlight() {
  return {
    position: new V3(1200, 850, -4300),
    velocity: new V3(0, 0, -210),
    quaternion: makeQuaternion(),
    rates: new V3(),
    controls: { pitch: 0, roll: 0, yaw: 0 },
    speed: 210,
    throttle: 0.72,
    targetThrottle: 0.72,
    afterburner: false,
    gearDown: true,
    gearPos: 1,
    gearTarget: 1,
    flapsIndex: 1,
    flapPos: 0.5,
    brake: false,
    onGround: false,
    crashed: false,
    crashReason: '',
    agl: 850,
    verticalSpeed: 0,
    gForce: 1.3,
    aoa: 0.052,
    beta: 0.01,
    stall: false,
    turbulence: 0.1,
    windDir: 270,
    windSpeed: 7,
    windGust: 0.2,
    headwind: 3,
    crosswind: 1,
    touchdown: 0,
    reset(spawn = {}) {
      this.position.set(spawn.x || 0, spawn.y || 0, spawn.z || 0);
      this.speed = 0;
      this.crashed = false;
      this.crashReason = '';
      return this;
    },
    get heading() {
      return 42.5;
    },
    get pitchDeg() {
      return 3.2;
    },
    get rollDeg() {
      return -1.4;
    },
    get forward() {
      const h = (this.heading * Math.PI) / 180;
      return { x: Math.sin(h), y: 0.05, z: -Math.cos(h) };
    },
  };
}

function makeApp(overrides = {}) {
  const flight = makeFlight();
  const app = {
    mode: 'fly',
    ready: true,
    fps: 58.6,
    canvas: null,
    renderer: null,
    hud: null,
    spawn: { airport: { code: 'KNYX', name: 'Nyxport Regional' } },
    input: { down: new Set() },
    aircraft: {
      flight,
      mode: 'cockpit',
      model: { position: new V3(), quaternion: makeQuaternion() },
      setMode(m) {
        this.mode = m;
        return m;
      },
      telemetry() {
        return {
          kts: 408.2,
          mach: 0.62,
          altFt: 2789,
          aglFt: 1200,
          heading: 42.5,
          pitch: 3.2,
          roll: -1.4,
          throttle: 0.72,
          afterburner: false,
          g: 1.3,
          aoa: 0.052,
          windDir: 270,
          windKts: 13.6,
          mode: 'cockpit',
          gear: true,
          flaps: 1,
          brake: false,
          stall: false,
          onGround: false,
          crashed: false,
          speedMs: 210,
          altitude: 850,
          night: 0.2,
          weather: 'few',
          clock: '15:30',
        };
      },
    },
    fuel: { lb: 6400 },
    weather: {
      presetName: 'few',
      windPresetName: 'auto',
      state: { turbulence: 0.2 },
      setPreset(name) {
        this.presetName = name;
      },
      setWindPreset(name) {
        this.windPresetName = name;
      },
    },
    time: {
      hour: 15.5,
      scaleIndex: 0,
      get scale() {
        return [1, 5, 20, 60, 300][this.scaleIndex];
      },
      get clock() {
        return '15:30';
      },
      setHour(h) {
        this.hour = ((h % 24) + 24) % 24;
      },
      setScaleIndex(i) {
        this.scaleIndex = (i + 5) % 5;
        return this.scale;
      },
    },
    sky: {
      night: 0.2,
      theater: 'temperate',
      setTheater(name) {
        this.theater = name;
      },
    },
    world: {
      heightAt: () => 720,
      terrain: {
        theater: 'temperate',
        setTheater(name) {
          this.theater = name;
        },
      },
    },
    ui: {
      toasts: [],
      toast(text, ms) {
        this.toasts.push({ text, ms });
      },
      setATC() {},
    },
    weapons: null,
    targets: null,
    missions: null,
    respawns: 0,
    respawn() {
      this.respawns++;
      this.aircraft.flight.reset({ x: 0, y: 80, z: 0, heading: 0 });
      this.mode = 'fly';
    },
    starts: 0,
    startFlight() {
      this.starts++;
      this.mode = 'fly';
    },
    ...overrides,
  };
  return app;
}

{
  // ---------------------------------------------------------------- telemetry
  const app = makeApp({
    targets: {
      targets: [
        {
          id: 'sam-1', kind: 'SAM', label: 'SA-6 BATTERY', alive: true, airborne: false,
          radarActive: true, lockState: 'LOCK', position: new V3(-1500, 120, -2600),
        },
        {
          id: 'mig-1', kind: 'BANDIT', label: 'MIG-29', alive: true, airborne: true,
          radarActive: false, lockState: 'IDLE', position: new V3(0, 3000, -9000),
        },
        {
          id: 'depot-1', kind: 'DEPOT', label: 'FUEL DEPOT', alive: false, airborne: false,
          radarActive: false, lockState: 'IDLE', position: new V3(900, 90, -1200),
        },
      ],
      enemyMissiles: [],
      findLockTarget: () => null,
    },
    missions: {
      missionId: 'sead',
      meta: { id: 'sead', label: 'WILD WEASEL' },
      status: 'ACTIVE',
      score: 350,
      totalObjectives: 3,
      destroyedCount: 1,
      steerpoint: { label: 'SA-6 RADAR', distanceNm: 4.2, relBearingDeg: 12, etaSec: 44 },
      radio: [
        { sender: 'MAGIC', text: 'CLEARED HOT', priority: 'info', age: 0.2, ttl: 7.5 },
        { sender: 'MAGIC', text: 'SPIKE! BEARING 240', priority: 'urgent', age: 0.4, ttl: 7.5 },
      ],
    },
  });
  const bridge = new McpBridge(app, { autoConnect: false, autoTick: false, telemetryMs: 0 });
  const t = await bridge.execute('get_telemetry', {});

  for (const key of REQUIRED_TELEMETRY) ok(key in t, 'telemetry has ' + key);
  ok(finite(t.kts) && finite(t.mach) && finite(t.altFt) && finite(t.aglFt), 'telemetry air data finite');
  ok(t.kts === 408.2, 'telemetry kts passes through aircraft.telemetry', String(t.kts));
  ok(t.mach === 0.62, 'telemetry mach passes through', String(t.mach));
  ok(t.altFt === 2789 && t.aglFt === 1200, 'telemetry altitudes pass through');
  ok(t.heading === 42.5 && t.pitch === 3.2 && t.roll === -1.4, 'telemetry attitude passes through');
  ok(t.aoa === 3, 'telemetry aoa converted to degrees', String(t.aoa));
  ok(t.fuelLb === 6400, 'telemetry uses integrated fuel system when present', String(t.fuelLb));
  ok(t.windDir === 270 && t.windKts === 13.6, 'telemetry wind passes through');
  ok(t.mode === 'fly' && t.camera === 'cockpit', 'telemetry reports app and camera mode');
  ok(t.fps === 59, 'telemetry rounds fps', String(t.fps));

  ok(t.mission && t.mission.id === 'sead', 'telemetry mission id');
  ok(t.mission.label === 'WILD WEASEL' && t.mission.status === 'ACTIVE', 'telemetry mission label/status');
  ok(t.mission.objectives.total === 3 && t.mission.objectives.destroyed === 1, 'telemetry mission objectives');
  ok(t.mission.steerpoint && t.mission.steerpoint.label === 'SA-6 RADAR', 'telemetry steerpoint');
  ok(t.mission.radio.length === 2 && t.mission.radio[1].priority === 'urgent', 'telemetry mission radio');

  ok(Array.isArray(t.targets) && t.targets.length === 3, 'telemetry lists targets');
  const sam = t.targets.find((x) => x.id === 'sam-1');
  ok(sam && sam.alive === true && finite(sam.distanceM) && finite(sam.bearingDeg), 'target summary fields');
  const depot = t.targets.find((x) => x.id === 'depot-1');
  ok(depot && depot.alive === false, 'destroyed target reported dead');

  ok(t.rwrContacts.length === 1, 'RWR derived from radiating targets', String(t.rwrContacts.length));
  ok(t.rwrContacts[0].id === 'sam-1' && t.rwrContacts[0].state === 'LOCK', 'RWR contact state');
  ok(t.ammo === null, 'ammo is null without an integrated weapon system');

  // Direct builder also works without aircraft.telemetry.
  const bare = makeApp();
  bare.aircraft.telemetry = undefined;
  delete bare.fuel;
  const bareT = buildTelemetry(bare, { fuelLb: 5000 });
  ok(bareT.kts > 0 && bareT.altFt > 0, 'telemetry falls back to flight model values');
  ok(bareT.fuelLb === 5000, 'telemetry falls back to bridge fuel model');
}

{
  // ------------------------------------------------------- set_environment
  const app = makeApp();
  const bridge = new McpBridge(app, { autoConnect: false });
  const res = await bridge.execute('set_environment', {
    weather: 'storm', wind: 'gale', theater: 'desert', hour: 21.5, timeScale: 20, camera: 'chase',
  });
  ok(res.ok === true && res.unsupported.length === 0, 'set_environment fully applied', JSON.stringify(res));
  ok(app.weather.presetName === 'storm', 'weather preset applied');
  ok(app.weather.windPresetName === 'gale', 'wind preset applied');
  ok(app.sky.theater === 'desert' && app.world.terrain.theater === 'desert', 'theater applied to sky and terrain');
  ok(Math.abs(app.time.hour - 21.5) < 1e-9, 'hour applied');
  ok(app.time.scaleIndex === 2 && res.applied.timeScale === 20, 'time scale applied');
  ok(app.aircraft.mode === 'chase', 'camera mode applied');
  ok(app.ui.toasts.length >= 2, 'environment changes toast the pilot');

  let err = null;
  try {
    await bridge.execute('set_environment', { weather: 'snow' });
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'invalid weather rejected');

  err = null;
  try {
    await bridge.execute('set_environment', {});
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'empty environment change rejected');

  const nearest = await bridge.execute('set_environment', { timeScale: 45 });
  ok(nearest.applied.timeScale === 20 || nearest.applied.timeScale === 60,
    'non-listed time scale snaps to nearest preset', JSON.stringify(nearest.applied));

  // quality: calls setQuality only when the preset differs
  const qCalls = [];
  const qApp = makeApp({
    preset: { name: 'medium' },
    setQuality(name) { qCalls.push(name); this.preset = { name }; },
  });
  const qBridge = new McpBridge(qApp, { autoConnect: false });
  const qRes = await qBridge.execute('set_environment', { quality: 'high' });
  ok(qCalls.length === 1 && qCalls[0] === 'high', 'quality change calls setQuality once', JSON.stringify(qCalls));
  ok(qRes.applied.quality === 'high', 'quality applied in response', JSON.stringify(qRes.applied));

  const qSame = await qBridge.execute('set_environment', { quality: 'high' });
  ok(qCalls.length === 1, 'quality unchanged does not call setQuality again');
  ok(qSame.applied.quality === 'high', 'unchanged quality still reported as applied');

  let qErr = null;
  try {
    await qBridge.execute('set_environment', { quality: 'ultra' });
  } catch (e) {
    qErr = e;
  }
  ok(qErr && qErr.code === 'INVALID_ARGUMENT', 'unknown quality rejected with INVALID_ARGUMENT');
}

{
  // ------------------------------------------------------- set_camera / wait_for_idle
  let err = null;
  const noCoords = new McpBridge(makeApp(), { autoConnect: false });
  try {
    await noCoords.execute('set_camera', {});
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'set_camera without place or x/z rejected');
  err = null;
  try {
    await noCoords.execute('set_camera', { x: 1 });
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'set_camera with x only rejected');

  const calls = [];
  const fakeApp = {
    ready: true,
    mode: 'fly',
    freeCam: {
      active: true,
      fov: 60,
      teleport(x, y, z, yaw, pitch) {
        calls.push([x, y, z, yaw, pitch]);
      },
    },
    world: { heightAt: () => 100 },
    ui: { showFreeCamBar() {} },
    hud: { setVisible() {} },
  };
  const camBridge = new McpBridge(fakeApp, { autoConnect: false });
  const cam = await camBridge.execute('set_camera', { x: 10, z: 20, heading: 90, agl: 300 });
  ok(cam.ok === true, 'set_camera returns ok');
  ok(calls.length === 1 && calls[0][0] === 10 && calls[0][2] === 20, 'set_camera teleports to x/z');
  ok(calls.length === 1 && calls[0][1] === 400, 'set_camera uses ground + agl for height', String(calls[0] && calls[0][1]));
  ok(calls.length === 1 && Math.abs(calls[0][3] + Math.PI / 2) < 1e-9, 'set_camera yaw = -heading (rad)', String(calls[0] && calls[0][3]));
  ok(calls.length === 1 && Math.abs(calls[0][4] - (-20 * Math.PI / 180)) < 1e-9, 'set_camera default pitch is -20 deg');

  const idle = await camBridge.execute('wait_for_idle', {});
  ok(idle.idle === true && idle.frames === 0, 'wait_for_idle resolves idle in Node', JSON.stringify(idle));
}

{
  // ------------------------------------------------------- telemetry.view (camera pose)
  const cam = new THREE.PerspectiveCamera(75, 16 / 9, 1, 100000);
  cam.position.set(100.04, 450.26, -2000);
  // heading 90 (east) => yaw = -90 deg; pitch -0.3 rad (≈ -17.19 deg)
  cam.quaternion.setFromEuler(new THREE.Euler(-0.3, -Math.PI / 2, 0, 'YXZ'));
  const app = makeApp({ camera: cam, freeCam: { active: true, fov: 75 } });
  const v = buildTelemetry(app, {}).view;
  ok(v && v.x === 100 && v.y === 450.3 && v.z === -2000, 'telemetry.view position rounded to 0.1 m', JSON.stringify(v));
  ok(v && Math.abs(v.heading - 90) < 0.05, 'telemetry.view heading 90 (east) from quaternion', String(v && v.heading));
  ok(v && Math.abs(v.pitch - (-17.2)) < 0.05, 'telemetry.view pitch in degrees (negative = down)', String(v && v.pitch));
  ok(v && v.fov === 75 && v.freeCam === true, 'telemetry.view carries fov and freeCam flag', JSON.stringify(v));

  const northCam = new THREE.PerspectiveCamera(60, 1, 1, 1000);
  const northV = buildTelemetry(makeApp({ camera: northCam }), {}).view;
  ok(northV && northV.heading === 0 && northV.pitch === 0 && northV.freeCam === false,
    'identity camera reads heading 0 / pitch 0 / freeCam false', JSON.stringify(northV));

  ok(buildTelemetry(makeApp(), {}).view === undefined, 'telemetry omits view when app has no camera');
  const junkCam = { position: { x: 1, y: 2, z: 3 }, quaternion: { x: NaN, y: 0, z: 0, w: 1 } };
  ok(buildTelemetry(makeApp({ camera: junkCam }), {}).view === undefined, 'telemetry omits view for non-finite quaternion');

  // Round trip: set_camera -> render camera (via the real free-cam update) -> get_telemetry.view
  const rtCam = new THREE.PerspectiveCamera(60, 1, 1, 100000);
  const freeCam = new FreeCamController();
  const rtApp = makeApp({
    camera: rtCam,
    freeCam,
    world: { heightAt: () => 100 },
    ui: { showFreeCamBar() {}, toast() {} },
    hud: { setVisible() {} },
    toggleFreeCam() { freeCam.active = !freeCam.active; },
  });
  const rtBridge = new McpBridge(rtApp, { autoConnect: false, telemetryMs: 0 });
  const set = await rtBridge.execute('set_camera', { x: 500, z: -800, agl: 200, heading: 250, pitch: -35, fov: 70 });
  ok(set.ok === true, 'round trip: set_camera accepted');
  freeCam.update(1 / 60, rtCam, {}, null);
  const rt = (await rtBridge.execute('get_telemetry')).view;
  ok(rt && Math.abs(rt.heading - 250) <= 0.5, 'round trip: heading matches set_camera (±0.5°)', String(rt && rt.heading));
  ok(rt && Math.abs(rt.pitch - (-35)) <= 0.5, 'round trip: pitch matches set_camera (±0.5°)', String(rt && rt.pitch));
  ok(rt && rt.x === 500 && rt.y === 300 && rt.z === -800, 'round trip: position matches set_camera',
    JSON.stringify(rt));
  ok(rt && rt.fov === 70 && rt.freeCam === true, 'round trip: fov and freeCam reported', JSON.stringify(rt));

  const wrap = new FreeCamController();
  wrap.active = true;
  wrap.teleport(0, 0, 0, -Math.PI / 2 - 0.01, -0.1); // heading ≈ 90.6 deg
  const wrapCam = new THREE.PerspectiveCamera(60, 1, 1, 1000);
  wrap.update(1 / 60, wrapCam, {}, null);
  const wv = viewOf(makeApp({ camera: wrapCam, freeCam: wrap }));
  ok(wv && wv.heading >= 0 && wv.heading < 360 && Math.abs(wv.heading - 90.6) < 0.2,
    'heading normalised into [0,360)', String(wv && wv.heading));
}

{
  // ------------------------------------------------------- set_flight_state
  const app = makeApp();
  const bridge = new McpBridge(app, { autoConnect: false, telemetryMs: 0 });
  const f = app.aircraft.flight;

  app.mode = 'menu';
  const res = await bridge.execute('set_flight_state', {
    throttle: 0.95, gear: false, flaps: 2, brakes: true,
  });
  ok(app.mode === 'fly' && app.starts === 1, 'set_flight_state leaves the menu and starts flight');
  ok(res.applied.throttle === 0.95 && f.throttle === 0.95 && f.targetThrottle === 0.95, 'throttle applied');
  ok(res.applied.gear === false && f.gearDown === false && f.gearTarget === 0, 'gear up applied');
  ok(f.flapsIndex === 2 && f.brake === true, 'flaps and brakes applied');

  const gearToggle = await bridge.execute('set_flight_state', { gear: 'toggle' });
  ok(gearToggle.applied.gear === true && f.gearDown === true, 'gear toggle flips back down');

  const ap = await bridge.execute('set_flight_state', {
    autopilot: 'ALT_HDG', altitudeFt: 3048, heading: 90,
  });
  ok(ap.autopilot.mode === 'ALT_HDG' && ap.autopilot.altitudeFt === 3048, 'autopilot mode + target altitude');
  ok(ap.autopilot.headingDeg === 90, 'autopilot target heading normalised');

  // Autopilot tick injects virtual keys into the real Input layer.
  bridge._tick(Date.now());
  ok(app.input.down.has('KeyS'), 'ALT_HDG selects nose-up virtual key');
  ok(app.input.down.has('KeyD'), 'ALT_HDG rolls toward target heading');
  await bridge.execute('set_flight_state', { autopilot: 'OFF' });
  bridge._tick(Date.now());
  ok(!app.input.down.has('KeyS') && !app.input.down.has('KeyD'), 'autopilot OFF releases virtual keys');

  const tp = await bridge.execute('set_flight_state', {
    teleport: { x: -2000, y: 1500, z: 3000, heading: 270, speedMs: 250 },
  });
  ok(tp.applied.teleport.x === -2000 && f.position.y === 1500 && f.position.z === 3000, 'teleport moves the jet');
  ok(Math.abs(f.velocity.x + 250) < 1e-6 && Math.abs(f.velocity.z) < 1e-6, 'teleport sets velocity along west heading');
  ok(f.onGround === false && f.crashed === false, 'teleport clears ground/crash state');
  ok(Math.abs(f.quaternion.y + Math.SQRT1_2) < 1e-6, 'teleport sets heading quaternion');

  let err = null;
  try {
    await bridge.execute('set_flight_state', {});
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'empty flight-state change rejected');
}

{
  // ------------------------------------------------------------ set_controls
  const app = makeApp();
  const bridge = new McpBridge(app, { autoConnect: false });
  const res = await bridge.execute('set_controls', { pitch: 0.6, roll: -0.4, yaw: 0.2, throttleDelta: 1, durationMs: 80 });
  ok(res.ok === true && res.keys.includes('KeyS') && res.keys.includes('KeyD'), 'pulse maps stick to keys');
  ok(res.keys.includes('KeyQ') && res.keys.includes('ShiftLeft'), 'pulse maps rudder and throttle');
  ok(app.input.down.has('KeyS') && app.input.down.has('KeyD'), 'pulse presses keys immediately');
  await delay(150);
  ok(!app.input.down.has('KeyS') && !app.input.down.has('KeyD'), 'pulse releases keys after duration');

  // A key physically held by the pilot must survive a virtual pulse.
  app.input.down.add('KeyW');
  await bridge.execute('set_controls', { pitch: -1, durationMs: 60 });
  await delay(120);
  ok(app.input.down.has('KeyW'), 'virtual pulse does not steal a key the pilot is holding');
  app.input.down.delete('KeyW');

  const dead = await bridge.execute('set_controls', { pitch: 0.01, durationMs: 60 });
  ok(dead.keys.length === 0, 'sub-deadband pulse applies no keys');
}

{
  // ----------------------------------------------------------- send_radio
  const app = makeApp();
  const bridge = new McpBridge(app, { autoConnect: false });
  const r1 = await bridge.execute('send_radio', { sender: 'MAGIC', text: 'VIPER 1-1 CLEARED HOT', priority: 'urgent' });
  ok(r1.queued === true && r1.sender === 'MAGIC' && r1.text === 'VIPER 1-1 CLEARED HOT', 'radio call queued');
  ok(r1.priority === 'urgent' && r1.radio.length === 1, 'radio priority and queue length');
  ok(app.ui.toasts.some((t) => t.text.includes('VIPER 1-1 CLEARED HOT')), 'radio call toasts the pilot');

  for (let i = 0; i < 5; i++) {
    await bridge.execute('send_radio', { text: 'CALL ' + i });
  }
  const t = await bridge.execute('get_telemetry', {});
  ok(t.mission && t.mission.radio.length === 3, 'radio queue trimmed to the newest 3');
  ok(t.mission.radio[2].text === 'CALL 4', 'radio queue keeps the newest callout');

  let err = null;
  try {
    await bridge.execute('send_radio', { text: '   ' });
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'empty radio text rejected');
}

{
  // --------------------------------------------------------- combat_action
  const app = makeApp();
  const fired = [];
  app.weapons = {
    selected: 'GUN',
    ammo: { GUN: 510, AIM9: 4, MK82: 6, FLARE: 30 },
    selectWeapon(type) {
      this.selected = type;
      return this.selected;
    },
    fire(flight) {
      this.ammo[this.selected]--;
      fired.push(this.selected);
      return { fired: true, type: this.selected, targetId: 'sam-1' };
    },
    deployFlare() {
      this.ammo.FLARE--;
      return { deployed: true };
    },
  };
  const bridge = new McpBridge(app, { autoConnect: false });

  const sel = await bridge.execute('combat_action', { action: 'select_weapon', weapon: 'AIM9' });
  ok(sel.ok === true && app.weapons.selected === 'AIM9', 'weapon selected');
  ok(sel.ammo && sel.ammo.rounds.AIM9 === 4, 'ammo reported after selection');

  const shot = await bridge.execute('combat_action', { action: 'fire' });
  ok(shot.fired === true && shot.weapon === 'AIM9' && shot.targetId === 'sam-1', 'weapon fired');
  ok(fired.length === 1 && app.weapons.ammo.AIM9 === 3, 'fire consumed ammo');

  const flares = await bridge.execute('combat_action', { action: 'deploy_flares' });
  ok(flares.deployed === true && app.weapons.ammo.FLARE === 29, 'flares deployed');

  const nvg = await bridge.execute('combat_action', { action: 'toggle_nvg' });
  ok(nvg.nvg === true && bridge.state.nvg === true, 'NVG toggled on');

  const ejected = await bridge.execute('combat_action', { action: 'eject' });
  ok(ejected.ejected === true && app.aircraft.flight.crashed === true, 'ejection crashes the jet');

  const bare = new McpBridge(makeApp(), { autoConnect: false });
  let err = null;
  try {
    await bare.execute('combat_action', { action: 'fire' });
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'UNAVAILABLE', 'combat without weapon system reports UNAVAILABLE');

  err = null;
  try {
    await bare.execute('combat_action', { action: 'warp' });
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'unknown combat action rejected');
}

{
  // --------------------------------------------------------- start_mission
  const app = makeApp();
  const specs = [
    { id: 'sead-radar-0', kind: 'RADAR', label: 'SA-6 RADAR', x: 900, z: -9000 },
    { id: 'sead-sam-1', kind: 'SAM', label: 'SA-2 BATTERY', x: -400, z: -9500 },
  ];
  app.missions = {
    missionId: 'free',
    meta: { id: 'free', label: 'FREE FLIGHT' },
    status: 'FREE',
    radio: [],
    startMission(id, spawn, world) {
      this.missionId = id;
      this.status = 'ACTIVE';
      this.totalObjectives = specs.length;
      this.destroyedCount = 0;
      this.spawn = spawn;
      this.world = world;
      return specs;
    },
  };
  let spawned = null;
  app.targets = {
    targets: [],
    spawnScenario(list, world) {
      spawned = { list, world };
      this.targets = list.map((s) => ({ ...s, alive: true }));
    },
  };
  const bridge = new McpBridge(app, { autoConnect: false });

  const res = await bridge.execute('start_mission', { mission: 'sead' });
  ok(res.ok === true && res.mission.id === 'sead' && res.mission.status === 'ACTIVE', 'mission started');
  ok(app.missions.missionId === 'sead', 'mission director received the sortie id');
  ok(app.missions.spawn.heading === 42.5 && app.missions.spawn.airport.code === 'KNYX', 'spawn carries heading and airport');
  ok(spawned && spawned.list.length === 2 && spawned.world === app.world, 'target scenario spawned');
  ok(res.targets.total === 2 && res.targets.alive === 2, 'target counts reported');

  const resp = await bridge.execute('start_mission', { mission: 'strike', respawn: true });
  ok(resp.respawned === false && app.respawns === 1, 'respawn flag resets to runway before starting the mission');

  let err = null;
  try {
    await bridge.execute('start_mission', { mission: 'nope' });
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'unknown mission rejected');

  // Without a mission director the command gracefully resets to the runway.
  const bare = makeApp();
  const bareBridge = new McpBridge(bare, { autoConnect: false });
  const fallback = await bareBridge.execute('start_mission', { mission: 'cap' });
  ok(fallback.ok === true && fallback.respawned === true && bare.respawns === 1, 'start_mission falls back to respawn');
  ok(typeof fallback.note === 'string' && fallback.note.length > 0, 'fallback explains the missing director');
}

{
  // ------------------------------------------------------ misc bridge rails
  const app = makeApp();
  const bridge = new McpBridge(app, { autoConnect: false });
  let err = null;
  try {
    await bridge.execute('nope', {});
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'UNKNOWN_TOOL', 'unknown tool rejected');

  err = null;
  try {
    await bridge.execute('get_telemetry', null);
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'INVALID_ARGUMENT', 'null arguments rejected');

  err = null;
  try {
    await bridge.execute('capture_screenshot', {});
  } catch (e) {
    err = e;
  }
  ok(err && err.code === 'UNAVAILABLE', 'screenshot without a DOM reports UNAVAILABLE');

  const attached = attachMcpBridge(app, { autoConnect: false });
  ok(attached instanceof McpBridge && attached.app === app, 'attachMcpBridge creates a bridge');
  ok(attachMcpBridge(app, { autoConnect: false }) === attached, 'attachMcpBridge is idempotent');
  attached.stop();
}

// ===========================================================================
// Part B — MCP server over stdio + simulated browser over HTTP
// ===========================================================================

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let child = null;
let mock = null;

try {
  child = spawn(process.execPath, [SERVER, '--port', '0', '--timeout', '1200'], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d;
  });

  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not announce its bridge port')), 10000);
    child.stderr.on('data', () => {
      const m = /browser bridge listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stderr);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('server exited before listen, code ' + code + '\n' + stderr));
    });
  });

  const BASE = `http://127.0.0.1:${port}`;
  ok(port > 0 && port < 65536, 'server announced a real TCP port', String(port));
  ok(/127\.0\.0\.1/.test(stderr), 'server binds the HTTP bridge to 127.0.0.1 only');

  // ------------------------------------------------------------ MCP plumbing
  let buffer = '';
  const pending = new Map();
  const inbox = [];
  const waiters = [];
  let nextId = 1;
  const protocolGarbage = [];

  function deliver(msg) {
    for (let i = 0; i < waiters.length; i++) {
      if (waiters[i].predicate(msg)) {
        const waiter = waiters.splice(i, 1)[0];
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
        return;
      }
    }
    inbox.push(msg);
  }

  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        protocolGarbage.push(line);
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null && msg.id !== undefined) {
        const entry = pending.get(String(msg.id));
        if (entry) {
          pending.delete(String(msg.id));
          clearTimeout(entry.timer);
          entry.resolve(msg);
          continue;
        }
      }
      deliver(msg);
    }
  });

  function waitMessage(predicate, timeoutMs = 8000) {
    const foundIndex = inbox.findIndex(predicate);
    if (foundIndex !== -1) return Promise.resolve(inbox.splice(foundIndex, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i !== -1) waiters.splice(i, 1);
          reject(new Error('timed out waiting for MCP message'));
        }, timeoutMs),
      };
      waiters.push(waiter);
    });
  }

  function rpc(method, params, timeoutMs = 8000) {
    const id = nextId++;
    const message = { jsonrpc: '2.0', id, method };
    if (params !== undefined) message.params = params;
    child.stdin.write(JSON.stringify(message) + '\n');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(String(id));
        reject(new Error('timed out: ' + method));
      }, timeoutMs);
      pending.set(String(id), { resolve, timer });
    });
  }

  function notify(method, params) {
    const message = { jsonrpc: '2.0', method };
    if (params !== undefined) message.params = params;
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  let health = null;
  {
    const res = await fetch(BASE + '/health');
    health = await res.json();
  }
  ok(health && health.ok === true, 'bridge /health responds');
  ok(health.host === '127.0.0.1' && health.port === port, 'health reports the loopback listener');
  ok(health.clients === 0 && health.pending === 0, 'bridge starts with no clients or pending calls');

  // ------------------------------------------------------------- initialize
  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'mcp-test', version: '1.0.0' },
  });
  ok(init && init.jsonrpc === '2.0', 'initialize speaks JSON-RPC 2.0');
  ok(init.result && init.result.protocolVersion === '2025-06-18', 'initialize echoes supported protocol version');
  ok(init.result.capabilities && init.result.capabilities.tools, 'initialize advertises tools capability');
  ok(init.result.serverInfo && init.result.serverInfo.name === 'falcon-infinite', 'initialize names the server');
  ok(typeof init.result.instructions === 'string' && init.result.instructions.length > 20, 'initialize supplies instructions');

  notify('notifications/initialized', {});

  const ping = await rpc('ping', {});
  ok(ping.result && deepEqual(ping.result, {}), 'ping returns an empty result');

  // -------------------------------------------------------------- tools/list
  const list = await rpc('tools/list', {});
  const tools = list.result && list.result.tools;
  ok(Array.isArray(tools) && tools.length === 23, 'tools/list returns 23 tools', String(tools && tools.length));
  const expected = [
    'get_telemetry', 'set_flight_state', 'set_controls', 'combat_action',
    'set_environment', 'start_mission', 'send_radio', 'capture_screenshot',
    'set_camera', 'wait_for_idle', 'get_position', 'probe_screen', 'measure', 'list_tabs',
    'layers', 'set_layers', 'texlab_preview', 'set_render_size', 'close_tab',
    'tune_list', 'tune_get', 'tune_set', 'tune_save',
  ];
  ok(deepEqual(tools.map((t) => t.name).sort(), [...expected].sort()), 'tool names match the feature contract');
  for (const tool of tools) {
    ok(typeof tool.description === 'string' && tool.description.length > 20, tool.name + ' has a description');
    ok(tool.inputSchema && tool.inputSchema.type === 'object', tool.name + ' has an object inputSchema');
  }
  const setEnvSchema = tools.find((t) => t.name === 'set_environment').inputSchema;
  ok(deepEqual(setEnvSchema.properties.weather.enum, ['clear', 'few', 'scattered', 'overcast', 'storm', 'thunderstorm']),
    'weather enum documented');
  ok(setEnvSchema.properties.timeScale.enum.includes(20), 'time scale enum documented');

  // ------------------------------------------------- simulated browser client
  const snapshot = {
    ts: 1700000000000,
    kts: 412.5,
    mach: 0.63,
    altFt: 18000,
    aglFt: 17400,
    heading: 87.5,
    pitch: 4.2,
    roll: -12.5,
    throttle: 0.82,
    afterburner: false,
    g: 2.4,
    aoa: 5.1,
    fuelLb: 5120,
    windDir: 300,
    windKts: 18.2,
    mode: 'fly',
    mission: { id: 'sead', label: 'WILD WEASEL', status: 'ACTIVE', score: 350 },
    targets: [{ id: 'sam-1', kind: 'SAM', label: 'SA-6', alive: true, distanceM: 2400, bearingDeg: 84 }],
    rwrContacts: [{ id: 'sam-1', kind: 'SAM', state: 'LOCK', bearingRad: 0.2, distanceM: 2400 }],
    ammo: { GUN: 510, AIM9: 4, MK82: 6, FLARE: 30 },
    fps: 60,
  };

  class MockBrowser {
    constructor(base) {
      this.base = base;
      this.running = false;
      this.seen = [];
      this.snapshot = snapshot;
      this.radios = [];
      this.controller = new AbortController();
    }
    async start() {
      this.running = true;
      this.loopPromise = this.loop();
    }
    stop() {
      this.running = false;
      this.controller.abort();
    }
    async loop() {
      while (this.running) {
        try {
          const res = await fetch(`${this.base}/commands?wait=800&client=mock-browser`, {
            signal: this.controller.signal,
          });
          if (!res.ok) throw new Error('poll HTTP ' + res.status);
          const data = await res.json();
          for (const command of data.commands) await this.handle(command);
        } catch {
          if (!this.running) return;
          await delay(80);
        }
      }
    }
    async handle(command) {
      this.seen.push({ tool: command.tool, args: command.args });
      let result;
      if (command.tool === 'get_telemetry') {
        result = { ...this.snapshot };
      } else if (command.tool === 'set_environment') {
        result = { ok: true, applied: { ...command.args }, unsupported: [] };
        this.snapshot = { ...this.snapshot, weather: command.args.weather || this.snapshot.weather, clock: '21:30' };
      } else if (command.tool === 'send_radio') {
        const message = {
          sender: command.args.sender || 'MAGIC',
          text: command.args.text,
          priority: command.args.priority || 'info',
        };
        this.radios.push(message);
        result = { ok: true, queued: true, ...message, radio: this.radios.slice(-3) };
      } else if (command.tool === 'capture_screenshot') {
        result = { ok: true, png: PNG_BASE64, width: 1, height: 1, bytes: PNG_BASE64.length };
      } else {
        result = { ok: true, tool: command.tool, args: command.args };
      }
      await this.post('/result', { id: command.id, ok: true, result });
      await this.post('/telemetry', { client: 'mock-browser', telemetry: this.snapshot });
    }
    async post(pathname, body) {
      const res = await fetch(this.base + pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('POST ' + pathname + ' HTTP ' + res.status);
      return res.json().catch(() => null);
    }
  }

  mock = new MockBrowser(BASE);
  await mock.start();
  await delay(150);

  // Prime the telemetry cache exactly as the real bridge does.
  {
    const res = await fetch(BASE + '/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(snapshot),
    });
    ok(res.ok, 'telemetry POST accepted');
  }

  // ---------------------------------------------------- get_telemetry (cache)
  {
    const reply = await rpc('tools/call', { name: 'get_telemetry', arguments: {} });
    ok(reply.result && !reply.result.isError, 'get_telemetry succeeds');
    const textPayload = JSON.parse(reply.result.content[0].text);
    ok(deepEqual(textPayload, snapshot), 'get_telemetry returns the exact cached snapshot');
    ok(deepEqual(reply.result.structuredContent, snapshot), 'get_telemetry fills structuredContent');
    ok(reply.result.content[0].type === 'text', 'get_telemetry content is text');
  }

  // ----------------------------------------------- get_telemetry (fresh trip)
  {
    const reply = await rpc('tools/call', { name: 'get_telemetry', arguments: { fresh: true } });
    const payload = JSON.parse(reply.result.content[0].text);
    ok(payload.kts === 412.5 && payload.fuelLb === 5120, 'fresh telemetry round-trips through the browser');
    ok(mock.seen.some((c) => c.tool === 'get_telemetry'), 'fresh telemetry dispatched a real command');
  }

  // ---------------------------------------------------------- set_environment
  {
    const args = { weather: 'storm', wind: 'gale', hour: 21.5, timeScale: 20, camera: 'chase' };
    const reply = await rpc('tools/call', { name: 'set_environment', arguments: args });
    ok(!reply.result.isError, 'set_environment succeeds');
    const payload = JSON.parse(reply.result.content[0].text);
    ok(deepEqual(payload.applied, args), 'set_environment response echoes applied state');
    ok(deepEqual(reply.result.structuredContent, payload), 'set_environment structuredContent matches text');
    const seen = mock.seen.filter((c) => c.tool === 'set_environment').pop();
    ok(deepEqual(seen.args, args), 'browser received the exact set_environment arguments');
  }

  // -------------------------------------------------------------- send_radio
  {
    const args = { sender: 'MAGIC', text: 'VIPER 1-1 CLEARED HOT', priority: 'urgent' };
    const reply = await rpc('tools/call', { name: 'send_radio', arguments: args });
    const payload = JSON.parse(reply.result.content[0].text);
    ok(payload.ok === true && payload.queued === true, 'send_radio queued');
    ok(payload.sender === 'MAGIC' && payload.text === 'VIPER 1-1 CLEARED HOT', 'radio text round-trips verbatim');
    ok(payload.priority === 'urgent', 'radio priority round-trips');
    const seen = mock.seen.filter((c) => c.tool === 'send_radio').pop();
    ok(deepEqual(seen.args, args), 'browser received the exact radio call');
  }

  // ------------------------------------------------------- capture_screenshot
  {
    const reply = await rpc('tools/call', { name: 'capture_screenshot', arguments: {} });
    const result = reply.result;
    ok(!result.isError, 'capture_screenshot succeeds');
    ok(Array.isArray(result.content) && result.content.length === 2, 'screenshot returns image + text content');
    ok(result.content[0].type === 'image' && result.content[0].mimeType === 'image/png', 'screenshot image content shape');
    ok(result.content[0].data === PNG_BASE64, 'screenshot base64 round-trips exactly');
    const meta = JSON.parse(result.content[1].text);
    ok(meta.width === 1 && meta.height === 1 && meta.format === 'png', 'screenshot metadata accurate');
    ok(result.structuredContent.width === 1, 'screenshot structuredContent carries dimensions');
  }

  // ------------------------------------------------------------ error paths
  {
    const reply = await rpc('tools/call', { name: 'not_a_tool', arguments: {} });
    ok(reply.error && reply.error.code === -32602, 'unknown tool is -32602');
  }
  {
    const reply = await rpc('tools/call', { arguments: {} });
    ok(reply.error && reply.error.code === -32602, 'tools/call without name is -32602');
  }
  {
    const reply = await rpc('does/not/exist', {});
    ok(reply.error && reply.error.code === -32601, 'unknown method is -32601');
  }
  {
    child.stdin.write('{ this is not json }\n');
    const reply = await waitMessage((m) => m.error && m.error.code === -32700, 4000);
    ok(reply.error.code === -32700 && reply.id === null, 'malformed JSON is -32700 with null id');
  }

  // --------------------------------------------------------- HTTP hardening
  {
    const res = await fetch(BASE + '/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
      body: JSON.stringify(snapshot),
    });
    ok(res.status === 403, 'non-loopback Origin rejected', String(res.status));
  }
  {
    const res = await fetch(BASE + '/commands?wait=50', {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    ok(res.status === 200 && res.headers.get('access-control-allow-origin') === 'http://127.0.0.1:5173',
      'loopback Origin gets CORS headers');
  }
  {
    const res = await fetch(BASE + '/telemetry', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
    });
    ok(res.status === 204, 'CORS preflight accepted', String(res.status));
    ok(res.headers.get('access-control-allow-methods').includes('POST'), 'preflight advertises POST');
  }
  {
    const res = await fetch(BASE + '/result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'unknown-command', ok: true, result: {} }),
    });
    const body = await res.json();
    ok(res.status === 200 && body.settled === false, 'unknown result id is ignored safely');
  }

  // ------------------------------------------------------ offline behaviour
  mock.stop();
  await delay(200);
  {
    const started = Date.now();
    const reply = await rpc('tools/call', { name: 'set_environment', arguments: { weather: 'clear' } }, 6000);
    const elapsed = Date.now() - started;
    ok(reply.result && reply.result.isError === true, 'tool call fails cleanly when the browser is gone');
    const payload = JSON.parse(reply.result.content[0].text);
    ok(payload.ok === false && ['BRIDGE_OFFLINE', 'BRIDGE_TIMEOUT'].includes(payload.error.code),
      'offline error code is stable', JSON.stringify(payload.error));
    ok(elapsed < 5000, 'offline failure is bounded by the result timeout', elapsed + ' ms');
  }

  // ------------------------------------------------------------- shutdown
  child.stdin.end();
  const exit = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ code: 'timeout' }), 5000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
  ok(exit.code === 0, 'server exits 0 on stdin close', JSON.stringify(exit));
  ok(!/uncaught|unhandled rejection|ERROR/.test(stderr), 'server logged no crash on stderr', stderr.slice(-400));
  ok(protocolGarbage.length === 0, 'server stdout carried only JSON-RPC frames', protocolGarbage.join('|'));
} finally {
  if (mock) mock.stop();
  if (child && child.exitCode === null) child.kill('SIGKILL');
}

// ===========================================================================
// Summary
// ===========================================================================

// ===========================================================================
// Part C — active-tab routing, /call API, screenshots, proxy + Vite host
// ===========================================================================

function delayed(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, timeoutMs = 4000, label = 'condition') {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for ' + label);
    await delayed(20);
  }
}

async function postJson(url, body, headers = { 'Content-Type': 'application/json' }) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function errorOf(promise) {
  try {
    await promise;
    return null;
  } catch (err) {
    return err;
  }
}

async function startBridge(extra = {}) {
  const bridge = new GameBridge({ port: 0, resultTimeoutMs: 1500, screenshotTimeoutMs: 3000, ...extra });
  await bridge.listen();
  return bridge;
}

// A fake browser tab: long-polls /commands with its own id and query, answers
// through POST /result. respond=false swallows commands (tab never answers).
class FakeTab {
  constructor(base, id, query = {}) {
    this.base = base;
    this.id = id;
    this.query = query;
    this.seen = [];
    this.running = false;
    this.loop = null;
    this.respond = true;
    this.answer = (cmd) => ({ ok: true, tool: cmd.tool, who: this.id });
  }

  start(waitMs = 300) {
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        try {
          const params = new URLSearchParams({ wait: String(waitMs), client: this.id });
          for (const [key, value] of Object.entries(this.query)) params.set(key, String(value));
          const res = await fetch(this.base + '/commands?' + params.toString());
          const data = await res.json();
          for (const cmd of data.commands) {
            this.seen.push(cmd);
            if (!this.respond) continue;
            const result = await this.answer(cmd);
            await postJson(this.base + '/result', { id: cmd.id, ok: true, result });
          }
        } catch {
          if (this.running) await delayed(50);
        }
      }
    })();
    return this;
  }

  async stop() {
    this.running = false;
    if (this.loop) await this.loop;
  }
}

const TEXT_PLAIN = { 'Content-Type': 'text/plain;charset=UTF-8' };

{
  // ---------------------------------------- two visible tabs, newest focus wins
  const bridge = await startBridge();
  const base = 'http://127.0.0.1:' + bridge.port;
  const A = new FakeTab(base, 'tab-a', {
    visible: '1', focus: '0', focusAt: '1000', inputAt: '0', href: '/a?x=1',
  });
  const B = new FakeTab(base, 'tab-b', {
    visible: '1', focus: '1', focusAt: '2000', inputAt: '0', href: '/b',
  });
  A.answer = (cmd) => ({ ok: true, tool: cmd.tool, who: 'A' });
  B.answer = (cmd) => ({ ok: true, tool: cmd.tool, who: 'B' });
  A.start();
  B.start();
  try {
    await waitFor(() => bridge.clientsPayload().clients.length === 2, 3000, 'two tabs');
    const reply = await executeTool(bridge, 'set_environment', { weather: 'clear' });
    ok(reply.who === 'B', 'visible tabs: the newest focusAt wins', JSON.stringify(reply));
    ok(B.seen.length === 1 && A.seen.length === 0, 'a command reaches only the active tab');

    const clients = await (await fetch(base + '/clients')).json();
    ok(clients.ok === true && clients.active === 'tab-b', 'GET /clients names the active tab');
    const entry = clients.clients.find((c) => c.id === 'tab-b');
    ok(entry && entry.href === '/b' && entry.visible === true && entry.focus === true && entry.focusAt === 2000,
      'GET /clients entry carries href, visible, focus, focusAt', JSON.stringify(entry));
    ok(entry && entry.live === true && entry.active === true && typeof entry.ageMs === 'number'
      && 'inputAt' in entry && 'title' in entry, 'GET /clients entry carries live, active, ageMs, inputAt, title');
    const other = clients.clients.find((c) => c.id === 'tab-a');
    ok(other && other.href === '/a?x=1' && other.live === true && other.active === false,
      'a live but inactive tab is listed as not active');

    // Telemetry is stored per client; bridge.telemetry follows the active tab.
    await postJson(base + '/telemetry', { client: 'tab-a', telemetry: { kts: 111 } });
    await postJson(base + '/telemetry', { client: 'tab-b', telemetry: { kts: 222 } });
    ok(bridge.telemetry && bridge.telemetry.kts === 222, 'bridge.telemetry is the active tab\'s snapshot', JSON.stringify(bridge.telemetry));
    const aBefore = A.seen.length;
    const fast = await executeTool(bridge, 'get_telemetry', {});
    ok(fast.kts === 222 && A.seen.length === aBefore, 'get_telemetry fast path uses the active tab cache');
    await postJson(base + '/telemetry', { kts: 5 });
    ok(bridge.telemetry.kts === 222, 'telemetry without a client id lands on "default", not the active tab');

    // Presence: hiding the active tab moves commands to the other visible tab.
    B.query.visible = '0';
    const hide = await postJson(base + '/presence', {
      client: 'tab-b', visible: false, focus: false, focusAt: 2000, inputAt: 2000, href: '/b', title: 'Falcon B',
    });
    ok(hide.status === 200 && hide.body.active === 'tab-a', 'presence hides tab B and activity moves to A', JSON.stringify(hide.body));
    const hidden = await executeTool(bridge, 'set_environment', { weather: 'few' });
    ok(hidden.who === 'A' && B.seen.length === 1, 'a hidden tab never receives commands');

    const lt = await executeTool(bridge, 'list_tabs', {});
    ok(lt.ok === true && lt.active === 'tab-a' && Array.isArray(lt.clients), 'list_tabs answers from bridge state');
    ok(B.seen.length === 1, 'list_tabs makes no browser round-trip');
  } finally {
    await A.stop();
    await B.stop();
    await bridge.close();
  }
}

{
  // ------------------------------------ hidden-only tabs, explicit override
  const bridge = await startBridge();
  const base = 'http://127.0.0.1:' + bridge.port;
  const H1 = new FakeTab(base, 'hid-1', { visible: '0' });
  const H2 = new FakeTab(base, 'hid-2', { visible: '0' });
  H1.answer = (cmd) => ({ ok: true, tool: cmd.tool, who: 'H1' });
  H1.start();
  H2.start();
  try {
    await waitFor(() => bridge.clientsPayload().clients.length === 2, 3000, 'hidden tabs');
    const err = await errorOf(executeTool(bridge, 'set_environment', { weather: 'clear' }));
    ok(err && err.code === 'NO_ACTIVE_TAB' && err.message.includes('hid-1'),
      'hidden-only tabs -> NO_ACTIVE_TAB naming the tabs', err && err.message);

    const explicit = await executeTool(bridge, 'set_environment', { weather: 'clear' }, { client: 'hid-1' });
    ok(explicit.who === 'H1' && H2.seen.length === 0, 'explicit client id overrides routing');

    const unknown = await errorOf(executeTool(bridge, 'set_environment', {}, { client: 'ghost' }));
    ok(unknown && unknown.code === 'UNKNOWN_CLIENT', 'unknown explicit client -> UNKNOWN_CLIENT');

    const payload = await (await fetch(base + '/clients')).json();
    ok(payload.active === null && payload.clients.every((c) => c.active === false),
      'GET /clients reports no active tab when only hidden tabs exist');
  } finally {
    await H1.stop();
    await H2.stop();
    await bridge.close();
  }
}

{
  // ------------------------------------------- presence gone rejects the tab's work
  const bridge = await startBridge();
  const base = 'http://127.0.0.1:' + bridge.port;
  const E = new FakeTab(base, 'tab-gone', { visible: '1' });
  E.respond = false;
  E.start(4000);
  try {
    await waitFor(() => bridge.activeClient() !== null, 3000, 'gone tab live');
    const pending = executeTool(bridge, 'set_environment', { weather: 'clear' }, { client: 'tab-gone' })
      .then(() => null, (e) => e);
    await waitFor(() => E.seen.length === 1, 3000, 'command delivered to the tab');
    E.running = false;
    const gone = await postJson(base + '/presence', JSON.stringify({ client: 'tab-gone', gone: true }), TEXT_PLAIN);
    ok(gone.status === 200 && gone.body.gone === true, 'gone beacon accepted from a text/plain body', JSON.stringify(gone));
    const err = await pending;
    ok(err && err.code === 'TAB_CLOSED', 'in-flight command fails with TAB_CLOSED', err && err.code);
    const entry = (await (await fetch(base + '/clients')).json()).clients.find((c) => c.id === 'tab-gone');
    ok(entry && entry.live === false, 'a gone tab is no longer live');
    const after = await errorOf(executeTool(bridge, 'set_environment', {}, { client: 'tab-gone' }));
    ok(after && ['BRIDGE_OFFLINE', 'UNKNOWN_CLIENT'].includes(after.code), 'commands to a gone tab are refused', after && after.code);
  } finally {
    await E.stop();
    await bridge.close();
  }
}

{
  // ------------------------------------------------ POST /call round trip + errors
  const bridge = await startBridge();
  const base = 'http://127.0.0.1:' + bridge.port;
  const C = new FakeTab(base, 'call-tab', { visible: '1', href: '/cockpit' });
  C.answer = (cmd) => ({ ok: true, applied: { ...cmd.args } });
  C.start();
  try {
    await waitFor(() => bridge.activeClient() !== null, 3000, 'call tab live');
    const res = await postJson(base + '/call', { tool: 'set_environment', args: { weather: 'storm' } });
    ok(res.status === 200 && res.body.ok === true && res.body.tool === 'set_environment', 'POST /call round trip', JSON.stringify(res.body));
    ok(res.body.client && res.body.client.id === 'call-tab' && res.body.client.href === '/cockpit',
      'POST /call reports the tab that ran the call');
    ok(res.body.result && res.body.result.applied.weather === 'storm', 'POST /call returns the browser payload');

    const ghost = await postJson(base + '/call', { tool: 'set_environment', client: 'ghost', args: {} });
    ok(ghost.status === 404 && ghost.body.error.code === 'UNKNOWN_CLIENT', 'POST /call unknown client -> 404 UNKNOWN_CLIENT');
    const malformed = await postJson(base + '/call', { args: {} });
    ok(malformed.status === 400 && malformed.body.error.code === 'INVALID_CALL', 'POST /call without tool -> 400');
    const nope = await postJson(base + '/call', { tool: 'nope' });
    ok(nope.status === 400 && nope.body.error.code === 'UNKNOWN_TOOL', 'POST /call unknown tool -> 400 UNKNOWN_TOOL');
    const badArgs = await postJson(base + '/call', { tool: 'set_environment', args: [1] });
    ok(badArgs.status === 400 && badArgs.body.error.code === 'INVALID_ARGUMENT', 'POST /call array args -> 400');
    const list = await postJson(base + '/call', { tool: 'list_tabs' });
    ok(list.status === 200 && list.body.result.active === 'call-tab' && list.body.client === null,
      'POST /call list_tabs answers without a tab');
    const foreign = await postJson(base + '/call', { tool: 'set_environment', args: {} }, {
      'Content-Type': 'application/json', Origin: 'http://evil.example',
    });
    ok(foreign.status === 403, 'POST /call rejects a non-loopback Origin');
  } finally {
    await C.stop();
    await bridge.close();
  }
}

{
  // ------------------------------- page-advertised tools route without a server list entry
  const bridge = await startBridge();
  const base = 'http://127.0.0.1:' + bridge.port;
  const P = new FakeTab(base, 'page-tab', { visible: '1', tools: 'set_environment,page_only_tool' });
  P.answer = (cmd) => ({ ok: true, ran: cmd.tool, args: { ...cmd.args } });
  P.start();
  try {
    await waitFor(() => bridge.activeClient() !== null, 3000, 'page tab live');
    const r = await postJson(base + '/call', { tool: 'page_only_tool', args: { k: 1 } });
    ok(r.status === 200 && r.body.ok === true && r.body.result.ran === 'page_only_tool' && r.body.result.args.k === 1,
      'page-only tool advertised by the tab is dispatched via POST /call', JSON.stringify(r.body));
    const other = await postJson(base + '/call', { tool: 'page_not_advertised', args: {} });
    ok(other.status === 400 && other.body.error.code === 'UNKNOWN_TOOL',
      'tool the tab did not advertise -> 400 UNKNOWN_TOOL (advertised list does not widen)');
    const nope2 = await postJson(base + '/call', { tool: 'nope' });
    ok(nope2.status === 400 && nope2.body.error.code === 'UNKNOWN_TOOL', 'nope still UNKNOWN_TOOL with an advertising tab');

    // Presence POST carries the list too, and invalid names are dropped.
    const pres = await postJson(base + '/presence', {
      client: 'presence-tab', visible: false, tools: 'presence_tool,Bad Name,../x,' + 'a'.repeat(65),
    });
    ok(pres.status === 200, 'POST /presence accepts a tools list');
    const presRec = bridge.clients.get('presence-tab');
    ok(presRec && presRec.tools.has('presence_tool') && presRec.tools.size === 1,
      'presence tools are sanitised (invalid names dropped)', presRec ? [...presRec.tools].join('|') : 'no record');
  } finally {
    await P.stop();
    await bridge.close();
  }

  // A tab that does not advertise the tool gets UNKNOWN_TOOL, even when it is the active tab.
  const bare = await startBridge();
  const bareBase = 'http://127.0.0.1:' + bare.port;
  const Q = new FakeTab(bareBase, 'bare-tab', { visible: '1', tools: 'set_environment' });
  Q.start();
  try {
    await waitFor(() => bare.activeClient() !== null, 3000, 'bare tab live');
    const r = await postJson(bareBase + '/call', { tool: 'page_only_tool', args: {} });
    ok(r.status === 400 && r.body.error.code === 'UNKNOWN_TOOL', 'tab without page_only_tool -> 400 UNKNOWN_TOOL');
  } finally {
    await Q.stop();
    await bare.close();
  }
}

{
  // ------------------------------------------------ capture_screenshot writes a PNG
  const root = path.join(ROOT, '.temp', 'tasks', 'mcp_test_root');
  fs.rmSync(root, { recursive: true, force: true });
  const bridge = await startBridge({ root });
  const base = 'http://127.0.0.1:' + bridge.port;
  const S = new FakeTab(base, 'shot-tab', { visible: '1' });
  S.answer = () => ({ ok: true, png: PNG_BASE64, width: 1, height: 1 });
  S.start();
  try {
    await waitFor(() => bridge.activeClient() !== null, 3000, 'shot tab live');
    const r1 = await postJson(base + '/call', { tool: 'capture_screenshot', args: {} });
    ok(r1.status === 200, 'capture_screenshot via /call succeeds', JSON.stringify(r1.body));
    const shot = r1.body.result || {};
    const dir = path.join(root, '.temp', 'agent', 'shots');
    ok(typeof shot.path === 'string' && path.dirname(shot.path) === dir
      && /^\d{8}-\d{6}-\d{3}\.png$/.test(path.basename(shot.path)),
      'screenshot lands in <root>/.temp/agent/shots with a stamped name', JSON.stringify(shot));
    ok(shot.width === 1 && shot.height === 1 && shot.png === undefined, 'screenshot result is path/width/height without base64');
    const bytes = fs.readFileSync(shot.path);
    ok(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47, 'screenshot file is a PNG');
    const r2 = await postJson(base + '/call', { tool: 'capture_screenshot', args: {}, inline: true });
    ok(r2.body.result.png === PNG_BASE64 && r2.body.result.path !== shot.path, 'inline:true adds base64 and a new file');
  } finally {
    await S.stop();
    await bridge.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

{
  // ------------------------------------------------ legacy tabs (no visible param)
  const bridge = await startBridge();
  const base = 'http://127.0.0.1:' + bridge.port;
  const L = new FakeTab(base, 'legacy-tab', {}).start();
  try {
    await waitFor(() => bridge.activeClient() !== null, 3000, 'legacy tab live');
    const r = await executeTool(bridge, 'set_environment', { weather: 'few' });
    ok(r.who === 'legacy-tab', 'legacy tabs without visible params still receive commands', JSON.stringify(r));
  } finally {
    await L.stop();
    await bridge.close();
  }
}

{
  // ------------------------------------------------ tool schemas for the new tools
  const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  ok(byName.get_position && byName.get_position.inputSchema.type === 'object', 'get_position schema present');
  const probe = byName.probe_screen.inputSchema.properties.points;
  ok(probe.minItems === 1 && probe.maxItems === 32, 'probe_screen accepts 1..32 points');
  const measure = byName.measure.inputSchema;
  ok(deepEqual(measure.required, ['from', 'to']), 'measure requires from and to');
  ok(deepEqual(measure.properties.from.anyOf[0].enum, ['jet', 'camera', 'look']), 'measure from accepts jet/camera/look');
  ok(measure.properties.to.anyOf[1].type === 'object', 'measure refs accept objects');
  ok(!('client' in measure.properties) && !('client' in byName.probe_screen.inputSchema.properties),
    'MCP tool schemas carry no client property');
}

{
  // ------------------------------------------------ proxy mode: server defers to the owner
  const bridge = await startBridge();
  const base = 'http://127.0.0.1:' + bridge.port;
  const P = new FakeTab(base, 'proxy-tab', { visible: '1' });
  P.answer = (cmd) => ({ ok: true, via: 'proxy', tool: cmd.tool, args: cmd.args });
  P.start();
  const child = spawn(process.execPath, [SERVER, '--port', String(bridge.port)], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let childStderr = '';
  child.stderr.on('data', (d) => {
    childStderr += d;
  });
  const replies = [];
  let childBuf = '';
  child.stdout.on('data', (chunk) => {
    childBuf += chunk;
    let nl;
    while ((nl = childBuf.indexOf('\n')) !== -1) {
      const line = childBuf.slice(0, nl).trim();
      childBuf = childBuf.slice(nl + 1);
      if (line) replies.push(JSON.parse(line));
    }
  });
  const call = (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return waitFor(() => replies.find((m) => m.id === id), 8000, method);
  };
  try {
    await waitFor(() => /proxy mode -> http:\/\/127\.0\.0\.1:\d+/.test(childStderr), 8000, 'proxy mode log');
    ok(!/browser bridge listening/.test(childStderr), 'proxy mode does not open a second bridge');
    const list = await call(1, 'tools/list', {});
    ok(list.result && list.result.tools.length === 23, 'proxy mode serves tools/list locally');
    const reply = await call(2, 'tools/call', { name: 'set_environment', arguments: { weather: 'clear' } });
    ok(reply.result && reply.result.isError === false && reply.result.structuredContent.via === 'proxy',
      'proxy mode forwards tools/call to the owning bridge', JSON.stringify(reply.result));
    const tabs = await call(3, 'tools/call', { name: 'list_tabs', arguments: {} });
    ok(tabs.result && tabs.result.structuredContent.active === 'proxy-tab', 'proxy mode forwards list_tabs');
    const bad = await call(4, 'tools/call', { name: 'send_radio', arguments: { text: '' } });
    ok(bad.result && bad.result.isError === false, 'proxy mode relays a tool that succeeds in the browser');
  } finally {
    child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await P.stop();
    await bridge.close();
  }
}

{
  // ------------------------------------------------ Vite-hosted bridge plugin
  const infos = [];
  const warns = [];
  const logger = { info: (m) => infos.push(m), warn: (m) => warns.push(m) };
  const plugin = falconDevBridgePlugin({ port: 0 });
  ok(plugin.name === 'falcon-dev-bridge' && plugin.apply === 'serve' && typeof plugin.configureServer === 'function',
    'vite plugin has the expected shape');

  const hub = new EventEmitter();
  const fakeServer = { config: { root: ROOT, logger }, httpServer: hub };
  await plugin.configureServer(fakeServer);
  const first = globalThis.__falconDevBridge;
  ok(first instanceof GameBridge && first.port > 0, 'vite plugin starts one bridge on globalThis');
  ok(infos.length === 1 && /^falcon agent bridge: http:\/\/127\.0\.0\.1:\d+ \(POST \/call, GET \/clients\)$/.test(infos[0]),
    'vite plugin logs one info line', infos.join(' | '));
  const health = await (await fetch('http://127.0.0.1:' + first.port + '/health')).json();
  ok(health.hostKind === 'vite' && health.active === null, 'vite bridge reports hostKind vite on /health');

  // Restarting the Vite config retires the previous instance.
  await plugin.configureServer(fakeServer);
  ok(first.server.listening === false && globalThis.__falconDevBridge !== first && globalThis.__falconDevBridge instanceof GameBridge,
    'restart closes the previous bridge and starts a new one');

  // Closing the Vite http server closes the bridge.
  const second = globalThis.__falconDevBridge;
  hub.emit('close');
  await delayed(50);
  ok(second.server.listening === false && globalThis.__falconDevBridge === null, 'vite server close shuts the bridge down');

  // Port already owned by a standalone falcon MCP bridge: warn and skip, never throw.
  const occupant = await startBridge();
  const warns2 = [];
  const busy = falconDevBridgePlugin({ port: occupant.port });
  let threw = null;
  try {
    await busy.configureServer({ config: { root: ROOT, logger: { info() {}, warn: (m) => warns2.push(m) } }, httpServer: null });
  } catch (err) {
    threw = err;
  }
  ok(threw === null, 'configureServer never throws when the port is busy');
  ok(warns2.length === 1 && warns2[0].includes('owns'), 'busy port owned by a falcon MCP server is reported, not fatal', warns2.join(' | '));
  await occupant.close();
  globalThis.__falconDevBridge = null;
}

console.log(`mcp checks: ${checks}, failures: ${failures.length}`);
for (const failure of failures) console.log('  FAIL ' + failure);
if (failures.length) {
  process.exitCode = 1;
} else {
  console.log('ALL MCP CHECKS PASSED');
}