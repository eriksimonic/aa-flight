#!/usr/bin/env node
// Drive the user's live dev tab through the MCP bridge with a list of steps.
//
//   node scripts/mcp_drive.mjs '<json steps>' [--out .temp/shots/drive]
//   node scripts/mcp_drive.mjs steps.json      [--out DIR]
//
// Step forms (executed in order):
//   {"tool":"set_camera","args":{...}}        any MCP tool call, text result printed
//   {"view":{x,z,y,heading,pitch,fov,hour,weather}}  shot.mjs-style pose -> set_environment + set_camera
//   {"idle":20000}                            wait_for_idle (timeout ms)
//   {"shot":"name","hud":false}               capture_screenshot -> DIR/name.png
//   {"sleep":1000}
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const oi = argv.indexOf('--out');
const outDir = resolve(oi >= 0 ? argv[oi + 1] : join(REPO, '.temp/shots/drive'));
const src = argv.find((a, i) => !a.startsWith('--') && (oi < 0 || i !== oi + 1));
if (!src) { console.error('usage: mcp_drive.mjs <steps.json | json>'); process.exit(2); }
const steps = JSON.parse(existsSync(src) ? readFileSync(src, 'utf8') : src);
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
    if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
  }
});
const rpc = (method, params = {}) => {
  const id = nextId++;
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej }));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function tool(name, args = {}, retries = 90) {
  for (let i = 0; ; i++) {
    const r = await rpc('tools/call', { name, arguments: args });
    const txt = r.content?.filter((c) => c.type === 'text').map((c) => c.text).join(' ') || '';
    if (!r.isError) return r;
    if (i < retries && /BRIDGE_OFFLINE|timed? ?out/i.test(txt)) {
      if (i === 0) process.stderr.write('[drive] waiting for the tab to poll…\n');
      await sleep(1000);
      continue;
    }
    throw new Error(`${name}: ${txt}`);
  }
}
const textOf = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

try {
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'drive', version: '1' } }).catch(() => {});
  for (const s of steps) {
    if (s.tool) {
      const r = await tool(s.tool, s.args || {});
      console.log(`[${s.tool}]`, textOf(r).slice(0, 400));
    } else if (s.view) {
      const v = s.view;
      const env = {};
      if (v.hour !== undefined) env.hour = v.hour;
      if (v.weather) env.weather = v.weather;
      if (Object.keys(env).length) await tool('set_environment', env);
      const cam = { x: v.x, z: v.z, heading: v.heading ?? 0, pitch: v.pitch ?? -20 };
      if (v.y !== undefined) cam.y = v.y;
      if (v.fov !== undefined) cam.fov = v.fov;
      console.log('[view]', textOf(await tool('set_camera', cam)).slice(0, 200));
    } else if (s.idle) {
      await tool('wait_for_idle', { timeoutMs: s.idle }).catch((e) => console.log('[idle]', e.message));
    } else if (s.sleep) {
      await sleep(s.sleep);
    } else if (s.shot) {
      const r = await tool('capture_screenshot', { hud: s.hud ?? false });
      const img = r.content.find((c) => c.type === 'image');
      const p = join(outDir, s.shot + '.png');
      writeFileSync(p, Buffer.from(img.data, 'base64'));
      console.log('[shot]', p);
    }
  }
} catch (e) {
  console.error('[drive] ' + e.message);
  process.exitCode = 1;
} finally {
  srv.kill();
}
