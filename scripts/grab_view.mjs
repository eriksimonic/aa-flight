#!/usr/bin/env node
// Grab what the user's live browser tab is showing right now.
//
//   node scripts/grab_view.mjs [--out .temp/shots/live] [--name view] [--no-hud]
//
// Starts mcp/server.mjs (stdio JSON-RPC + 127.0.0.1:5179 bridge), waits for the
// open dev tab's mcp_bridge to connect, then saves <name>.png and <name>.json
// (get_telemetry + camera pose read back from the page). Does not move the camera.
// Prints the pose as a ready-to-paste scripts/shot.mjs view JSON line (also stored
// as "view" in the .json); the telemetry `view` field supplies it.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const outDir = resolve(opt('--out', join(REPO, '.temp/shots/live')));
const name = opt('--name', 'view_' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));
const hud = !argv.includes('--no-hud');
mkdirSync(outDir, { recursive: true });

const srv = spawn(process.execPath, [join(REPO, 'mcp/server.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
let nextId = 1;
const pending = new Map();
srv.stdout.on('data', (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    }
  }
});
function rpc(method, params = {}) {
  const id = nextId++;
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolveP, reject) => pending.set(id, { resolve: resolveP, reject }));
}
async function tool(name, args = {}) {
  const r = await rpc('tools/call', { name, arguments: args });
  if (r.isError) throw new Error(r.content?.map((c) => c.text).join(' ') || 'tool error');
  return r;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Turn a telemetry snapshot's `view` pose (same convention as set_camera) into a
// shot.mjs view entry. Returns null when the snapshot carries no camera pose.
function shotViewFrom(name, telemetryText) {
  let tel;
  try {
    tel = JSON.parse(telemetryText);
  } catch {
    return null;
  }
  const pose = tel && tel.view;
  if (!pose || typeof pose !== 'object') return null;
  const view = { name, x: pose.x, z: pose.z, y: pose.y, heading: pose.heading, pitch: pose.pitch };
  if (typeof pose.fov === 'number') view.fov = pose.fov;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(tel.clock ?? ''));
  if (m) view.hour = Math.round((Number(m[1]) + Number(m[2]) / 60) * 100) / 100;
  if (typeof tel.weather === 'string' && tel.weather) view.weather = tel.weather;
  return view;
}

try {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'grab_view', version: '1' } });
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  let tele = null;
  for (let i = 0; i < 40 && !tele; i++) {
    try {
      tele = await tool('get_telemetry');
    } catch (e) {
      if (i === 0) process.stderr.write('[grab] waiting for the browser tab to connect…\n');
      await sleep(1000);
    }
  }
  if (!tele) throw new Error('browser tab never connected (is the game open on the Vite dev URL?)');
  // get_telemetry can answer from the server's cache before the tab reconnects
  // (the page's poll backoff grows while no server is up), so retry the capture.
  let shot = null;
  for (let i = 0; i < 120 && !shot; i++) {
    try {
      shot = await tool('capture_screenshot', { hud });
    } catch (e) {
      if (!/BRIDGE_OFFLINE|timed? ?out/i.test(e.message)) throw e;
      if (i === 0) process.stderr.write('[grab] tab not polling yet, retrying for up to 2 min…\n');
      await sleep(1000);
    }
  }
  if (!shot) throw new Error('browser tab never connected (is the game open on the Vite dev URL?)');
  tele = await tool('get_telemetry');
  const img = shot.content.find((c) => c.type === 'image');
  if (!img) throw new Error('no image in capture_screenshot result');
  writeFileSync(join(outDir, name + '.png'), Buffer.from(img.data, 'base64'));
  const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const telemetryText = text(tele);
  const view = shotViewFrom(name, telemetryText);
  writeFileSync(join(outDir, name + '.json'), JSON.stringify({ telemetry: telemetryText, screenshot: text(shot), view }, null, 2));
  process.stdout.write(join(outDir, name + '.png') + '\n');
  if (view) process.stdout.write(JSON.stringify(view) + '\n');
  else process.stderr.write('[grab] telemetry has no view pose (no render camera), so no shot.mjs view line\n');
} finally {
  srv.kill();
}
