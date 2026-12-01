// FALCON / INFINITE — shared core of the agent bridge.
//
// Used by three front doors that all share one implementation:
//   * mcp/server.mjs      — stdio MCP (tools/list + tools/call)
//   * POST /call          — plain HTTP agent API on 127.0.0.1:5179
//   * mcp/vite_plugin.mjs — the same GameBridge hosted inside the Vite dev server
//
// This module has NO side effects on import (no listen, no stdin).
//
// Browser tabs long-poll GET /commands with their client id and visibility, and
// report presence (POST /presence). Commands are routed to ONE tab: the active
// one (see GameBridge#activeClient). Hidden/background tabs never receive MCP
// commands, because their rAF is throttled and they would hang or act on the
// wrong game.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_NAME = 'falcon-infinite';
export const SERVER_TITLE = 'ALPE-ADRIA / FLIGHT — Local Game Bridge';
export const SERVER_VERSION = '1.0.0';
export const LOOPBACK = '127.0.0.1';
export const MAX_BODY_BYTES = 24 * 1024 * 1024; // screenshots are base64 PNGs
export const MAX_QUEUED_COMMANDS = 64;
export const COMMAND_STALE_MS = 20000;
// A client is "live" while its long-poll is open or it spoke within this window.
export const LIVE_MS = 6000;
export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TELEMETRY_NOTE =
  'kts, mach, altFt, aglFt, heading, pitch, roll, throttle, afterburner, g, aoa, ' +
  'fuelLb, windDir, windKts, mode, mission, targets, rwrContacts, ammo, fps, ' +
  'view (render camera x/y/z, heading, pitch, fov, freeCam — same convention as set_camera)';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

export class BridgeError extends Error {
  constructor(code, message, data) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.data = data;
  }
}

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

const HTTP_STATUS_BY_CODE = {
  BRIDGE_OFFLINE: 503,
  NO_ACTIVE_TAB: 409,
  UNKNOWN_CLIENT: 404,
  TAB_CLOSED: 409,
  SERVER_SHUTDOWN: 503,
  UNKNOWN_TOOL: 400,
  INVALID_ARGUMENT: 400,
  BRIDGE_TIMEOUT: 504,
};

export function statusForBridgeError(code) {
  return HTTP_STATUS_BY_CODE[code] || 502;
}

// ---------------------------------------------------------------------------
// Tool catalog
// ---------------------------------------------------------------------------

const TELEPORT_SCHEMA = {
  type: 'object',
  description: 'Absolute world teleport (metres, Y up; North = -Z, East = +X).',
  properties: {
    x: { type: 'number', description: 'World X, metres east.' },
    y: { type: 'number', description: 'World Y, metres above sea level (omit for 300 m AGL).' },
    z: { type: 'number', description: 'World Z, metres south (north is negative).' },
    heading: { type: 'number', description: 'Heading in degrees clockwise from north (0..360).' },
    speedMs: { type: 'number', description: 'True airspeed in m/s (default keeps current speed).' },
  },
  additionalProperties: false,
};

// A measure endpoint. Strings name fixed references; objects pick a place,
// a screen point or a world position (see tool description).
const MEASURE_REF_SCHEMA = {
  description:
    'One end of the measurement: "jet" (the F-16), "camera" (render camera), "look" (terrain hit at screen ' +
    'centre), {place:"Ajdovscina"} (named Vipava place), {u,v} (screen point, u/v 0..1, (0,0)=top-left), or ' +
    '{x,z,y?} (world metres; y defaults to ground height).',
  anyOf: [
    { type: 'string', enum: ['jet', 'camera', 'look'] },
    { type: 'object' },
  ],
};

export const TOOLS = [
  {
    name: 'get_telemetry',
    title: 'Live telemetry',
    description:
      'Read the live F-16C state: ' + TELEMETRY_NOTE + '. ' +
      'Returns the most recent browser snapshot; pass fresh=true to force a round-trip to the cockpit.',
    inputSchema: {
      type: 'object',
      properties: {
        fresh: { type: 'boolean', description: 'Force a browser round-trip even if a cached snapshot is fresh.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'set_flight_state',
    title: 'Set flight state',
    description:
      'Set throttle (0..1), autopilot OFF/ALT_HDG/ATT with target altitudeFt/heading, gear, flaps (0..2), ' +
      'wheel brakes, or teleport the jet for instant test scenarios.',
    inputSchema: {
      type: 'object',
      properties: {
        throttle: { type: 'number', minimum: 0, maximum: 1 },
        autopilot: { type: 'string', enum: ['OFF', 'ALT_HDG', 'ATT'] },
        altitudeFt: { type: 'number', description: 'Autopilot target altitude, feet MSL.' },
        heading: { type: 'number', description: 'Autopilot target heading, degrees clockwise from north.' },
        gear: {
          description: 'Landing gear: true = down, false = up, "toggle" = flip.',
          oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['toggle'] }],
        },
        flaps: { type: 'integer', minimum: 0, maximum: 2 },
        brakes: { type: 'boolean', description: 'Wheel brakes on the ground / speedbrakes in the air.' },
        teleport: TELEPORT_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_controls',
    title: 'Pulse flight controls',
    description:
      'Apply a timed virtual stick/rudder/throttle pulse. Axes are -1..1; a positive pitch pulls the nose up, ' +
      'positive roll banks left, positive yaw yaws left, positive throttleDelta advances the throttle.',
    inputSchema: {
      type: 'object',
      properties: {
        pitch: { type: 'number', minimum: -1, maximum: 1 },
        roll: { type: 'number', minimum: -1, maximum: 1 },
        yaw: { type: 'number', minimum: -1, maximum: 1 },
        throttleDelta: { type: 'number', minimum: -1, maximum: 1 },
        durationMs: { type: 'integer', minimum: 50, maximum: 20000, default: 1000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'combat_action',
    title: 'Combat action',
    description:
      'Select a weapon (GUN/AIM9/MK82/BFFG), fire a shot or burst, deploy flares, toggle NVGs, or trigger ejection.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['select_weapon', 'fire', 'deploy_flares', 'toggle_nvg', 'eject'],
        },
        weapon: { type: 'string', enum: ['GUN', 'AIM9', 'MK82', 'BFFG'] },
        burstMs: {
          type: 'integer',
          minimum: 0,
          maximum: 5000,
          description: 'When firing, keep firing for this long (GUN bursts, ripple release).',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_environment',
    title: 'Set environment',
    description:
      'Switch weather (clear/few/scattered/overcast/storm), wind (auto/calm/breeze/windy/gale), ' +
      'theater (temperate/desert), render quality (low/medium/high), time of day (hour 0..24), ' +
      'time scale (1/5/20/60/300), or camera (cockpit/chase/wing/orbit/flyby).',
    inputSchema: {
      type: 'object',
      properties: {
        quality: { type: 'string', enum: ['low', 'medium', 'high'] },
        weather: { type: 'string', enum: ['clear', 'few', 'scattered', 'overcast', 'storm', 'thunderstorm'] },
        wind: { type: 'string', enum: ['auto', 'calm', 'breeze', 'windy', 'gale'] },
        theater: { type: 'string', enum: ['temperate', 'desert', 'vipava'] },
        hour: { type: 'number', minimum: 0, maximum: 24, description: 'Simulated local hour; 24 wraps to 0.' },
        timeScale: { type: 'number', enum: [1, 5, 20, 60, 300] },
        camera: { type: 'string', enum: ['cockpit', 'chase', 'wing', 'orbit', 'flyby'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'start_mission',
    title: 'Start mission',
    description:
      'Start or reset a sortie: free, sead (Wild Weasel), strike (Baghdad strike) or cap (BARCAP). ' +
      'Set respawn=true to reset the jet to the runway first.',
    inputSchema: {
      type: 'object',
      properties: {
        mission: { type: 'string', enum: ['free', 'sead', 'strike', 'cap'], default: 'free' },
        respawn: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'send_radio',
    title: 'Send tactical radio',
    description:
      'Inject an AWACS / ATC / flight callout onto the pilot radio feed and HUD toast. ' +
      'priority is info, warn or urgent.',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', maxLength: 24, default: 'MAGIC' },
        text: { type: 'string', minLength: 1, maxLength: 300 },
        priority: { type: 'string', enum: ['info', 'warn', 'urgent'], default: 'info' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'capture_screenshot',
    title: 'Capture screenshot',
    description:
      'Capture the current composite frame (WebGL scene + 2D HUD) as a PNG and return it as MCP image content.',
    inputSchema: {
      type: 'object',
      properties: {
        maxWidth: { type: 'integer', minimum: 320, maximum: 3840, description: 'Optional downscale width in pixels.' },
        hud: { type: 'boolean', default: true, description: 'Composite the HUD and tactical overlays (false = raw 3D scene).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_camera',
    title: 'Set free camera',
    description:
      'Enter free camera (if needed), hide HUD, and place the camera at a world position (x/z metres, or a named ' +
      'Vipava place plus optional x/z offsets). Height is y, or agl metres above ground (default 300). ' +
      'heading is degrees clockwise from north, pitch degrees (negative looks down), fov 20..100.',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'World X in metres (absolute, or offset when place is given).' },
        z: { type: 'number', description: 'World Z in metres (absolute, or offset when place is given).' },
        place: { type: 'string', minLength: 1, maxLength: 64, description: 'Named place, e.g. Ajdovscina.' },
        y: { type: 'number', description: 'Absolute camera height in metres.' },
        agl: { type: 'number', minimum: 0, maximum: 20000, default: 300, description: 'Metres above ground when y is absent.' },
        heading: { type: 'number', default: 0, description: 'Degrees clockwise from north.' },
        pitch: { type: 'number', minimum: -89, maximum: 89, default: -20, description: 'Degrees; negative looks down.' },
        fov: { type: 'number', minimum: 20, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'wait_for_idle',
    title: 'Wait for terrain idle',
    description:
      'Wait until terrain tiles and building meshes have finished streaming and stayed settled for settleFrames ' +
      'animation frames, or until timeoutMs elapses. Returns idle, frames, ms, pending and tiles.',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutMs: { type: 'integer', minimum: 500, maximum: 120000, default: 20000 },
        settleFrames: { type: 'integer', minimum: 1, maximum: 600, default: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_position',
    title: 'Get positions',
    description:
      'Where everything is right now. World convention: metres, +Y up, +X east, +Z south (north = -Z); bearings ' +
      'are degrees clockwise from north. Returns the theater, the jet (world x/y/z, headingDeg, altFt, kts, plus ' +
      'ground context), the render camera (x/y/z, heading, pitch, fov, freeCam), lookAt (the terrain hit at ' +
      'screen centre, i.e. probe_screen at u=0.5,v=0.5) and the viewport size.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'probe_screen',
    title: 'Probe screen points',
    description:
      'Ray-cast screen points against the terrain from the render camera. u runs 0..1 left to right and v runs ' +
      '0..1 top to bottom ((0,0) = top-left, (1,1) = bottom-right). Each point reports the world hit (x/y/z in ' +
      'metres, ground height, range and bearing from the camera) or sky when nothing is hit, plus the nearest ' +
      'named place. Send 1..32 points per call.',
    inputSchema: {
      type: 'object',
      properties: {
        points: {
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: {
            type: 'object',
            properties: {
              u: { type: 'number', minimum: 0, maximum: 1, description: 'Horizontal screen position, 0 = left.' },
              v: { type: 'number', minimum: 0, maximum: 1, description: 'Vertical screen position, 0 = top.' },
            },
            required: ['u', 'v'],
            additionalProperties: false,
          },
        },
      },
      required: ['points'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'measure',
    title: 'Measure between references',
    description:
      'Measure from one reference to another. A reference is "jet", "camera", "look" (terrain hit at screen ' +
      'centre), {place:"Ajdovscina"}, {u,v} (screen point, 0..1, (0,0)=top-left) or {x,z,y?} (world metres, Y up, ' +
      '+X east, +Z south). Returns from and to (describePoint), distM (straight-line 3D distance), rangeM ' +
      '(horizontal ground range), bearingDeg (from -> to, clockwise from north) and dyM (to.y - from.y).',
    inputSchema: {
      type: 'object',
      properties: {
        from: MEASURE_REF_SCHEMA,
        to: MEASURE_REF_SCHEMA,
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_tabs',
    title: 'List game tabs',
    description:
      'List the simulator tabs connected to the bridge: which one is active (the tab MCP commands go to), and ' +
      'each tab\'s href, title, visibility, focus and age. Answered by the bridge itself; no browser round-trip.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  // Browser-side tools routed through POST /call (shot.mjs and the annotator use them).
  {
    name: 'layers',
    title: 'Get render layers',
    description: 'Render-layer state: { layers, frozen, list } (Free Cam LAYERS panel).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'set_layers',
    title: 'Set render layers',
    description:
      'Toggle render layers, freeze animated clocks at a fixed time, or reset. Returns the applied layer state.',
    inputSchema: {
      type: 'object',
      properties: {
        layers: { type: 'object', additionalProperties: { type: 'boolean' }, description: 'Layer id -> visible.' },
        frozen: { type: 'boolean' },
        reset: { type: 'boolean' },
        hour: { type: 'number', minimum: 0, maximum: 24 },
        fixedTime: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'texlab_preview',
    title: 'Texture lab preview',
    description: 'Apply a texture-lab preview to the scene: { on?, file?: "run/name", url?, cls?, scale?, strength?, mode?, antiTile?, fade? }.',
    inputSchema: {
      type: 'object',
      properties: {
        on: { type: 'boolean' },
        file: { type: 'string', description: 'Texlab output as "run/name".' },
        url: { type: 'string' },
        cls: { type: 'string' },
        scale: { type: 'number' },
        strength: { type: 'number' },
        mode: { type: 'string' },
        antiTile: { type: 'boolean' },
        fade: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_render_size',
    title: 'Pin render size (live capture tabs only)',
    description:
      'Pin the render and HUD size to width x height CSS pixels at dpr 1 so captures are reproducible. ' +
      'Only honoured in a ?agentshot= tab; otherwise returns ok:false. Pass null to release.',
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'integer', minimum: 320, maximum: 3840 },
        height: { type: 'integer', minimum: 240, maximum: 2160 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'close_tab',
    title: 'Close live capture tab (live capture tabs only)',
    description: 'Close the tab. Only honoured in a ?agentshot= tab; the response is sent before the close.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'tune_list',
    title: 'List live tunables',
    description:
      'Every live tunable (docs/features/44-live-tuning-panel.md): id, group, label, default, min, max, step, value (effective), ' +
      'saved, overridden, plus abSaved and panelOpen. Dev builds only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tune_get',
    title: 'Get one live tunable',
    description: 'One tunable by id (same fields as tune_list).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Tunable id, e.g. "render.exposure".' } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tune_set',
    title: 'Set live tunables (session only)',
    description:
      'Session overrides, never written to disk (use tune_save). Order: clear, values, id+value, ab, panel. ' +
      'Values are clamped to each tunable\'s min/max; unknown ids are rejected with nothing applied.',
    inputSchema: {
      type: 'object',
      properties: {
        clear: { type: 'boolean', description: 'Drop every session override first.' },
        values: {
          type: 'object',
          additionalProperties: { type: 'number' },
          description: 'Map of tunable id to value.',
        },
        id: { type: 'string' },
        value: { type: 'number' },
        ab: { type: 'boolean', description: 'true = show saved values (A/B).' },
        panel: { type: 'boolean', description: 'Open or close the tuning panel.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tune_save',
    title: 'Save live tunables to file',
    description:
      'Write every current value to src/config/tunables.json through the Vite dev endpoint (values equal to their default are omitted). ' +
      'Refused while A/B is on.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

export const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

export function toolResult(toolName, payload) {
  if (toolName === 'capture_screenshot' && payload && typeof payload.png === 'string') {
    const data = payload.png.replace(/^data:image\/png;base64,/, '');
    const meta = {
      width: Number.isFinite(payload.width) ? payload.width : null,
      height: Number.isFinite(payload.height) ? payload.height : null,
      format: 'png',
      bytes: Number.isFinite(payload.bytes) ? payload.bytes : data.length,
    };
    return {
      content: [
        { type: 'image', data, mimeType: 'image/png' },
        { type: 'text', text: JSON.stringify(meta) },
      ],
      structuredContent: meta,
      isError: false,
    };
  }

  const body = payload === undefined ? { ok: true } : payload;
  const result = {
    content: [{ type: 'text', text: JSON.stringify(body) }],
    isError: false,
  };
  if (body && typeof body === 'object' && !Array.isArray(body)) result.structuredContent = body;
  return result;
}

export function toolError(code, message, data) {
  const error = { ok: false, error: { code, message } };
  if (data !== undefined) error.error.data = data;
  return {
    content: [{ type: 'text', text: JSON.stringify(error) }],
    structuredContent: error,
    isError: true,
  };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

export function isLoopbackOrigin(origin) {
  if (origin === 'null') return true; // file:// — still a local page
  try {
    const url = new URL(origin);
    const host = url.hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function sendJson(res, status, body, origin = null) {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Content-Length', Buffer.byteLength(text));
  res.end(text);
}

// Reads a JSON body. Content-Type is ignored on purpose: navigator.sendBeacon
// sends text/plain, and its payload is still JSON.
export function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        fail(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds ' + limit + ' bytes'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON'));
      }
    });
    req.on('error', (err) => fail(err));
  });
}

// Probes a bridge on 127.0.0.1:<port>. Resolves the /health payload when a
// falcon bridge answers, otherwise null.
export async function probeBridge(port, timeoutMs = 1500) {
  try {
    const res = await fetch('http://' + LOOPBACK + ':' + port + '/health', {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

// Local-time, sortable stamp: YYYYMMDD-HHMMSS-mmm.
export function localStamp(date = new Date()) {
  return (
    date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds()) + '-' +
    pad(date.getMilliseconds(), 3)
  );
}

function clientIdOf(raw, fallback = 'default') {
  if (raw === undefined || raw === null) return fallback;
  const id = String(raw).trim().slice(0, 64);
  return id || fallback;
}

function finiteOr(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function clip(raw, max) {
  return String(raw ?? '').slice(0, max);
}

const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_ADVERTISED_TOOLS = 100;

// Parses a page's advertised tool list (comma string or array) into a Set of valid names.
function advertisedTools(raw) {
  const out = new Set();
  const items = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  for (const item of items) {
    if (out.size >= MAX_ADVERTISED_TOOLS) break;
    const name = String(item ?? '').trim();
    if (TOOL_NAME_RE.test(name)) out.add(name);
  }
  return out;
}

function newClientRecord(id) {
  return {
    id,
    tools: new Set(), // page-side tool names this tab advertised (see executeTool)
    open: false, // a long-poll is currently parked
    lastAt: 0, // last time the tab spoke (poll, presence)
    visible: undefined, // undefined = legacy client that never reports visibility
    focus: undefined,
    focusAt: 0,
    inputAt: 0,
    href: '',
    title: '',
    gone: false,
    queue: [], // commands not yet delivered to this tab
    waiter: null, // the parked long-poll, if any
    telemetry: null,
    telemetryAt: 0,
  };
}

// ---------------------------------------------------------------------------
// GameBridge — per-tab command routing + telemetry + agent HTTP API
// ---------------------------------------------------------------------------

export class GameBridge {
  constructor(options = {}) {
    this.host = LOOPBACK;
    this.port = Number.isFinite(options.port) ? options.port : 5179;
    this.hostKind = typeof options.hostKind === 'string' && options.hostKind ? options.hostKind : 'standalone';
    this.root = typeof options.root === 'string' && options.root ? path.resolve(options.root) : DEFAULT_ROOT;
    this.resultTimeoutMs = Number.isFinite(options.resultTimeoutMs) ? options.resultTimeoutMs : 8000;
    this.screenshotTimeoutMs = Number.isFinite(options.screenshotTimeoutMs)
      ? options.screenshotTimeoutMs
      : 15000;
    this.clients = new Map();
    this.pending = new Map();
    this.seq = 0;
    this.startedAt = Date.now();
    this.server = http.createServer((req, res) => {
      this._handle(req, res).catch((err) => {
        const status = err instanceof HttpError ? err.status : 500;
        const code = err instanceof HttpError ? err.code : 'INTERNAL_ERROR';
        if (!(err instanceof HttpError)) console.error('[falcon-mcp] http error:', err);
        try {
          sendJson(res, status, { ok: false, error: { code, message: err.message } }, res.__corsOrigin || null);
        } catch {
          res.destroy();
        }
      });
    });
    this.server.on('clientError', (_err, socket) => {
      if (socket && !socket.destroyed) socket.destroy();
    });
    // Long-polls are intentionally allowed to sit for 30 s.
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 60000;
    this.server.keepAliveTimeout = 65000;
  }

  async listen() {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.port, this.host);
    });
    const address = this.server.address();
    if (address && typeof address === 'object') this.port = address.port;
    return this.port;
  }

  async close() {
    for (const rec of this.clients.values()) {
      if (rec.waiter) {
        const waiter = rec.waiter;
        rec.waiter = null;
        clearTimeout(waiter.timer);
        try {
          waiter.send([]);
        } catch {
          /* socket already gone */
        }
      }
      rec.queue = [];
    }
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new BridgeError('SERVER_SHUTDOWN', 'MCP server shut down before ' + entry.tool + ' completed'));
      this.pending.delete(id);
    }
    if (!this.server.listening) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1000);
      if (timer.unref) timer.unref();
      this.server.close(() => {
        clearTimeout(timer);
        resolve();
      });
      this.server.closeAllConnections?.();
    });
  }

  // ----------------------------------------------------------- client records

  _client(id) {
    let rec = this.clients.get(id);
    if (!rec) {
      rec = newClientRecord(id);
      this.clients.set(id, rec);
    }
    return rec;
  }

  _isLive(rec, now = Date.now()) {
    return !rec.gone && (rec.open || now - rec.lastAt < LIVE_MS);
  }

  hasClient() {
    const now = Date.now();
    for (const rec of this.clients.values()) {
      if (this._isLive(rec, now)) return true;
    }
    return false;
  }

  activeClientCount() {
    const now = Date.now();
    let count = 0;
    for (const rec of this.clients.values()) {
      if (this._isLive(rec, now)) count++;
    }
    return count;
  }

  // The tab that receives MCP commands (C1):
  //   1. live tabs with visible === true, most recent focus/input wins;
  //   2. else live legacy tabs (visible undefined), most recent poll wins;
  //   3. else null. A tab that reports visible === false is never chosen.
  // Returns the client record (use .id / .href), not just the id.
  activeClient() {
    const now = Date.now();
    let best = null;
    let bestScore = -1;
    let legacy = null;
    for (const rec of this.clients.values()) {
      if (!this._isLive(rec, now)) continue;
      // Live-capture tabs (?agentshot=...) belong to shot.mjs --live and never take the user's commands.
      if (typeof rec.href === 'string' && rec.href.includes('agentshot=')) continue;
      if (rec.visible === true) {
        const score = Math.max(rec.focusAt || 0, rec.inputAt || 0);
        if (!best || score > bestScore || (score === bestScore && rec.lastAt > best.lastAt)) {
          best = rec;
          bestScore = score;
        }
      } else if (rec.visible === undefined) {
        if (!legacy || rec.lastAt > legacy.lastAt) legacy = rec;
      }
    }
    return best || legacy || null;
  }

  // The telemetry snapshot of the active tab (null when there is none).
  get telemetry() {
    const rec = this.activeClient();
    return rec && rec.telemetry ? rec.telemetry : null;
  }

  hasFreshTelemetry(maxAgeMs) {
    const rec = this.activeClient();
    return !!rec && !!rec.telemetry && Date.now() - rec.telemetryAt <= maxAgeMs;
  }

  // Telemetry cache for an explicit client id, or the active tab when omitted.
  _cachedTelemetry(clientId) {
    const rec = clientId ? this.clients.get(clientId) : this.activeClient();
    if (!rec || !rec.telemetry) return null;
    return { snapshot: rec.telemetry, at: rec.telemetryAt };
  }

  _describeTabs() {
    const now = Date.now();
    return [...this.clients.values()]
      .filter((rec) => this._isLive(rec, now))
      .map((rec) => ({ id: rec.id, href: rec.href, visible: rec.visible === undefined ? null : rec.visible }));
  }

  // Chooses the tab for a command. Throws BridgeError when none qualifies.
  resolveTarget(clientId) {
    if (!this.hasClient()) {
      throw new BridgeError(
        'BRIDGE_OFFLINE',
        'No browser client is polling 127.0.0.1:' + this.port +
          '. Open the simulator in dev mode or with ?mcp=1.',
      );
    }
    if (clientId !== undefined && clientId !== null && clientId !== '') {
      const id = clientIdOf(clientId);
      const rec = this.clients.get(id);
      if (!rec || !this._isLive(rec)) {
        throw new BridgeError('UNKNOWN_CLIENT', 'Client "' + id + '" is not a connected game tab', { client: id });
      }
      return rec;
    }
    const rec = this.activeClient();
    if (!rec) {
      const tabs = this._describeTabs();
      const list = tabs.map((t) => t.id + ' (' + (t.href || '?') + ', visible=' + t.visible + ')').join('; ');
      throw new BridgeError(
        'NO_ACTIVE_TAB',
        'No visible game tab to receive the command. Connected tabs: ' + list +
          '. Bring a simulator tab to the front or pass an explicit client id.',
        { tabs },
      );
    }
    return rec;
  }

  // ----------------------------------------------------------------- commands

  dispatch(tool, args, timeoutMs = this.resultTimeoutMs, opts = {}) {
    let rec;
    try {
      rec = this.resolveTarget(opts.client);
    } catch (err) {
      return Promise.reject(err);
    }
    return this._enqueue(rec, tool, args, timeoutMs);
  }

  _enqueue(rec, tool, args, timeoutMs) {
    if (rec.queue.length >= MAX_QUEUED_COMMANDS) {
      const dropped = rec.queue.shift();
      this._settle(dropped.id, {
        ok: false,
        error: { code: 'BRIDGE_TIMEOUT', message: dropped.tool + ' dropped: command queue is full' },
      });
    }
    const id = 'cmd-' + Date.now().toString(36) + '-' + (++this.seq).toString(36);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rec.queue = rec.queue.filter((c) => c.id !== id);
        reject(
          new BridgeError(
            'BRIDGE_TIMEOUT',
            'No browser result for ' + tool + ' within ' + timeoutMs + ' ms',
          ),
        );
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve, reject, timer, tool, client: rec.id });
      rec.queue.push({ id, tool, args: args || {}, ts: Date.now() });
      this._deliver(rec);
    });
  }

  _settle(id, payload) {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (payload && payload.ok) {
      entry.resolve(payload.result);
    } else {
      const err = payload && payload.error ? payload.error : {};
      entry.reject(
        new BridgeError(
          typeof err.code === 'string' ? err.code : 'BROWSER_ERROR',
          typeof err.message === 'string' ? err.message : 'Browser reported a failed tool call',
          err.data,
        ),
      );
    }
    return true;
  }

  _takeCommands(rec) {
    const out = [];
    const now = Date.now();
    while (rec.queue.length && out.length < 16) {
      const command = rec.queue.shift();
      if (now - command.ts > COMMAND_STALE_MS) {
        this._settle(command.id, {
          ok: false,
          error: { code: 'BRIDGE_TIMEOUT', message: command.tool + ' expired in the command queue' },
        });
        continue;
      }
      out.push(command);
    }
    return out;
  }

  _deliver(rec) {
    if (rec.waiter && rec.queue.length) {
      const waiter = rec.waiter;
      rec.waiter = null;
      clearTimeout(waiter.timer);
      waiter.send(this._takeCommands(rec));
    }
  }

  // A tab went away (pagehide beacon): end its poll, fail what it was given.
  _markGone(rec) {
    rec.gone = true;
    rec.open = false;
    if (rec.waiter) {
      const waiter = rec.waiter;
      rec.waiter = null;
      clearTimeout(waiter.timer);
      waiter.send([]);
    }
    for (const command of rec.queue.splice(0)) {
      this._settle(command.id, {
        ok: false,
        error: { code: 'TAB_CLOSED', message: 'Game tab closed before ' + command.tool + ' ran' },
      });
    }
    for (const id of [...this.pending.keys()]) {
      const entry = this.pending.get(id);
      if (entry && entry.client === rec.id) {
        this._settle(id, {
          ok: false,
          error: { code: 'TAB_CLOSED', message: 'Game tab closed before ' + entry.tool + ' completed' },
        });
      }
    }
  }

  // Drops long-gone records so the map does not grow for the life of the server.
  _prune(now = Date.now()) {
    for (const [id, rec] of this.clients) {
      if (!this._isLive(rec, now) && rec.lastAt && now - rec.lastAt > 600000 && !rec.waiter && !rec.queue.length) {
        this.clients.delete(id);
      }
    }
  }

  clientsPayload() {
    const now = Date.now();
    this._prune(now);
    const active = this.activeClient();
    const clients = [];
    for (const rec of this.clients.values()) {
      if (!rec.lastAt) continue; // telemetry-only records are not tabs
      clients.push({
        id: rec.id,
        href: rec.href,
        title: rec.title,
        visible: rec.visible,
        focus: rec.focus,
        focusAt: rec.focusAt,
        inputAt: rec.inputAt,
        ageMs: now - rec.lastAt,
        live: this._isLive(rec, now),
        active: !!active && active.id === rec.id,
      });
    }
    return { ok: true, active: active ? active.id : null, clients };
  }

  // ------------------------------------------------------------ HTTP routing

  async _handle(req, res) {
    const originHeader = req.headers.origin;
    const origin = originHeader && isLoopbackOrigin(originHeader) ? originHeader : null;
    res.__corsOrigin = origin;
    if (originHeader && !origin) {
      sendJson(res, 403, {
        ok: false,
        error: { code: 'FORBIDDEN_ORIGIN', message: 'Only loopback browser origins may use the bridge' },
      });
      return;
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://' + LOOPBACK);
    } catch {
      throw new HttpError(400, 'BAD_REQUEST', 'Bad request URL');
    }
    const routePath = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'GET' && (routePath === '/' || routePath === '/info')) {
      sendJson(res, 200, {
        ok: true,
        name: SERVER_NAME,
        version: SERVER_VERSION,
        bridge: 'http://127.0.0.1:' + this.port,
        endpoints: [
          'GET /health',
          'GET /info',
          'GET /clients',
          'GET /commands?wait=ms&client=id&visible=0|1&focus=0|1&focusAt=ms&inputAt=ms&href=',
          'POST /call {tool, args?, client?, inline?}',
          'POST /presence {client, visible, focus, focusAt, inputAt, href, title} | {client, gone:true}',
          'POST /telemetry',
          'POST /result',
        ],
        clients: this.activeClientCount(),
      }, origin);
      return;
    }

    if (req.method === 'GET' && routePath === '/health') {
      const active = this.activeClient();
      sendJson(res, 200, {
        ok: true,
        name: SERVER_NAME,
        version: SERVER_VERSION,
        host: this.host,
        hostKind: this.hostKind,
        port: this.port,
        active: active ? active.id : null,
        clients: this.activeClientCount(),
        queued: [...this.clients.values()].reduce((n, rec) => n + rec.queue.length, 0),
        pending: this.pending.size,
        telemetryAgeMs: active && active.telemetry ? Date.now() - active.telemetryAt : null,
        uptimeMs: Date.now() - this.startedAt,
      }, origin);
      return;
    }

    if (req.method === 'GET' && routePath === '/clients') {
      sendJson(res, 200, this.clientsPayload(), origin);
      return;
    }

    if (req.method === 'GET' && routePath === '/commands') {
      this._handleCommands(res, url, origin);
      return;
    }

    if (req.method === 'POST' && routePath === '/presence') {
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || typeof body.client !== 'string' || !body.client.trim()) {
        throw new HttpError(400, 'INVALID_PRESENCE', 'Presence body must include a string client id');
      }
      const id = clientIdOf(body.client);
      const rec = this._client(id);
      if (body.gone === true) {
        this._markGone(rec);
        sendJson(res, 200, { ok: true, client: id, gone: true }, origin);
        return;
      }
      rec.gone = false;
      rec.lastAt = Date.now();
      if (typeof body.visible === 'boolean') rec.visible = body.visible;
      if (typeof body.focus === 'boolean') rec.focus = body.focus;
      rec.focusAt = finiteOr(body.focusAt, rec.focusAt);
      rec.inputAt = finiteOr(body.inputAt, rec.inputAt);
      if (typeof body.href === 'string') rec.href = clip(body.href, 300);
      if (typeof body.title === 'string') rec.title = clip(body.title, 200);
      if (body.tools !== undefined) rec.tools = advertisedTools(body.tools);
      const active = this.activeClient();
      sendJson(res, 200, { ok: true, client: id, active: active ? active.id : null }, origin);
      return;
    }

    if (req.method === 'POST' && routePath === '/telemetry') {
      const body = await readJsonBody(req);
      const envelope = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
      let snapshot = envelope && envelope.telemetry ? envelope.telemetry : envelope;
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw new HttpError(400, 'INVALID_TELEMETRY', 'Telemetry body must be a JSON object');
      }
      const id = clientIdOf(envelope ? envelope.client : undefined);
      if (snapshot === envelope && 'client' in snapshot) {
        const { client: _client, ...rest } = snapshot;
        snapshot = rest;
      }
      const rec = this._client(id);
      rec.telemetry = snapshot;
      rec.telemetryAt = Date.now();
      sendJson(res, 200, { ok: true, receivedAt: rec.telemetryAt, client: id, clients: this.activeClientCount() }, origin);
      return;
    }

    if (req.method === 'POST' && routePath === '/result') {
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || typeof body.id !== 'string') {
        throw new HttpError(400, 'INVALID_RESULT', 'Result body must include a string id');
      }
      const settled = this._settle(body.id, body);
      sendJson(res, 200, { ok: true, settled }, origin);
      return;
    }

    if (req.method === 'POST' && routePath === '/call') {
      await this._handleCall(req, res, origin);
      return;
    }

    throw new HttpError(404, 'NOT_FOUND', 'Unknown bridge endpoint: ' + routePath);
  }

  async _handleCall(req, res, origin) {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.tool !== 'string' || !body.tool) {
      throw new HttpError(400, 'INVALID_CALL', 'Body must be {tool:string, args?:object, client?:string, inline?:bool}');
    }
    const tool = body.tool;
    const inline = body.inline === true;
    try {
      let target = null;
      if (tool !== 'list_tabs') {
        const explicit = body.client === undefined || body.client === null || body.client === '' ? undefined : body.client;
        target = this.resolveTarget(explicit);
      }
      const payload = await executeTool(this, tool, body.args === null ? undefined : body.args, target ? { client: target.id } : {});
      const result = tool === 'capture_screenshot' ? await this._saveScreenshot(payload, inline) : payload;
      sendJson(
        res,
        200,
        { ok: true, tool, client: target ? { id: target.id, href: target.href } : null, result },
        origin,
      );
    } catch (err) {
      if (!(err instanceof BridgeError)) throw err;
      sendJson(
        res,
        statusForBridgeError(err.code),
        { ok: false, error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } },
        origin,
      );
    }
  }

  // Writes a browser screenshot under <root>/.temp/agent/shots and returns its path.
  async _saveScreenshot(payload, inline) {
    if (!payload || typeof payload.png !== 'string') {
      throw new BridgeError('BROWSER_ERROR', 'capture_screenshot returned no PNG');
    }
    const b64 = payload.png.replace(/^data:image\/png;base64,/, '');
    const dir = path.join(this.root, '.temp', 'agent', 'shots');
    await fs.promises.mkdir(dir, { recursive: true });
    const stamp = localStamp();
    let file = path.join(dir, stamp + '.png');
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, stamp + '-' + n + '.png');
    await fs.promises.writeFile(file, Buffer.from(b64, 'base64'), { flag: 'wx' });
    const result = {
      path: file,
      width: Number.isFinite(payload.width) ? payload.width : null,
      height: Number.isFinite(payload.height) ? payload.height : null,
    };
    if (inline) result.png = b64;
    return result;
  }

  _handleCommands(res, url, origin) {
    const params = url.searchParams;
    const rec = this._client(clientIdOf(params.get('client')));
    const now = Date.now();
    rec.gone = false;
    rec.lastAt = now;
    if (params.has('visible')) rec.visible = params.get('visible') === '1';
    if (params.has('focus')) rec.focus = params.get('focus') === '1';
    if (params.has('focusAt')) rec.focusAt = finiteOr(params.get('focusAt'), rec.focusAt);
    if (params.has('inputAt')) rec.inputAt = finiteOr(params.get('inputAt'), rec.inputAt);
    if (params.has('href')) rec.href = clip(params.get('href'), 300);
    if (params.has('tools')) rec.tools = advertisedTools(params.get('tools'));
    const waitMs = Math.max(0, Math.min(30000, Number(params.get('wait') || 0) || 0));

    // A newer poll from the same tab supersedes a parked one.
    if (rec.waiter) {
      const old = rec.waiter;
      rec.waiter = null;
      clearTimeout(old.timer);
      old.send([]);
    }

    let sent = false;
    const send = (commands) => {
      if (sent) return;
      sent = true;
      if (rec.open) {
        rec.open = false;
        rec.lastAt = Date.now();
      }
      sendJson(res, 200, { ok: true, commands, now: Date.now() }, origin);
    };

    const ready = this._takeCommands(rec);
    if (ready.length) {
      send(ready);
      return;
    }
    if (waitMs <= 0) {
      send([]);
      return;
    }

    rec.open = true;
    const waiter = { send, timer: null };
    waiter.timer = setTimeout(() => {
      if (rec.waiter === waiter) rec.waiter = null;
      send([]);
    }, waitMs);
    if (waiter.timer.unref) waiter.timer.unref();
    rec.waiter = waiter;
    res.on('close', () => {
      if (rec.waiter !== waiter) return;
      rec.waiter = null;
      clearTimeout(waiter.timer);
      rec.open = false;
      rec.lastAt = Date.now();
    });
  }
}

// ---------------------------------------------------------------------------
// Tool execution — shared by MCP tools/call and POST /call
// ---------------------------------------------------------------------------

// True when the tab that dispatch would pick (explicit client, else the active tab) advertised `name`.
// Any resolution failure (no tab, unknown client) is "not advertised" so the caller reports UNKNOWN_TOOL.
function pageAdvertises(bridge, name, client) {
  if (typeof name !== 'string' || !TOOL_NAME_RE.test(name)) return false;
  try {
    const rec = bridge.resolveTarget(client || undefined);
    return !!rec && rec.tools instanceof Set && rec.tools.has(name);
  } catch {
    return false;
  }
}

// Runs one tool and returns the raw browser payload (no MCP wrapping).
// Throws BridgeError on any failure. opts.client routes to that tab explicitly;
// otherwise the active tab is used. list_tabs is answered without a round-trip.
// A name missing from the server list is still allowed when the target tab advertises it
// (page-only tools: adding one needs just a page reload, not a dev-server restart).
export async function executeTool(bridge, name, args, opts = {}) {
  if (name === 'list_tabs') return bridge.clientsPayload();
  if (!TOOL_NAMES.has(name) && !pageAdvertises(bridge, name, opts.client)) {
    throw new BridgeError('UNKNOWN_TOOL', 'Unknown tool: ' + name);
  }
  if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) {
    throw new BridgeError('INVALID_ARGUMENT', 'tool arguments must be an object');
  }
  const input = args || {};
  const client = opts.client || undefined;
  const dispatchOpts = client ? { client } : {};

  if (name === 'get_telemetry') {
    if (input.fresh !== true) {
      const cached = bridge._cachedTelemetry(client);
      if (cached && Date.now() - cached.at <= 2500) return cached.snapshot;
    }
    try {
      return await bridge.dispatch(name, input, 2500, dispatchOpts);
    } catch (err) {
      if (err instanceof BridgeError && err.code === 'BRIDGE_TIMEOUT') {
        const cached = bridge._cachedTelemetry(client);
        if (cached) return cached.snapshot;
      }
      throw err;
    }
  }

  let timeout = name === 'capture_screenshot' ? bridge.screenshotTimeoutMs : bridge.resultTimeoutMs;
  if (name === 'wait_for_idle') {
    timeout = (Number(input.timeoutMs) || 20000) + 5000;
  } else if (name === 'set_environment' && input.theater !== undefined) {
    timeout = Math.max(timeout, 60000);
  }
  return bridge.dispatch(name, input, timeout, dispatchOpts);
}
