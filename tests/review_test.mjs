// Review page tests: make_review.mjs batch building (pairs, only-in, diff, golden drift),
// img_diff parsing, the /__review/ dev middleware (routes, traversal, verdict send into the
// annotation inbox) and the review branch of renderNoteMarkdown. Fixtures live under .temp/review_test/.
// Run: node tests/review_test.mjs

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildReview, parseImgDiff, REPO_ROOT, readHints, batchIdFor, parseArgs } from '../scripts/review/make_review.mjs';
import {
  createReviewMiddleware, isSafeSegment, validateVerdicts, REVIEW_PREFIX, REVIEW_EVENT,
  notifyReview, bannerTags, notifyClientUrl, NOTIFY_CLIENT, mainCheckoutRoot, reviewDirOf, reviewDevPlugin,
  validateMarks, decodeMarkedPng, MARKS_MAX, MARK_TEXT_MAX, PNG_MAX,
} from '../mcp/review/plugin.mjs';
import { renderNoteMarkdown } from '../mcp/annotations.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCRATCH = path.join(ROOT, '.temp', 'review_test');
const BEFORE = path.join(SCRATCH, 'before');
const AFTER = path.join(SCRATCH, 'after');
const OUT_DIR = path.join(SCRATCH, 'out');
const BATCH = path.join(OUT_DIR, 'fixture_batch');
const ANN_ROOT = path.join(SCRATCH, 'root');
const REF_DIR = path.join(ROOT, '.temp', 'review_test', 'ref');
const GOLDEN = path.join(SCRATCH, 'golden.json');
const REF_LOCAL = path.join(ROOT, '.temp', 'review_test', 'ref_local');
const HINTS = path.join(SCRATCH, 'hints.json');

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

function py(script, args) {
  const r = spawnSync('python3', ['-I', '-c', script, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`python fixture failed: ${r.stderr}`);
}

// Fixture PNGs: solid colour tiles. a/g_same identical in both dirs, b and g_drift differ.
function makeFixtures() {
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  fs.mkdirSync(BEFORE, { recursive: true });
  fs.mkdirSync(AFTER, { recursive: true });
  fs.mkdirSync(REF_DIR, { recursive: true });
  fs.mkdirSync(REF_LOCAL, { recursive: true });
  const script = `
import sys
from PIL import Image
def solid(p, c):
    Image.new('RGB', (64, 48), c).save(p)
before, after, ref, ref_local = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
solid(before + '/a.png', (40, 90, 40))
solid(after + '/a.png', (40, 90, 40))
solid(before + '/b.png', (40, 40, 40))
solid(after + '/b.png', (200, 200, 200))
solid(before + '/only_before.png', (1, 2, 3))
solid(after + '/only_after.png', (3, 2, 1))
solid(before + '/g_same.png', (10, 10, 120))
solid(after + '/g_same.png', (10, 10, 120))
solid(before + '/g_drift.png', (10, 10, 120))
solid(after + '/g_drift.png', (240, 10, 10))
solid(ref + '/raw.png', (10, 10, 120))
solid(after + '/g_missing_ref.png', (0, 0, 0))
# Localised drift: 400x300, a 30x30 patch (0.75% of pixels) brighter by 30/255 per channel.
# Whole-frame mean is 0.225 (< 0.5) but 0.75% of pixels change by more than 24 -> drift.
Image.new('RGB', (400, 300), (80, 80, 80)).save(ref_local + '/raw.png')
im = Image.new('RGB', (400, 300), (80, 80, 80))
im.paste((110, 110, 110), (100, 100, 130, 130))
im.save(after + '/g_local.png')
im.save(before + '/g_local.png')
# Faint everywhere change (6/255): mean 6 > 0.5 trips the mean criterion only.
Image.new('RGB', (400, 300), (86, 86, 86)).save(after + '/g_faint.png')
Image.new('RGB', (400, 300), (86, 86, 86)).save(before + '/g_faint.png')
`;
  py(script, [BEFORE, AFTER, REF_DIR, REF_LOCAL]);
  fs.writeFileSync(HINTS, JSON.stringify({ 'b.png': 'the tile got brighter', g_local: 'small patch at the centre-left' }));
  // g_drift's reference is the blue tile too (so its after is a drift). g_missing_ref has no
  // reference because it has no source, which exercises 'no-reference'.
  fs.writeFileSync(GOLDEN, JSON.stringify({
    version: 1,
    views: [
      { name: 'g_same', source: '.temp/review_test/ref', quote: 'same' },
      { name: 'g_drift', source: '.temp/review_test/ref', quote: 'drifted' },
      { name: 'g_missing_ref', source: null, quote: 'no ref' },
      { name: 'g_absent', source: '.temp/review_test/ref', quote: 'not in after' },
      { name: 'g_local', source: '.temp/review_test/ref_local', quote: 'local patch' },
      { name: 'g_faint', source: '.temp/review_test/ref_local', quote: 'faint everywhere' },
    ],
  }, null, 2));
}

async function main() {
  makeFixtures();

  // ---- make_review ----
  const m = buildReview({
    before: BEFORE,
    after: AFTER,
    out: BATCH,
    title: 'Fixture batch',
    summary: 'Line one of the summary\nline two',
    hints: readHints(HINTS),
    issues: ['I-X1', ''],
    worker: 'haiku-test',
    diff: true,
    golden: GOLDEN,
    driftThreshold: 0.5,
  });
  const byName = Object.fromEntries(m.pairs.map((p) => [p.name, p]));
  check('pairs: common names only', m.pairs.length === 6, `pairs=${m.pairs.length}`);
  check('pairs: identical tile has ~0 mean diff', byName['a.png'] && byName['a.png'].meanAll < 0.01, `a=${byName['a.png'] && byName['a.png'].meanAll}`);
  check('pairs: changed tile has large mean diff', byName['b.png'] && byName['b.png'].meanAll > 50, `b=${byName['b.png'] && byName['b.png'].meanAll}`);
  check('pairs: status ok', byName['b.png'] && byName['b.png'].status === 'ok');
  check('onlyBefore lists only_before', m.onlyBefore.length === 1 && m.onlyBefore[0] === 'only_before.png');
  check('onlyAfter lists only_after', m.onlyAfter.includes('only_after.png'));
  check('diff image written', fs.existsSync(path.join(BATCH, 'diff', 'b.png')));
  check('pair diff path set when --diff', byName['b.png'] && byName['b.png'].diff === 'diff/b.png');
  check('maxMeanDiff is a number', typeof m.maxMeanDiff === 'number' && m.maxMeanDiff > 0, `max=${m.maxMeanDiff}`);
  check('issues drop empty strings', JSON.stringify(m.issues) === JSON.stringify(['I-X1']));
  check('manifest.json written', fs.existsSync(path.join(BATCH, 'manifest.json')));
  const gBy = Object.fromEntries(m.golden.map((g) => [g.name, g]));
  check('golden g_same ok', gBy.g_same && gBy.g_same.status === 'ok' && gBy.g_same.drift === false, gBy.g_same && gBy.g_same.status);
  check('golden g_drift flagged', gBy.g_drift && gBy.g_drift.status === 'drift' && gBy.g_drift.drift === true);
  check('golden drift counted (g_drift, g_local, g_faint)', m.driftCount === 3, `driftCount=${m.driftCount}`);
  check('golden local drift: mean under limit, >0.5% px over 24',
    gBy.g_local && gBy.g_local.meanAll < 0.5 && gBy.g_local.pctOver > 0.5 && gBy.g_local.localDrift === true
      && gBy.g_local.meanDrift === false && gBy.g_local.drift === true,
    gBy.g_local && `mean=${gBy.g_local.meanAll} pctOver=${gBy.g_local.pctOver}`);
  check('golden faint drift: mean criterion only',
    gBy.g_faint && gBy.g_faint.meanDrift === true && gBy.g_faint.localDrift === false && gBy.g_faint.drift === true,
    gBy.g_faint && `mean=${gBy.g_faint.meanAll} pctOver=${gBy.g_faint.pctOver}`);
  check('golden ok view: neither criterion', gBy.g_same && gBy.g_same.meanDrift === false && gBy.g_same.localDrift === false);
  check('manifest drift limits recorded', m.localThreshold === 24 && m.localPct === 0.5 && m.driftThreshold === 0.5);

  // ---- batch metadata: title, summary, hints ----
  check('manifest title + summary', m.title === 'Fixture batch' && m.summary === 'Line one of the summary\nline two');
  check('readHints strips .png', JSON.stringify(readHints(HINTS)) === JSON.stringify({ b: 'the tile got brighter', g_local: 'small patch at the centre-left' }));
  check('pair hint attached', byName['b.png'] && byName['b.png'].hint === 'the tile got brighter' && byName['a.png'].hint === null);
  check('golden hint attached', gBy.g_local && gBy.g_local.hint === 'small patch at the centre-left');
  let titleErr = null;
  try {
    buildReview({ before: BEFORE, after: AFTER, out: path.join(OUT_DIR, 'no_title'), golden: GOLDEN });
  } catch (e) {
    titleErr = e.message;
  }
  check('title is required', titleErr && titleErr.includes('--title'), titleErr || 'no error');
  check('no batch dir without title', !fs.existsSync(path.join(OUT_DIR, 'no_title')));
  const badHints = path.join(SCRATCH, 'bad_hints.json');
  fs.writeFileSync(badHints, '["a"]');
  check('readHints refuses arrays', (() => { try { readHints(badHints); return false; } catch { return true; } })());
  check('batchIdFor slug + stamp', batchIdFor('Lights: Plače / far!', new Date(2026, 10, 30, 9, 5, 7)) === '20261130-090507-lights-place-far');
  const args = parseArgs(['--before', 'a', '--after', 'b', '--title', 'T', '--summary', 'S', '--hints', HINTS, '--open', '--url', 'http://127.0.0.1:5267/']);
  check('parseArgs new flags', args.title === 'T' && args.summary === 'S' && args.hints.b === 'the tile got brighter' && args.open === true && args.url === 'http://127.0.0.1:5267/',
    JSON.stringify(args));
  check('golden no-reference', gBy.g_missing_ref && gBy.g_missing_ref.status === 'no-reference');
  check('golden missing-after', gBy.g_absent && gBy.g_absent.status === 'missing-after');
  check('golden reference copied', fs.existsSync(path.join(BATCH, 'golden', 'g_drift.png')));

  // Golden with the default source dir path also resolves (sanity: main checkout fallback is in code).
  // ---- img_diff parsing ----
  const sample = [
    'a.png  1.0 2.0 3.0 2.0 5 0.1% 64x48',
    'b.png  9.0 9.0 9.0 9.0 255 50.0% 64x48',
    'c.png SIZE MISMATCH (1x1 vs 2x2)',
    'd.png ERROR cannot open',
    'MAX_MEAN_DIFF=9.0000',
  ].join('\n');
  const p = parseImgDiff(sample);
  check('parseImgDiff rows', p.rows.get('b.png') && p.rows.get('b.png').meanAll === 9 && p.rows.get('b.png').size === '64x48');
  check('parseImgDiff mismatch/error', p.mismatch.has('c.png') && p.error.has('d.png'));
  check('parseImgDiff max', p.maxMean === 9);
  check('parseImgDiff nan max is null', parseImgDiff('MAX_MEAN_DIFF=nan\n').maxMean === null);

  // ---- segments and verdict validation ----
  check('isSafeSegment accepts batch id', isSafeSegment('fixture_batch'));
  check('isSafeSegment refuses ..', !isSafeSegment('..') && !isSafeSegment('a/../b'));
  check('validateVerdicts refuses unknown item', throwsStatus(() => validateVerdicts(m, { items: [{ name: 'nope.png', verdict: 'keep' }] }), 400));
  check('validateVerdicts refuses bad verdict', throwsStatus(() => validateVerdicts(m, { items: [{ name: 'a.png', verdict: 'maybe' }] }), 400));
  check('validateVerdicts refuses empty send', throwsStatus(() => validateVerdicts(m, { note: '', items: [] }), 400));
  check('validateVerdicts accepts golden name', validateVerdicts(m, { items: [{ name: 'g_drift', verdict: 'reject' }] }).items.length === 1);

  // ---- marks: validation pass and refuse ----
  const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-body')]);
  const pngUrl = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;
  const cleanMarks = validateMarks([
    { kind: 'pin', pts: [[0.25, 0.5]], text: 'here' },
    { kind: 'arrow', pts: [[0, 0], [1, 1]] },
    { kind: 'box', pts: [[0.1, 0.1], [0.9, 0.8]], text: 'box' },
    { kind: 'pen', pts: [[0, 0], [0.5, 0.5], [1, 1]], text: 'pen' },
  ], 'a.png');
  check('marks: four kinds pass', cleanMarks.length === 4 && cleanMarks[0].kind === 'pin' && cleanMarks[0].text === 'here'
    && cleanMarks[1].text === '' && cleanMarks[3].pts.length === 3, JSON.stringify(cleanMarks));
  check('marks: missing list is empty', validateMarks(undefined, 'a.png').length === 0 && validateMarks(null, 'a.png').length === 0);
  check('marks: non-array refused', throwsStatus(() => validateMarks({}, 'a.png'), 400));
  check('marks: unknown kind refused', throwsStatus(() => validateMarks([{ kind: 'circle', pts: [[0, 0]] }], 'a.png'), 400));
  check('marks: pin with two points refused', throwsStatus(() => validateMarks([{ kind: 'pin', pts: [[0, 0], [1, 1]] }], 'a.png'), 400));
  check('marks: arrow with one point refused', throwsStatus(() => validateMarks([{ kind: 'arrow', pts: [[0, 0]] }], 'a.png'), 400));
  check('marks: box with three points refused', throwsStatus(() => validateMarks([{ kind: 'box', pts: [[0, 0], [1, 1], [0.5, 0.5]] }], 'a.png'), 400));
  check('marks: pen with no points refused', throwsStatus(() => validateMarks([{ kind: 'pen', pts: [] }], 'a.png'), 400));
  check('marks: pen with 500 points accepted', validateMarks([{ kind: 'pen', pts: Array.from({ length: 500 }, () => [0.5, 0.5]) }], 'a.png')[0].pts.length === 500);
  check('marks: pen with 501 points refused', throwsStatus(() => validateMarks([{ kind: 'pen', pts: Array.from({ length: 501 }, () => [0.5, 0.5]) }], 'a.png'), 400));
  check('marks: point out of 0..1 refused', throwsStatus(() => validateMarks([{ kind: 'pin', pts: [[1.2, 0.5]] }], 'a.png'), 400));
  check('marks: negative point refused', throwsStatus(() => validateMarks([{ kind: 'pin', pts: [[0.5, -0.01]] }], 'a.png'), 400));
  check('marks: NaN point refused', throwsStatus(() => validateMarks([{ kind: 'pin', pts: [[NaN, 0.5]] }], 'a.png'), 400));
  check('marks: point not [u,v] refused', throwsStatus(() => validateMarks([{ kind: 'pin', pts: [[0.5]] }], 'a.png'), 400));
  check('marks: text at limit accepted', validateMarks([{ kind: 'pin', pts: [[0.5, 0.5]], text: 'x'.repeat(MARK_TEXT_MAX) }], 'a.png').length === 1);
  check('marks: text over limit refused', throwsStatus(() => validateMarks([{ kind: 'pin', pts: [[0.5, 0.5]], text: 'x'.repeat(MARK_TEXT_MAX + 1) }], 'a.png'), 400));
  check('marks: 50 marks accepted', validateMarks(Array.from({ length: MARKS_MAX }, () => ({ kind: 'pin', pts: [[0.5, 0.5]] })), 'a.png').length === MARKS_MAX);
  check('marks: 51 marks refused', throwsStatus(() => validateMarks(Array.from({ length: MARKS_MAX + 1 }, () => ({ kind: 'pin', pts: [[0.5, 0.5]] })), 'a.png'), 400));

  // ---- marked PNG decode ----
  check('png: data URL decodes to bytes', decodeMarkedPng('a.png', pngUrl).equals(PNG_BYTES));
  check('png: bare base64 decodes', decodeMarkedPng('a.png', PNG_BYTES.toString('base64')).equals(PNG_BYTES));
  check('png: missing refused', throwsStatus(() => decodeMarkedPng('a.png', undefined), 400));
  check('png: non-PNG bytes refused', throwsStatus(() => decodeMarkedPng('a.png', `data:image/png;base64,${Buffer.from('GIF89a....').toString('base64')}`), 400));
  check('png: oversized base64 refused with 413', throwsStatus(() => decodeMarkedPng('a.png', 'A'.repeat(Math.ceil(PNG_MAX / 3) * 4 + 4)), 413));
  check('validateVerdicts: marks without markedPng refused', throwsStatus(() => validateVerdicts(m, {
    items: [{ name: 'a.png', verdict: 'keep', marks: [{ kind: 'pin', pts: [[0.5, 0.5]] }] }],
  }), 400));
  const vClean = validateVerdicts(m, {
    items: [{ name: 'a.png', verdict: 'keep', marks: [{ kind: 'pin', pts: [[0.5, 0.5]], text: 'hi' }], markedPng: pngUrl }],
  });
  check('validateVerdicts: marked item carries marks and png Buffer',
    vClean.items[0].marks.length === 1 && Buffer.isBuffer(vClean.items[0].png) && vClean.items[0].png.equals(PNG_BYTES));
  const vPlain = validateVerdicts(m, { items: [{ name: 'a.png', verdict: 'keep' }] });
  check('validateVerdicts: unmarked item has no png', vPlain.items[0].png === null && vPlain.items[0].marks.length === 0);

  // ---- HTTP middleware ----
  fs.mkdirSync(ANN_ROOT, { recursive: true });
  const sentWs = [];
  const fakeWs = { send(msg) { sentWs.push(msg); }, clients: new Set([1, 2]) };
  let wsOn = true;
  const mw = createReviewMiddleware({ outDir: OUT_DIR, root: ANN_ROOT, getWs: () => (wsOn ? fakeWs : null) });
  const server = http.createServer((req, res) => mw(req, res, () => { res.statusCode = 404; res.end('next'); }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}${REVIEW_PREFIX}`;
  try {
    const page = await fetch(`${base}/`);
    const pageText = await page.text();
    check('GET /__review/ serves page', page.status === 200 && pageText.includes('review.js'));
    const batchPage = await fetch(`${base}/fixture_batch`);
    check('GET /__review/<id> serves page shell', batchPage.status === 200 && (await batchPage.text()).includes('review.js'));
    const js = await fetch(`${base}/review.js`);
    check('GET review.js content type', js.status === 200 && (js.headers.get('content-type') || '').includes('javascript'));

    const list = await (await fetch(`${base}/api/batches`)).json();
    check('api/batches lists fixture', list.ok && list.batches.some((b) => b.id === 'fixture_batch' && b.pairs === 6 && b.driftCount === 3
      && b.title === 'Fixture batch' && b.summary.startsWith('Line one') && b.sent === false));

    // ---- POST /__review/notify -> HMR custom event ----
    const notify = (body) => fetch(`${base}/notify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const nOk = await notify({ batch: 'fixture_batch' });
    const nJson = await nOk.json();
    check('notify: 200 with title + client count', nOk.status === 200 && nJson.title === 'Fixture batch' && nJson.clients === 2, JSON.stringify(nJson));
    const msg = sentWs[0];
    check('notify: ws.send custom falcon:review-ready', sentWs.length === 1 && msg.type === 'custom' && msg.event === REVIEW_EVENT
      && msg.event === 'falcon:review-ready' && msg.data.batch === 'fixture_batch' && msg.data.title === 'Fixture batch'
      && msg.data.url === '/__review/fixture_batch', JSON.stringify(msg));
    check('notify: unknown batch 404', (await notify({ batch: 'nothere' })).status === 404);
    check('notify: bad batch id 400', (await notify({ batch: '../x' })).status === 400);
    check('notify: GET refused', (await fetch(`${base}/notify`)).status >= 400);
    wsOn = false;
    check('notify: no websocket 503', (await notify({ batch: 'fixture_batch' })).status === 503);
    wsOn = true;
    check('notify: no extra sends on errors', sentWs.length === 1, `sends=${sentWs.length}`);

    const got = await fetch(`${base}/api/batch/fixture_batch`);
    const gotJson = await got.json();
    check('api/batch returns manifest', got.status === 200 && gotJson.manifest.title === 'Fixture batch' && gotJson.verdicts === null);
    check('api/batch unknown is 404', (await fetch(`${base}/api/batch/nothere`)).status === 404);

    const png = await fetch(`${base}/file/fixture_batch/before/a.png`);
    check('file serves PNG', png.status === 200 && png.headers.get('content-type') === 'image/png' && (await png.arrayBuffer()).byteLength > 20);
    const trav1 = await fetch(`${base}/file/fixture_batch/..%2F..%2Fmanifest.json`);
    check('file traversal (encoded slash) refused', trav1.status === 400, `status=${trav1.status}`);
    const trav2 = await fetch(`${base}/file/fixture_batch/%2e%2e/manifest.json`);
    check('file traversal (dot segment) refused', trav2.status === 400 || trav2.status === 404, `status=${trav2.status}`);
    const notPng = await fetch(`${base}/file/fixture_batch/manifest.json`);
    check('file serves only png/json (json ok, .py refused)', notPng.status === 200);
    const badExt = await fetch(`${base}/file/fixture_batch/x.py`);
    check('file refuses other extensions', badExt.status === 400);
    const abs = await fetch(`${base}/file/%2Fetc/passwd.png`);
    check('file refuses absolute-looking batch', abs.status === 400 || abs.status === 404);

    const post = (id, body) => fetch(`${base}/api/send/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const bad = await post('fixture_batch', { items: [{ name: 'a.png', verdict: 'maybe' }] });
    check('send: bad verdict is 400', bad.status === 400);
    const badName = await post('fixture_batch', { items: [{ name: 'zz.png', verdict: 'keep' }] });
    check('send: unknown name is 400', badName.status === 400);
    const badJson = await post('fixture_batch', '{not json');
    check('send: invalid JSON is 400', badJson.status === 400);
    const longC = await post('fixture_batch', { items: [{ name: 'a.png', verdict: 'comment', comment: 'x'.repeat(2001) }] });
    check('send: comment over 2000 chars is 400', longC.status === 400);
    check('send: no batch is 404', (await post('nothere', { note: 'hi', items: [] })).status === 404);
    check('send: no verdicts on disk after errors', !fs.existsSync(path.join(BATCH, 'verdicts.json')));

    const ok = await post('fixture_batch', {
      note: 'overall looks fine',
      items: [
        { name: 'a.png', verdict: 'keep', comment: '' },
        { name: 'b.png', verdict: 'reject', comment: 'too bright' },
        { name: 'g_drift', verdict: 'comment', comment: 'check this' },
      ],
    });
    const okJson = await ok.json();
    check('send: valid review returns 200 with inbox id', ok.status === 200 && okJson.ok && typeof okJson.id === 'string', `status=${ok.status}`);
    const vfile = path.join(BATCH, 'verdicts.json');
    const saved = fs.existsSync(vfile) ? JSON.parse(fs.readFileSync(vfile, 'utf8')) : null;
    check('send: verdicts.json written with items', saved && saved.items.length === 3 && saved.note === 'overall looks fine');
    const inboxDir = path.join(ANN_ROOT, '.temp', 'annotations', okJson.id);
    const note = fs.existsSync(path.join(inboxDir, 'note.json')) ? JSON.parse(fs.readFileSync(path.join(inboxDir, 'note.json'), 'utf8')) : null;
    check('send: one inbox annotation with kind review', note && note.kind === 'review' && note.review.batch === 'fixture_batch' && note.review.items.length === 3);
    check('send: inbox note.md written', fs.existsSync(path.join(inboxDir, 'note.md')));
    const inboxCount = fs.readdirSync(path.join(ANN_ROOT, '.temp', 'annotations')).filter((f) => !f.includes('.')).length;
    check('send: exactly one inbox entry', inboxCount === 1, `entries=${inboxCount}`);

    const after = await (await fetch(`${base}/api/batch/fixture_batch`)).json();
    check('api/batch returns saved verdicts after send', after.verdicts && after.verdicts.items.length === 3);
    const listAfter = await (await fetch(`${base}/api/batches`)).json();
    check('api/batches marks sent', listAfter.batches.some((b) => b.id === 'fixture_batch' && b.sent));

    const md = renderNoteMarkdown(note);
    check('renderNoteMarkdown review branch', md.includes('# Review fixture_batch') && md.includes('[reject] b.png') && md.includes('too bright'));

    // ---- marks over HTTP: send path writes marked PNG, inbox copy and note.md lines ----
    const markedRes = await post('fixture_batch', {
      note: 'marks round',
      items: [
        {
          name: 'a.png',
          verdict: 'comment',
          comment: 'see the pin',
          marks: [
            { kind: 'pin', pts: [[0.25, 0.5]], text: 'here' },
            { kind: 'arrow', pts: [[0.1, 0.1], [0.2, 0.2]], text: '' },
          ],
          markedPng: pngUrl,
        },
        { name: 'b.png', verdict: 'keep' },
      ],
    });
    const markedJson = await markedRes.json();
    check('marks send: 200 with one marked PNG', markedRes.status === 200 && markedJson.marked === 1, `status=${markedRes.status}`);
    const batchMarked = path.join(BATCH, 'marked', 'a.png');
    check('marks send: marked/<name>.png written in batch', fs.existsSync(batchMarked) && fs.readFileSync(batchMarked).equals(PNG_BYTES));
    const savedMarks = JSON.parse(fs.readFileSync(vfile, 'utf8'));
    const savedA = savedMarks.items.find((it) => it.name === 'a.png');
    check('marks send: verdicts.json keeps marks and marked path',
      savedA && savedA.marks.length === 2 && savedA.marked === 'marked/a.png' && savedMarks.items.length === 2, JSON.stringify(savedA));
    const mDir = path.join(ANN_ROOT, '.temp', 'annotations', markedJson.id);
    check('marks send: inbox copy marked_a.png written', fs.existsSync(path.join(mDir, 'marked_a.png'))
      && fs.readFileSync(path.join(mDir, 'marked_a.png')).equals(PNG_BYTES));
    const mNote = JSON.parse(fs.readFileSync(path.join(mDir, 'note.json'), 'utf8'));
    const mItemA = mNote.review.items.find((it) => it.name === 'a.png');
    check('marks send: note.json item points at inbox copy', mItemA && mItemA.marked === 'marked_a.png'
      && mItemA.markedSource === path.join(BATCH, 'marked', 'a.png') && mItemA.marks.length === 2);
    const mNoteMd = fs.readFileSync(path.join(mDir, 'note.md'), 'utf8');
    check('marks send: note.md names marked PNG', mNoteMd.includes('marked PNG: marked_a.png'));
    check('marks send: note.md lists each mark', mNoteMd.includes('1. [pin]') && mNoteMd.includes('2. [arrow]') && mNoteMd.includes('here'),
      mNoteMd.split('\n').filter((l) => l.includes('[pin]') || l.includes('[arrow]')).join(' | '));
    check('marks send: note.md keeps unmarked item line', mNoteMd.includes('[keep] b.png'));

    const sentBefore = fs.readFileSync(vfile, 'utf8');
    const tooMany = Array.from({ length: MARKS_MAX + 1 }, () => ({ kind: 'pin', pts: [[0.5, 0.5]] }));
    check('marks send: 51 marks refused 400', (await post('fixture_batch', {
      items: [{ name: 'a.png', verdict: 'comment', marks: tooMany, markedPng: pngUrl }],
    })).status === 400);
    check('marks send: non-PNG refused 400', (await post('fixture_batch', {
      items: [{ name: 'a.png', verdict: 'comment', marks: [{ kind: 'pin', pts: [[0.5, 0.5]] }], markedPng: `data:image/png;base64,${Buffer.from('hello world!').toString('base64')}` }],
    })).status === 400);
    check('marks send: oversized PNG refused 413', (await post('fixture_batch', {
      items: [{ name: 'a.png', verdict: 'comment', marks: [{ kind: 'pin', pts: [[0.5, 0.5]] }], markedPng: `data:image/png;base64,${'A'.repeat(Math.ceil(PNG_MAX / 3) * 4 + 4)}` }],
    })).status === 413);
    check('marks send: refusals leave verdicts.json untouched', fs.readFileSync(vfile, 'utf8') === sentBefore);
  } finally {
    await new Promise((r) => server.close(r));
  }

  // ---- F8 note path unchanged ----
  const f8 = renderNoteMarkdown({ id: 'x', createdAt: '2026-01-01T00:00:00Z', note: 'plain note', marks: [] });
  check('F8 note still renders (no review header)', f8.includes('plain note') && !f8.includes('# Review'));

  check('repo root resolved', fs.existsSync(path.join(REPO_ROOT, 'package.json')));

  // ---- notifyReview direct ----
  const direct = [];
  const r = notifyReview({ send: (x) => direct.push(x) }, OUT_DIR, { batch: 'fixture_batch' });
  check('notifyReview without clients set -> clients null', r.clients === null && direct.length === 1);
  check('notifyReview refuses array body', throwsStatus(() => notifyReview({ send() {} }, OUT_DIR, []), 400));

  // ---- banner injection (dev only, never on /__ tool pages) ----
  check('bannerTags: none on /__review/', bannerTags(ROOT, '/__review/').length === 0 && bannerTags(ROOT, '/__review/x').length === 0);
  const tags = bannerTags(ROOT, '/');
  check('bannerTags: module script on game page', tags.length === 1 && tags[0].tag === 'script' && tags[0].attrs.type === 'module'
    && tags[0].attrs.src === '/mcp/review/notify_client.js', JSON.stringify(tags));
  check('notifyClientUrl outside root uses /@fs/', notifyClientUrl('/some/other/root').startsWith('/@fs/') && notifyClientUrl('/some/other/root').endsWith('notify_client.js'));
  const client = fs.readFileSync(NOTIFY_CLIENT, 'utf8');
  check('notify client listens via import.meta.hot', client.includes('import.meta.hot') && client.includes("'falcon:review-ready'") && client.includes('window.open'));
  const plug = reviewDevPlugin({ root: ANN_ROOT, outDir: OUT_DIR });
  check('reviewDevPlugin is serve-only', plug.apply === 'serve' && typeof plug.configureServer === 'function' && plug.transformIndexHtml.order === 'pre');

  // ---- storage root: main checkout via git common dir ----
  const main = mainCheckoutRoot(ROOT);
  check('mainCheckoutRoot finds a checkout with .git', fs.existsSync(path.join(main, '.git')) && fs.statSync(path.join(main, '.git')).isDirectory(), main);
  check('reviewDirOf is <root>/.temp/review', reviewDirOf('/x') === path.join('/x', '.temp', 'review'));
  console.log(failures === 0 ? 'review_test PASSED' : `review_test FAILED (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

function throwsStatus(fn, status) {
  try {
    fn();
    return false;
  } catch (e) {
    return e.status === status;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
