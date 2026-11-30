// FALCON / INFINITE — browser-side MCP bridge client (Feature 11).
//
// The local MCP server (mcp/server.mjs) listens on 127.0.0.1:5179. This module
// long-polls it for tool commands, executes them against window.__falcon, and
// posts telemetry snapshots plus tool results back over plain HTTP.
//
// Ownership: this file never touches the render loop or the DOM tree. It reads
// and mutates the live app objects that main.js already owns, and it injects
// virtual key state through the existing Input layer so flight commands travel
// the same path as real pilot input.
//
// Load it from the game entry point with:
//   import { attachMcpBridge } from './core/mcp_bridge.js';
//   attachMcpBridge(app);
// or import it anywhere with the page opened as.../?mcp=1 (or in Vite dev
// mode) and it self-installs once window.__falcon exists.

import { CONFIG, WEATHER, WIND, THEATERS, QUALITY } from '../config.js';
import {
  snapshotCamera,
  probeScreen,
  describePoint,
  probeContextOf,
  bearingRange,
  screenRay,
  raycastHeight,
} from './world_probe.js';
import { sunTimes, moonIllumination, DEFAULT_GEO } from '../sim/astro.js';
import { setTexLabPreview, texLabState } from '../app/texlab_preview.js';
import {
  listTunables, setTunable, applyValues, clearOverride, setAbSaved, isAbSaved, saveToDisk,
} from './tunables.js';

export const BRIDGE_URL = 'http://127.0.0.1:5179';
export const BRIDGE_VERSION = '1.0.0';

const AP_MODES = ['OFF', 'ALT_HDG', 'ATT'];
const CAMERA_MODES = ['cockpit', 'chase', 'wing', 'orbit', 'flyby'];
const WEAPON_TYPES = ['GUN', 'AIM9', 'MK82', 'BFFG'];
const RADIO_PRIORITIES = ['info', 'warn', 'urgent'];
const MISSION_IDS = ['free', 'sead', 'strike', 'cap'];

const FUEL_CAPACITY_LB = 7160; // F-16C internal fuel, pounds
const RADIO_TTL = 7.5;
const RADIO_MAX = 3;
const METERS_TO_FEET = 3.280839895;
const MPS_TO_KTS = 1.943844492;
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

const TOOL_NAMES = [
  'get_telemetry',
  'set_flight_state',
  'set_controls',
  'combat_action',
  'set_environment',
  'start_mission',
  'send_radio',
  'capture_screenshot',
  'set_camera',
  'wait_for_idle',
  'get_position',
  'probe_screen',
  'measure',
 'layers',
 'set_layers',
 'texlab_preview',
 'set_render_size',
 'close_tab',
 'tune_list',
 'tune_get',
 'tune_set',
 'tune_save',
];

const PRESENCE_INPUT_POST_MS = 2000;
const INPUT_LISTENER_OPTS = { capture: true, passive: true };

export class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Small helpers — deliberately free of THREE so the bridge loads in Node tests
// ---------------------------------------------------------------------------

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function finite(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function round(v, dp = 1) {
  const m = 10 ** dp;
  return Math.round(v * m) / m;
}

function norm360(deg) {
  const d = deg % 360;
  return d < 0 ? d + 360 : d;
}

function norm180(deg) {
  let d = norm360(deg);
  if (d > 180) d -= 360;
  return d;
}

function attempt(fn, fallback = null) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

async function attemptAsync(fn) {
  try {
    return await fn();
  } catch {
    return null;
  }
}

function readVec(v) {
  if (!v) return null;
  const x = finite(v.x, null);
  const y = finite(v.y, null);
  const z = finite(v.z, null);
  if (x === null || y === null || z === null) return null;
  return { x, y, z };
}

function writeVec(v, x, y, z) {
  if (!v) return false;
  if (typeof v.set === 'function') {
    v.set(x, y, z);
    return true;
  }
  v.x = x;
  v.y = y;
  v.z = z;
  return true;
}

function setHeadingQuaternion(q, headingDeg) {
  if (!q) return false;
  const angle = -norm360(headingDeg) * DEG;
  if (typeof q.setFromAxisAngle === 'function') {
    q.setFromAxisAngle({ x: 0, y: 1, z: 0 }, angle);
    return true;
  }
  const half = angle / 2;
  q.x = 0;
  q.y = Math.sin(half);
  q.z = 0;
  q.w = Math.cos(half);
  return true;
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isUnit(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

// Case- and diacritic-insensitive key for place-name matching ("Ajdovščina" -> "ajdovscina").
function foldName(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

function externalFuelLb(app) {
  const fuel = app && app.fuel;
  if (!fuel) return null;
  for (const key of ['lb', 'lbs', 'fuelLb', 'quantity']) {
    const v = finite(fuel[key], null);
    if (v !== null) return v;
  }
  return null;
}

function normalizeRadio(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m) => m && typeof m.text === 'string')
    .slice(-RADIO_MAX)
    .map((m) => ({
      sender: String(m.sender || ''),
      text: String(m.text),
      priority: RADIO_PRIORITIES.includes(m.priority) ? m.priority : 'info',
    }));
}

function missionSummary(app, state) {
  const director = app && app.missions ? app.missions : null;
  const alt = app && app.mission && typeof app.mission === 'object' ? app.mission : null;
  const source = director || alt;

  if (!source) {
    const radio = normalizeRadio(state.radio);
    if (!radio.length) return null;
    return { id: null, label: null, status: 'ACTIVE', score: 0, objectives: null, steerpoint: null, radio };
  }

  const meta = source.meta && typeof source.meta === 'object' ? source.meta : {};
  const id = source.missionId || source.id || meta.id || null;
  const steer = source.steerpoint && typeof source.steerpoint === 'object'
    ? {
        label: steer_label(source.steerpoint),
        distanceNm: round(finite(source.steerpoint.distanceNm, 0), 2),
        relBearingDeg: round(finite(source.steerpoint.relBearingDeg, 0), 0),
        etaSec: round(finite(source.steerpoint.etaSec, 0), 1),
      }
    : null;

  return {
    id,
    label: source.label || meta.label || id,
    status: source.status || 'ACTIVE',
    score: finite(source.score, 0),
    objectives: {
      total: finite(source.totalObjectives, 0),
      destroyed: finite(source.destroyedCount, 0),
    },
    steerpoint: steer,
    radio: normalizeRadio(director ? director.radio : state.radio),
  };
}

function steer_label(steer) {
  if (!steer) return null;
  if (steer.label) return String(steer.label);
  if (steer.name) return String(steer.name);
  return null;
}

function headingOf(flight) {
  if (!flight) return 0;
  const direct = finite(flight.heading, null);
  if (direct !== null) return norm360(direct);
  const fwd = flight.forward;
  const v = readVec(fwd);
  if (v) return norm360(Math.atan2(v.x, -v.z) * RAD);
  const q = flight.quaternion;
  if (q && typeof q.x === 'number') {
    // Forward is local -Z.
    const fx = -2 * (q.x * q.z + q.w * q.y);
    const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
    return norm360(Math.atan2(fx, -fz) * RAD);
  }
  return 0;
}

function positionOf(flight) {
  return readVec(flight && flight.position) || { x: 0, y: 0, z: 0 };
}

function bearingRangeTo(from, position) {
  const to = readVec(position);
  if (!to) return { bearingDeg: 0, distanceM: 0 };
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return {
    bearingDeg: norm360(Math.atan2(dx, -dz) * RAD),
    distanceM: Math.hypot(dx, dz),
  };
}

function targetSummaries(app, heading, position) {
  const list = app && app.targets && Array.isArray(app.targets.targets) ? app.targets.targets : null;
  if (!list) return [];
  const out = [];
  for (const t of list.slice(0, 20)) {
    if (!t) continue;
    const range = bearingRangeTo(position, t.position);
    out.push({
      id: t.id != null ? t.id : null,
      kind: t.kind || 'UNKNOWN',
      label: t.label || t.kind || 'TARGET',
      alive: t.alive !== false,
      airborne: !!t.airborne,
      distanceM: Math.round(range.distanceM),
      bearingDeg: Math.round(range.bearingDeg),
      relBearingDeg: Math.round(norm180(range.bearingDeg - heading)),
      altFt: Math.round(finite(t.position && t.position.y, 0) * METERS_TO_FEET),
    });
  }
  return out;
}

function rwrSummaries(app, heading, position) {
  const direct = app && app.rwrContacts;
  if (Array.isArray(direct)) {
    return direct.slice(0, 16).map((c) => ({
      id: c && c.id != null ? c.id : null,
      kind: (c && c.kind) || 'SAM',
      state: (c && c.state) || 'SEARCH',
      isMissile: !!(c && c.isMissile),
      bearingRad: round(finite(c && c.bearingRad, 0), 3),
      distanceM: Math.round(finite(c && c.distance, 0)),
    }));
  }

  const targetSystem = app && app.targets;
  if (!targetSystem || !Array.isArray(targetSystem.targets)) return [];
  const contacts = [];
  const push = (id, kind, pos, state, isMissile) => {
    const range = bearingRangeTo(position, pos);
    contacts.push({
      id: id != null ? id : null,
      kind: kind || 'SAM',
      state,
      isMissile,
      bearingRad: round(norm180(range.bearingDeg - heading) * DEG, 3),
      distanceM: Math.round(range.distanceM),
    });
  };
  for (const t of targetSystem.targets) {
    if (!t || t.alive === false || !t.radarActive) continue;
    const state = t.lockState === 'LAUNCH' ? 'LAUNCH' : t.lockState === 'LOCK' ? 'LOCK' : 'SEARCH';
    push(t.id, t.kind, t.position, state, false);
  }
  if (Array.isArray(targetSystem.enemyMissiles)) {
    for (const m of targetSystem.enemyMissiles) {
      if (!m) continue;
      const source = targetSystem.targets.find((t) => t && t.id === m.sourceId);
      push(m.id, source ? source.kind : 'SAM', m.position, 'LAUNCH', true);
    }
  }
  return contacts.slice(0, 16);
}

function ammoSummary(app) {
  const weapons = app && (app.weapons || (app.combat && app.combat.weapons));
  if (!weapons) return null;
  const ammo = weapons.ammo;
  if (!ammo || typeof ammo !== 'object') {
    return { selected: weapons.selected || null, rounds: null };
  }
  const rounds = {};
  for (const key of Object.keys(ammo)) {
    const v = finite(ammo[key], null);
    if (v !== null) rounds[key] = v;
  }
  return { selected: weapons.selected || null, rounds };
}

/**
 * Render-camera pose in the same convention set_camera accepts:
 * heading = -yaw (0 = north / -Z, 90 = east / +X), pitch = radians→degrees
 * (negative looks down). Derived from the camera quaternion's forward vector
 * so it stays correct for any camera (free cam, cockpit, photo mode).
 * Returns null when the camera is missing or its quaternion is unusable.
 */
export function viewOf(app) {
  const cam = app && app.camera;
  const pos = cam ? readVec(cam.position) : null;
  const q = cam && cam.quaternion;
  if (!pos || !q) return null;
  const qx = finite(q.x, null);
  const qy = finite(q.y, null);
  const qz = finite(q.z, null);
  const qw = finite(q.w, null);
  if (qx === null || qy === null || qz === null || qw === null) return null;
  const len = Math.hypot(qx, qy, qz, qw);
  if (!(len > 0)) return null;
  const x = qx / len;
  const y = qy / len;
  const z = qz / len;
  const w = qw / len;
  // Forward = rotate (0, 0, -1) by the quaternion.
  const fx = -2 * (x * z + w * y);
  const fy = -2 * (y * z - w * x);
  const fz = -(1 - 2 * (x * x + y * y));
  const yaw = Math.atan2(-fx, -fz);
  const pitch = Math.asin(clamp(fy, -1, 1));
  const fov = finite(cam.fov, null);
  return {
    x: round(pos.x, 1),
    y: round(pos.y, 1),
    z: round(pos.z, 1),
    heading: round(norm360(-yaw * RAD), 1),
    pitch: round(pitch * RAD, 1),
    fov: fov === null ? null : round(fov, 1),
    freeCam: !!(app.freeCam && app.freeCam.active),
  };
}

/**
 * Calendar and astronomy fields: date (YYYY-MM-DD), sunrise / sunset as local
 * "HH:MM" (null in polar day or night), moonPhase (0 new .. 0.5 full) and
 * moonIllum (lit share of the disc, 0..1).
 */
function dayTelemetry(app) {
  const time = app && app.time;
  const sky = app && app.sky;
  const lat = Number.isFinite(sky && sky.lat) ? sky.lat : DEFAULT_GEO.lat;
  const lon = Number.isFinite(sky && sky.lon) ? sky.lon : DEFAULT_GEO.lon;
  const date = (time && typeof time.dateString === 'string') ? time.dateString : null;
  const out = { date, sunrise: null, sunset: null, moonPhase: null, moonIllum: null };
  if (!date) return out;
  const hm = (h) => {
    if (!Number.isFinite(h)) return null;
    const t = Math.floor(h * 60 + 1e-6) % 1440;
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  };
  const times = attempt(() => sunTimes(date, lat, lon), null);
  if (times) {
    out.sunrise = hm(times.sunrise);
    out.sunset = hm(times.sunset);
  }
  const il = attempt(() => moonIllumination(time.dateUTC()), null);
  if (il) {
    out.moonPhase = round(il.phase, 3);
    out.moonIllum = round(il.fraction, 3);
  }
  return out;
}

/**
 * Build the JSON telemetry snapshot exchanged with the MCP server.
 * Every value is finite and JSON-safe; THREE objects never leak through.
 */
export function buildTelemetry(app, state = {}, extra = {}) {
  const view = viewOf(app);
  const aircraft = app && app.aircraft ? app.aircraft : null;
  const flight = aircraft && aircraft.flight ? aircraft.flight : null;
  const pos = positionOf(flight);
  const raw = (aircraft && typeof aircraft.telemetry === 'function')
    ? (attempt(() => aircraft.telemetry(app.weather, app.time, app.sky), null) || {})
    : {};
  const heading = norm360(finite(raw.heading, headingOf(flight)));
  const speedMs = finite(raw.speedMs, finite(flight && flight.speed, 0));
  const aoaRad = finite(flight && flight.aoa, 0);
  const mission = missionSummary(app, state);

  return {
    ts: Date.now(),
    source: 'falcon-infinite/' + BRIDGE_VERSION,
    kts: round(finite(raw.kts, speedMs * MPS_TO_KTS), 1),
    mach: round(finite(raw.mach, speedMs / 340.3), 3),
    altFt: Math.round(finite(raw.altFt, pos.y * METERS_TO_FEET)),
    aglFt: Math.round(finite(raw.aglFt, finite(flight && flight.agl, pos.y) * METERS_TO_FEET)),
    vsFpm: Math.round(finite(raw.vsFpm, finite(flight && flight.verticalSpeed, 0) * METERS_TO_FEET * 60)),
    heading: round(heading, 1),
    pitch: round(finite(raw.pitch, finite(flight && flight.pitchDeg, 0)), 1),
    roll: round(finite(raw.roll, finite(flight && flight.rollDeg, 0)), 1),
    throttle: round(finite(raw.throttle, finite(flight && flight.throttle, 0)), 3),
    afterburner: !!finite(raw.afterburner, flight && flight.afterburner),
    g: round(finite(raw.g, finite(flight && flight.gForce, 1)), 2),
    aoa: round(aoaRad * RAD, 1),
    aoaRad: round(aoaRad, 4),
    fuelLb: Math.round(finite(externalFuelLb(app), finite(state.fuelLb, FUEL_CAPACITY_LB))),
    windDir: Math.round(finite(raw.windDir, finite(flight && flight.windDir, 0))),
    windKts: round(finite(raw.windKts, finite(flight && flight.windSpeed, 0) * MPS_TO_KTS), 1),
    mode: (app && app.mode) || 'unknown',
    camera: (aircraft && aircraft.mode) || 'cockpit',
    mission,
    targets: targetSummaries(app, heading, pos),
    rwrContacts: rwrSummaries(app, heading, pos),
    ammo: ammoSummary(app),
    fps: Math.round(finite(app && app.fps, 0)),
    gear: !!finite(raw.gear, flight && flight.gearDown),
    flaps: Math.round(finite(raw.flaps, finite(flight && flight.flapsIndex, 0))),
    brake: !!finite(raw.brake, flight && flight.brake),
    stall: !!finite(raw.stall, flight && flight.stall),
    onGround: !!finite(raw.onGround, flight && flight.onGround),
    crashed: !!finite(raw.crashed, flight && flight.crashed),
    autopilot: state.ap ? { ...state.ap } : { mode: 'OFF' },
    nvg: !!(state.nvg),
    clock: (app && app.time && app.time.clock) || null,
    ...dayTelemetry(app),
    timeScale: finite(app && app.time && app.time.scale, 1),
    weather: (app && app.weather && app.weather.presetName) || null,
    night: round(numberOr(raw.night, numberOr(app && app.sky && app.sky.night, 0)), 2),
    position: { x: round(pos.x, 1), y: round(pos.y, 1), z: round(pos.z, 1) },
    ...(view ? { view } : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------

export class McpBridge {
  constructor(app, options = {}) {
    if (!app) throw new Error('McpBridge requires the live game app (window.__falcon)');
    this.app = app;
    this.url = String(options.url || BRIDGE_URL).replace(/\/+$/, '');
    this.options = {
      telemetryMs: finite(options.telemetryMs, 500),
      pollWaitMs: clamp(finite(options.pollWaitMs, 20000), 1000, 30000),
      autoTick: options.autoTick !== false,
      autoConnect: options.autoConnect !== false,
      requestTimeoutMs: finite(options.requestTimeoutMs, 60000),
    };
    this.clientId = String(options.clientId || ('falcon-' + Math.random().toString(36).slice(2, 10)));
    this.state = {
      fuelLb: FUEL_CAPACITY_LB,
      ap: { mode: 'OFF', altitudeFt: null, headingDeg: null },
      radio: [],
      nvg: false,
      burst: null,
      virtual: new Map(),
      pulses: new Set(),
    };
    this.connected = false;
    this.executed = 0;
    this.lastError = null;
    this._running = false;
    this._pollPromise = null;
    this._controller = null;
    this._telemetryTimer = null;
    this._tickTimer = null;
    this._rafId = 0;
    this._lastTick = 0;
    this._telemetryInFlight = false;
    this._apKeys = new Set();
    this._controllers = new Set();
    this._fuelWarned = false;
    this._onVisibility = null;
    this._fetch = typeof options.fetch === 'function' ? options.fetch : globalThis.fetch?.bind(globalThis);
    // Tab presence (C1): focus / input timestamps reported with every poll.
    this.presence = { focusAt: 0, inputAt: 0 };
    this._presenceListeners = [];
    this._presenceInputPostAt = 0;
    this._pollCtrl = null; // AbortController of the in-flight long-poll
  }

  // ------------------------------------------------------------- presence
  /** Live browser state, or null in Node (no document): legacy poll, no presence params. */
  _browserState() {
    if (typeof document === 'undefined' || !document) return null;
    const loc = typeof window !== 'undefined' ? window.location : null;
    return {
      visible: !document.hidden,
      focus: typeof document.hasFocus === 'function' ? !!document.hasFocus() : false,
      href: loc ? String(loc.pathname || '') + String(loc.search || '') : '',
      title: String(document.title || ''),
    };
  }

  _commandsPath() {
    const params = ['wait=' + this.options.pollWaitMs, 'client=' + encodeURIComponent(this.clientId)];
    const st = this._browserState();
    if (st) {
      params.push('visible=' + (st.visible ? 1 : 0));
      params.push('focus=' + (st.focus ? 1 : 0));
      params.push('focusAt=' + Math.round(this.presence.focusAt));
      params.push('inputAt=' + Math.round(this.presence.inputAt));
      params.push('href=' + encodeURIComponent(st.href));
      // Page tool list, so the server can route page-only tools (see mcp/bridge_core.mjs executeTool).
      params.push('tools=' + encodeURIComponent(TOOL_NAMES.join(',')));
    }
    return '/commands?' + params.join('&');
  }

  /** Fire-and-forget POST /presence; errors are swallowed (the poll loop owns reconnects). */
  _postPresence() {
    const st = this._browserState();
    if (!st || !this._running) return;
    this._post('/presence', {
      client: this.clientId,
      visible: st.visible,
      focus: st.focus,
      focusAt: this.presence.focusAt,
      inputAt: this.presence.inputAt,
      href: st.href,
      title: st.title,
      tools: TOOL_NAMES.join(','),
    }).catch(() => {});
  }

  /** Abort the in-flight long-poll so the next poll re-registers with fresh params. */
  _repoll() {
    if (this._pollCtrl) this._pollCtrl.abort();
  }

  _onPresenceChange(ev) {
    if (ev && ev.type === 'focus') this.presence.focusAt = Date.now();
    this._postPresence();
    this._repoll();
  }

  _onInput() {
    const now = Date.now();
    this.presence.inputAt = now;
    if (now - this._presenceInputPostAt >= PRESENCE_INPUT_POST_MS) {
      this._presenceInputPostAt = now;
      this._postPresence();
    }
  }

  _onPageHide() {
    if (typeof navigator === 'undefined' || !navigator || typeof navigator.sendBeacon !== 'function') return;
    attempt(() => navigator.sendBeacon(this.url + '/presence', JSON.stringify({ client: this.clientId, gone: true })));
  }

  _attachPresence() {
    const on = (target, type, fn, opts) => {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(type, fn, opts);
      this._presenceListeners.push([target, type, fn, opts]);
    };
    const st = this._browserState();
    this.presence.focusAt = st && st.focus ? Date.now() : 0;
    if (typeof window !== 'undefined') {
      const focusFn = (ev) => this._onPresenceChange(ev);
      on(window, 'focus', focusFn);
      on(window, 'blur', focusFn);
      const inputFn = () => this._onInput();
      on(window, 'keydown', inputFn, INPUT_LISTENER_OPTS);
      on(window, 'pointerdown', inputFn, INPUT_LISTENER_OPTS);
      on(window, 'wheel', inputFn, INPUT_LISTENER_OPTS);
      on(window, 'pagehide', () => this._onPageHide());
    }
    if (typeof document !== 'undefined') {
      on(document, 'visibilitychange', (ev) => this._onPresenceChange(ev));
    }
  }

  _detachPresence() {
    for (const [target, type, fn, opts] of this._presenceListeners) {
      attempt(() => target.removeEventListener(type, fn, opts));
    }
    this._presenceListeners = [];
  }

  // ------------------------------------------------------------- lifecycle
  start() {
    if (this._running) return this;
    this._running = true;
    this._controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._lastTick = Date.now();
    // Presence first: the first poll must already carry focusAt / visible.
    this._attachPresence();
    this._pollPromise = this._pollLoop();

    if (this.options.telemetryMs > 0) {
      this._telemetryTimer = setInterval(() => this._postTelemetry(), this.options.telemetryMs);
      if (this._telemetryTimer.unref) this._telemetryTimer.unref();
    }
    if (this.options.autoTick) this._startTicking();

    if (typeof document !== 'undefined' && document.addEventListener) {
      this._onVisibility = () => {
        if (document.hidden) this._releaseApKeys();
      };
      document.addEventListener('visibilitychange', this._onVisibility);
    }

    this._postTelemetry();
    return this;
  }

  stop() {
    if (!this._running) return this;
    this._running = false;
    if (this._controller) this._controller.abort();
    this._controller = null;
    for (const controller of this._controllers) controller.abort();
    this._controllers.clear();
    if (this._telemetryTimer) clearInterval(this._telemetryTimer);
    this._telemetryTimer = null;
    if (this._tickTimer) clearInterval(this._tickTimer);
    this._tickTimer = null;
    if (this._rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._rafId);
    this._rafId = 0;
    for (const timer of this.state.pulses) clearTimeout(timer);
    this.state.pulses.clear();
    this._releaseApKeys();
    for (const code of Array.from(this.state.virtual.keys())) this._virtualRelease(code);
    if (this._onVisibility && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
    this._onVisibility = null;
    this._detachPresence();
    this.connected = false;
    return this;
  }

  _startTicking() {
    this._lastTick = Date.now();
    if (typeof requestAnimationFrame === 'function') {
      const frame = (now) => {
        if (!this._running) return;
        this._tick(typeof now === 'number' ? now : Date.now());
        this._rafId = requestAnimationFrame(frame);
      };
      this._rafId = requestAnimationFrame(frame);
    } else {
      this._tickTimer = setInterval(() => this._tick(Date.now()), 100);
      if (this._tickTimer.unref) this._tickTimer.unref();
    }
  }

  // ------------------------------------------------------------- transport
  async _request(path, init = {}) {
    if (!this._fetch) throw new BridgeError('NO_FETCH', 'fetch() is unavailable in this browser');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) this._controllers.add(controller);
    const timer = setTimeout(() => controller && controller.abort(), this.options.requestTimeoutMs);
    if (timer.unref) timer.unref();
    // An external signal (the poll's re-register abort) aborts our controller too.
    const { signal: external, ...rest } = init;
    if (controller && external) {
      if (external.aborted) controller.abort();
      else external.addEventListener('abort', () => controller.abort(), { once: true });
    }
    try {
      return await this._fetch(this.url + path, {
        cache: 'no-store',
        ...rest,
        signal: controller ? controller.signal : external,
      });
    } finally {
      clearTimeout(timer);
      if (controller) this._controllers.delete(controller);
    }
  }

  async _post(path, body) {
    const res = await this._request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('bridge HTTP ' + res.status);
    return res.json().catch(() => null);
  }

  async _pollLoop() {
    let backoff = 300;
    while (this._running) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      this._pollCtrl = ctrl;
      try {
        const res = await this._request(this._commandsPath(), {
          headers: { Accept: 'application/json' },
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (!res.ok) throw new Error('bridge HTTP ' + res.status);
        const data = await res.json();
        this.connected = true;
        this.lastError = null;
        backoff = 300;
        const commands = Array.isArray(data && data.commands) ? data.commands : [];
        for (const command of commands) await this._runCommand(command);
      } catch (err) {
        // Presence-driven re-poll: not a failure, so no backoff and no disconnect.
        if (ctrl && ctrl.signal.aborted && this._running) continue;
        this.connected = false;
        this.lastError = err;
        if (!this._running) break;
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(Math.round(backoff * 1.7), 5000);
      }
    }
  }

  async _runCommand(command) {
    if (!command || typeof command !== 'object' || typeof command.tool !== 'string' || !command.id) return;
    const tool = command.tool;
    const args = command.args && typeof command.args === 'object' ? command.args : {};
    let payload = null;
    let ok = true;
    let error = null;
    try {
      payload = await this.execute(tool, args);
      this.executed++;
    } catch (err) {
      ok = false;
      error = {
        code: err && err.code ? err.code : 'BRIDGE_ERROR',
        message: err && err.message ? String(err.message) : String(err),
      };
    }
    await attemptAsync(() => this._post('/result', { id: command.id, ok, result: payload, error }));
    this._postTelemetry();
  }

  async _postTelemetry() {
    if (!this._running || this._telemetryInFlight) return;
    this._telemetryInFlight = true;
    try {
      await this._post('/telemetry', { ...this.telemetry(), client: this.clientId });
    } catch {
      /* offline: the poll loop owns reconnect/backoff */
    } finally {
      this._telemetryInFlight = false;
    }
  }

  // ------------------------------------------------------------- execution
  telemetry() {
    return buildTelemetry(this.app, this.state);
  }

  /** Render-layer state: { layers, frozen, list } (Free Cam LAYERS panel). */
  layersState() {
    const L = this.app && this.app.layers;
    if (!L) throw new BridgeError('NOT_READY', 'Render layers are not initialised');
    return { ...L.get(), list: L.list() };
  }

  /**
   * set_layers: { layers?: {id: bool}, frozen?: bool, reset?: bool,
   * hour?: number, fixedTime?: seconds }. Applies in order reset -> layers
   * -> frozen, then returns layersState(). Freezing pins every animated
   * clock to fixedTime (default 600 s) at `hour` (default: current hour,
   * snapped to the minute), so repeated frozen captures are identical.
   */
  setLayers(args) {
    const L = this.app && this.app.layers;
    if (!L) throw new BridgeError('NOT_READY', 'Render layers are not initialised');
    if (args.layers !== undefined && (args.layers === null || typeof args.layers !== 'object' || Array.isArray(args.layers))) {
      throw new BridgeError('INVALID_ARGUMENT', 'layers must be an object of {id: boolean}');
    }
    if (args.frozen !== undefined && typeof args.frozen !== 'boolean') {
      throw new BridgeError('INVALID_ARGUMENT', 'frozen must be a boolean');
    }
    try {
      if (args.reset === true) L.reset();
      if (args.layers) L.setMany(args.layers);
      if (typeof args.frozen === 'boolean') {
        const opts = {};
        if (Number.isFinite(args.hour)) opts.hour = args.hour;
        if (Number.isFinite(args.fixedTime)) opts.fixedTime = args.fixedTime;
        L.setFrozen(args.frozen, opts);
      }
    } catch (err) {
      throw new BridgeError('INVALID_ARGUMENT', err.message);
    }
    this.app.ui?.freeCamLayers?.refresh?.();
    return this.layersState();
  }

  /**
   * texlab_preview: { on?, file?: "run/name", url?, cls?, scale?, strength?, mode?, antiTile?, fade?, panel? }.
   * `file` maps to /__texlab/file/<run>/<name>; `panel` opens/closes the TEXLAB
   * panel (works in any camera mode). Returns the applied state plus `panelOpen`.
   */
  texLabPreview(args) {
    const { file, url, panel, ...rest } = args;
    if (panel !== undefined && typeof panel !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'panel must be a boolean');
    if (file !== undefined) {
      if (typeof file !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(file) || file.includes('..')) {
        throw new BridgeError('INVALID_ARGUMENT', 'file must look like "run/name"');
      }
    }
    if (url !== undefined && typeof url !== 'string') throw new BridgeError('INVALID_ARGUMENT', 'url must be a string');
    const patch = { ...rest };
    if (file !== undefined) patch.url = '/__texlab/file/' + file;
    else if (url !== undefined) patch.url = url;
    try {
      setTexLabPreview(patch);
    } catch (err) {
      throw new BridgeError('INVALID_ARGUMENT', err.message);
    }
    const ui = this.app.ui?.texLabPanel;
    if (panel !== undefined) ui?.setOpen?.(panel);
    ui?.refresh?.();
    return { ...texLabState(), panelOpen: ui?.isOpen ? ui.isOpen() : null };
  }

  /** tune_list: every tunable with value/saved/default, plus A/B and panel state. */
  tuneSummary() {
    return {
      tunables: listTunables(),
      abSaved: isAbSaved(),
      panelOpen: globalThis.__tunePanel ? globalThis.__tunePanel.isOpen() : null,
    };
  }

  /** tune_get: { id } -> one tunable. */
  tuneGet(args) {
    if (typeof args.id !== 'string') throw new BridgeError('INVALID_ARGUMENT', 'id must be a string');
    const t = listTunables().find((x) => x.id === args.id);
    if (!t) throw new BridgeError('INVALID_ARGUMENT', 'unknown tunable: ' + args.id);
    return t;
  }

  /**
   * tune_set: session-only. Optional, applied in this order:
   *   clear: true            drop all session overrides
   *   values: { id: number } apply overrides (validated first, clamped to min/max)
   *   id + value             single override
   *   ab: boolean            A/B (show saved values)
   *   panel: boolean         open/close the tuning panel
   * Never writes the file; use tune_save for that.
   */
  tuneSet(args) {
    const { clear, values, id, value, ab, panel } = args;
    if (clear !== undefined && typeof clear !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'clear must be a boolean');
    if (ab !== undefined && typeof ab !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'ab must be a boolean');
    if (panel !== undefined && typeof panel !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'panel must be a boolean');
    if (values !== undefined && (values === null || typeof values !== 'object' || Array.isArray(values))) {
      throw new BridgeError('INVALID_ARGUMENT', 'values must be an object of id -> number');
    }
    if ((id === undefined) !== (value === undefined)) throw new BridgeError('INVALID_ARGUMENT', 'id and value go together');
    try {
      if (clear) clearOverride();
      if (values) applyValues(values);
      if (id !== undefined) {
        if (typeof id !== 'string') throw new TypeError('id must be a string');
        setTunable(id, Number(value));
      }
      if (ab !== undefined) setAbSaved(ab);
    } catch (err) {
      throw new BridgeError('INVALID_ARGUMENT', err.message);
    }
    if (panel !== undefined) globalThis.__tunePanel?.setOpen(panel);
    return this.tuneSummary();
  }

  /** tune_save: writes every current value to src/config/tunables.json (dev endpoint). */
  async tuneSave() {
    try {
      const json = await saveToDisk();
      return { ok: true, file: json.file, count: json.count, values: json.values };
    } catch (err) {
      throw new BridgeError('SAVE_FAILED', err.message);
    }
  }

  async execute(tool, args = {}) {
    if (!TOOL_NAMES.includes(tool)) throw new BridgeError('UNKNOWN_TOOL', 'Unknown tool: ' + tool);
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      throw new BridgeError('INVALID_ARGUMENT', 'Tool arguments must be an object');
    }
    switch (tool) {
      case 'get_telemetry':
        return this.telemetry();
      case 'set_flight_state':
        return this.setFlightState(args);
      case 'set_controls':
        return this.setControls(args);
      case 'combat_action':
        return this.combatAction(args);
      case 'set_environment':
        return this.setEnvironment(args);
      case 'start_mission':
        return this.startMission(args);
      case 'send_radio':
        return this.sendRadio(args);
      case 'capture_screenshot':
        return this.captureScreenshot(args);
      case 'set_camera':
        return this.setCamera(args);
      case 'wait_for_idle':
        return this.waitForIdle(args);
      case 'get_position':
        return this.getPosition();
      case 'probe_screen':
        return this.probeScreens(args);
      case 'measure':
        return this.measure(args);
      case 'layers':
        return this.layersState();
      case 'set_layers':
        return this.setLayers(args);
      case 'texlab_preview':
        return this.texLabPreview(args);
      case 'set_render_size':
        return this.setRenderSize(args);
      case 'close_tab':
        return this.closeTab();
      case 'tune_list':
        return this.tuneSummary();
      case 'tune_get':
        return this.tuneGet(args);
      case 'tune_set':
        return this.tuneSet(args);
      case 'tune_save':
        return this.tuneSave();
      default:
        throw new BridgeError('UNKNOWN_TOOL', 'Unknown tool: ' + tool);
    }
  }

  flight() {
    return this.app && this.app.aircraft && this.app.aircraft.flight ? this.app.aircraft.flight : null;
  }

  _ensureFlying() {
    const app = this.app;
    if (!app) return false;
    if (app.mode === 'menu' && app.ready !== false && typeof app.startFlight === 'function') {
      return !!attempt(() => {
        app.startFlight();
        return true;
      }, false);
    }
    return app.mode === 'fly';
  }

  _syncModel(flight) {
    const aircraft = this.app && this.app.aircraft;
    if (!aircraft || !aircraft.model || !flight) return;
    attempt(() => aircraft.model.position.copy(flight.position));
    attempt(() => aircraft.model.quaternion.copy(flight.quaternion));
    aircraft._camInit = false;
  }

  _lockTarget(weaponType) {
    const targetSystem = this.app && this.app.targets;
    const flight = this.flight();
    if (targetSystem && typeof targetSystem.findLockTarget === 'function') {
      return attempt(() => targetSystem.findLockTarget(flight, weaponType), null);
    }
    return (this.app && this.app.lockedTarget) || null;
  }

  _ammo() {
    return ammoSummary(this.app);
  }

  // ------------------------------------------------ set_flight_state
  setFlightState(args = {}) {
    const flight = this.flight();
    if (!flight) throw new BridgeError('UNAVAILABLE', 'No flight model on window.__falcon');
    const applied = {};
    const has = (key) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== null && args[key] !== undefined;

    this._ensureFlying();

    if (has('throttle')) {
      const v = clamp(numberOr(args.throttle, finite(flight.throttle, 0)), 0, 1);
      flight.targetThrottle = v;
      flight.throttle = v;
      applied.throttle = round(v, 3);
    }

    if (has('autopilot')) {
      const mode = String(args.autopilot).toUpperCase();
      if (!AP_MODES.includes(mode)) {
        throw new BridgeError('INVALID_ARGUMENT', 'autopilot must be one of ' + AP_MODES.join(', '));
      }
      this.state.ap.mode = mode;
      if (mode === 'OFF') this._releaseApKeys();
      applied.autopilot = mode;
    }

    if (has('altitudeFt')) {
      const v = numberOr(args.altitudeFt, null);
      if (v === null) throw new BridgeError('INVALID_ARGUMENT', 'altitudeFt must be a number');
      this.state.ap.altitudeFt = v;
      applied.altitudeFt = Math.round(v);
    }

    if (has('heading')) {
      const v = numberOr(args.heading, null);
      if (v === null) throw new BridgeError('INVALID_ARGUMENT', 'heading must be a number');
      this.state.ap.headingDeg = norm360(v);
      applied.heading = round(this.state.ap.headingDeg, 0);
    }

    if (has('gear')) {
      let down;
      if (typeof args.gear === 'string' && args.gear.toLowerCase() === 'toggle') {
        down = !(flight.gearDown === true || finite(flight.gearTarget, 0) > 0.5);
      } else if (typeof args.gear === 'boolean') {
        down = args.gear;
      } else {
        throw new BridgeError('INVALID_ARGUMENT', 'gear must be true, false or "toggle"');
      }
      flight.gearTarget = down ? 1 : 0;
      flight.gearDown = down;
      applied.gear = down;
    }

    if (has('flaps')) {
      const v = clamp(Math.round(numberOr(args.flaps, finite(flight.flapsIndex, 0))), 0, 2);
      flight.flapsIndex = v;
      applied.flaps = v;
    }

    if (has('brakes')) {
      flight.brake = !!args.brakes;
      applied.brakes = flight.brake;
    }

    if (args.teleport && typeof args.teleport === 'object') {
      applied.teleport = this._teleport(args.teleport, flight);
      this.state.fuelLb = FUEL_CAPACITY_LB;
      this._fuelWarned = false;
    }

    if (!Object.keys(applied).length) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'Provide at least one of throttle, autopilot, altitudeFt, heading, gear, flaps, brakes, teleport',
      );
    }

    this._syncModel(flight);
    return {
      ok: true,
      applied,
      autopilot: { ...this.state.ap },
      fuelLb: Math.round(this.telemetry().fuelLb),
    };
  }

  _teleport(tp, flight) {
    const start = positionOf(flight);
    const x = numberOr(tp.x, start.x);
    const z = numberOr(tp.z, start.z);
    let y = numberOr(tp.y, null);
    if (y === null) {
      const ground = attempt(() => this.app.world.heightAt(x, z), null);
      const base = finite(ground, 0);
      y = base + 300;
    }
    const heading = norm360(numberOr(tp.heading, headingOf(flight)));
    const speedMs = clamp(numberOr(tp.speedMs, finite(flight.speed, 0)), 0, 900);

    writeVec(flight.position, x, y, z);
    if (flight.velocity) {
      writeVec(flight.velocity, Math.sin(heading * DEG) * speedMs, 0, -Math.cos(heading * DEG) * speedMs);
    }
    if (flight.rates) writeVec(flight.rates, 0, 0, 0);
    if (flight.controls) {
      flight.controls.pitch = 0;
      flight.controls.roll = 0;
      flight.controls.yaw = 0;
    }
    flight.speed = speedMs;
    flight.onGround = false;
    flight.crashed = false;
    flight.crashReason = '';
    if (typeof flight.gearPos === 'number') {
      flight.gearPos = flight.gearDown === false ? 0 : 1;
      flight.gearTarget = flight.gearPos;
    }
    setHeadingQuaternion(flight.quaternion, heading);
    this._releaseApKeys();
    this._syncModel(flight);
    return { x: round(x, 1), y: round(y, 1), z: round(z, 1), heading: round(heading, 0), speedMs: round(speedMs, 1) };
  }

  // ------------------------------------------------ set_controls
  setControls(args = {}) {
    const durationMs = clamp(Math.round(numberOr(args.durationMs, 1000)), 50, 20000);
    const pitch = clamp(numberOr(args.pitch, 0), -1, 1);
    const roll = clamp(numberOr(args.roll, 0), -1, 1);
    const yaw = clamp(numberOr(args.yaw, 0), -1, 1);
    const throttleDelta = clamp(numberOr(args.throttleDelta, 0), -1, 1);

    const keys = [];
    if (pitch > 0.05) keys.push('KeyS');
    else if (pitch < -0.05) keys.push('KeyW');
    if (roll > 0.05) keys.push('KeyA');
    else if (roll < -0.05) keys.push('KeyD');
    if (yaw > 0.05) keys.push('KeyQ');
    else if (yaw < -0.05) keys.push('KeyE');
    if (throttleDelta > 0.05) keys.push('ShiftLeft');
    else if (throttleDelta < -0.05) keys.push('ControlLeft');

    const applied = { pitch, roll, yaw, throttleDelta };
    if (!keys.length) {
      return { ok: true, applied, keys: [], durationMs, endsAt: null };
    }
    const input = this.app && this.app.input;
    if (!input || !input.down || typeof input.down.add !== 'function') {
      throw new BridgeError('UNAVAILABLE', 'Keyboard input layer is not available');
    }

    this._ensureFlying();
    for (const code of keys) this._virtualPress(code);
    const endsAt = Date.now() + durationMs;
    const timer = setTimeout(() => {
      for (const code of keys) this._virtualRelease(code);
      this.state.pulses.delete(timer);
    }, durationMs);
    if (timer.unref) timer.unref();
    this.state.pulses.add(timer);

    return { ok: true, applied, keys, durationMs, endsAt };
  }

  _virtualPress(code) {
    let rec = this.state.virtual.get(code);
    const input = this.app && this.app.input;
    if (!rec) {
      rec = { count: 0, userHeld: false };
      this.state.virtual.set(code, rec);
    }
    if (rec.count === 0) {
      rec.userHeld = !!(input && input.down && typeof input.down.has === 'function' && input.down.has(code));
    }
    rec.count++;
    if (input && input.down && typeof input.down.add === 'function') input.down.add(code);
  }

  _virtualRelease(code) {
    const rec = this.state.virtual.get(code);
    if (!rec) return;
    rec.count--;
    if (rec.count > 0) return;
    this.state.virtual.delete(code);
    const input = this.app && this.app.input;
    if (rec.userHeld) return;
    if (input && input.down && typeof input.down.delete === 'function') input.down.delete(code);
  }

  _releaseApKeys() {
    for (const code of Array.from(this._apKeys)) {
      this._virtualRelease(code);
      this._apKeys.delete(code);
    }
  }

  // ------------------------------------------------ combat_action
  combatAction(args = {}) {
    const action = String(args.action || '').toLowerCase();
    const weapons = (this.app && this.app.weapons) || (this.app && this.app.combat && this.app.combat.weapons) || null;
    const flight = this.flight();

    if (action === 'toggle_nvg' || action === 'nvg') {
      const tactical = this.app && this.app.tactical;
      let nvg;
      if (tactical && typeof tactical.toggleNVG === 'function') {
        nvg = !!attempt(() => tactical.toggleNVG(), this.state.nvg);
      } else if (tactical && typeof tactical.nvg === 'boolean') {
        tactical.nvg = !tactical.nvg;
        nvg = tactical.nvg;
      } else {
        this.state.nvg = !this.state.nvg;
        nvg = this.state.nvg;
      }
      this.state.nvg = nvg;
      attempt(() => this.app.ui.toast(nvg ? 'NVG ON' : 'NVG OFF'));
      return { ok: true, action: 'toggle_nvg', nvg };
    }

    if (action === 'eject') {
      if (!flight) throw new BridgeError('UNAVAILABLE', 'No flight model on window.__falcon');
      if (typeof this.app.eject === 'function') {
        attempt(() => this.app.eject());
      } else {
        flight.crashed = true;
        flight.crashReason = 'EJECTION';
        attempt(() => this.app.onCrash());
      }
      return { ok: true, action: 'eject', ejected: true, mode: this.app.mode };
    }

    if (action === 'select_weapon' || action === 'select') {
      if (!weapons || typeof weapons.selectWeapon !== 'function') {
        throw new BridgeError('UNAVAILABLE', 'Weapon system is not integrated (window.__falcon.weapons)');
      }
      const type = String(args.weapon || '').toUpperCase();
      if (!WEAPON_TYPES.includes(type)) {
        throw new BridgeError('INVALID_ARGUMENT', 'weapon must be one of ' + WEAPON_TYPES.join(', '));
      }
      const selected = weapons.selectWeapon(type);
      return { ok: true, action: 'select_weapon', weapon: selected, ammo: this._ammo() };
    }

    if (action === 'fire' || action === 'fire_burst') {
      if (!weapons || typeof weapons.fire !== 'function') {
        throw new BridgeError('UNAVAILABLE', 'Weapon system is not integrated (window.__falcon.weapons)');
      }
      if (!flight) throw new BridgeError('UNAVAILABLE', 'No flight model on window.__falcon');
      if (args.weapon && typeof weapons.selectWeapon === 'function') {
        const type = String(args.weapon).toUpperCase();
        if (!WEAPON_TYPES.includes(type)) {
          throw new BridgeError('INVALID_ARGUMENT', 'weapon must be one of ' + WEAPON_TYPES.join(', '));
        }
        weapons.selectWeapon(type);
      }
      this._ensureFlying();
      const weapon = String(weapons.selected || 'GUN');
      const shot = attempt(() => weapons.fire(flight, this._lockTarget(weapon)), { fired: false, reason: 'error' }) || {};
      const burstMs = clamp(Math.round(numberOr(args.burstMs, action === 'fire_burst' ? 1200 : 0)), 0, 5000);
      if (burstMs > 0 && shot.fired) {
        this.state.burst = { weapon, until: Date.now() + burstMs, nextAt: Date.now() + 120 };
      }
      return {
        ok: true,
        action: 'fire',
        weapon,
        fired: !!shot.fired,
        reason: shot.reason || null,
        targetId: shot.targetId != null ? shot.targetId : null,
        burstMs,
        ammo: this._ammo(),
      };
    }

    if (action === 'deploy_flares' || action === 'flares') {
      if (!weapons || typeof weapons.deployFlare !== 'function') {
        throw new BridgeError('UNAVAILABLE', 'Weapon system is not integrated (window.__falcon.weapons)');
      }
      if (!flight) throw new BridgeError('UNAVAILABLE', 'No flight model on window.__falcon');
      const result = attempt(() => weapons.deployFlare(flight), { deployed: false }) || {};
      return { ok: true, action: 'deploy_flares', deployed: !!result.deployed, ammo: this._ammo() };
    }

    throw new BridgeError(
      'INVALID_ARGUMENT',
      'action must be one of select_weapon, fire, deploy_flares, toggle_nvg, eject',
    );
  }

  // ------------------------------------------------ set_environment
  async setEnvironment(args = {}) {
    const applied = {};
    const unsupported = [];
    const has = (key) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== null && args[key] !== undefined;

    if (has('quality')) {
      const key = String(args.quality).toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(QUALITY, key)) {
        throw new BridgeError('INVALID_ARGUMENT', 'Unknown quality: ' + args.quality);
      }
      if (this.app && typeof this.app.setQuality === 'function') {
        if (!this.app.preset || this.app.preset.name !== key) {
          await this.app.setQuality(key);
        }
        applied.quality = key;
      } else {
        unsupported.push('quality');
      }
    }

    if (has('weather')) {
      const key = String(args.weather).toLowerCase();
      if (!WEATHER[key]) throw new BridgeError('INVALID_ARGUMENT', 'Unknown weather: ' + args.weather);
      const weather = this.app && this.app.weather;
      if (!weather || typeof weather.setPreset !== 'function') {
        unsupported.push('weather');
      } else {
        weather.setPreset(key, true);
        applied.weather = key;
        attempt(() => this.app.ui.toast('WEATHER · ' + WEATHER[key].label));
      }
    }

    if (has('wind')) {
      const key = String(args.wind).toLowerCase();
      if (!WIND[key]) throw new BridgeError('INVALID_ARGUMENT', 'Unknown wind preset: ' + args.wind);
      const weather = this.app && this.app.weather;
      if (!weather || typeof weather.setWindPreset !== 'function') {
        unsupported.push('wind');
      } else {
        weather.setWindPreset(key, true);
        applied.wind = key;
        attempt(() => this.app.ui.toast('WIND · ' + WIND[key].label));
      }
    }

    if (has('theater')) {
      const key = String(args.theater).toLowerCase();
      const hasSetTheater = !!this.app && typeof this.app.setTheater === 'function';
      if (!THEATERS[key] && !(hasSetTheater && key === 'vipava')) {
        throw new BridgeError('INVALID_ARGUMENT', 'Unknown theater: ' + args.theater);
      }
      let ok = false;
      if (hasSetTheater) {
        await this.app.setTheater(key);
        ok = true;
      } else {
        if (this.app && this.app.sky && typeof this.app.sky.setTheater === 'function') {
          this.app.sky.setTheater(key);
          ok = true;
        }
        const terrain = this.app && this.app.world && this.app.world.terrain;
        if (terrain && typeof terrain.setTheater === 'function') {
          terrain.setTheater(key);
          ok = true;
        }
      }
      if (ok) {
        applied.theater = key;
        const label = THEATERS[key] ? THEATERS[key].label : key;
        attempt(() => this.app.ui.toast('THEATER · ' + label));
      } else {
        unsupported.push('theater');
      }
    }

    if (has('hour')) {
      const hour = numberOr(args.hour, null);
      if (hour === null) throw new BridgeError('INVALID_ARGUMENT', 'hour must be a number');
      const time = this.app && this.app.time;
      if (!time || typeof time.setHour !== 'function') {
        unsupported.push('hour');
      } else {
        time.setHour(hour);
        applied.hour = round(finite(time.hour, norm360(hour)), 2);
        attempt(() => this.app.ui.toast('TIME ' + time.clock));
      }
    }

    if (has('date')) {
      const raw = String(args.date).trim();
      const time = this.app && this.app.time;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        throw new BridgeError('INVALID_ARGUMENT', 'date must be YYYY-MM-DD');
      }
      if (!time || typeof time.setDateString !== 'function') {
        unsupported.push('date');
      } else if (!time.setDateString(raw)) {
        throw new BridgeError('INVALID_ARGUMENT', 'date is not a real calendar day: ' + raw);
      } else {
        applied.date = time.dateString;
        attempt(() => this.app.ui.applySettings({ date: time.dateString }));
        attempt(() => this.app.ui.toast('DATE · ' + time.dateString));
      }
    }

    if (has('timeScale')) {
      const requested = numberOr(args.timeScale, null);
      if (requested === null) throw new BridgeError('INVALID_ARGUMENT', 'timeScale must be a number');
      const time = this.app && this.app.time;
      if (!time || typeof time.setScaleIndex !== 'function') {
        unsupported.push('timeScale');
      } else {
        const scales = CONFIG.time.scales;
        let best = 0;
        let bestDelta = Infinity;
        for (let i = 0; i < scales.length; i++) {
          const delta = Math.abs(scales[i] - requested);
          if (delta < bestDelta) {
            bestDelta = delta;
            best = i;
          }
        }
        time.setScaleIndex(best);
        applied.timeScale = scales[best];
        if (scales[best] !== requested) applied.requestedTimeScale = requested;
      }
    }

    if (has('camera')) {
      const mode = String(args.camera).toLowerCase();
      if (!CAMERA_MODES.includes(mode)) {
        throw new BridgeError('INVALID_ARGUMENT', 'camera must be one of ' + CAMERA_MODES.join(', '));
      }
      const aircraft = this.app && this.app.aircraft;
      if (!aircraft || typeof aircraft.setMode !== 'function') {
        unsupported.push('camera');
      } else {
        aircraft.setMode(mode);
        applied.camera = mode;
      }
    }

    if (!Object.keys(applied).length && !unsupported.length) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'Provide at least one of weather, wind, theater, hour, date, timeScale, camera',
      );
    }

    return { ok: unsupported.length === 0, applied, unsupported };
  }

  // ------------------------------------------------ start_mission
  startMission(args = {}) {
    const missionId = String(args.mission || 'free').toLowerCase();
    if (!MISSION_IDS.includes(missionId)) {
      throw new BridgeError('INVALID_ARGUMENT', 'mission must be one of ' + MISSION_IDS.join(', '));
    }
    const director = this.app && this.app.missions;
    const canRespawn = typeof this.app.respawn === 'function';

    if (args.respawn === true && canRespawn) {
      attempt(() => this.app.respawn());
      this._releaseApKeys();
      this.state.ap.mode = 'OFF';
      this.state.fuelLb = FUEL_CAPACITY_LB;
      this._fuelWarned = false;
    }

    if (!director || typeof director.startMission !== 'function') {
      if (canRespawn) {
        if (args.respawn !== true) attempt(() => this.app.respawn());
        return {
          ok: true,
          mission: { id: missionId, label: null, status: 'RESPAWN' },
          respawned: true,
          targets: this._targetCounts(),
          note: 'Mission director is not integrated; respawned at the runway instead.',
        };
      }
      throw new BridgeError('UNAVAILABLE', 'Mission director is not integrated (window.__falcon.missions)');
    }

    const flight = this.flight();
    const pos = positionOf(flight);
    const spawn = {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      heading: headingOf(flight),
      airport: (this.app.spawn && this.app.spawn.airport) || null,
    };
    const specs = attempt(() => director.startMission(missionId, spawn, this.app.world || null), null);
    if (specs === null) throw new BridgeError('BRIDGE_ERROR', 'Mission generation failed');

    let targets = null;
    const targetSystem = this.app && this.app.targets;
    if (targetSystem && typeof targetSystem.spawnScenario === 'function') {
      const world = this.app.world || { heightAt: () => 0 };
      attempt(() => targetSystem.spawnScenario(Array.isArray(specs) ? specs : [], world));
      targets = this._targetCounts();
    }

    this.state.fuelLb = FUEL_CAPACITY_LB;
    this._fuelWarned = false;
    this.state.ap.mode = 'OFF';
    this._releaseApKeys();

    const meta = director.meta || {};
    return {
      ok: true,
      mission: {
        id: director.missionId || meta.id || missionId,
        label: meta.label || null,
        status: director.status || 'ACTIVE',
        objectives: {
          total: finite(director.totalObjectives, 0),
          destroyed: finite(director.destroyedCount, 0),
        },
      },
      respawned: false,
      targets,
      radio: normalizeRadio(director.radio),
    };
  }

  _targetCounts() {
    const list = this.app && this.app.targets && this.app.targets.targets;
    if (!Array.isArray(list)) return null;
    let alive = 0;
    for (const t of list) if (t && t.alive !== false) alive++;
    return { total: list.length, alive };
  }

  // ------------------------------------------------ send_radio
  sendRadio(args = {}) {
    let text = typeof args.text === 'string' ? args.text.trim() : '';
    if (!text) throw new BridgeError('INVALID_ARGUMENT', 'text is required');
    if (text.length > 300) text = text.slice(0, 300);
    const sender = String(args.sender || 'MAGIC').trim().slice(0, 24) || 'MAGIC';
    const priority = RADIO_PRIORITIES.includes(args.priority) ? args.priority : 'info';

    const message = { sender, text, priority, age: 0, ttl: RADIO_TTL };
    const director = this.app && this.app.missions;
    let radio = null;
    if (director && Array.isArray(director.radio)) {
      director.radio.push(message);
      while (director.radio.length > RADIO_MAX) director.radio.shift();
      radio = director.radio;
    } else {
      this.state.radio.push(message);
      while (this.state.radio.length > RADIO_MAX) this.state.radio.shift();
      radio = this.state.radio;
    }

    attempt(() => this.app.ui.toast(sender + ': ' + text, priority === 'urgent' ? 5000 : 2600));
    attempt(() => this.app.audio && this.app.audio.radioBeep && this.app.audio.radioBeep());

    return {
      ok: true,
      queued: true,
      sender,
      text,
      priority,
      radio: normalizeRadio(radio),
    };
  }

  // ------------------------------------------------ set_camera
  setCamera(args = {}) {
    const has = (key) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== null && args[key] !== undefined;
    const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const numArg = (key) => {
      const v = numberOr(args[key], null);
      if (has(key) && v === null) throw new BridgeError('INVALID_ARGUMENT', key + ' must be a number');
      return v;
    };

    let x = numArg('x');
    let z = numArg('z');
    const hasPlace = has('place');
    if (hasPlace) {
      const want = fold(args.place).trim();
      const places = (this.app && Array.isArray(this.app._vipavaPlaces)) ? this.app._vipavaPlaces : [];
      const place = places.find((p) => p && fold(p.name).trim() === want);
      if (!place) throw new BridgeError('INVALID_ARGUMENT', 'Unknown place: ' + args.place);
      x = place.x + (x === null ? 0 : x);
      z = place.z + (z === null ? 0 : z);
    } else if (x === null || z === null) {
      throw new BridgeError('INVALID_ARGUMENT', 'set_camera requires place, or both x and z');
    }

    const app = this.app;
    if (!app || !app.ready) throw new BridgeError('UNAVAILABLE', 'Game is not ready');
    if (!app.freeCam) throw new BridgeError('UNAVAILABLE', 'Free camera is not integrated (window.__falcon.freeCam)');

    if (!app.freeCam.active) attempt(() => app.toggleFreeCam());
    // bar:true keeps the Free Cam bar (time/LAYERS) visible for the user; default hides it for clean shots.
    attempt(() => app.ui.showFreeCamBar(args.bar === true));
    attempt(() => app.hud.setVisible(false));

    const ground = attempt(() => app.world.heightAt(x, z), null);
    const agl = numArg('agl');
    const heading = numArg('heading') ?? 0;
    const pitch = numArg('pitch') ?? -20;
    const fovArg = numArg('fov');
    const y = has('y') ? numArg('y') : (ground === null ? 0 : ground) + (agl === null ? 300 : agl);

    app.freeCam.teleport(x, y, z, -heading * DEG, pitch * DEG);

    let fov = null;
    if (fovArg !== null) {
      fov = clamp(fovArg, 20, 100);
      app.freeCam.fov = fov;
      if (app.camera) {
        app.camera.fov = fov;
        attempt(() => app.camera.updateProjectionMatrix());
      }
    }

    return { ok: true, x, y, z, ground, heading, pitch, fov };
  }

  // ------------------------------------------------ wait_for_idle
  async waitForIdle(args = {}) {
    if (typeof requestAnimationFrame !== 'function') return { idle: true, frames: 0, ms: 0 };
    const timeoutMs = clamp(numberOr(args.timeoutMs, 20000), 500, 120000);
    const settleFrames = clamp(Math.round(numberOr(args.settleFrames, 20)), 1, 600);
    const app = this.app;
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const terrain = () => (app && app.world && app.world.terrain) || {};
    const buildings = () => (app && app.world && app.world.buildings) || {};
    const isBusy = () => {
      const t = terrain();
      const b = buildings();
      return (t.pending?.length ?? 0) > 0 || (t._stale?.size ?? 0) > 0 || b._needsRebuild === true
        || t._orthoTiles?.busy?.() === true;
    };

    const start = now();
    let frames = 0;
    let settled = 0;
    let idle = false;
    while (true) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
      frames++;
      if (isBusy()) {
        settled = 0;
      } else {
        settled++;
      }
      if (settled >= settleFrames) {
        idle = true;
        break;
      }
      if (now() - start >= timeoutMs) break;
    }

    const t = terrain();
    return {
      idle,
      ms: Math.round(now() - start),
      frames,
      pending: t.pending?.length ?? 0,
      tiles: t.tiles?.size ?? 0,
    };
  }

  // ------------------------------------------------ world probes (C3)
  /** Snapshot of the render camera with its matrices refreshed. Throws if there is no camera. */
  _probeCamera() {
    const cam = this.app && this.app.camera;
    if (!cam) throw new BridgeError('UNAVAILABLE', 'No render camera on window.__falcon');
    attempt(() => cam.updateMatrixWorld());
    const snap = snapshotCamera(cam);
    if (!snap) throw new BridgeError('UNAVAILABLE', 'Render camera pose is unavailable');
    return snap;
  }

  _viewport() {
    const canvas = this.app && this.app.canvas;
    let width = canvas ? finite(canvas.clientWidth, 0) : 0;
    let height = canvas ? finite(canvas.clientHeight, 0) : 0;
    if (!(width > 0 && height > 0) && typeof window !== 'undefined') {
      width = finite(window.innerWidth, 0);
      height = finite(window.innerHeight, 0);
    }
    if (!(width > 0 && height > 0)) return null;
    return { width: Math.round(width), height: Math.round(height) };
  }

  /** World point under a normalised screen point, or null for sky / no terrain. */
  _probeHit(cam, u, v) {
    const ctx = probeContextOf(this.app, cam);
    if (!ctx.heightAt) return null;
    const ray = screenRay(cam, u, v);
    const hit = raycastHeight(ctx.heightAt, ray.origin, ray.dir);
    return hit ? { x: hit.point.x, y: hit.point.y, z: hit.point.z } : null;
  }

  getPosition() {
    const app = this.app;
    const cam = this._probeCamera();
    const ctx = probeContextOf(app, cam);
    const flight = this.flight();
    const jetPos = flight ? readVec(flight.position) : null;
    const tel = this.telemetry();
    const view = viewOf(app);
    return {
      theater: (app && app._activeTheater) || null,
      jet: jetPos
        ? {
            ...describePoint({ ...ctx, jet: null }, jetPos),
            headingDeg: tel.heading,
            altFt: tel.altFt,
            kts: tel.kts,
          }
        : null,
      camera: {
        ...describePoint({ ...ctx, from: null }, cam.position),
        heading: view ? view.heading : null,
        pitch: view ? view.pitch : null,
        fov: view ? view.fov : null,
        freeCam: view ? view.freeCam : false,
      },
      lookAt: probeScreen(app, cam, 0.5, 0.5),
      viewport: this._viewport(),
    };
  }

  probeScreens(args = {}) {
    const points = args.points;
    if (!Array.isArray(points) || points.length < 1 || points.length > 32) {
      throw new BridgeError('INVALID_ARGUMENT', 'points must be an array of 1..32 {u, v} items');
    }
    for (const p of points) {
      if (!p || typeof p !== 'object' || !isUnit(p.u) || !isUnit(p.v)) {
        throw new BridgeError('INVALID_ARGUMENT', 'each point needs u and v numbers in 0..1');
      }
    }
    const cam = this._probeCamera();
    return {
      camera: viewOf(this.app),
      viewport: this._viewport(),
      points: points.map((p) => probeScreen(this.app, cam, p.u, p.v)),
    };
  }

  measure(args = {}) {
    if (!args || args.from === undefined || args.to === undefined) {
      throw new BridgeError('INVALID_ARGUMENT', 'measure requires from and to');
    }
    const cam = this._probeCamera();
    const ctx = { ...probeContextOf(this.app, cam), from: null, jet: null };
    const a = this._resolveRef(args.from, cam, ctx, 'from');
    const b = this._resolveRef(args.to, cam, ctx, 'to');
    const br = bearingRange(a, b);
    return {
      from: describePoint(ctx, a),
      to: describePoint(ctx, b),
      distM: round(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), 1),
      rangeM: br.rangeM,
      bearingDeg: br.bearingDeg,
      dyM: round(b.y - a.y, 1),
    };
  }

  /** Resolve a measure reference to a raw world point {x, y, z}. */
  _resolveRef(ref, cam, ctx, label) {
    const fail = (msg) => new BridgeError('INVALID_ARGUMENT', label + ': ' + msg);
    const groundOr0 = (x, z) => {
      const g = ctx.heightAt ? finite(ctx.heightAt(x, z), null) : null;
      return g === null ? 0 : g;
    };
    if (typeof ref === 'string') {
      if (ref === 'jet') {
        const p = readVec(this.flight() && this.flight().position);
        if (!p) throw new BridgeError('UNAVAILABLE', 'No flight model on window.__falcon');
        return p;
      }
      if (ref === 'camera') return { x: cam.position.x, y: cam.position.y, z: cam.position.z };
      if (ref === 'look') {
        const p = this._probeHit(cam, 0.5, 0.5);
        if (!p) throw new BridgeError('NO_HIT', label + ': screen centre is sky (no terrain hit)');
        return p;
      }
      throw fail('unknown ref "' + ref + '"');
    }
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) throw fail('must be a string or object');
    if (ref.place !== undefined) {
      if (typeof ref.place !== 'string') throw fail('place must be a string');
      const want = foldName(ref.place);
      const places = (this.app && Array.isArray(this.app._vipavaPlaces)) ? this.app._vipavaPlaces : [];
      const place = places.find((p) => p && foldName(p.name) === want);
      if (!place || !Number.isFinite(place.x) || !Number.isFinite(place.z)) {
        throw fail('unknown place "' + ref.place + '"');
      }
      return { x: place.x, y: groundOr0(place.x, place.z), z: place.z };
    }
    if (ref.u !== undefined || ref.v !== undefined) {
      if (!isUnit(ref.u) || !isUnit(ref.v)) throw fail('u and v must be numbers in 0..1');
      const p = this._probeHit(cam, ref.u, ref.v);
      if (!p) throw new BridgeError('NO_HIT', label + ': screen point is sky (no terrain hit)');
      return p;
    }
    const x = finite(ref.x, null);
    const z = finite(ref.z, null);
    if (x === null || z === null) throw fail('needs {place}, {u, v} or {x, z, y?}');
    const y = ref.y === undefined || ref.y === null ? groundOr0(x, z) : finite(ref.y, null);
    if (y === null) throw fail('y must be a number');
    return { x, y, z };
  }

  // ------------------------------------------------ capture_screenshot
  captureScreenshot(args = {}) {
    if (typeof document === 'undefined') {
      throw new BridgeError('UNAVAILABLE', 'Screenshot capture requires a browser DOM');
    }
    const app = this.app;
    const source = (app && app.canvas) ||
      attempt(() => app.renderer.domElement, null) ||
      document.getElementById('scene');
    if (!source || !source.width || !source.height) {
      throw new BridgeError('UNAVAILABLE', 'No WebGL canvas is available to capture');
    }

    // Render synchronously so the framebuffer is valid even without
    // preserveDrawingBuffer. Go through PostFX (volumetric clouds, bloom,
    // tonemap, optics) so the capture matches what the player sees.
    attempt(() => {
      if (app.postfx && typeof app.postfx.render === 'function') app.postfx.render(app.scene, app.camera);
      else app.renderer.render(app.scene, app.camera);
    });

    const requested = Math.round(numberOr(args.maxWidth, source.width || 1600));
    const maxWidth = clamp(requested, 320, 3840);
    const scale = Math.min(1, maxWidth / Math.max(1, source.width));
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));

    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    const ctx = out.getContext('2d');
    if (!ctx) throw new BridgeError('UNAVAILABLE', 'Could not create a 2D capture context');

    attempt(() => ctx.drawImage(source, 0, 0, width, height));
    const includeHud = args.hud !== false;
    const hud = includeHud && (document.getElementById('hud') || (app && app.hud && app.hud.canvas));
    if (hud && hud.width && hud.height) {
      attempt(() => ctx.drawImage(hud, 0, 0, width, height));
    }
    const tactical = includeHud && document.getElementById('tactical');
    if (tactical && tactical.width && tactical.height) {
      attempt(() => ctx.drawImage(tactical, 0, 0, width, height));
    }

    const url = out.toDataURL('image/png');
    const png = url.replace(/^data:image\/png;base64,/, '');
    return { ok: true, png, width, height, bytes: png.length };
  }

  // ------------------------------------------------ live capture tab (shot.mjs --live)
  /** True only in a tab opened by shot.mjs --live (URL carries ?agentshot=<token>). */
  isAgentShotTab() {
    return typeof window !== 'undefined' && !!window.location
      && /[?&]agentshot=/.test(window.location.search || '');
  }

  /** set_render_size: pin render + HUD to width x height at dpr 1; null releases. Agentshot tabs only. */
  setRenderSize(args = {}) {
    if (!this.isAgentShotTab()) {
      throw new BridgeError('UNAVAILABLE', 'set_render_size is only honoured in a ?agentshot= tab');
    }
    const app = this.app;
    if (!app || typeof app.setRenderSize !== 'function') {
      throw new BridgeError('NOT_READY', 'Render size control is not initialised');
    }
    if (args === null || args.width === undefined && args.height === undefined) {
      app.setRenderSize(null);
      return { ok: true, pinned: false };
    }
    const w = Math.round(numberOr(args.width, 0));
    const h = Math.round(numberOr(args.height, 0));
    if (w < 320 || h < 240 || w > 3840 || h > 2160) {
      throw new BridgeError('INVALID_ARGUMENT', 'width/height out of range');
    }
    app.setRenderSize({ w, h });
    return { ok: true, pinned: true, width: w, height: h };
  }

  /** close_tab: closes this tab after the response has been posted. Agentshot tabs only. */
  closeTab() {
    if (!this.isAgentShotTab()) {
      throw new BridgeError('UNAVAILABLE', 'close_tab is only honoured in a ?agentshot= tab');
    }
    // The poll loop must deliver this result before the window goes away.
    setTimeout(() => attempt(() => window.close()), 500);
    return { ok: true, closing: true };
  }

  // ------------------------------------------------ per-frame tick
  _tick(now) {
    const dt = clamp((now - this._lastTick) / 1000, 0, 0.25);
    this._lastTick = now;
    this._fuelTick(dt);
    this._autopilotTick();
    this._burstTick(now);
  }

  _fuelTick(dt) {
    if (!(dt > 0)) return;
    if (externalFuelLb(this.app) !== null) return;
    const flight = this.flight();
    if (!flight || flight.crashed) return;
    const throttle = clamp(finite(flight.throttle, 0), 0, 1);
    const burnPerSec = 0.32 + Math.pow(throttle, 1.6) * 0.95 + (flight.afterburner ? 1.9 : 0);
    this.state.fuelLb = Math.max(0, this.state.fuelLb - burnPerSec * dt);
    if (this.state.fuelLb <= 0 && !this._fuelWarned) {
      this._fuelWarned = true;
      flight.targetThrottle = 0;
      flight.throttle = 0;
      attempt(() => this.app.ui.toast('FUEL EXHAUSTED — ENGINE FLAMEOUT', 5000));
    }
  }

  _autopilotTick() {
    const ap = this.state.ap;
    const flight = this.flight();
    const active = ap.mode !== 'OFF' && this.app.mode === 'fly' && flight && !flight.crashed;
    if (!active) {
      this._releaseApKeys();
      return;
    }

    const want = new Set();
    const pitch = finite(flight.pitchDeg, 0);
    const roll = finite(flight.rollDeg, 0);

    if (ap.mode === 'ATT') {
      if (pitch > 2.5) want.add('KeyW');
      else if (pitch < -2.5) want.add('KeyS');
      if (roll > 2.5) want.add('KeyA');
      else if (roll < -2.5) want.add('KeyD');
    } else {
      const pos = positionOf(flight);
      const targetAltM = ap.altitudeFt !== null ? ap.altitudeFt / METERS_TO_FEET : null;
      if (targetAltM !== null) {
        const targetPitch = clamp((targetAltM - pos.y) * 0.12, -10, 10);
        if (pitch < targetPitch - 1.5) want.add('KeyS');
        else if (pitch > targetPitch + 1.5) want.add('KeyW');
      }
      if (ap.headingDeg !== null) {
        const error = norm180(ap.headingDeg - headingOf(flight)); // + = turn right
        const targetBank = clamp(error * 0.6, -25, 25); // + = right bank
        if (roll < targetBank - 3) want.add('KeyD');
        else if (roll > targetBank + 3) want.add('KeyA');
      }
    }

    for (const code of Array.from(this._apKeys)) {
      if (!want.has(code)) {
        this._virtualRelease(code);
        this._apKeys.delete(code);
      }
    }
    for (const code of want) {
      if (!this._apKeys.has(code)) {
        this._virtualPress(code);
        this._apKeys.add(code);
      }
    }
  }

  _burstTick(now) {
    const burst = this.state.burst;
    if (!burst) return;
    const weapons = (this.app && this.app.weapons) || (this.app && this.app.combat && this.app.combat.weapons) || null;
    const flight = this.flight();
    if (!weapons || !flight || now >= burst.until) {
      this.state.burst = null;
      return;
    }
    if (now < burst.nextAt) return;
    if (typeof weapons.selectWeapon === 'function') weapons.selectWeapon(burst.weapon);
    const shot = attempt(() => weapons.fire(flight, this._lockTarget(burst.weapon)), null);
    burst.nextAt = now + (shot && shot.fired ? 90 : 220);
    if (this._ammo() && this._ammo().rounds && this._ammo().rounds[burst.weapon] === 0) {
      this.state.burst = null;
    }
  }
}

// ---------------------------------------------------------------------------
// Public attach / enablement helpers
// ---------------------------------------------------------------------------

export function isMcpEnabled(location, env) {
  if (env && env.DEV) return true;
  const search = (location && location.search) || '';
  try {
    const params = new URLSearchParams(search);
    const flag = params.get('mcp');
    return flag === '1' || flag === 'true';
  } catch {
    return /[?&]mcp=(1|true)\b/.test(search);
  }
}

export function attachMcpBridge(app, options = {}) {
  if (!app) throw new Error('attachMcpBridge requires window.__falcon');
  if (app.__mcpBridge instanceof McpBridge) return app.__mcpBridge;
  const bridge = new McpBridge(app, options);
  app.__mcpBridge = bridge;
  if (typeof window !== 'undefined') window.__falconMcp = bridge;
  // Headless/automated pages (shot.mjs, workers' screenshot runs) keep the
  // in-page API (window.__falconMcp.execute) but never poll the shared bridge:
  // otherwise grab_view.mjs could capture a worker's page instead of the user's.
  const automated = typeof navigator !== 'undefined' && navigator.webdriver === true;
  const noBridge = typeof window !== 'undefined' && window.location
    && /[?&]nobridge(=1)?(&|$)/.test(window.location.search || '');
  if (options.autoConnect !== false && !automated && !noBridge) bridge.start();
  return bridge;
}

// Self-install only in a real browser page that opted in (Vite dev or ?mcp=1).
// In Node (tests) this block is inert.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (isMcpEnabled(window.location, import.meta.env) && !window.__falconMcp) {
      let attempts = 0;
      const boot = () => {
        if (window.__falconMcp) return;
        if (window.__falcon) {
          attachMcpBridge(window.__falcon);
          return;
        }
        if (attempts++ < 240) setTimeout(boot, 500);
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
      } else {
        boot();
      }
    }
  } catch {
    /* bridge is optional; never break boot because of it */
  }
}