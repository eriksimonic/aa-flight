// Dev-only Texture Lab: lists texgen runs, serves their files and stores tile ratings.
// Wired in vite.config.js with apply: 'serve' only, so nothing here reaches the production bundle.
// Page: mcp/texlab/index.html + texlab.js + texlab.css, mounted at /__texlab/.
// Docs: docs/features/43-local-texture-generation.md ("Assessing tiles: Texture Lab").

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TEXLAB_PREFIX = '/__texlab';
export const RATINGS_FILE = 'ratings.json';
export const RATINGS = ['keep', 'maybe', 'reject'];
const NOTE_MAX = 2000;
const BODY_MAX = 64 * 1024;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.join(HERE, 'texlab');
const PAGE_ASSETS = new Set(['index.html', 'texlab.js', 'texlab.css']);
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};
const RUN_RE = /^(\d{8}-\d{6})_([A-Za-z0-9_.-]+)$/;
const SEG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const TILE_RE = /^([A-Za-z0-9_.-]+)_s(\d+)\.png$/;

// Output root: $TEXLAB_DIR, else <root>/.temp/texgen/out, else the main checkout's
// .temp/texgen/out (a git worktree has no .temp of its own, and texgen writes to the main repo).
export function resolveTexOutDir(root, env = process.env) {
  if (env.TEXLAB_DIR) return path.resolve(root, env.TEXLAB_DIR);
  const local = path.join(root, '.temp', 'texgen', 'out');
  if (fs.existsSync(local)) return local;
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const gitDir = path.resolve(root, common);
    return path.join(path.dirname(gitDir), '.temp', 'texgen', 'out');
  } catch {
    return local;
  }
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

export function scaleFromPrompt(prompt) {
  const m = /covering\s+(\d+(?:\.\d+)?)\s*m\s*x\s*(\d+(?:\.\d+)?)\s*m/i.exec(String(prompt || ''));
  return m ? Number(m[1]) : null;
}

export function readRatings(outDir) {
  const data = readJson(path.join(outDir, RATINGS_FILE));
  const ratings = data && typeof data.ratings === 'object' && data.ratings ? data.ratings : {};
  return { version: 1, ratings };
}

export function listRuns(outDir) {
  const runs = [];
  if (!isDir(outDir)) return { outDir: path.basename(outDir), runs };
  const ratings = readRatings(outDir).ratings;
  for (const name of fs.readdirSync(outDir)) {
    const m = RUN_RE.exec(name);
    if (!m) continue;
    const dir = path.join(outDir, name);
    if (!isDir(dir)) continue;
    let contactSheet = null;
    const tiles = [];
    for (const f of fs.readdirSync(dir).sort()) {
      if (f === 'contact_sheet.png') contactSheet = f;
      const t = TILE_RE.exec(f);
      if (!t) continue;
      const base = f.slice(0, -4);
      const meta = readJson(path.join(dir, `${base}.json`));
      const file512 = isFile(path.join(dir, `${base}_512.png`)) ? `${base}_512.png` : null;
      const r = ratings[`${name}/${f}`] || null;
      tiles.push({
        file: f,
        file512,
        meta,
        preset: (meta && meta.preset) || t[1],
        seed: meta && Number.isFinite(meta.seed) ? meta.seed : Number(t[2]),
        scaleM: scaleFromPrompt(meta && meta.prompt),
        rating: r && RATINGS.includes(r.rating) ? r.rating : null,
        note: r && typeof r.note === 'string' ? r.note : '',
      });
    }
    runs.push({ run: name, timestamp: m[1], preset: m[2], contactSheet, tiles });
  }
  runs.sort((a, b) => (a.run < b.run ? 1 : a.run > b.run ? -1 : 0));
  return { outDir: path.basename(outDir), runs };
}

// Resolves <outDir>/<run>/<name>, refusing anything that could leave outDir.
export function safeFilePath(outDir, run, name) {
  if (!isSafeSegment(run) || !isSafeSegment(name)) return null;
  const ext = path.extname(name);
  if (ext !== '.png' && ext !== '.json') return null;
  const base = path.resolve(outDir);
  const full = path.resolve(base, run, name);
  if (!full.startsWith(base + path.sep)) return null;
  if (path.dirname(full) !== path.join(base, run)) return null;
  return full;
}

function writeRatingsAtomic(outDir, data) {
  const file = path.join(outDir, RATINGS_FILE);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function applyRating(outDir, body) {
  if (!body || typeof body !== 'object') throw httpError(400, 'body must be an object');
  const { run, file, rating } = body;
  const note = body.note === undefined || body.note === null ? '' : String(body.note);
  if (!isSafeSegment(run) || !RUN_RE.test(run) || !isDir(path.join(outDir, run))) {
    throw httpError(400, 'unknown run');
  }
  if (!TILE_RE.test(file) || !isFile(path.join(outDir, run, file))) {
    throw httpError(400, 'unknown tile file');
  }
  if (!RATINGS.includes(rating)) throw httpError(400, `rating must be one of ${RATINGS.join(', ')}`);
  if (note.length > NOTE_MAX) throw httpError(400, `note longer than ${NOTE_MAX} characters`);
  const data = readRatings(outDir);
  const key = `${run}/${file}`;
  data.ratings[key] = { rating, note, updated: new Date().toISOString() };
  writeRatingsAtomic(outDir, data);
  return { key, rating, note };
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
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

function serveFile(res, full) {
  const ext = path.extname(full);
  res.statusCode = 200;
  res.setHeader('Content-Type', CONTENT_TYPES[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(full).pipe(res);
}

// Returns a connect-style middleware for the /__texlab routes.
export function createTexLabMiddleware({ outDir, pageDir = PAGE_DIR }) {
  return function texLabMiddleware(req, res, next) {
    const url = (req.url || '').split('?')[0];
    if (url !== TEXLAB_PREFIX && !url.startsWith(`${TEXLAB_PREFIX}/`)) return next();
    const method = req.method || 'GET';
    const rest = url.slice(TEXLAB_PREFIX.length); // '' or '/...'

    if (rest === '') {
      res.statusCode = 301;
      res.setHeader('Location', `${TEXLAB_PREFIX}/`);
      res.end();
      return;
    }
    if (method !== 'GET' && method !== 'HEAD' && !(method === 'POST' && rest === '/api/rate')) {
      return sendText(res, 405, 'method not allowed');
    }

    if (rest === '/') return serveAsset(res, pageDir, 'index.html');
    if (rest.startsWith('/') && PAGE_ASSETS.has(rest.slice(1))) return serveAsset(res, pageDir, rest.slice(1));

    if (rest === '/api/runs') {
      try {
        return sendJson(res, 200, { ok: true, ...listRuns(outDir) });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (rest === '/api/rate') {
      readBody(req, BODY_MAX)
        .then((text) => {
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            throw httpError(400, 'invalid JSON');
          }
          const out = applyRating(outDir, body);
          sendJson(res, 200, { ok: true, ...out });
        })
        .catch((err) => {
          const status = err.status || 500;
          sendJson(res, status, { ok: false, error: err.message || 'rate failed' });
        });
      return;
    }

    if (rest.startsWith('/file/')) {
      const parts = rest.slice('/file/'.length).split('/');
      if (parts.length !== 2) return sendText(res, 404, 'not found');
      let run;
      let name;
      try {
        run = decodeURIComponent(parts[0]);
        name = decodeURIComponent(parts[1]);
      } catch {
        return sendText(res, 400, 'bad encoding');
      }
      const full = safeFilePath(outDir, run, name);
      if (!full) return sendText(res, 400, 'refused path');
      if (!isFile(full)) return sendText(res, 404, 'not found');
      return serveFile(res, full);
    }

    return sendText(res, 404, 'not found');
  };
}

function serveAsset(res, pageDir, name) {
  const full = path.join(pageDir, name);
  if (!isFile(full)) return sendText(res, 404, 'not found');
  return serveFile(res, full);
}

// Vite plugin (dev server only). options.outDir overrides the resolved output root.
export function texLabDevPlugin(options = {}) {
  return {
    name: 'falcon-texlab',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root || process.cwd();
      const outDir = options.outDir ? path.resolve(root, options.outDir) : resolveTexOutDir(root);
      server.middlewares.use(createTexLabMiddleware({ outDir }));
    },
  };
}
