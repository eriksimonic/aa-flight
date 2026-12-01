#!/usr/bin/env node
// Headless hangar.html screenshot from F8 annotation camera poses (or a preset).
//
//   node scripts/dev/hangar_shot.mjs --annot <id|prefix> --out FILE.png [--url http://127.0.0.1:PORT/hangar.html]
//   node scripts/dev/hangar_shot.mjs --annot q1j,b5o,zl9 --serve --out DIR/      (one <id>.png each)
//   node scripts/dev/hangar_shot.mjs --cam NOZZLE --out FILE.png [--url ...] [--stores 4,6,2]
//
// Options:
//   --annot a,b,c   one or more ids (comma list or repeated --annot); several => --out is a directory
//   --serve         start a FRESH vite for the repo this script lives in (worktree-aware) on a
//                   free port, shoot, then kill it. A fresh server cannot be stale (I-C66).
//   --ground checker|magenta   loud ground + sky (see-through check), default otherwise
//   --hide a,b      hide named parts ('glass' = all transparent materials), e.g. glass,canopy,tank_L
//   --query "k=v&k=v"  extra hangar URL params, e.g. "speed=585&aoa=12&g=5" (vapor/Mach preview), "mach=1"
//   --ui 1          keep the panel visible (default hidden)
//
// --annot replays the annotation's camera position + orbit target, stores, time of day and (if
// recorded in note.json's hangar block) ground + hide. CLI --ground/--hide override them.
// Without --serve it needs a dev server for the worktree (npx vite --port 52xx --strictPort).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const optAll = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []));
const out = opt('--out');
if (!out) { console.error('usage: hangar_shot.mjs (--annot ID[,ID] | --cam NAME) --out FILE.png|DIR [--serve] [--url URL] [--ground checker|magenta] [--hide a,b]'); process.exit(2); }
const serve = args.includes('--serve');
const annots = optAll('--annot').flatMap((s) => String(s).split(',')).filter(Boolean);

function findNote(id) {
  // Annotations live in the main checkout; worktrees reach them via ../../.. as well.
  const dirs = [path.join(root, '.temp/annotations'), path.resolve(root, '../../../.temp/annotations')];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    const hit = fs.readdirSync(d).filter((n) => n.includes(id)).sort().pop();
    if (hit && fs.existsSync(path.join(d, hit, 'note.json'))) return path.join(d, hit, 'note.json');
  }
  return null;
}

function queryFor(annot) {
  const q = new URLSearchParams({ ui: opt('--ui', '0') });
  if (annot) {
    const file = findNote(annot);
    if (!file) { console.error(`annotation not found: ${annot}`); process.exit(1); }
    const n = JSON.parse(fs.readFileSync(file, 'utf8'));
    const p = n.camera.position, t = n.hangar?.orbit?.target;
    if (!t) { console.error(`annotation ${annot} has no hangar orbit pose`); process.exit(1); }
    q.set('pos', [p.x, p.y, p.z].map((v) => v.toFixed(3)).join(','));
    q.set('target', [t.x, t.y, t.z].map((v) => v.toFixed(3)).join(','));
    const s = n.hangar.stores;
    if (s) q.set('stores', [s.aim9, s.mk82, s.bffg].join(','));
    if (n.hangar.timeOfDay) q.set('tod', n.hangar.timeOfDay);
    if (n.hangar.ground && n.hangar.ground !== 'default') q.set('ground', n.hangar.ground);
    if (n.hangar.hide && n.hangar.hide.length) q.set('hide', n.hangar.hide.join(','));
  } else {
    q.set('cam', opt('--cam', 'FRONT'));
  }
  if (opt('--stores')) q.set('stores', opt('--stores'));
  if (opt('--ground')) q.set('ground', opt('--ground'));
  if (opt('--hide')) q.set('hide', opt('--hide'));
  // Raw pass-through, e.g. --query "speed=585&aoa=12&g=5" or --query "vapor=1" (effect preview).
  if (opt('--query')) for (const [k, v] of new URLSearchParams(opt('--query'))) q.set(k, v);
  return q;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

async function startServer() {
  const port = await freePort();
  const viteBin = path.join(root, 'node_modules/vite/bin/vite.js');
  const child = spawn(process.execPath, [fs.existsSync(viteBin) ? viteBin : path.resolve(root, '../../../node_modules/vite/bin/vite.js'),
    '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}/hangar.html`;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error('vite exited early');
    try { const r = await fetch(base); if (r.ok) return { child, base }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error('vite did not answer within 60 s');
}

function shoot(url, outAbs) {
  const profile = fs.mkdtempSync(path.join(root, '.temp', 'chrome-hangar-'));
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const r = spawnSync(process.env.CHROME_BIN || 'google-chrome', [
    '--headless=new', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu',
    `--user-data-dir=${profile}`, '--hide-scrollbars', '--window-size=1600,1111',
    '--virtual-time-budget=6000', `--screenshot=${outAbs}`, url,
  ], { stdio: 'ignore', timeout: 60000 });
  fs.rmSync(profile, { recursive: true, force: true });
  if (r.status !== 0 || !fs.existsSync(outAbs)) { console.error(`chrome failed (${r.status}) for ${url}`); return false; }
  console.log(`${outAbs}  <- ${url}`);
  return true;
}

const jobs = annots.length ? annots : [null];
const multi = jobs.length > 1;
const outAbs = path.resolve(out);
const asDir = multi || out.endsWith('/') || !/\.png$/i.test(out);
fs.mkdirSync(path.join(root, '.temp'), { recursive: true });

let server = null;
let base = opt('--url', 'http://127.0.0.1:5173/hangar.html');
let ok = true;
try {
  if (serve) { server = await startServer(); base = server.base; }
  for (const id of jobs) {
    const q = queryFor(id);
    const file = asDir ? path.join(outAbs, `${id || q.get('cam')}.png`) : outAbs;
    if (!shoot(`${base}?${q}`, file)) ok = false;
  }
} finally {
  if (server) server.child.kill();
}
process.exit(ok ? 0 : 1);
