// Texture Lab (mcp/texlab.mjs) server checks: run listing, path safety, rating writes, routes.
// Fixtures live in .temp/texlab_test/ (gitignored), never /tmp.
// Run: node tests/texlab_test.mjs

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  createTexLabMiddleware,
  applyRating,
  listRuns,
  safeFilePath,
  isSafeSegment,
  scaleFromPrompt,
  RATINGS_FILE,
} from '../mcp/texlab.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = path.join(ROOT, '.temp', 'texlab_test');
const OUT = path.join(BASE, 'out');
const RUN = '20260101-120000_wheat_field_ripe';
const TILE = 'wheat_field_ripe_s11.png';
const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failures.push(name);
};

fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, RUN), { recursive: true });
fs.writeFileSync(path.join(OUT, RUN, TILE), Buffer.from('89504e47', 'hex'));
fs.writeFileSync(path.join(OUT, RUN, 'wheat_field_ripe_s22.png'), Buffer.from('89504e47', 'hex'));
fs.writeFileSync(path.join(OUT, RUN, 'contact_sheet.png'), Buffer.from('89504e47', 'hex'));
fs.writeFileSync(
  path.join(OUT, RUN, 'wheat_field_ripe_s11.json'),
  JSON.stringify({
    preset: 'wheat_field_ripe',
    seed: 11,
    prompt: 'ripe golden wheat field, covering 20 m x 20 m',
    seam_score: 1.02,
  }),
);
fs.mkdirSync(path.join(OUT, 'not_a_run'), { recursive: true });

// 1. Path safety helpers
check('isSafeSegment accepts a run name', isSafeSegment(RUN));
check('isSafeSegment refuses traversal', !isSafeSegment('..') && !isSafeSegment('a/../b') && !isSafeSegment('.hidden'));
check('isSafeSegment refuses slashes and non-strings', !isSafeSegment('a/b') && !isSafeSegment(null));
check('safeFilePath resolves a tile', safeFilePath(OUT, RUN, TILE) === path.join(OUT, RUN, TILE));
check('safeFilePath refuses ..', safeFilePath(OUT, '..', 'x.png') === null);
check('safeFilePath refuses other extensions', safeFilePath(OUT, RUN, 'secret.txt') === null);
check('safeFilePath refuses encoded traversal name', safeFilePath(OUT, RUN, '..%2Fx.png') === null);
check('scaleFromPrompt reads the covering clause', scaleFromPrompt('covering 40 m x 40 m') === 40);
check('scaleFromPrompt returns null when absent', scaleFromPrompt('no size here') === null);

// 2. Run listing
const listed = listRuns(OUT);
check('listRuns finds the run and skips non-run dirs', listed.runs.length === 1 && listed.runs[0].run === RUN);
const tiles = listed.runs[0]?.tiles || [];
check('listRuns lists both seeds sorted', tiles.length === 2 && tiles[0].file === TILE);
check('listRuns reads sidecar seam_score and scale', tiles[0]?.meta?.seam_score === 1.02 && tiles[0]?.scaleM === 20);
check('listRuns reports contact sheet', listed.runs[0]?.contactSheet === 'contact_sheet.png');

// 3. Rating writes
const ok = applyRating(OUT, { run: RUN, file: TILE, rating: 'keep', note: 'good seam' });
check('applyRating accepts keep', ok.rating === 'keep');
const saved = JSON.parse(fs.readFileSync(path.join(OUT, RATINGS_FILE), 'utf8'));
check('ratings.json holds the rating and note', saved.ratings[`${RUN}/${TILE}`]?.note === 'good seam');
check('no tmp file left behind', !fs.readdirSync(OUT).some((f) => f.endsWith('.tmp')));
const after = listRuns(OUT).runs[0].tiles[0];
check('listRuns reflects the saved rating', after.rating === 'keep' && after.note === 'good seam');
const rejects = [
  [{ run: '..', file: TILE, rating: 'keep' }, 'traversal run'],
  [{ run: RUN, file: '../x.png', rating: 'keep' }, 'traversal file'],
  [{ run: RUN, file: 'missing_s99.png', rating: 'keep' }, 'unknown file'],
  [{ run: RUN, file: TILE, rating: 'great' }, 'bad rating'],
  [{ run: RUN, file: TILE, rating: 'keep', note: 'x'.repeat(2001) }, 'long note'],
];
for (const [body, label] of rejects) {
  let threw = false;
  try {
    applyRating(OUT, body);
  } catch (err) {
    threw = err.status === 400;
  }
  check(`applyRating refuses ${label}`, threw);
}

// 4. HTTP routes
const handler = createTexLabMiddleware({ outDir: OUT, pageDir: path.join(ROOT, 'mcp', 'texlab') });
const server = http.createServer((req, res) => handler(req, res, () => { res.statusCode = 418; res.end('next'); }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (p) => fetch(base + p);

const page = await get('/__texlab/');
check('GET /__texlab/ serves the page', page.status === 200 && (await page.text()).includes('Texture Lab'));
const runs = await (await get('/__texlab/api/runs')).json();
check('GET /__texlab/api/runs returns the run', runs.ok && runs.runs.length === 1);
const file = await get(`/__texlab/file/${encodeURIComponent(RUN)}/${encodeURIComponent(TILE)}`);
check('GET file returns PNG bytes', file.status === 200 && file.headers.get('content-type') === 'image/png');
const trav = await get('/__texlab/file/..%2F..%2Fpackage.json/x.json');
check('GET file refuses traversal', trav.status === 400 || trav.status === 404);
const bad = await get('/__texlab/file/%E0%A4%A/x.png');
check('GET file refuses bad encoding', bad.status === 400);
const post = await fetch(`${base}/__texlab/api/rate`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ run: RUN, file: TILE, rating: 'reject', note: '' }),
});
check('POST /api/rate saves through HTTP', post.status === 200 && (await post.json()).rating === 'reject');
const badPost = await fetch(`${base}/__texlab/api/rate`, { method: 'POST', body: '{bad' });
check('POST /api/rate refuses invalid JSON', badPost.status === 400);
const put = await fetch(`${base}/__texlab/api/rate`, { method: 'PUT', body: '{}' });
check('other methods get 405', put.status === 405);
const other = await get('/other/path');
check('unrelated URLs fall through to next()', other.status === 418);

await new Promise((r) => server.close(r));
fs.rmSync(BASE, { recursive: true, force: true });

if (failures.length) {
  console.error(`\nFAILED: ${failures.length} check(s): ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\ntexlab_test PASSED');
