// Dev-only review page server: lists review batches (scripts/review/make_review.mjs output),
// serves their PNGs and stores Keep/Reject/Comment verdicts. Send writes <batch>/verdicts.json
// and files ONE annotation in the F8 inbox (.temp/annotations, kind: 'review').
// Wired in vite.config.js with apply: 'serve' only, so nothing here reaches the production bundle.
// Page: mcp/review/index.html + review.js + review.css, mounted at /__review/.
// POST /__review/notify {batch} broadcasts the HMR event 'falcon:review-ready'; notify_client.js
// (injected into the game page by transformIndexHtml, dev only) shows a "Review ready" banner.
// Batches and the inbox live in the MAIN checkout's .temp/ even when Vite runs from a worktree.
// Docs: docs/features/45-review-page.md.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { saveAnnotation } from '../annotations.mjs';

export const REVIEW_PREFIX = '/__review';
export const REVIEW_VERDICTS = ['keep', 'reject', 'comment'];
export const VERDICTS_FILE = 'verdicts.json';
const COMMENT_MAX = 2000;
const NOTE_MAX = 4000;
const ITEMS_MAX = 1000;
// Send body: JSON plus base64 marked PNGs (one 12 MB PNG is ~16 MB as base64).
const BODY_MAX = 24 * 1024 * 1024;
export const MARK_KINDS = ['pin', 'arrow', 'box', 'pen'];
// [min, max] point count per mark kind.
export const MARK_POINTS = { pin: [1, 1], arrow: [2, 2], box: [2, 2], pen: [1, 500] };
export const MARKS_MAX = 50;
export const MARK_TEXT_MAX = 500;
export const PNG_MAX = 12 * 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = HERE;
const PAGE_ASSETS = new Set(['index.html', 'review.js', 'review.css']);
export const REVIEW_EVENT = 'falcon:review-ready';
export const NOTIFY_CLIENT = path.join(HERE, 'notify_client.js');
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};
const SEG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

// Main checkout of the repo containing dir (a git worktree resolves to the checkout that owns
// it, like wt_finish.sh and shot.mjs's live lock). Falls back to dir when git is unavailable.
export function mainCheckoutRoot(dir = process.cwd()) {
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!common) return path.resolve(dir);
    return path.dirname(path.resolve(dir, common));
  } catch {
    return path.resolve(dir);
  }
}

// Review batch dir of a checkout root: <root>/.temp/review.
export function reviewDirOf(root) {
  return path.join(root, '.temp', 'review');
}

// One path segment: no slashes, no dots-only, no "..". Anything else is refused.
export function isSafeSegment(s) {
  return typeof s === 'string' && SEG_RE.test(s) && !s.includes('..');
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Batch summaries for the index page, newest first. Bad or missing manifests are skipped.
export function listBatches(outDir) {
  if (!isDir(outDir)) return [];
  const batches = [];
  for (const name of fs.readdirSync(outDir)) {
    if (!isSafeSegment(name)) continue;
    const dir = path.join(outDir, name);
    const m = readJson(path.join(dir, 'manifest.json'));
    if (!m || typeof m !== 'object') continue;
    batches.push({
      id: name,
      title: m.title || name,
      summary: typeof m.summary === 'string' ? m.summary : '',
      created: m.created || null,
      issues: Array.isArray(m.issues) ? m.issues : [],
      worker: m.worker || null,
      pairs: Array.isArray(m.pairs) ? m.pairs.length : 0,
      driftCount: Number(m.driftCount) || 0,
      maxMeanDiff: Number.isFinite(m.maxMeanDiff) ? m.maxMeanDiff : null,
      sent: isFile(path.join(dir, VERDICTS_FILE)),
    });
  }
  batches.sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : a.id < b.id ? 1 : -1));
  return batches;
}

// Manifest plus saved verdicts for one batch, or null when the batch does not exist.
export function readBatch(outDir, id) {
  if (!isSafeSegment(id)) return null;
  const dir = path.join(outDir, id);
  const manifest = readJson(path.join(dir, 'manifest.json'));
  if (!manifest || typeof manifest !== 'object') return null;
  return { manifest, verdicts: readJson(path.join(dir, VERDICTS_FILE)) };
}

// Resolves <outDir>/<id>/<rel>, where rel is one or two safe segments ending in .png or .json.
export function safeBatchFile(outDir, id, rel) {
  if (!isSafeSegment(id)) return null;
  const parts = String(rel).split('/');
  if (parts.length < 1 || parts.length > 2) return null;
  if (!parts.every(isSafeSegment)) return null;
  const ext = path.extname(parts[parts.length - 1]);
  if (ext !== '.png' && ext !== '.json') return null;
  const base = path.resolve(outDir, id);
  const full = path.resolve(base, ...parts);
  if (!full.startsWith(base + path.sep)) return null;
  return full;
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

const inUnit = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;

// Cleans one item's marks: [{kind, pts:[[u,v],...], text}]. Refuses anything outside the limits.
export function validateMarks(raw, name) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw httpError(400, `marks for ${name} must be an array`);
  if (raw.length > MARKS_MAX) throw httpError(400, `more than ${MARKS_MAX} marks on ${name}`);
  return raw.map((m, i) => {
    const where = `mark ${i + 1} on ${name}`;
    if (!m || typeof m !== 'object') throw httpError(400, `${where} must be an object`);
    if (!MARK_KINDS.includes(m.kind)) throw httpError(400, `${where}: kind must be one of ${MARK_KINDS.join(', ')}`);
    if (!Array.isArray(m.pts)) throw httpError(400, `${where}: pts must be an array`);
    const [lo, hi] = MARK_POINTS[m.kind];
    if (m.pts.length < lo || m.pts.length > hi) {
      const want = lo === hi ? `${lo}` : `${lo}-${hi}`;
      throw httpError(400, `${where}: ${m.kind} needs ${want} point(s), got ${m.pts.length}`);
    }
    const pts = m.pts.map((p, j) => {
      if (!Array.isArray(p) || p.length !== 2) throw httpError(400, `${where}: point ${j + 1} must be [u, v]`);
      if (!inUnit(p[0]) || !inUnit(p[1])) throw httpError(400, `${where}: point ${j + 1} outside 0..1`);
      return [p[0], p[1]];
    });
    const text = m.text === undefined || m.text === null ? '' : String(m.text);
    if (text.length > MARK_TEXT_MAX) throw httpError(400, `${where}: text longer than ${MARK_TEXT_MAX} characters`);
    return { kind: m.kind, pts, text };
  });
}

// Decodes a marked PNG (data URL or bare base64). Refuses non-PNG bytes and anything over PNG_MAX.
export function decodeMarkedPng(name, value) {
  if (typeof value !== 'string' || value.length === 0) throw httpError(400, `marked PNG for ${name} is missing`);
  const comma = value.indexOf(',');
  const b64 = value.startsWith('data:') && comma >= 0 ? value.slice(comma + 1) : value;
  if (b64.length > Math.ceil(PNG_MAX / 3) * 4) throw httpError(413, `marked PNG for ${name} larger than 12 MB`);
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > PNG_MAX) throw httpError(413, `marked PNG for ${name} larger than 12 MB`);
  if (buf.length < PNG_SIG.length || !buf.subarray(0, PNG_SIG.length).equals(PNG_SIG)) {
    throw httpError(400, `marked PNG for ${name} is not a PNG`);
  }
  return buf;
}

// Batch file stem for an item: "b.png" -> "b" (files become marked/b.png, marked_b.png).
function stemOf(name) {
  return name.replace(/\.png$/i, '');
}

// Validates a verdict body against the batch manifest. Returns the cleaned payload.
// Each item carries marks (cleaned) and png (decoded marked PNG Buffer, or null without marks).
export function validateVerdicts(manifest, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'body must be an object');
  const note = body.note === undefined || body.note === null ? '' : String(body.note);
  if (note.length > NOTE_MAX) throw httpError(400, `note longer than ${NOTE_MAX} characters`);
  const items = Array.isArray(body.items) ? body.items : null;
  if (!items) throw httpError(400, 'items must be an array');
  if (items.length > ITEMS_MAX) throw httpError(400, `more than ${ITEMS_MAX} items`);
  const known = new Set([
    ...(manifest.pairs || []).map((p) => p.name),
    ...(manifest.golden || []).map((g) => g.name),
  ]);
  const seen = new Set();
  const clean = [];
  for (const it of items) {
    if (!it || typeof it !== 'object') throw httpError(400, 'each item must be an object');
    if (typeof it.name !== 'string' || !known.has(it.name)) throw httpError(400, `unknown item: ${it.name}`);
    if (seen.has(it.name)) throw httpError(400, `duplicate item: ${it.name}`);
    seen.add(it.name);
    if (!REVIEW_VERDICTS.includes(it.verdict)) {
      throw httpError(400, `verdict must be one of ${REVIEW_VERDICTS.join(', ')}`);
    }
    const comment = it.comment === undefined || it.comment === null ? '' : String(it.comment);
    if (comment.length > COMMENT_MAX) throw httpError(400, `comment longer than ${COMMENT_MAX} characters`);
    const marks = validateMarks(it.marks, it.name);
    let png = null;
    if (marks.length > 0) {
      if (!isSafeSegment(stemOf(it.name))) throw httpError(400, `item name cannot name a file: ${it.name}`);
      png = decodeMarkedPng(it.name, it.markedPng);
    }
    clean.push({ name: it.name, verdict: it.verdict, comment, marks, png });
  }
  if (clean.length === 0 && note.trim() === '') throw httpError(400, 'nothing to send: rate an item or write a note');
  return { note, items: clean };
}

// Saves verdicts.json and files one review annotation in the inbox.
export function applyReview(root, outDir, id, body) {
  const read = readBatch(outDir, id);
  if (!read) throw httpError(404, 'unknown batch');
  const { manifest } = read;
  const { note, items } = validateVerdicts(manifest, body);
  const createdAt = new Date().toISOString();
  const batchDir = path.join(outDir, id);
  // Marked items: <batch>/marked/<stem>.png, plus a copy filed with the inbox annotation.
  const extraFiles = [];
  const recItems = items.map((it) => {
    const rec = { name: it.name, verdict: it.verdict, comment: it.comment, marks: it.marks };
    if (it.marks.length > 0) {
      const stem = stemOf(it.name);
      rec.marked = `marked/${stem}.png`;
      writeAtomic(path.join(batchDir, rec.marked), it.png);
      extraFiles.push({ name: `marked_${stem}.png`, buf: it.png });
    }
    return rec;
  });
  const record = { version: 1, batch: id, updated: createdAt, note, items: recItems };
  writeAtomic(path.join(batchDir, VERDICTS_FILE), `${JSON.stringify(record, null, 2)}\n`);
  // The inbox note names the inbox copy and the batch copy of each marked PNG.
  const noteItems = recItems.map((rec) =>
    rec.marked
      ? { ...rec, marked: `marked_${stemOf(rec.name)}.png`, markedSource: path.join(batchDir, rec.marked) }
      : rec,
  );
  const saved = saveAnnotation(root, {
    version: 1,
    kind: 'review',
    note: note.trim() || `Review of ${id}: ${items.length} rated`,
    marks: [],
    createdAt,
    extraFiles,
    review: {
      batch: id,
      title: manifest.title || id,
      issues: Array.isArray(manifest.issues) ? manifest.issues : [],
      worker: manifest.worker || null,
      summary: typeof manifest.summary === 'string' ? manifest.summary : '',
      items: noteItems,
    },
  });
  return {
    id: saved.id,
    dir: saved.dir,
    batch: id,
    items: items.length,
    marked: extraFiles.length,
    notes: note.length > 0,
  };
}

// Broadcasts 'falcon:review-ready' for an existing batch to every connected page.
// ws is Vite's server.ws (anything with send()). Returns { batch, title, url, clients }.
export function notifyReview(ws, outDir, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'body must be an object');
  const batch = body.batch;
  if (!isSafeSegment(batch)) throw httpError(400, 'batch must be a batch id');
  const read = readBatch(outDir, batch);
  if (!read) throw httpError(404, `unknown batch: ${batch}`);
  if (!ws || typeof ws.send !== 'function') throw httpError(503, 'no HMR websocket on this server');
  const title = String(read.manifest.title || batch);
  const url = `${REVIEW_PREFIX}/${encodeURIComponent(batch)}`;
  ws.send({ type: 'custom', event: REVIEW_EVENT, data: { batch, title, url } });
  const clients = ws.clients && typeof ws.clients.size === 'number' ? ws.clients.size : null;
  return { batch, title, url, clients };
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(text);
}

function serveFile(res, full) {
  res.statusCode = 200;
  res.setHeader('Content-Type', CONTENT_TYPES[path.extname(full)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(full).pipe(res);
}

function serveAsset(res, pageDir, name) {
  const full = path.join(pageDir, name);
  if (!isFile(full)) return sendText(res, 404, 'not found');
  return serveFile(res, full);
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (c) => {
      bytes += c.length;
      if (bytes > max) {
        reject(httpError(413, 'body too large'));
        req.destroy?.();
        return;
      }
      chunks.push(c);
    });
    req.on('error', () => reject(httpError(400, 'request stream failed')));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

// Connect-style middleware for the /__review routes. root is where review annotations are
// filed (<root>/.temp/annotations); getWs returns the HMR websocket used by /notify.
export function createReviewMiddleware({ outDir, root = process.cwd(), pageDir = PAGE_DIR, getWs = () => null }) {
  return function reviewMiddleware(req, res, next) {
    const url = (req.url || '').split('?')[0];
    if (url !== REVIEW_PREFIX && !url.startsWith(`${REVIEW_PREFIX}/`)) return next();
    const method = req.method || 'GET';
    const rest = url.slice(REVIEW_PREFIX.length); // '' or '/...'

    if (rest === '') {
      res.statusCode = 301;
      res.setHeader('Location', `${REVIEW_PREFIX}/`);
      res.end();
      return;
    }
    const isSend = method === 'POST' && rest.startsWith('/api/send/');
    const isNotify = method === 'POST' && rest === '/notify';
    if (method !== 'GET' && method !== 'HEAD' && !isSend && !isNotify) return sendText(res, 405, 'method not allowed');

    if (isNotify) {
      readBody(req, 16 * 1024)
        .then((text) => {
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            throw httpError(400, 'invalid JSON');
          }
          sendJson(res, 200, { ok: true, ...notifyReview(getWs(), outDir, body) });
        })
        .catch((err) => sendJson(res, err.status || 500, { ok: false, error: err.message || 'notify failed' }));
      return;
    }
    if (rest === '/notify') return sendText(res, 405, 'POST only');

    if (rest === '/') return serveAsset(res, pageDir, 'index.html');
    if (rest.startsWith('/') && PAGE_ASSETS.has(rest.slice(1))) return serveAsset(res, pageDir, rest.slice(1));
    // /__review/<batch>: same page shell; review.js reads the batch id from the path.
    if (rest.startsWith('/') && !rest.slice(1).includes('/') && isSafeSegment(rest.slice(1))) {
      return serveAsset(res, pageDir, 'index.html');
    }

    if (rest === '/api/batches') {
      try {
        return sendJson(res, 200, { ok: true, batches: listBatches(outDir) });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (rest.startsWith('/api/batch/')) {
      let id;
      try {
        id = decodeURIComponent(rest.slice('/api/batch/'.length));
      } catch {
        return sendJson(res, 400, { ok: false, error: 'bad encoding' });
      }
      const read = readBatch(outDir, id);
      if (!read) return sendJson(res, 404, { ok: false, error: 'unknown batch' });
      return sendJson(res, 200, { ok: true, ...read });
    }

    if (isSend) {
      let id;
      try {
        id = decodeURIComponent(rest.slice('/api/send/'.length));
      } catch {
        return sendJson(res, 400, { ok: false, error: 'bad encoding' });
      }
      readBody(req, BODY_MAX)
        .then((text) => {
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            throw httpError(400, 'invalid JSON');
          }
          const out = applyReview(root, outDir, id, body);
          sendJson(res, 200, { ok: true, ...out });
        })
        .catch((err) => {
          sendJson(res, err.status || 500, { ok: false, error: err.message || 'send failed' });
        });
      return;
    }

    if (rest.startsWith('/file/')) {
      const tail = rest.slice('/file/'.length);
      const slash = tail.indexOf('/');
      if (slash < 0) return sendText(res, 404, 'not found');
      let id;
      let rel;
      try {
        id = decodeURIComponent(tail.slice(0, slash));
        rel = decodeURIComponent(tail.slice(slash + 1));
      } catch {
        return sendText(res, 400, 'bad encoding');
      }
      const full = safeBatchFile(outDir, id, rel);
      if (!full) return sendText(res, 400, 'refused path');
      if (!isFile(full)) return sendText(res, 404, 'not found');
      return serveFile(res, full);
    }

    return sendText(res, 404, 'not found');
  };
}

// URL under which Vite serves (and HMR-transforms) the banner client for a server root.
export function notifyClientUrl(serverRoot, clientFile = NOTIFY_CLIENT) {
  const rel = path.relative(serverRoot, clientFile);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return `/${rel.split(path.sep).join('/')}`;
  return `/@fs/${clientFile.split(path.sep).join('/').replace(/^\/+/, '')}`;
}

// transformIndexHtml tags: the banner client goes into game pages, never into /__* tool pages.
export function bannerTags(serverRoot, pagePath = '/') {
  if (String(pagePath || '/').startsWith('/__')) return [];
  return [{ tag: 'script', attrs: { type: 'module', src: notifyClientUrl(serverRoot) }, injectTo: 'body' }];
}

// Vite plugin (dev server only).
//   options.root    checkout whose .temp/ holds batches + inbox (default: the MAIN checkout of
//                   the server root, so a worktree's dev server still feeds annot_wait on main)
//   options.outDir  batch dir override (default <root>/.temp/review)
export function reviewDevPlugin(options = {}) {
  let serverRoot = process.cwd();
  return {
    name: 'falcon-review',
    apply: 'serve',
    configResolved(config) {
      serverRoot = config.root || process.cwd();
    },
    configureServer(server) {
      serverRoot = server.config.root || serverRoot;
      const root = options.root ? path.resolve(serverRoot, options.root) : mainCheckoutRoot(serverRoot);
      const outDir = options.outDir ? path.resolve(serverRoot, options.outDir) : reviewDirOf(root);
      server.middlewares.use(createReviewMiddleware({ outDir, root, getWs: () => server.ws }));
    },
    transformIndexHtml: {
      order: 'pre',
      handler(_html, ctx) {
        return bannerTags(serverRoot, ctx && ctx.path);
      },
    },
  };
}
