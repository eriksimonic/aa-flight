#!/usr/bin/env node
// Headless screenshot runner for Falcon Infinite. See scripts/shots/README.md.
//
//   node scripts/shot.mjs --views scripts/shots/views_baseline.json --out .temp/shots/run1 [--only a,b]
//   node scripts/shot.mjs --out DIR --name foo --place ajdovscina --agl 400 --heading 90 --pitch -25
//   add --quality low|medium|high to either form (a view's own "quality" overrides it)

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URL = 'http://127.0.0.1:5173/';
const BRIDGE_HTTP = 'http://127.0.0.1:5179';
const CAMERA_KEYS = ['place', 'x', 'z', 'y', 'agl', 'heading', 'pitch', 'fov'];
const NAME_RE = /^[\w.-]+$/;
const QUALITY_LEVELS = ['low', 'medium', 'high'];
const LIVE_CLIENT_WAIT_MS = 90000;
const LIVE_LOCK_STALE_MS = 30 * 60 * 1000;

const USAGE = `Usage:
  node scripts/shot.mjs --views FILE --out DIR [--only a,b] [--url URL]
                        [--width 1600] [--height 900] [--quality low|medium|high] [--keep-open]
  node scripts/shot.mjs --out DIR --name NAME [--place P] [--x N] [--z N] [--y N]
                        [--agl N] [--heading DEG=0] [--pitch DEG=-20] [--fov N]
                        [--hour N] [--date YYYY-MM-DD] [--weather W] [--quality low|medium|high] [--url URL] [--keep-open]
  add --live to either form to render in the user's running Chrome (own window, serialised by a lock):
                        [--lock-wait SECONDS=600] [--keep-window]   (see scripts/shots/README.md "Live mode")
`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function checkDate(d, where) {
  if (d === undefined || d === null) return;
  if (typeof d !== 'string' || !DATE_RE.test(d)) {
    throw new Error(`${where}: date must be YYYY-MM-DD, got ${JSON.stringify(d)}`);
  }
}

function checkQuality(q, where) {
  if (q === undefined || q === null) return;
  if (!QUALITY_LEVELS.includes(q)) {
    throw new Error(`${where}: quality must be one of ${QUALITY_LEVELS.join(', ')}, got ${JSON.stringify(q)}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function log(msg) {
  process.stderr.write(`[shot] ${msg}\n`);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument: ${a}`);
    const key = a.slice(2);
    if (key === 'keep-open' || key === 'help' || key === 'live' || key === 'keep-window') {
      out[key] = true;
      continue;
    }
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) throw new Error(`--${key} needs a value`);
    out[key] = val;
    i++;
  }
  return out;
}

function numArg(name, v) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number, got "${v}"`);
  return n;
}

function singleView(args) {
  if (!NAME_RE.test(args.name)) throw new Error(`invalid --name "${args.name}"`);
  const v = {
    name: args.name,
    heading: numArg('heading', args.heading) ?? 0,
    pitch: numArg('pitch', args.pitch) ?? -20,
  };
  if (args.place) v.place = args.place;
  for (const k of ['x', 'z', 'y', 'agl', 'fov', 'hour']) {
    const n = numArg(k, args[k]);
    if (n !== undefined) v[k] = n;
  }
  if (args.weather) v.weather = args.weather;
  if (args.date !== undefined) {
    checkDate(args.date, '--date');
    v.date = args.date;
  }
  return v;
}

function loadViews(path) {
  const data = JSON.parse(readFileSync(resolve(path), 'utf8'));
  if (!Array.isArray(data)) throw new Error(`${path}: expected a JSON array of views`);
  const seen = new Set();
  for (const v of data) {
    if (typeof v.name !== 'string' || !NAME_RE.test(v.name)) throw new Error(`${path}: bad view name ${JSON.stringify(v.name)}`);
    if (seen.has(v.name)) throw new Error(`${path}: duplicate view name ${v.name}`);
    seen.add(v.name);
    if (!v.flight && (typeof v.heading !== 'number' || typeof v.pitch !== 'number')) {
      throw new Error(`${path}: view ${v.name} needs numeric heading and pitch`);
    }
    checkQuality(v.quality, `${path}: view ${v.name}`);
    checkDate(v.date, `${path}: view ${v.name}`);
    if (v.layers !== undefined && (v.layers === null || typeof v.layers !== 'object' || Array.isArray(v.layers))) {
      throw new Error(`${path}: view ${v.name} layers must be an object of {id: boolean}`);
    }
    if (v.freeze !== undefined && typeof v.freeze !== 'boolean') {
      throw new Error(`${path}: view ${v.name} freeze must be a boolean`);
    }
    // Optional Texture Lab state: {on, file|url, cls, scale, strength, mode, antiTile, fade, panel}.
    // panel:true opens the TEXLAB panel and implies a `page` capture.
    if (v.texlab !== undefined && (v.texlab === null || typeof v.texlab !== 'object' || Array.isArray(v.texlab))) {
      throw new Error(`${path}: view ${v.name} texlab must be an object`);
    }
    if (v.texlab?.panel !== undefined && typeof v.texlab.panel !== 'boolean') {
      throw new Error(`${path}: view ${v.name} texlab.panel must be a boolean`);
    }
    // Optional live-tunable state (docs/features/44-live-tuning-panel.md):
    // tune: {values: {id: number}, clear: bool, ab: bool, panel: bool}, applied via bridge tune_set.
    if (v.tune !== undefined) {
      const t = v.tune;
      if (t === null || typeof t !== 'object' || Array.isArray(t)) throw new Error(`${path}: view ${v.name} tune must be an object`);
      const allowed = new Set(['values', 'clear', 'ab', 'panel']);
      for (const k of Object.keys(t)) if (!allowed.has(k)) throw new Error(`${path}: view ${v.name} tune has unknown key ${k}`);
      if (t.values !== undefined && (t.values === null || typeof t.values !== 'object' || Array.isArray(t.values))) {
        throw new Error(`${path}: view ${v.name} tune.values must be an object of {id: number}`);
      }
      for (const k of ['clear', 'ab', 'panel']) {
        if (t[k] !== undefined && typeof t[k] !== 'boolean') throw new Error(`${path}: view ${v.name} tune.${k} must be a boolean`);
      }
    }
  }
  return data;
}

// Resources released on exit. --keep-open leaves them running.
// Live mode adds: lock (lock record), liveClient/liveToken (the agent tab), keepWindow.
const res = { vite: null, viteOutput: '', chrome: null, tmpDir: null, keepOpen: false, cleaned: false, lock: null, liveClient: null, liveToken: null, keepWindow: false };

async function cleanup() {
  if (res.cleaned) return;
  res.cleaned = true;
  // Agent window: closed on exit (still under the lock, before any self-started vite is
  // killed). --keep-window keeps it for reuse unless its server is about to die with us.
  if (!res.liveClient && res.liveToken) {
    // Registration timed out: close the window if it showed up meanwhile.
    const late = (await liveAgentClients().catch(() => [])).find((c) => agentTokenOf(c.href) === res.liveToken);
    if (late) res.liveClient = late.id;
  }
  if (res.liveClient) {
    if (res.keepWindow && !res.vite) {
      log(`agent window ${res.liveClient} kept open for reuse (--keep-window)`);
    } else if (await closeAgentClient(res.liveClient, res.liveToken)) {
      log(`agent window ${res.liveClient} closed`);
    }
    res.liveClient = null;
  }
  releaseLiveLock(res.lock);
  res.lock = null;
  if (res.keepOpen) {
    if (res.chrome) log(`--keep-open: chrome pid ${res.chrome.pid} left running, profile ${res.tmpDir}`);
    if (res.vite) log(`--keep-open: vite pid ${res.vite.pid} left running`);
    return;
  }
  if (res.chrome && res.chrome.exitCode === null && res.chrome.signalCode === null) {
    const exited = new Promise((r) => res.chrome.once('exit', r));
    res.chrome.kill('SIGTERM');
    const done = await Promise.race([exited.then(() => true), sleep(3000).then(() => false)]);
    if (!done) res.chrome.kill('SIGKILL');
  }
  if (res.vite && res.vite.exitCode === null && res.vite.signalCode === null) {
    try {
      process.kill(-res.vite.pid, 'SIGTERM'); // detached: kill the whole npx/vite group
    } catch {}
  }
  if (res.tmpDir) {
    try {
      rmSync(res.tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
}

// Last-resort synchronous cleanup if the process exits without going through cleanup().
process.on('exit', () => {
  releaseLiveLock(res.lock);
  if (res.keepOpen || res.cleaned) return;
  try { res.chrome?.kill('SIGKILL'); } catch {}
  try { if (res.vite) process.kill(-res.vite.pid, 'SIGKILL'); } catch {}
  try { if (res.tmpDir) rmSync(res.tmpDir, { recursive: true, force: true }); } catch {}
});

async function reachable(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

async function ensureServer(url) {
  if (await reachable(url)) {
    log(`reusing server at ${url}`);
    return;
  }
  const port = new URL(url).port || '5173';
  log(`no server at ${url}; starting vite on 127.0.0.1:${port}`);
  const child = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', port], {
    cwd: REPO,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  res.vite = child;
  const keep = (d) => {
    res.viteOutput = (res.viteOutput + d.toString()).slice(-2000);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite exited early (code ${child.exitCode}):\n${res.viteOutput}`);
    if (await reachable(url)) return;
    await sleep(500);
  }
  throw new Error(`vite not reachable at ${url} after 60s:\n${res.viteOutput}`);
}

async function launchChrome(width, height) {
  const dir = mkdtempSync(join(tmpdir(), 'falcon-shot-'));
  res.tmpDir = dir;
  const bin = process.env.CHROME_BIN || 'google-chrome';
  const chrome = spawn(
    bin,
    [
      '--headless=new',
      '--use-angle=vulkan',
      '--enable-features=Vulkan',
      '--ignore-gpu-blocklist',
      '--enable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--mute-audio',
      `--window-size=${width},${height}`,
      '--remote-debugging-port=0',
      `--user-data-dir=${dir}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  res.chrome = chrome;
  let spawnErr = null;
  chrome.on('error', (e) => (spawnErr = e));
  const portFile = join(dir, 'DevToolsActivePort');
  const deadline = Date.now() + 30000;
  for (;;) {
    if (spawnErr) throw new Error(`failed to launch ${bin}: ${spawnErr.message}`);
    if (chrome.exitCode !== null) throw new Error(`chrome exited early (code ${chrome.exitCode})`);
    if (existsSync(portFile)) {
      const port = Number(readFileSync(portFile, 'utf8').split('\n')[0].trim());
      if (Number.isInteger(port) && port > 0) return port;
    }
    if (Date.now() > deadline) throw new Error('timed out waiting for DevToolsActivePort');
    await sleep(100);
  }
}

// Minimal CDP client over the global WebSocket. Events are ignored.
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.onmessage = (ev) => this._onMessage(ev.data);
    ws.onclose = () => {
      for (const p of this.pending.values()) p.reject(new Error('CDP socket closed'));
      this.pending.clear();
    };
  }
  _onMessage(data) {
    const msg = JSON.parse(String(data));
    if (msg.id === undefined) { // event
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        log(`[page exception] ${(d.exception?.description || d.text || '').slice(0, 2000)}`);
      } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
        const txt = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
        log(`[console.${msg.params.type}] ${txt.slice(0, 4000)}`);
      }
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
    else p.resolve(msg.result || {});
  }
  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

async function connectPage(port) {
  const deadline = Date.now() + 30000;
  let target = null;
  while (!target) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
    } catch {}
    if (!target) {
      if (Date.now() > deadline) throw new Error('no page target from /json/list');
      await sleep(200);
    }
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP websocket error'));
  });
  return new Cdp(ws);
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error(d.exception?.description || d.text || 'evaluation failed');
  }
  return r.result?.value;
}

const CALL_TIMEOUT_MS = 180000;

function makeCall(cdp) {
  return async function call(tool, args = {}) {
    const expr = `window.__falconMcp.execute(${JSON.stringify(tool)}, ${JSON.stringify(args)})`;
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`${tool} timed out after ${CALL_TIMEOUT_MS} ms`)), CALL_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([evaluate(cdp, expr, true), timeout]);
      if (result && typeof result === 'object' && result.error) throw new Error(`${tool}: ${result.error}`);
      return result;
    } finally {
      clearTimeout(timer);
    }
  };
}

async function waitReady(cdp, timeoutMs = 120000) {
  const start = Date.now();
  let lastLog = -5000;
  for (;;) {
    let ok = false;
    try {
      ok = (await evaluate(cdp, '!!(window.__falcon && window.__falcon.ready && window.__falconMcp)')) === true;
    } catch {}
    if (ok) return;
    const el = Date.now() - start;
    if (el > timeoutMs) throw new Error('timed out after 120 s waiting for window.__falcon.ready && window.__falconMcp');
    if (el - lastLog >= 5000) {
      log(`waiting for app ready (${Math.round(el / 1000)} s)`);
      lastLog = el;
    }
    await sleep(500);
  }
}

// Driver = how views reach the game. Headless: CDP (Runtime.evaluate + Page capture).
// Live: the dev bridge, one client tab. Live cannot run page-side JS, so steps that
// need it are skipped with a warning (see `canEval`).
function headlessDriver(cdp) {
  return {
    mode: 'headless',
    canEval: true,
    call: makeCall(cdp),
    evaluate: (expr, awaitPromise = false) => evaluate(cdp, expr, awaitPromise),
    capturePage: async () => (await cdp.send('Page.captureScreenshot', { format: 'png' })).data,
  };
}

async function runViews(driver, views, outDir, width, height, url, globalQuality = null) {
  const { call } = driver;
  const warn = (msg) => log(`warning: ${msg}`);
  const manifest = { mode: driver.mode, url, width, height, generatedAt: new Date().toISOString(), views: [] };
  let failures = 0;
  let frozen = false;

  if (driver.canEval) {
    const active = await driver.evaluate('window.__falcon._activeTheater');
    if (active !== 'vipava') {
      log('switching theater to vipava');
      await call('set_environment', { theater: 'vipava' });
      await call('wait_for_idle', { timeoutMs: 60000 });
    }
  } else {
    // Live: the active theater cannot be read without page JS; set it (idempotent).
    await call('set_environment', { theater: 'vipava' });
    await call('wait_for_idle', { timeoutMs: 60000 });
  }

  for (const v of views) {
    const t0 = Date.now();
    const quality = v.quality ?? globalQuality ?? null;
    try {
      // A frozen loop skips the sim, so set_camera/set_environment of this view
      // would never apply: release the previous view's freeze first.
      if (frozen) {
        await call('set_layers', { frozen: false });
        frozen = false;
      }
      const env = { hour: v.hour ?? 13, weather: v.weather ?? 'clear' };
      if (quality !== null) env.quality = quality;
      if (v.wind) env.wind = v.wind;
      if (v.date) env.date = v.date;
      await call('set_environment', env);
      let camera;
      if (v.flight) {
        // In-flight view (chase camera): set_flight_state args, e.g.
        // {"altitudeFt": 7000, "heading": 90, "throttle": 1}.
        // The first call may only start the flight (spawn on the runway), so
        // apply it again once flying, then pick the camera mode.
        await call('set_flight_state', v.flight);
        await sleep(1500);
        camera = await call('set_flight_state', v.flight);
        if (driver.canEval) {
          await driver.evaluate(`window.__falcon.aircraft && window.__falcon.aircraft.setMode(${JSON.stringify(v.camMode || 'chase')})`);
        } else {
          await call('set_environment', { camera: v.camMode || 'chase' });
        }
        // Optional page-side tweak for diagnostic shots (e.g. hide a mesh).
        if (v.eval) {
          if (driver.canEval) await driver.evaluate(`(() => { ${v.eval} })()`);
          else warn(`view ${v.name}: "eval" needs page JS, skipped in live mode`);
        }
      } else {
        const cam = {};
        for (const k of CAMERA_KEYS) if (v[k] !== undefined && v[k] !== null) cam[k] = v[k];
        camera = await call('set_camera', cam);
        // Optional page-side tweak (e.g. open a UI panel for a `page` shot).
        if (v.eval) {
          if (driver.canEval) await driver.evaluate(`(() => { ${v.eval} })()`);
          else warn(`view ${v.name}: "eval" needs page JS, skipped in live mode`);
        }
      }
      // Optional render-layer state (Free Cam LAYERS panel): {layers: {id: bool}, freeze: bool}.
      // Layers apply after the camera is placed. Freeze is applied only after the first
      // idle: freezing earlier skips the sim tick that applies set_environment's hour,
      // which left some frames at night (observed race). Absent = untouched.
      if (v.layers !== undefined) await call('set_layers', { layers: v.layers });
      // Optional live tunables (tune_set): values as session overrides, clear drops overrides
      // first, ab shows saved values, panel opens/closes the tune panel. Absent = untouched.
      if (v.tune !== undefined && Object.keys(v.tune).length) await call('tune_set', v.tune);
      // Optional Texture Lab preview (I-C30): applied via the bridge. `panel` opens/closes
      // the TEXLAB panel (bridge arg, any camera mode); panel:true also forces a page capture,
      // since the panel is DOM and the default canvas+HUD capture would not contain it.
      if (v.texlab !== undefined && Object.keys(v.texlab).length) await call('texlab_preview', v.texlab);
      let idle = await call('wait_for_idle', { timeoutMs: 30000, settleFrames: 30 });
      await sleep(v.settleMs ?? 1500);
      if (v.freeze !== undefined) {
        // Pin every animated clock to a value derived from the view only
        // (its hour + a fixed shader time), so two frozen runs match.
        await call('set_layers', { frozen: v.freeze, hour: env.hour, fixedTime: v.fixedTime ?? 600 });
        frozen = v.freeze;
        idle = await call('wait_for_idle', { timeoutMs: 30000, settleFrames: 30 });
        await sleep(300);
      }
      // Optional probe evaluated right before capture; its value is logged.
      if (typeof v.probe === 'string') {
        if (driver.canEval) log(`${v.name} probe: ${JSON.stringify(await driver.evaluate(v.probe))}`);
        else warn(`view ${v.name}: "probe" needs page JS, skipped in live mode`);
      }
      // `page: true` grabs the whole page via CDP (DOM UI panels included);
      // the default bridge capture is canvas + HUD only. Live mode has no CDP:
      // it falls back to the bridge capture (hud forced on).
      const wantPage = v.page || v.texlab?.panel === true;
      let shot;
      if (wantPage && driver.capturePage) {
        shot = { png: await driver.capturePage() };
      } else {
        if (wantPage) warn(`view ${v.name}: "page"/texlab panel capture needs CDP, live mode captures canvas + HUD`);
        shot = await call('capture_screenshot', { hud: !!v.hud || (wantPage && !driver.capturePage) });
      }
      if (!shot || typeof shot.png !== 'string') throw new Error('capture_screenshot returned no png');
      const file = `${v.name}.png`;
      writeFileSync(join(outDir, file), Buffer.from(shot.png, 'base64'));
      const ms = Date.now() - t0;
      manifest.views.push({ name: v.name, file, quality, camera, idle, ms });
      process.stdout.write(`${v.name}\tidle=${idle?.idle}\t${ms} ms\n`);
    } catch (e) {
      failures++;
      const ms = Date.now() - t0;
      manifest.views.push({ name: v.name, file: null, quality, error: e.message, ms });
      log(`view ${v.name} FAILED: ${e.message}`);
    }
  }
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return failures;
}

// ---- live mode -----------------------------------------------------------
// Renders in the user's running Chrome through the dev bridge (127.0.0.1:5179).
// The agent's tab is opened with ?agentshot=<token>; the bridge never routes user
// commands to it, and it is closed at the end. A lock serialises live runs
// across worktrees (lock file lives in the main checkout's .temp/agent/).

async function bridgeJson(path, body, timeoutMs = 180000) {
  const init = body === undefined
    ? { signal: AbortSignal.timeout(timeoutMs) }
    : {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      };
  const r = await fetch(BRIDGE_HTTP + path, init);
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { ok: false, error: { message: `non-JSON reply (${r.status})` } }; }
  return data;
}

async function bridgePreflight() {
  let health;
  try {
    health = await bridgeJson('/health', undefined, 3000);
  } catch (e) {
    throw new Error(`live: no dev bridge on ${BRIDGE_HTTP} (${e.message}). Start \`npm run dev\`, or use headless mode (drop --live).`);
  }
  if (!health || health.ok !== true) throw new Error(`live: bridge on ${BRIDGE_HTTP} did not report healthy`);
  return health;
}

// The main checkout's .temp/agent, shared by every worktree (they all talk to one bridge).
function liveLockDir() {
  let common = null;
  try {
    common = execFileSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {}
  const root = common ? dirname(resolve(common)) : REPO;
  return join(root, '.temp', 'agent');
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Returns the lock record when held by someone else and still valid, else null.
function staleOrHeld(path) {
  let rec;
  try { rec = JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } // unreadable: treat as stale
  const age = Date.now() - (Number(rec.startedAt) || 0);
  if (!pidAlive(Number(rec.pid)) || age > LIVE_LOCK_STALE_MS) return null;
  return rec;
}

// Acquires the live lock, polling up to waitSec. Returns {path, token}.
export async function acquireLiveLock(waitSec = 600, dir = liveLockDir()) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'live-shot.lock');
  const token = randomBytes(8).toString('hex');
  const start = Date.now();
  const deadline = start + waitSec * 1000;
  let lastLog = -10000;
  for (;;) {
    try {
      writeFileSync(path, JSON.stringify({ pid: process.pid, token, startedAt: Date.now() }), { flag: 'wx' });
      return { path, token };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    const holder = staleOrHeld(path);
    if (!holder) {
      // Stale (dead pid, too old, or unreadable): remove and retry at once.
      try { unlinkSync(path); } catch {}
      continue;
    }
    const waited = Date.now() - start;
    if (Date.now() > deadline) {
      throw new Error(`live: lock held by pid ${holder.pid} (since ${new Date(holder.startedAt).toISOString()}); gave up after ${waitSec} s (--lock-wait)`);
    }
    if (waited - lastLog >= 10000) {
      log(`waiting for live lock held by pid ${holder.pid} (${Math.round(waited / 1000)} s)`);
      lastLog = waited;
    }
    await sleep(1000);
  }
}

// Removes the lock only if this run still owns it.
export function releaseLiveLock(lock) {
  if (!lock) return;
  try {
    const rec = JSON.parse(readFileSync(lock.path, 'utf8'));
    if (rec.token === lock.token) unlinkSync(lock.path);
  } catch {}
}

// Agent windows. Each is opened with ?agentshot=p<port>-<hex>; the port tag lets a run
// tell which dev server a live agent tab was loaded from (the bridge reports only
// pathname+search). close_tab -> window.close() works (Chrome allows it: the window was
// opened by URL, history.length 1). Policy, applied under the live lock so it is race-free:
// at most ONE agent window exists; a run reuses a live one on its own port, closes every
// other live agentshot client, and closes its window on exit (--keep-window keeps it).
// Only bridge clients whose href carries ?agentshot= are ever touched.
function agentToken(url) {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  return `p${port}-${randomBytes(6).toString('hex')}`;
}
function agentTokenOf(href) {
  const m = /[?&]agentshot=([^&#]*)/.exec(typeof href === 'string' ? href : '');
  return m ? decodeURIComponent(m[1]) : null;
}

async function liveAgentClients() {
  const list = await bridgeJson('/clients', undefined, 5000).catch(() => null);
  return (list?.clients ?? []).filter((c) => c.live && agentTokenOf(c.href) !== null);
}

// A busy agent tab (cold vite transforms, heavy first streaming) can miss the bridge's 6 s
// liveness window; a Vite reload re-registers it under a new id. Both answer UNKNOWN_CLIENT.
// Waits up to LIVE_STALL_MS for a live client with the same agentshot token; returns its id or null.
const LIVE_STALL_MS = 30000;
async function awaitAgentClient(id, token) {
  const deadline = Date.now() + LIVE_STALL_MS;
  while (Date.now() < deadline) {
    const hit = (await liveAgentClients()).find((c) => c.id === id || (token && agentTokenOf(c.href) === token));
    if (hit) return hit.id;
    await sleep(500);
  }
  return null;
}

// close_tab on one agent client, then wait (<= 10 s; LIVE_MS is 6 s) until the bridge
// stops seeing it. Returns true when it went away.
async function closeAgentClient(id, token = null) {
  try {
    let r = await bridgeJson('/call', { tool: 'close_tab', args: {}, client: id }, 5000);
    if (!r.ok && r.error?.code === 'UNKNOWN_CLIENT') {
      // Stalled or reloaded tab: wait for it to poll again, else it is gone (or on a dead origin).
      const back = await awaitAgentClient(id, token);
      if (!back) {
        log(`warning: agent window ${id} stopped polling the bridge; if it is still open, close it by hand`);
        return false;
      }
      id = back;
      r = await bridgeJson('/call', { tool: 'close_tab', args: {}, client: id }, 5000);
    }
    if (!r.ok) throw new Error(r.error?.message || 'bridge refused close_tab');
  } catch (e) {
    log(`warning: close_tab on agent window ${id} failed: ${e.message}`);
    return false;
  }
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    await sleep(500);
    if (!(await liveAgentClients()).some((c) => c.id === id)) return true;
  }
  log(`warning: agent window ${id} still polling 10 s after close_tab; close it by hand`);
  return false;
}

// Reuses one live agent window loaded from this run's port, closes every other live agent
// window, else opens a new one and waits for it to register. Returns {id, reused}.
async function openLiveTab(url) {
  const port = /^p(\d+)-/.exec(agentToken(url))[1];
  const live = await liveAgentClients();
  const keep = live.find((c) => /^p(\d+)-/.exec(agentTokenOf(c.href))?.[1] === port) ?? null;
  for (const c of live) {
    if (c === keep) continue;
    log(`closing extra agent window ${c.id} (${c.href})`);
    await closeAgentClient(c.id, agentTokenOf(c.href));
  }
  if (keep) return { id: keep.id, token: agentTokenOf(keep.href), reused: true };
  const token = agentToken(url);
  res.liveToken = token; // cleanup closes it even if it registers after we gave up
  const tabUrl = new URL(url);
  tabUrl.searchParams.set('agentshot', token);
  const bin = process.env.CHROME_BIN || 'google-chrome';
  const child = spawn(bin, ['--new-window', tabUrl.toString()], { detached: true, stdio: 'ignore' });
  child.on('error', (e) => log(`failed to open ${bin}: ${e.message}`));
  child.unref();
  const deadline = Date.now() + LIVE_CLIENT_WAIT_MS;
  while (Date.now() < deadline) {
    const hit = (await liveAgentClients()).find((c) => agentTokenOf(c.href) === token);
    if (hit) return { id: hit.id, token, reused: false };
    await sleep(500);
  }
  throw new Error(`live: agent tab (agentshot=${token}) did not register with the bridge within ${LIVE_CLIENT_WAIT_MS / 1000} s; `
    + 'the next --live run closes it if it registers later');
}

// Bridge-routed call into the agent tab; mirrors makeCall's timeout and error shape.
// Targets res.liveClient; on UNKNOWN_CLIENT waits for the tab (same token) to poll again
// and retries once, following a reload to its new client id.
function makeLiveCall() {
  return async function call(tool, args = {}) {
    const body = { tool, args, client: res.liveClient };
    if (tool === 'capture_screenshot') body.inline = true;
    let r = await bridgeJson('/call', body, CALL_TIMEOUT_MS);
    if (!r.ok && r.error?.code === 'UNKNOWN_CLIENT') {
      log(`agent tab ${res.liveClient} not polling (busy or reloading); waiting up to ${LIVE_STALL_MS / 1000} s`);
      const back = await awaitAgentClient(res.liveClient, res.liveToken);
      if (back) {
        if (back !== res.liveClient) log(`agent tab re-registered as ${back}`);
        res.liveClient = back;
        body.client = back;
        r = await bridgeJson('/call', body, CALL_TIMEOUT_MS);
      }
    }
    if (!r.ok) throw new Error(`${tool}: ${r.error?.message || 'bridge call failed'}`);
    if (r.result && typeof r.result === 'object' && r.result.error) throw new Error(`${tool}: ${r.result.error}`);
    return r.result;
  };
}

// Waits until the agent tab's app is ready (set_render_size succeeds), then pins 1600x900.
async function readyLiveTab(call, width, height) {
  const deadline = Date.now() + LIVE_CLIENT_WAIT_MS;
  let last = null;
  while (Date.now() < deadline) {
    try {
      await call('set_render_size', { width, height });
      return;
    } catch (e) {
      last = e;
      // A bridge host that predates set_render_size will never accept it: retrying is pointless.
      if (/Unknown tool/.test(String(e?.message))) {
        throw new Error('live: the dev bridge on 127.0.0.1:5179 does not know set_render_size; '
          + 'its server loaded an older mcp/bridge_core.mjs. Restart `npm run dev` and re-run. (' + e.message + ')');
      }
      await sleep(500);
    }
  }
  throw new Error(`live: agent tab not ready after ${LIVE_CLIENT_WAIT_MS / 1000} s: ${last?.message}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!args.out) throw new Error('--out DIR is required');
  const width = numArg('width', args.width) ?? 1600;
  const height = numArg('height', args.height) ?? 900;
  const url = args.url ?? DEFAULT_URL;
  res.keepOpen = !!args['keep-open'];
  res.keepWindow = !!args['keep-window'];
  const globalQuality = args.quality ?? null;
  checkQuality(globalQuality, '--quality');

  let views;
  if (args.name) {
    views = [singleView(args)];
  } else {
    if (!args.views) throw new Error('--views FILE or --name NAME is required');
    views = loadViews(args.views);
    if (args.only) {
      const want = args.only.split(',').map((s) => s.trim()).filter(Boolean);
      const known = new Set(views.map((v) => v.name));
      const unknown = want.filter((n) => !known.has(n));
      if (unknown.length) throw new Error(`--only: unknown view(s): ${unknown.join(', ')}`);
      views = views.filter((v) => want.includes(v.name));
    }
  }
  if (views.length === 0) throw new Error('no views selected');

  const outDir = resolve(args.out);
  mkdirSync(outDir, { recursive: true });

  if (args.live) return runLive({ args, views, outDir, width, height, url, globalQuality });

  await ensureServer(url);
  const port = await launchChrome(width, height);
  log(`chrome devtools port ${port}`);
  const cdp = await connectPage(port);
  try {
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    // nobridge: the page must not poll the shared MCP bridge (grab_view.mjs
    // would otherwise capture this headless page instead of the user's tab).
    const navUrl = new URL(url);
    navUrl.searchParams.set('nobridge', '1');
    const nav = await cdp.send('Page.navigate', { url: navUrl.toString() });
    if (nav.errorText) throw new Error(`navigate failed: ${nav.errorText}`);
    await waitReady(cdp);
    log('app ready');
    // --pre-eval EXPR: evaluated in the page before the views (debug toggles).
    if (args['pre-eval']) {
      try { log(`[pre-eval] ${JSON.stringify(await evaluate(cdp, args['pre-eval'], true))}`); }
      catch (e) { log(`[pre-eval error] ${e.message}`); }
    }
    const failures = await runViews(headlessDriver(cdp), views, outDir, width, height, url, globalQuality);
    // --eval EXPR: print a JSON-able expression evaluated in the page after the views.
    if (args.eval) {
      try { log(`[eval] ${JSON.stringify(await evaluate(cdp, args.eval, true))}`); }
      catch (e) { log(`[eval error] ${e.message}`); }
    }
    return failures > 0 ? 1 : 0;
  } finally {
    cdp.close();
  }
}

async function runLive({ args, views, outDir, width, height, url, globalQuality }) {
  const lockWait = numArg('lock-wait', args['lock-wait']) ?? 600;
  if (args['keep-open']) log('--keep-open ignored in live mode (use --keep-window to keep the agent window)');
  for (const flag of ['pre-eval', 'eval']) {
    if (args[flag]) log(`warning: --${flag} needs page JS, skipped in live mode`);
  }
  const health = await bridgePreflight();
  log(`bridge ok (${health.clients ?? 0} client(s), active ${health.active ?? 'none'})`);
  // Lock first: a vite started by the previous holder dies with it, so check the server after.
  res.lock = await acquireLiveLock(lockWait);
  log('live lock acquired');
  await ensureServer(url);
  const opened = await openLiveTab(url);
  res.liveClient = opened.id;
  res.liveToken = opened.token;
  log(`agent tab ${opened.id} ${opened.reused ? 'reused' : 'registered'}`);
  const call = makeLiveCall();
  await readyLiveTab(call, width, height);
  log(`render pinned to ${width}x${height}`);
  const failures = await runViews(
    { mode: 'live', canEval: false, call, evaluate: null, capturePage: null },
    views, outDir, width, height, url, globalQuality,
  );
  return failures > 0 ? 1 : 0;
}

const onSignal = (sig) => {
  log(`received ${sig}, cleaning up`);
  cleanup().finally(() => process.exit(130));
};

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  main().then(
    async (code) => {
      await cleanup();
      process.exit(code);
    },
    async (err) => {
      process.stderr.write(`[shot] ERROR: ${err.message}\n`);
      await cleanup();
      process.exit(1);
    },
  );
}
