#!/usr/bin/env node
// Headless hangar.html screenshot from an F8 annotation's camera pose (or a preset).
//
//   node scripts/dev/hangar_shot.mjs --annot <id|prefix> --out FILE.png [--url http://127.0.0.1:PORT/hangar.html]
//   node scripts/dev/hangar_shot.mjs --cam NOZZLE --out FILE.png [--url ...] [--stores 4,6,2]
//
// --annot replays the annotation's camera position + orbit target, stores and time of day,
// so a before/after pair can be compared with the user's annotated.png.
// Needs a dev server for the worktree (npx vite --port 52xx --strictPort).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const out = opt('--out');
if (!out) { console.error('usage: hangar_shot.mjs (--annot ID | --cam NAME) --out FILE.png [--url URL]'); process.exit(2); }
const base = opt('--url', 'http://127.0.0.1:5173/hangar.html');
const q = new URLSearchParams({ ui: '0' });

const annot = opt('--annot');
if (annot) {
  // Annotations live in the main checkout; worktrees reach them via ../../.. as well.
  const dirs = [path.join(root, '.temp/annotations'), path.resolve(root, '../../../.temp/annotations')];
  let file;
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    const hit = fs.readdirSync(d).filter((n) => n.includes(annot)).sort().pop();
    if (hit && fs.existsSync(path.join(d, hit, 'note.json'))) { file = path.join(d, hit, 'note.json'); break; }
  }
  if (!file) { console.error(`annotation not found: ${annot}`); process.exit(1); }
  const n = JSON.parse(fs.readFileSync(file, 'utf8'));
  const p = n.camera.position, t = n.hangar?.orbit?.target;
  if (!t) { console.error('annotation has no hangar orbit pose'); process.exit(1); }
  q.set('pos', [p.x, p.y, p.z].map((v) => v.toFixed(3)).join(','));
  q.set('target', [t.x, t.y, t.z].map((v) => v.toFixed(3)).join(','));
  const s = n.hangar.stores;
  if (s) q.set('stores', [s.aim9, s.mk82, s.bffg].join(','));
  if (n.hangar.timeOfDay) q.set('tod', n.hangar.timeOfDay);
} else {
  q.set('cam', opt('--cam', 'FRONT'));
}
if (opt('--stores')) q.set('stores', opt('--stores'));

const profile = fs.mkdtempSync(path.join(root, '.temp', 'chrome-hangar-'));
const outAbs = path.resolve(out);
fs.mkdirSync(path.dirname(outAbs), { recursive: true });
const url = `${base}?${q}`;
const r = spawnSync(process.env.CHROME_BIN || 'google-chrome', [
  '--headless=new', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu',
  `--user-data-dir=${profile}`, '--hide-scrollbars', '--window-size=1600,1111',
  '--virtual-time-budget=6000', `--screenshot=${outAbs}`, url,
], { stdio: 'ignore', timeout: 60000 });
fs.rmSync(profile, { recursive: true, force: true });
if (r.status !== 0 || !fs.existsSync(outAbs)) { console.error(`chrome failed (${r.status}) for ${url}`); process.exit(1); }
console.log(`${outAbs}  <- ${url}`);
