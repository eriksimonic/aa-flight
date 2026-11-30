#!/usr/bin/env node
// Turn F8 annotations (.temp/annotations/<id>/note.json) into a scripts/shot.mjs view file,
// one view per annotation, so the marked-up frames can be re-rendered as a regression set.
//
//   node scripts/dev/annot_views.mjs [--since ID] [--ids a,b] [--out FILE]
//
//   --since ID   only annotations whose id sorts strictly after ID (ids are chronological)
//   --ids a,b    only these annotation ids
//   --out FILE   default .temp/shots/annotation_views.json (under the repo root)
//
// View name = "<id>_<first 3 words of the note, slugified>". Pose comes from note.view
// (x/y/z absolute, heading, pitch, fov); hour from telemetry.clock ("HH:MM", else 13);
// weather from telemetry.weather (else 'clear').

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { annotationsDir } from '../../mcp/annotations.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = process.env.FALCON_REPO_ROOT || path.resolve(scriptDir, '../..');
const WEATHER = ['clear', 'few', 'scattered', 'overcast', 'storm', 'thunderstorm'];
const USAGE = `usage: node scripts/dev/annot_views.mjs [--since ID] [--ids a,b] [--out FILE]`;

export function slugify(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export function viewNameFor(id, note) {
  const first3 = String(note ?? '').trim().split(/\s+/).slice(0, 3).join(' ');
  const slug = slugify(first3) || 'note';
  return `${id}_${slug}`;
}

// "HH:MM" -> fractional hour in [0, 24). Anything else -> 13.
export function hourFromClock(clock) {
  const m = typeof clock === 'string' ? /^\s*(\d{1,2}):(\d{2})/.exec(clock) : null;
  if (!m) return 13;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return 13;
  return Math.round((h + min / 60) * 100) / 100;
}

function finiteOrUndef(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

// Build one shot.mjs view object from a note.json (plus its directory id).
export function viewFromNote(note, dirId) {
  const id = typeof note.id === 'string' && note.id ? note.id : dirId;
  const pose = note.view && typeof note.view === 'object' ? note.view : note.camera || {};
  const tel = note.telemetry && typeof note.telemetry === 'object' ? note.telemetry : {};
  const view = { name: viewNameFor(id, note.note) };
  for (const k of ['x', 'y', 'z']) {
    const n = finiteOrUndef(pose[k]);
    if (n !== undefined) view[k] = n;
  }
  view.heading = finiteOrUndef(pose.heading) ?? 0;
  view.pitch = finiteOrUndef(pose.pitch) ?? -20;
  const fov = finiteOrUndef(pose.fov);
  if (fov !== undefined) view.fov = Math.min(100, Math.max(20, fov));
  view.hour = hourFromClock(tel.clock);
  view.weather = WEATHER.includes(tel.weather) ? tel.weather : 'clear';
  return view;
}

// Annotation directories with a note.json, oldest first.
export function loadAnnotationNotes(root = repoRoot) {
  const base = annotationsDir(root);
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const dirId of fs.readdirSync(base).sort()) {
    if (dirId.startsWith('.')) continue;
    const file = path.join(base, dirId, 'note.json');
    if (!fs.existsSync(file)) continue;
    try {
      out.push({ dirId, note: JSON.parse(fs.readFileSync(file, 'utf8')) });
    } catch (err) {
      process.stderr.write(`annot_views: skipping ${dirId}: ${err.message}\n`);
    }
  }
  return out;
}

export function buildViews({ since, ids } = {}, root = repoRoot) {
  const wanted = ids ? new Set(ids) : null;
  return loadAnnotationNotes(root)
    .filter(({ dirId, note }) => {
      const id = note.id || dirId;
      if (since && !(id > since)) return false;
      if (wanted && !wanted.has(id)) return false;
      return true;
    })
    .map(({ dirId, note }) => {
      const view = viewFromNote(note, dirId);
      if (view.x === undefined && view.z === undefined) {
        process.stderr.write(`annot_views: ${view.name} has no x/z position; camera keeps its last position\n`);
      }
      return view;
    });
}

function parseArgs(argv) {
  const opts = { since: undefined, ids: undefined, out: undefined, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--since') opts.since = argv[++i];
    else if (a === '--ids') opts.ids = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') opts.out = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
    if (['--since', '--out'].includes(a) && !argv[i]) throw new Error(`${a} needs a value`);
  }
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`annot_views: ${err.message}\n${USAGE}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const views = buildViews({ since: opts.since, ids: opts.ids }, repoRoot);
  const out = path.resolve(opts.out || path.join(repoRoot, '.temp', 'shots', 'annotation_views.json'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(views, null, 2) + '\n', 'utf8');
  process.stdout.write(`${views.length} view(s) -> ${out}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
