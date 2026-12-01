// Annotation storage for the dev agent bridge (contract C4).
//
// The browser overlay POSTs a snapshot (note + marks + two PNGs) to the Vite dev
// server; this module writes it under <repo>/.temp/annotations/ where the agent
// reads it (scripts/dev/annot_wait.mjs, scripts/dev/annot_hook.mjs, falcon.mjs).
//
// No side effects on import; node: builtins only.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_BODY_BYTES = 40 * 1024 * 1024;
const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export class AnnotationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'AnnotationError';
    this.status = status;
  }
}

// ---------------------------------------------------------------- paths / ids

export function annotationsDir(root) {
  return path.join(root, '.temp', 'annotations');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function randomSuffix(len = 3) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}

// YYYYMMDD-HHMMSS-<3 base36 chars>, local time. Sorts chronologically as a string.
export function makeAnnotationId(date = new Date()) {
  const d = date;
  const stamp =
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `${stamp}-${randomSuffix(3)}`;
}

// ---------------------------------------------------------------- file helpers

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomSuffix(4)}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function decodePng(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  const comma = value.indexOf(',');
  const b64 = value.startsWith('data:') && comma >= 0 ? value.slice(comma + 1) : value;
  return Buffer.from(b64, 'base64');
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- formatting

export function formatDistance(m) {
  if (!Number.isFinite(m)) return '?';
  if (Math.abs(m) >= 1000) return `${(m / 1000).toFixed(2)} km`;
  return `${Math.round(m)} m`;
}

export function formatBearing(deg) {
  if (!Number.isFinite(deg)) return '???°';
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  return `${String(norm).padStart(3, '0')}°`;
}

function num(v, digits = 0) {
  return Number.isFinite(v) ? v.toFixed(digits) : '?';
}

// First defined, finite-or-string value among several candidate field names.
function pick(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function describeMarkWorld(probe) {
  if (!probe || typeof probe !== 'object' || probe.hit === false) return 'no terrain hit (sky)';
  const world = pick(probe, 'world', 'point', 'hitPoint') || probe;
  const x = pick(world, 'x');
  const y = pick(world, 'y');
  const z = pick(world, 'z');
  if (!Number.isFinite(x) && !Number.isFinite(z)) return 'no terrain hit (sky)';

  const parts = [`world (${num(x, 0)}, ${num(y, 0)}, ${num(z, 0)})`];

  const ground = pick(probe, 'groundM', 'ground', 'groundHeight', 'groundY');
  if (Number.isFinite(ground)) parts.push(`ground ${Math.round(ground)} m`);

  const agl = pick(probe, 'aglM');
  if (Number.isFinite(agl) && Math.abs(agl) > 1) parts.push(`${Math.round(agl)} m above ground`);

  // world_probe.describePoint: fromCamera / fromJet = {distM, rangeM, bearingDeg, dyM}
  for (const [key, who] of [['fromCamera', 'camera'], ['fromJet', 'jet']]) {
    const rel = probe[key];
    if (rel && typeof rel === 'object' && Number.isFinite(rel.distM)) {
      const brg = Number.isFinite(rel.bearingDeg) ? ` brg ${formatBearing(rel.bearingDeg)}` : '';
      parts.push(`${formatDistance(rel.distM)} from ${who}${brg}`);
    }
  }
  if (!probe.fromCamera) {
    const range = pick(probe, 'rangeM', 'distM');
    if (Number.isFinite(range)) parts.push(`${formatDistance(range)} from camera`);
  }

  const lat = pick(probe, 'lat', 'latitude');
  const lon = pick(probe, 'lon', 'lng', 'longitude');
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    parts.push(`${lat.toFixed(5)}, ${lon.toFixed(5)}`);
  }

  // world_probe.nearestPlaces: [{name, kind, rangeM, bearingFromPlaceDeg}] (bearing FROM the town TO the point)
  const nearest = Array.isArray(probe.nearest) ? probe.nearest : (probe.nearest ? [probe.nearest] : []);
  const near = nearest.filter((pl) => pl && pl.name).map((pl) => {
    const pd = pick(pl, 'rangeM', 'distM');
    const pb = pick(pl, 'bearingFromPlaceDeg', 'bearingDeg');
    const detail = Number.isFinite(pd)
      ? ` (${formatDistance(pd)}${Number.isFinite(pb) ? `, ${formatBearing(pb)} from it` : ''})`
      : '';
    return `${pl.name}${detail}`;
  });
  if (near.length) parts.push(`near ${near.join(' / ')}`);

  return parts.join(', ');
}

// note.md for a review submission (kind: 'review', written by mcp/review/plugin.mjs).
function renderReviewMarkdown(n) {
  const r = n.review && typeof n.review === 'object' ? n.review : {};
  const items = Array.isArray(r.items) ? r.items : [];
  const counts = { keep: 0, reject: 0, comment: 0 };
  for (const it of items) if (counts[it.verdict] !== undefined) counts[it.verdict] += 1;
  const lines = [];
  lines.push(`# Review ${r.batch ?? '?'}  (${n.createdAt ?? '?'})`);
  lines.push('');
  if (r.title) lines.push(`Batch: ${r.title}`);
  if (typeof r.summary === 'string' && r.summary.trim()) lines.push(`Summary: ${r.summary.trim().replace(/\s*\n\s*/g, ' / ')}`);
  if (Array.isArray(r.issues) && r.issues.length) lines.push(`Issues: ${r.issues.join(', ')}`);
  if (r.worker) lines.push(`Worker: ${r.worker}`);
  lines.push(`Verdicts: keep ${counts.keep} · reject ${counts.reject} · comment ${counts.comment}`);
  lines.push('');
  lines.push(`**Note:** ${typeof n.note === 'string' ? n.note : ''}`);
  lines.push('');
  lines.push('## Items');
  if (items.length === 0) lines.push('(none rated)');
  items.forEach((it, i) => {
    const text = typeof it.comment === 'string' && it.comment ? ` — "${it.comment}"` : '';
    lines.push(`${i + 1}. [${it.verdict}] ${it.name}${text}`);
    if (typeof it.marked === 'string' && it.marked) {
      const src = typeof it.markedSource === 'string' ? ` (batch copy: ${it.markedSource})` : '';
      lines.push(`   marked PNG: ${it.marked}${src}`);
    }
    const marks = Array.isArray(it.marks) ? it.marks : [];
    marks.forEach((m, j) => lines.push(`   ${j + 1}. ${describeReviewMark(m)}`));
  });
  lines.push('');
  return lines.join('\n');
}

// One review mark as "[kind] "text" at (u,v)"; arrow and box give both points, pen its start and size.
function describeReviewMark(m) {
  const mark = m && typeof m === 'object' ? m : {};
  const pts = Array.isArray(mark.pts) ? mark.pts : [];
  const fmt = (p) => `(${num(p && p[0], 3)},${num(p && p[1], 3)})`;
  let at = fmt(pts[0]);
  if ((mark.kind === 'arrow' || mark.kind === 'box') && pts.length >= 2) at = `${fmt(pts[0])} to ${fmt(pts[1])}`;
  if (mark.kind === 'pen') at = `${fmt(pts[0])} (${pts.length} pts)`;
  return `[${mark.kind ?? '?'}] "${typeof mark.text === 'string' ? mark.text : ''}" at ${at}`;
}

// note.md: agent-readable summary of one annotation (contract C4).
// "-> PART tank_L (local x -2.28 y -0.70 z 0.95, dist 6.4 m)" or '' when the probe names no part.
export function describeMarkPart(probe) {
  if (!probe || typeof probe !== 'object' || typeof probe.part !== 'string' || !probe.part) return '';
  const l = probe.local && typeof probe.local === 'object' ? probe.local : null;
  const xyz = l && [l.x, l.y, l.z].every(Number.isFinite)
    ? `local x ${l.x.toFixed(2)} y ${l.y.toFixed(2)} z ${l.z.toFixed(2)}`
    : 'local ?';
  const dist = probe.fromCamera && Number.isFinite(probe.fromCamera.distM)
    ? `, dist ${probe.fromCamera.distM < 1000 ? probe.fromCamera.distM.toFixed(1) + ' m' : formatDistance(probe.fromCamera.distM)}`
    : '';
  return `-> PART ${probe.part} (${xyz}${dist})`;
}

export function renderNoteMarkdown(noteJson) {
  const n = noteJson && typeof noteJson === 'object' ? noteJson : {};
  if (n.kind === 'review') return renderReviewMarkdown(n);
  const lines = [];
  lines.push(`# Annotation ${n.id ?? '?'}  (${n.createdAt ?? '?'})`);
  lines.push('');
  lines.push(`**Note:** ${typeof n.note === 'string' ? n.note : ''}`);
  lines.push('');

  const images = n.images || {};
  const imgParts = [];
  if (images.annotated) imgParts.push(`annotated ${images.annotated}`);
  if (images.raw) imgParts.push(`raw ${images.raw}`);
  if (imgParts.length) lines.push(`Images: ${imgParts.join(' · ')}`);

  const snap = n.camera && typeof n.camera === 'object' ? n.camera : {};
  const cam = { ...(snap.position || {}), fov: snap.fov, ...(n.view && typeof n.view === 'object' ? n.view : {}) };
  const camPos = [pick(cam, 'x'), pick(cam, 'y'), pick(cam, 'z')];
  const camHeading = pick(cam, 'heading', 'headingDeg');
  const camPitch = pick(cam, 'pitch', 'pitchDeg');
  const camFov = pick(cam, 'fov');
  const camLine = [
    `Camera: ${camPos.map((v) => num(v, 0)).join(',')} (m)`,
    `heading ${num(camHeading, 0)} / pitch ${num(camPitch, 0)} / fov ${num(camFov, 0)}`,
  ];
  const theater = pick(cam, 'theater') ?? pick(n.view || {}, 'theater') ?? pick(n.telemetry || {}, 'theater');
  if (theater !== undefined) camLine.push(`theater ${theater}`);
  if (n.view && n.view.freeCam) camLine.push('free cam');
  if (n.href) camLine.push(String(n.href));
  lines.push(camLine.join(' · '));

  // Which game screen was up (F8 on the menu/pause captures the DOM screen too).
  const screens = Array.isArray(n.screens) ? n.screens.filter(Boolean) : [];
  if (n.mode != null || screens.length) {
    const parts = [`Screen: mode ${n.mode ?? '?'}${n.paused ? ' (paused)' : ''}`];
    parts.push(screens.length ? `UI visible: ${screens.map((s) => '#' + s).join(', ')}` : 'no UI screen (3D view)');
    if (n.domCapture) parts.push(`DOM capture ${n.domCapture}`);
    lines.push(parts.join(' · '));
  }

  const tel = n.telemetry && typeof n.telemetry === 'object' ? n.telemetry : null;
  if (tel) {
    const jet = { ...tel, ...(tel.position || {}), ...(tel.jet && typeof tel.jet === 'object' ? tel.jet : {}) };
    const alt = pick(jet, 'altFt', 'alt');
    const kts = pick(jet, 'kts', 'knots');
    lines.push(
      `Jet: ${[pick(jet, 'x'), pick(jet, 'y'), pick(jet, 'z')].map((v) => num(v, 0)).join(',')} ` +
        `alt ${num(alt, 0)} ft / ${num(kts, 0)} kts`,
    );
  }

  lines.push('');
  lines.push('## Marks');
  const marks = Array.isArray(n.marks) ? n.marks : [];
  if (marks.length === 0) lines.push('(none)');
  marks.forEach((m, i) => {
    const mark = m && typeof m === 'object' ? m : {};
    const idx = Number.isFinite(mark.n) ? mark.n : i + 1;
    const anchor = mark.anchor || {};
    const screen = `screen (${num(anchor.u, 3)},${num(anchor.v, 3)})`;
    const el = mark.element && typeof mark.element === 'object' ? mark.element : null;
    if (el) {
      // Mark sits on a UI element: name it first; the world point behind is secondary.
      const ui = [el.id ? '#' + el.id : null, el.tag ? '<' + el.tag + '>' : null].filter(Boolean).join(' ');
      lines.push(`${idx}. [${mark.kind ?? 'pin'}] "${mark.label ?? ''}" at ${screen} -> UI ${ui} "${el.text ?? ''}"`);
      lines.push(`   (world behind: ${describeMarkWorld(mark.probe)})`);
    } else {
      lines.push(
        `${idx}. [${mark.kind ?? 'pin'}] "${mark.label ?? ''}" at ${screen} -> ${describeMarkWorld(mark.probe)}`,
      );
    }
    // Hangar marks: the jet model part under the mark (world_probe meshProbe).
    const partLine = describeMarkPart(mark.probe);
    if (partLine) lines.push(`   ${partLine}`);
  });
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------- save / read

// Validates the C4 body, writes <id>/ files, appends index.jsonl, updates latest.json.
export function saveAnnotation(root, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AnnotationError('expected a JSON object');
  }
  if (body.version !== 1) throw new AnnotationError('expected version === 1');
  if (typeof body.note !== 'string') throw new AnnotationError('note must be a string');
  if (!Array.isArray(body.marks)) throw new AnnotationError('marks must be an array');
  for (const key of ['annotatedPng', 'rawPng']) {
    if (body[key] !== undefined && body[key] !== null && typeof body[key] !== 'string') {
      throw new AnnotationError(`${key} must be a base64 string`);
    }
  }
  // extraFiles: [{name: 'file.png', buf: Buffer}] written next to note.json (plain file names only).
  const extraFiles = body.extraFiles === undefined || body.extraFiles === null ? [] : body.extraFiles;
  if (!Array.isArray(extraFiles)) throw new AnnotationError('extraFiles must be an array');
  for (const f of extraFiles) {
    if (!f || typeof f.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.png$/.test(f.name) || f.name.includes('..')) {
      throw new AnnotationError('extraFiles entries need a plain .png file name');
    }
    if (!Buffer.isBuffer(f.buf)) throw new AnnotationError(`extraFiles ${f.name} needs a Buffer`);
  }

  const base = annotationsDir(root);
  fs.mkdirSync(base, { recursive: true });

  // Pick an unused id (3 random chars can collide within the same second).
  let id;
  let dir;
  for (let attempt = 0; ; attempt++) {
    id = makeAnnotationId(new Date());
    dir = path.join(base, id);
    try {
      fs.mkdirSync(dir);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST' || attempt > 20) throw err;
    }
  }

  const createdAt = typeof body.createdAt === 'string' ? body.createdAt : new Date().toISOString();
  const images = { annotated: null, raw: null };
  const annotatedBuf = decodePng(body.annotatedPng);
  const rawBuf = decodePng(body.rawPng);
  if (annotatedBuf) {
    images.annotated = path.join(dir, 'annotated.png');
    fs.writeFileSync(images.annotated, annotatedBuf);
  }
  if (rawBuf) {
    images.raw = path.join(dir, 'raw.png');
    fs.writeFileSync(images.raw, rawBuf);
  }

  for (const f of extraFiles) fs.writeFileSync(path.join(dir, f.name), f.buf);

  const { annotatedPng, rawPng, extraFiles: _extra, ...rest } = body;
  void annotatedPng;
  void rawPng;
  void _extra;
  const noteJson = { ...rest, createdAt, id, dir, images };
  const noteMd = renderNoteMarkdown(noteJson);

  writeAtomic(path.join(dir, 'note.json'), JSON.stringify(noteJson, null, 2) + '\n');
  writeAtomic(path.join(dir, 'note.md'), noteMd);

  const indexEntry = {
    id,
    createdAt,
    note: body.note.slice(0, 200),
    marks: body.marks.length,
    dir,
  };
  fs.appendFileSync(path.join(base, 'index.jsonl'), JSON.stringify(indexEntry) + '\n', 'utf8');
  writeAtomic(path.join(base, 'latest.json'), JSON.stringify(noteJson, null, 2) + '\n');

  return { id, dir, noteJson };
}

// Parsed index.jsonl entries, oldest first. Bad lines are skipped.
export function listAnnotations(root) {
  const text = readIfExists(path.join(annotationsDir(root), 'index.jsonl'));
  if (!text) return [];
  const out = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (entry && typeof entry.id === 'string') out.push(entry);
    } catch {
      // skip malformed line
    }
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

function readDelivered(root) {
  const text = readIfExists(path.join(annotationsDir(root), '.delivered'));
  return text ? text.trim() : '';
}

// Entries whose id sorts after the last delivered id.
export function undeliveredAnnotations(root) {
  const delivered = readDelivered(root);
  return listAnnotations(root).filter((e) => e.id > delivered);
}

// Records the last id handed to the agent. Monotonic: never moves backwards.
export function markDelivered(root, id) {
  if (typeof id !== 'string' || !id) return;
  const current = readDelivered(root);
  if (current && current >= id) return;
  writeAtomic(path.join(annotationsDir(root), '.delivered'), id);
}

// ---------------------------------------------------------------- Vite plugin

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        done = true;
        reject(new AnnotationError('payload too large (40 MB cap)', 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(new AnnotationError('request stream failed', 500));
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

export function annotationsDevPlugin(options = {}) {
  const maxBytes = options.maxBytes || MAX_BODY_BYTES;
  return {
    name: 'falcon-annotations',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root || process.cwd();
      const logger = server.config.logger;

      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0];
        if (url === '/__dev/annotation' && req.method === 'POST') {
          handlePost(req, res);
          return;
        }
        if (url === '/__dev/annotations' && req.method === 'GET') {
          sendJson(res, 200, { ok: true, annotations: listAnnotations(root) });
          return;
        }
        next();
      });

      function sendJson(res, status, payload) {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(payload));
      }

      function handlePost(req, res) {
        readBody(req, maxBytes)
          .then((text) => {
            let parsed;
            try {
              parsed = JSON.parse(text);
            } catch (err) {
              throw new AnnotationError(`invalid JSON: ${err.message}`, 400);
            }
            const { id, dir } = saveAnnotation(root, parsed);
            const preview = String(parsed.note || '').replace(/\s+/g, ' ').slice(0, 80);
            if (logger && typeof logger.info === 'function') {
              logger.info(`[annotate] saved ${id}: ${preview}`);
            }
            sendJson(res, 200, { ok: true, id, dir });
          })
          .catch((err) => {
            const status = err instanceof AnnotationError ? err.status : 500;
            if (status === 413) req.destroy?.();
            sendJson(res, status, { ok: false, error: err && err.message ? err.message : 'save failed' });
          });
      }
    },
  };
}
