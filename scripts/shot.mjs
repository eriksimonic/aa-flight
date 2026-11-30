#!/usr/bin/env node
// Headless screenshot runner for Falcon Infinite. See scripts/shots/README.md.
//
//   node scripts/shot.mjs --views scripts/shots/views_baseline.json --out .temp/shots/run1 [--only a,b]
//   node scripts/shot.mjs --out DIR --name foo --place ajdovscina --agl 400 --heading 90 --pitch -25
//   add --quality low|medium|high to either form (a view's own "quality" overrides it)

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URL = 'http://127.0.0.1:5173/';
const CAMERA_KEYS = ['place', 'x', 'z', 'y', 'agl', 'heading', 'pitch', 'fov'];
const NAME_RE = /^[\w.-]+$/;
const QUALITY_LEVELS = ['low', 'medium', 'high'];

const USAGE = `Usage:
  node scripts/shot.mjs --views FILE --out DIR [--only a,b] [--url URL]
                        [--width 1600] [--height 900] [--quality low|medium|high] [--keep-open]
  node scripts/shot.mjs --out DIR --name NAME [--place P] [--x N] [--z N] [--y N]
                        [--agl N] [--heading DEG=0] [--pitch DEG=-20] [--fov N]
                        [--hour N] [--date YYYY-MM-DD] [--weather W] [--quality low|medium|high] [--url URL] [--keep-open]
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
    if (key === 'keep-open' || key === 'help') {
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
  }
  return data;
}

// Resources released on exit. --keep-open leaves them running.
const res = { vite: null, viteOutput: '', chrome: null, tmpDir: null, keepOpen: false, cleaned: false };

async function cleanup() {
  if (res.cleaned) return;
  res.cleaned = true;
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

async function runViews(cdp, views, outDir, width, height, url, globalQuality = null) {
  const call = makeCall(cdp);
  const manifest = { url, width, height, generatedAt: new Date().toISOString(), views: [] };
  let failures = 0;
  let frozen = false;

  const active = await evaluate(cdp, 'window.__falcon._activeTheater');
  if (active !== 'vipava') {
    log('switching theater to vipava');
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
        await evaluate(cdp, `window.__falcon.aircraft && window.__falcon.aircraft.setMode(${JSON.stringify(v.camMode || 'chase')})`);
        // Optional page-side tweak for diagnostic shots (e.g. hide a mesh).
        if (v.eval) await evaluate(cdp, `(() => { ${v.eval} })()`);
      } else {
        const cam = {};
        for (const k of CAMERA_KEYS) if (v[k] !== undefined && v[k] !== null) cam[k] = v[k];
        camera = await call('set_camera', cam);
        // Optional page-side tweak (e.g. open a UI panel for a `page` shot).
        if (v.eval) await evaluate(cdp, `(() => { ${v.eval} })()`);
      }
      // Optional render-layer state (Free Cam LAYERS panel): {layers: {id: bool}, freeze: bool}.
      // Layers apply after the camera is placed. Freeze is applied only after the first
      // idle: freezing earlier skips the sim tick that applies set_environment's hour,
      // which left some frames at night (observed race). Absent = untouched.
      if (v.layers !== undefined) await call('set_layers', { layers: v.layers });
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
      if (typeof v.probe === 'string') log(`${v.name} probe: ${JSON.stringify(await evaluate(cdp, v.probe))}`);
      // `page: true` grabs the whole page via CDP (DOM UI panels included);
      // the default bridge capture is canvas + HUD only.
      const shot = v.page || v.texlab?.panel === true
        ? { png: (await cdp.send('Page.captureScreenshot', { format: 'png' })).data }
        : await call('capture_screenshot', { hud: !!v.hud });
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
    const failures = await runViews(cdp, views, outDir, width, height, url, globalQuality);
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

const onSignal = (sig) => {
  log(`received ${sig}, cleaning up`);
  cleanup().finally(() => process.exit(130));
};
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
