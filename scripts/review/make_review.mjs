#!/usr/bin/env node
// Builds one review batch for the /__review/ page: before/after PNG pairs, optional diff
// images, per-pair mean diff (via scripts/img_diff.py) and golden drift checks.
//
// Usage:
//   node scripts/review/make_review.mjs --before DIR --after DIR --title "what is reviewed"
//     [--summary "1-3 lines: what changed, what to judge"] [--hints hints.json]
//     [--issues I-A52,I-A51] [--worker NAME] [--diff] [--out DIR]
//     [--golden scripts/shots/golden.json | none] [--drift-threshold 0.5]
//     [--open] [--open-browser] [--url http://127.0.0.1:5173/]
//
//   --hints   JSON {viewName: "what to look at in this view"} (name with or without .png)
//   --out     default <MAIN checkout>/.temp/review/<YYYYMMDD-HHMMSS>-<title-slug>
//   --open    POST <url>__review/notify {batch}: every open game tab shows "Review ready: <title>"
//   --open-browser  xdg-open <url>__review/<batch> (with --open: only if no tab was notified)
//
// Output (self-contained, copied, so it survives the source dirs being cleaned):
//   <out>/manifest.json   title, summary, hints, pairs, only-in lists, golden results, MAX_MEAN_DIFF
//   <out>/before/ <out>/after/ <out>/golden/ <out>/diff/ (with --diff)
// The page reads <main>/.temp/review/<batch>/manifest.json. See docs/features/45-review-page.md.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mainCheckoutRoot, reviewDirOf } from '../../mcp/review/plugin.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
const IMG_DIFF = path.join(REPO_ROOT, 'scripts', 'img_diff.py');
export const DEFAULT_GOLDEN = path.join(REPO_ROOT, 'scripts', 'shots', 'golden.json');
export const DEFAULT_DRIFT = 0.5;
// Localised golden drift: flag when more than LOCAL_PCT % of pixels change by more than LOCAL_THRESHOLD/255.
export const LOCAL_THRESHOLD = 24;
export const LOCAL_PCT = 0.5;
export const DEFAULT_URL = 'http://127.0.0.1:5173/';
const ROW_RE = /^(\S+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+([\d.]+)%\s+(\d+x\d+)\s*$/;
const MISMATCH_RE = /^(\S+)\s+SIZE MISMATCH/;
const ERROR_RE = /^(\S+)\s+ERROR/;
const MAX_RE = /^MAX_MEAN_DIFF=(\S+)\s*$/m;

// Parses img_diff.py stdout into { rows, mismatch, error, maxMean }.
export function parseImgDiff(stdout) {
  const rows = new Map();
  const mismatch = new Set();
  const error = new Set();
  for (const line of String(stdout).split('\n')) {
    let m = ROW_RE.exec(line);
    if (m) {
      rows.set(m[1], {
        meanAll: Number(m[5]),
        maxDiff: Number(m[6]),
        pctChanged: Number(m[7]),
        size: m[8],
      });
      continue;
    }
    m = MISMATCH_RE.exec(line);
    if (m) mismatch.add(m[1]);
    m = ERROR_RE.exec(line);
    if (m) error.add(m[1]);
  }
  const mx = MAX_RE.exec(String(stdout));
  const maxMean = mx && mx[1] !== 'nan' ? Number(mx[1]) : null;
  return { rows, mismatch, error, maxMean };
}

// Runs img_diff.py on two directories of same-named PNGs. threshold = "changed pixel" cutoff
// (img_diff default 12). Returns parsed results.
export function runImgDiff(dirA, dirB, diffOut = null, threshold = null) {
  const args = ['-I', IMG_DIFF, dirA, dirB];
  if (diffOut) args.push('--out', diffOut);
  if (threshold !== null) args.push('--threshold', String(threshold));
  const r = spawnSync('python3', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`img_diff.py failed (exit ${r.status}): ${r.stderr || r.stdout}`);
  return parseImgDiff(r.stdout);
}

// Batch dir of the MAIN checkout (a worktree's batches must still reach the user's dev server).
export function defaultReviewDir() {
  return reviewDirOf(mainCheckoutRoot(REPO_ROOT));
}

// Batch id from a title: <YYYYMMDD-HHMMSS>-<slug>.
export function batchIdFor(title, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const slug = String(title || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug ? `${stamp}-${slug}` : stamp;
}

// Reads a hints file {viewName: hint}; keys may carry .png. Returns a plain {name: hint} map.
export function readHints(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('--hints must be a JSON object {view: hint}');
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') throw new Error(`--hints: hint for ${k} must be a string`);
    out[k.replace(/\.png$/i, '')] = v.trim();
  }
  return out;
}

// Resolves a repo-relative path in this checkout, then in the main checkout.
export function resolveRepoFile(rel) {
  for (const base of [REPO_ROOT, mainCheckoutRoot(REPO_ROOT)]) {
    const p = path.join(base, rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function listPngs(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.png') && fs.statSync(path.join(dir, f)).isFile())
    .sort();
}

function copyPngs(srcDir, names, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const n of names) fs.copyFileSync(path.join(srcDir, n), path.join(dstDir, n));
}

function requireDir(label, dir) {
  if (!dir) throw new Error(`--${label} is required`);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`--${label} is not a directory: ${dir}`);
}

export function buildReview(opts) {
  const {
    before,
    after,
    out,
    title = null,
    summary = '',
    hints = {},
    issues = [],
    worker = null,
    diff = false,
    golden = DEFAULT_GOLDEN,
    driftThreshold = DEFAULT_DRIFT,
  } = opts;
  requireDir('before', before);
  requireDir('after', after);
  if (!out) throw new Error('--out is required');
  if (typeof title !== 'string' || !title.trim()) throw new Error('--title is required (say what is being reviewed)');
  if (!Number.isFinite(driftThreshold) || driftThreshold < 0) throw new Error('--drift-threshold must be >= 0');
  const hintOf = (file) => {
    const h = hints && hints[file.replace(/\.png$/i, '')];
    return typeof h === 'string' && h ? h : null;
  };

  const outDir = path.resolve(out);
  const id = path.basename(outDir);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const bNames = listPngs(before);
  const aNames = listPngs(after);
  const common = bNames.filter((n) => aNames.includes(n));
  const onlyBefore = bNames.filter((n) => !aNames.includes(n));
  const onlyAfter = aNames.filter((n) => !bNames.includes(n));

  copyPngs(before, bNames, path.join(outDir, 'before'));
  copyPngs(after, aNames, path.join(outDir, 'after'));

  const diffDir = diff ? path.join(outDir, 'diff') : null;
  const pairRes = common.length
    ? runImgDiff(path.join(outDir, 'before'), path.join(outDir, 'after'), diffDir)
    : { rows: new Map(), mismatch: new Set(), error: new Set(), maxMean: null };

  const pairs = common.map((name) => {
    const row = pairRes.rows.get(name);
    let status = 'ok';
    if (pairRes.mismatch.has(name)) status = 'size-mismatch';
    else if (pairRes.error.has(name)) status = 'error';
    return {
      name,
      before: `before/${name}`,
      after: `after/${name}`,
      diff: diff && row ? `diff/${name}` : null,
      meanAll: row ? row.meanAll : null,
      maxDiff: row ? row.maxDiff : null,
      pctChanged: row ? row.pctChanged : null,
      size: row ? row.size : null,
      hint: hintOf(name),
      status,
    };
  });

  // Golden drift: the approved reference (raw.png of the source annotation) vs this batch's after/.
  // Drift = mean diff over driftThreshold OR more than LOCAL_PCT % of pixels off by > LOCAL_THRESHOLD/255.
  const goldenViews = golden && golden !== 'none' ? JSON.parse(fs.readFileSync(golden, 'utf8')).views || [] : [];
  const goldenEntries = [];
  const toCompare = [];
  fs.mkdirSync(path.join(outDir, 'golden'), { recursive: true });
  for (const v of goldenViews) {
    const file = `${v.name}.png`;
    const entry = {
      name: v.name,
      quote: v.quote || '',
      source: v.source || null,
      hint: hintOf(file),
      reference: null,
      meanAll: null,
      pctOver: null,
      meanDrift: false,
      localDrift: false,
      drift: false,
      status: 'ok',
    };
    goldenEntries.push(entry);
    if (!aNames.includes(file)) {
      entry.status = 'missing-after';
      continue;
    }
    const ref = v.source ? resolveRepoFile(path.join(v.source, 'raw.png')) : null;
    if (!ref) {
      entry.status = 'no-reference';
      continue;
    }
    fs.copyFileSync(ref, path.join(outDir, 'golden', file));
    entry.reference = `golden/${file}`;
    toCompare.push(entry);
  }
  if (toCompare.length) {
    const gRes = runImgDiff(path.join(outDir, 'golden'), path.join(outDir, 'after'), null, LOCAL_THRESHOLD);
    for (const entry of toCompare) {
      const file = `${entry.name}.png`;
      const row = gRes.rows.get(file);
      if (!row) {
        entry.status = gRes.mismatch.has(file) ? 'size-mismatch' : 'error';
        continue;
      }
      entry.meanAll = row.meanAll;
      entry.pctOver = row.pctChanged;
      entry.meanDrift = row.meanAll > driftThreshold;
      entry.localDrift = row.pctChanged > LOCAL_PCT;
      entry.drift = entry.meanDrift || entry.localDrift;
      entry.status = entry.drift ? 'drift' : 'ok';
    }
  }

  const manifest = {
    version: 1,
    id,
    title: title.trim(),
    summary: String(summary || '').trim(),
    hints: hints || {},
    issues: issues.filter(Boolean),
    worker,
    created: new Date().toISOString(),
    source: { before: path.resolve(before), after: path.resolve(after) },
    diff: Boolean(diff),
    pairs,
    onlyBefore,
    onlyAfter,
    maxMeanDiff: pairRes.maxMean,
    driftThreshold,
    localThreshold: LOCAL_THRESHOLD,
    localPct: LOCAL_PCT,
    golden: goldenEntries,
    driftCount: goldenEntries.filter((g) => g.drift).length,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

const USAGE =
  'usage: make_review.mjs --before DIR --after DIR --title TEXT [--summary TEXT] [--hints FILE.json]\n' +
  '  [--issues I-1,I-2] [--worker W] [--diff] [--out DIR] [--golden FILE|none] [--drift-threshold N]\n' +
  '  [--open] [--open-browser] [--url http://127.0.0.1:5173/]';

export function parseArgs(argv) {
  const o = {
    issues: [],
    diff: false,
    golden: DEFAULT_GOLDEN,
    driftThreshold: DEFAULT_DRIFT,
    summary: '',
    hints: {},
    open: false,
    openBrowser: false,
    url: DEFAULT_URL,
  };
  const need = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--before': o.before = need(i++, a); break;
      case '--after': o.after = need(i++, a); break;
      case '--out': o.out = need(i++, a); break;
      case '--title': o.title = need(i++, a); break;
      case '--summary': o.summary = need(i++, a); break;
      case '--hints': o.hints = readHints(need(i++, a)); break;
      case '--issues': o.issues = need(i++, a).split(',').map((s) => s.trim()); break;
      case '--worker': o.worker = need(i++, a); break;
      case '--diff': o.diff = true; break;
      case '--golden': {
        const v = need(i++, a);
        o.golden = v === 'none' ? 'none' : path.resolve(v);
        break;
      }
      case '--drift-threshold': o.driftThreshold = Number(need(i++, a)); break;
      case '--open': o.open = true; break;
      case '--open-browser': o.openBrowser = true; break;
      case '--url': o.url = need(i++, a); break;
      case '--help':
      case '-h':
        console.log(USAGE);
        process.exit(0);
      default:
        throw new Error(`unknown argument: ${a}`);
    }
  }
  if (!o.title || !String(o.title).trim()) throw new Error(`--title is required (say what is being reviewed)\n${USAGE}`);
  if (!o.out) o.out = path.join(defaultReviewDir(), batchIdFor(o.title));
  if (!o.url.endsWith('/')) o.url += '/';
  return o;
}

// POST <url>__review/notify {batch}. Resolves to the server's JSON reply; throws on HTTP/network errors.
export async function notifyServer(url, batch) {
  const res = await fetch(new URL('__review/notify', url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch }),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !body || !body.ok) throw new Error(`notify ${res.status}: ${(body && body.error) || res.statusText}`);
  return body;
}

function openBrowser(pageUrl) {
  const child = spawn('xdg-open', [pageUrl], { stdio: 'ignore', detached: true });
  child.on('error', (err) => console.error(`xdg-open failed: ${err.message}`));
  child.unref();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const m = buildReview(opts);
  for (const p of m.pairs) {
    const mean = p.meanAll === null ? 'n/a' : p.meanAll.toFixed(3);
    console.log(`pair  ${p.name.padEnd(32)} meanAll=${mean} status=${p.status}`);
  }
  for (const g of m.golden) {
    const mean = g.meanAll === null ? 'n/a' : g.meanAll.toFixed(3);
    const pct = g.pctOver === null ? 'n/a' : `${g.pctOver.toFixed(2)}%`;
    console.log(`golden ${g.name.padEnd(31)} meanAll=${mean} px>${m.localThreshold}=${pct} status=${g.status}`);
  }
  for (const n of m.onlyBefore) console.log(`only in before: ${n}`);
  for (const n of m.onlyAfter) console.log(`only in after: ${n}`);
  console.log(`MAX_MEAN_DIFF=${m.maxMeanDiff === null ? 'nan' : m.maxMeanDiff.toFixed(4)} drift=${m.driftCount}`);
  const outDir = path.resolve(opts.out);
  console.log(`wrote ${path.join(outDir, 'manifest.json')}`);
  const pageUrl = new URL(`__review/${encodeURIComponent(m.id)}`, opts.url).href;
  console.log(`REVIEW_URL=${pageUrl}`);

  if (!opts.open && !opts.openBrowser) return;
  if (path.dirname(outDir) !== defaultReviewDir()) {
    console.warn(`warning: ${outDir} is not in ${defaultReviewDir()}; the dev server will not find this batch`);
  }
  let notified = 0;
  if (opts.open) {
    try {
      const r = await notifyServer(opts.url, m.id);
      notified = typeof r.clients === 'number' ? r.clients : 1;
      console.log(`notified ${opts.url} (clients=${r.clients === null ? '?' : r.clients}): "${r.title}"`);
    } catch (err) {
      console.error(`notify failed: ${err.message}`);
    }
  }
  if (opts.openBrowser && (!opts.open || notified === 0)) {
    console.log(`xdg-open ${pageUrl}`);
    openBrowser(pageUrl);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`make_review: ${err.message}`);
    process.exit(1);
  });
}
