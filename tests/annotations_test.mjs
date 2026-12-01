// Node-only acceptance test for the dev annotation store and agent tools.
// Run: node tests/annotations_test.mjs
//
// 1. saveAnnotation writes every C4 file; index.jsonl / latest.json are correct.
// 2. Ids are well-formed and sort chronologically.
// 3. renderNoteMarkdown: note text, labels, km/m formatting, sky path.
// 4. undeliveredAnnotations / markDelivered.
// 5. annotationsDevPlugin middleware (POST save, 400, 413, GET list, next()).
// 6. annot_hook.mjs prints once, then nothing.
// 7. annot_wait.mjs prints a backlog, a fresh save while waiting, and a timeout.
// 8. falcon.mjs annotations / help / unreachable bridge / ok:false error.
// Exits 0 and prints ALL ANNOTATIONS CHECKS PASSED, or exits 1 with the failures.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import {
  annotationsDir,
  makeAnnotationId,
  saveAnnotation,
  renderNoteMarkdown,
  listAnnotations,
  undeliveredAnnotations,
  markDelivered,
  annotationsDevPlugin,
  AnnotationError,
} from '../mcp/annotations.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const HOOK = path.join(repo, 'scripts', 'dev', 'annot_hook.mjs');
const WAIT = path.join(repo, 'scripts', 'dev', 'annot_wait.mjs');
const FALCON = path.join(repo, 'scripts', 'dev', 'falcon.mjs');
const ROOT = path.join(repo, '.temp', 'tasks', 'annot_test_root');

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PNG_B64 = PNG_BYTES.toString('base64');

function makeBody(note, extra = {}) {
  return {
    version: 1,
    note,
    createdAt: new Date().toISOString(),
    href: '/?theater=vipava',
    client: 'test-client',
    viewport: { width: 1280, height: 720 },
    camera: { x: 100, y: 250, z: -300, heading: 45, pitch: -10, fov: 60, theater: 'vipava' },
    view: { mode: 'cockpit' },
    telemetry: { jet: { x: 10, y: 300, z: -20, altFt: 1000, kts: 450 } },
    marks: [
      {
        n: 1,
        kind: 'pin',
        label: 'hangar',
        color: '#ff0000',
        points: [[0.5, 0.5]],
        anchor: { u: 0.5, v: 0.5 },
        probe: {
          hit: true,
          // world_probe.describePoint shape
          x: 1200, y: 120, z: -900,
          groundM: 118,
          aglM: 2,
          fromCamera: { distM: 1234, rangeM: 1200, bearingDeg: 45, dyM: -400 },
          lat: 45.9,
          lon: 13.8,
          nearest: [{ name: 'Ajdovscina', kind: 'town', rangeM: 800, bearingFromPlaceDeg: 45 }],
        },
      },
      {
        n: 2,
        kind: 'arrow',
        label: 'sky spot',
        color: '#00ff00',
        points: [[0.1, 0.1], [0.2, 0.2]],
        anchor: { u: 0.1, v: 0.1 },
        probe: { hit: false },
      },
    ],
    annotatedPng: PNG_B64,
    rawPng: PNG_B64,
    ...extra,
  };
}

function runNode(script, args, env, input) {
  return spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, ...env },
    input: input ?? '',
    encoding: 'utf8',
    timeout: 10000,
  });
}

function runNodeAsync(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

// Fake connect-style middleware harness for annotationsDevPlugin.
function makePluginHarness(root, options) {
  const uses = [];
  const logs = [];
  const server = {
    config: { root, logger: { info: (m) => logs.push(m) } },
    middlewares: { use: (fn) => uses.push(fn) },
  };
  const plugin = annotationsDevPlugin(options);
  plugin.configureServer(server);
  const mw = uses[0];
  const invoke = (method, url, bodyBuf) =>
    new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      req.destroy = () => {};
      const res = {
        statusCode: 200,
        setHeader() {},
        end(text) {
          resolve({ status: this.statusCode, body: text === undefined ? null : JSON.parse(text) });
        },
      };
      mw(req, res, () => resolve({ status: 'next' }));
      process.nextTick(() => {
        if (bodyBuf && bodyBuf.length) req.emit('data', bodyBuf);
        if (method === 'POST') req.emit('end');
      });
    });
  return { plugin, mw, logs, invoke, uses };
}

async function main() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });

  // ------------------------------------------------------------ 2. ids
  const idRe = /^\d{8}-\d{6}-[0-9a-z]{3}$/;
  check(idRe.test(makeAnnotationId()), 'makeAnnotationId must match YYYYMMDD-HHMMSS-xxx');
  const early = makeAnnotationId(new Date(2026, 0, 1, 10, 0, 0));
  const late = makeAnnotationId(new Date(2026, 0, 1, 10, 0, 1));
  check(early.startsWith('20260101-100000-') && late.startsWith('20260101-100001-'), 'id must use local time stamp');
  check(early < late, 'ids from later seconds must sort after earlier ones');

  // ------------------------------------------------------------ 1. save
  const r1 = saveAnnotation(ROOT, makeBody('first note: check the hangar roof'));
  const dir1 = path.join(annotationsDir(ROOT), r1.id);
  check(r1.dir === dir1, 'saveAnnotation must return the annotation directory');
  for (const f of ['annotated.png', 'raw.png', 'note.json', 'note.md']) {
    check(fs.existsSync(path.join(dir1, f)), `missing ${f} in annotation dir`);
  }
  check(
    fs.readFileSync(path.join(dir1, 'raw.png')).equals(PNG_BYTES),
    'raw.png bytes must match the decoded base64',
  );
  const note1 = JSON.parse(fs.readFileSync(path.join(dir1, 'note.json'), 'utf8'));
  check(note1.id === r1.id, 'note.json id must match');
  check(!('annotatedPng' in note1) && !('rawPng' in note1), 'note.json must not contain PNG payloads');
  check(path.isAbsolute(note1.images.annotated) && path.isAbsolute(note1.images.raw), 'images must be absolute paths');
  check(note1.marks.length === 2, 'note.json must keep marks');

  const lines1 = fs.readFileSync(path.join(annotationsDir(ROOT), 'index.jsonl'), 'utf8').trim().split('\n');
  check(lines1.length === 1, 'index.jsonl must have one line after one save');
  const idx1 = JSON.parse(lines1[0]);
  check(idx1.id === r1.id && idx1.marks === 2 && idx1.note.startsWith('first note'), 'index entry fields wrong');
  const latest1 = JSON.parse(fs.readFileSync(path.join(annotationsDir(ROOT), 'latest.json'), 'utf8'));
  check(latest1.id === r1.id, 'latest.json must point at the newest annotation');

  // Second save (wait past one second so ids differ by time, not just the random suffix).
  await sleep(1100);
  const r2 = saveAnnotation(ROOT, makeBody('second note', { annotatedPng: undefined, rawPng: undefined }));
  check(r2.id > r1.id, 'later annotation id must sort after the earlier one');
  check(!fs.existsSync(path.join(r2.dir, 'annotated.png')), 'missing PNG must be skipped, not written');
  const latest2 = JSON.parse(fs.readFileSync(path.join(annotationsDir(ROOT), 'latest.json'), 'utf8'));
  check(latest2.id === r2.id, 'latest.json must update on each save');
  const list = listAnnotations(ROOT);
  check(list.length === 2 && list[0].id === r1.id && list[1].id === r2.id, 'listAnnotations must be oldest first');

  // Validation.
  let threw = null;
  try {
    saveAnnotation(ROOT, { version: 2, note: 'x', marks: [] });
  } catch (err) {
    threw = err;
  }
  check(threw instanceof AnnotationError && threw.status === 400, 'version !== 1 must throw AnnotationError 400');
  threw = null;
  try {
    saveAnnotation(ROOT, makeBody('ok', { annotatedPng: 42 }));
  } catch (err) {
    threw = err;
  }
  check(threw instanceof AnnotationError, 'non-string PNG must be rejected');

  // Bad lines are skipped.
  fs.appendFileSync(path.join(annotationsDir(ROOT), 'index.jsonl'), 'not json\n');
  check(listAnnotations(ROOT).length === 2, 'malformed index lines must be skipped');
  fs.writeFileSync(
    path.join(annotationsDir(ROOT), 'index.jsonl'),
    fs.readFileSync(path.join(annotationsDir(ROOT), 'index.jsonl'), 'utf8').replace('not json\n', ''),
  );

  // ------------------------------------------------------------ 3. render
  const md = renderNoteMarkdown(r1.noteJson);
  check(md.includes('first note: check the hangar roof'), 'note.md must contain the note text verbatim');
  check(md.includes(`# Annotation ${r1.id}`), 'note.md must have the annotation heading');
  check(md.includes('## Marks'), 'note.md must have a Marks section');
  check(md.includes('[pin] "hangar"'), 'note.md must show mark kind and label');
  check(md.includes('1.23 km'), 'distances >= 1000 m must render as km');
  check(md.includes('045°'), 'bearings must render as 3 digits with degree sign');
  check(md.includes('near Ajdovscina (800 m, 045° from it)'), 'nearest place must render');
  check(md.includes('ground 118 m'), 'ground height must render');
  check(md.includes('no terrain hit (sky)'), 'a sky mark must render the no-terrain-hit path');
  check(md.includes('Images: annotated '), 'note.md must list image paths');
  check(md.includes('Jet:'), 'note.md must include jet line when telemetry is present');
  const small = renderNoteMarkdown({ id: 'x', note: 'n', marks: [{ n: 1, label: 'a', probe: { hit: true, x: 1, y: 2, z: 3, fromCamera: { distM: 850, rangeM: 850, bearingDeg: 5, dyM: 0 } } }] });
  check(small.includes('850 m') && small.includes('005°'), 'sub-kilometre distance and 3-digit bearing must render');
  // Hangar mark: the probe names the jet part; the note shows a PART line under the mark.
  const partMd = renderNoteMarkdown({
    id: 'hangar', note: 'drop tank', mode: 'hangar',
    marks: [{
      n: 1, kind: 'pin', label: 'fin', anchor: { u: 0.5, v: 0.5 },
      probe: {
        hit: true, u: 0.5, v: 0.5, x: 1, y: 2, z: 3, part: 'tank_L',
        local: { x: -2.28, y: -0.7, z: 0.95 }, fromCamera: { distM: 6.4, rangeM: 6, bearingDeg: 10, dyM: 0 },
      },
    }],
  });
  check(partMd.includes('   -> PART tank_L (local x -2.28 y -0.70 z 0.95, dist 6.4 m)'), 'hangar mark must print a PART line under the mark');
  check(!/PART/.test(renderNoteMarkdown({ marks: [{ n: 1, kind: 'pin', anchor: { u: 0, v: 0 }, probe: { hit: false } }] })), 'marks without a part must not print a PART line');
  const bare = renderNoteMarkdown({});
  check(typeof bare === 'string' && bare.includes('## Marks'), 'renderNoteMarkdown must tolerate missing fields');

  // ------------------------------------------------------------ 4. delivery
  check(undeliveredAnnotations(ROOT).length === 2, 'both annotations must be undelivered before marking');
  markDelivered(ROOT, r1.id);
  const und1 = undeliveredAnnotations(ROOT);
  check(und1.length === 1 && und1[0].id === r2.id, 'markDelivered(first) must leave only the second undelivered');
  markDelivered(ROOT, r2.id);
  check(undeliveredAnnotations(ROOT).length === 0, 'after marking last id nothing is undelivered');
  markDelivered(ROOT, r1.id);
  check(undeliveredAnnotations(ROOT).length === 0, 'markDelivered must not move backwards');

  // ------------------------------------------------------------ 5. plugin
  const pluginRoot = path.join(ROOT, 'plugin');
  const h = makePluginHarness(pluginRoot);
  const postOk = await h.invoke('POST', '/__dev/annotation?x=1', Buffer.from(JSON.stringify(makeBody('plugin note here'))));
  check(postOk.status === 200 && postOk.body && postOk.body.ok === true && idRe.test(postOk.body.id), 'POST must return 200 {ok,id}');
  if (postOk.body && postOk.body.id) {
    check(fs.existsSync(path.join(annotationsDir(pluginRoot), postOk.body.id, 'note.md')), 'POST must write note.md');
  }
  check(h.logs.some((m) => m.startsWith('[annotate] saved ') && m.includes('plugin note here')), 'POST must log [annotate] saved');
  const badJson = await h.invoke('POST', '/__dev/annotation', Buffer.from('{nope'));
  check(badJson.status === 400 && badJson.body.ok === false, 'invalid JSON must return 400 JSON error');
  const badVersion = await h.invoke('POST', '/__dev/annotation', Buffer.from(JSON.stringify({ version: 9 })));
  check(badVersion.status === 400 && badVersion.body.ok === false, 'bad version must return 400 JSON error');
  const huge = await h.invoke('POST', '/__dev/annotation', Buffer.alloc(40 * 1024 * 1024 + 1, 0x20));
  check(huge.status === 413 && huge.body.ok === false, 'payload over 40 MB must return 413');
  const getList = await h.invoke('GET', '/__dev/annotations', null);
  check(getList.status === 200 && Array.isArray(getList.body.annotations) && getList.body.annotations.length === 1, 'GET must list annotations');
  const other = await h.invoke('GET', '/something/else', null);
  check(other.status === 'next', 'unrelated URLs must fall through to next()');

  // ------------------------------------------------------------ 6. hook
  const hookRoot = path.join(ROOT, 'hook');
  saveAnnotation(hookRoot, makeBody('hook note text'));
  const t0 = Date.now();
  const hook1 = runNode(HOOK, [], { FALCON_REPO_ROOT: hookRoot }, '');
  const hookMs = Date.now() - t0;
  check(hook1.status === 0, `hook must exit 0 (got ${hook1.status}) ${hook1.stderr || ''}`);
  check(hook1.stdout.includes('Falcon annotations submitted from the game') && hook1.stdout.includes('hook note text'), 'hook must print the new note');
  check(hookMs < 1500, `hook must finish quickly (took ${hookMs} ms)`);
  const hook2 = runNode(HOOK, [], { FALCON_REPO_ROOT: hookRoot }, '');
  check(hook2.status === 0 && hook2.stdout.trim() === '', 'hook must print nothing the second time');
  const hookNoRoot = runNode(HOOK, [], { FALCON_REPO_ROOT: path.join(ROOT, 'does-not-exist') }, '');
  check(hookNoRoot.status === 0, 'hook must exit 0 when there is no annotation store');

  // ------------------------------------------------------------ 7. wait
  const waitTimeoutRoot = path.join(ROOT, 'wait-timeout');
  const wt = runNode(WAIT, ['--timeout', '1'], { FALCON_REPO_ROOT: waitTimeoutRoot });
  check(wt.status === 0 && wt.stdout.includes('no annotation within 1 s'), 'wait must print timeout message and exit 0');

  const waitBacklogRoot = path.join(ROOT, 'wait-backlog');
  const backlogSave = saveAnnotation(waitBacklogRoot, makeBody('backlog note'));
  const wb = runNode(WAIT, ['--timeout', '5'], { FALCON_REPO_ROOT: waitBacklogRoot });
  check(wb.status === 0 && wb.stdout.includes(`=== FALCON ANNOTATION ${backlogSave.id} ===`), 'wait must print an existing undelivered backlog immediately');
  check(undeliveredAnnotations(waitBacklogRoot).length === 0, 'wait must mark backlog delivered');

  const waitRoot = path.join(ROOT, 'wait-live');
  fs.mkdirSync(waitRoot, { recursive: true });
  const waitPromise = runNodeAsync(WAIT, ['--timeout', '20'], { FALCON_REPO_ROOT: waitRoot });
  await sleep(800);
  const live = saveAnnotation(waitRoot, makeBody('live note while waiting'));
  const waitRes = await waitPromise;
  check(waitRes.code === 0, `wait must exit 0 after a save (got ${waitRes.code})`);
  check(waitRes.stdout.includes(`=== FALCON ANNOTATION ${live.id} ===`), 'wait must print the saved annotation id');
  check(waitRes.stdout.includes('live note while waiting'), 'wait must print note.md contents');
  check(undeliveredAnnotations(waitRoot).length === 0, 'wait must mark the printed annotation delivered');

  // ------------------------------------------------------------ 8. falcon CLI
  const help = runNode(FALCON, ['help'], {});
  check(help.status === 0 && help.stdout.includes('tabs') && help.stdout.includes('annotations'), 'falcon help must print usage and exit 0');

  const falconRoot = path.join(ROOT, 'falcon');
  const fa = saveAnnotation(falconRoot, makeBody('falcon listing note'));
  const fl = runNode(FALCON, ['annotations', '--last', '5'], { FALCON_REPO_ROOT: falconRoot });
  check(fl.status === 0 && fl.stdout.includes(fa.id) && fl.stdout.includes('falcon listing note'), 'falcon annotations must list saved notes');

  const unreachable = runNode(FALCON, ['pos'], { MCP_BRIDGE_PORT: '1' });
  check(unreachable.status === 1 && unreachable.stderr.includes('bridge not reachable on 127.0.0.1:1'), 'unreachable bridge must exit 1 with a clear message');

  const fakeBridge = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/call') {
        const parsed = JSON.parse(body || '{}');
        if (parsed.tool === 'capture_screenshot') {
          res.end(JSON.stringify({ ok: true, tool: parsed.tool, result: { path: '/x/shot.png', width: 1, height: 1 } }));
          return;
        }
        res.end(JSON.stringify({ ok: false, error: { code: 'NO_ACTIVE_TAB', message: 'no tab is visible' } }));
        return;
      }
      res.end(JSON.stringify({ ok: true, active: null, clients: [] }));
    });
  });
  await new Promise((r) => fakeBridge.listen(0, '127.0.0.1', r));
  const port = String(fakeBridge.address().port);
  const shot = await runNodeAsync(FALCON, ['shot', '--nohud'], { MCP_BRIDGE_PORT: port });
  check(shot.code === 0 && shot.stdout.trim() === '/x/shot.png', `falcon shot must print the saved path (got ${shot.code}: ${shot.stdout} ${shot.stderr})`);
  const bad = await runNodeAsync(FALCON, ['pos'], { MCP_BRIDGE_PORT: port });
  check(bad.code === 1 && bad.stderr.includes('NO_ACTIVE_TAB') && bad.stderr.includes('no tab is visible'), 'ok:false must print code and message, exit 1');
  const tabs = await runNodeAsync(FALCON, ['tabs'], { MCP_BRIDGE_PORT: port });
  check(tabs.code === 0 && tabs.stdout.includes('no game tabs connected'), 'falcon tabs must handle an empty client list');
  fakeBridge.close();

  // ------------------------------------------------------------ done
  fs.rmSync(ROOT, { recursive: true, force: true });

  if (failures.length) {
    console.error(`ANNOTATIONS CHECKS FAILED (${failures.length}/${checks}):`);
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }
  console.log(`ALL ANNOTATIONS CHECKS PASSED (${checks} checks)`);
  process.exit(0);
}

main().catch((err) => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.error('ANNOTATIONS CHECKS FAILED: uncaught error');
  console.error(err);
  process.exit(1);
});
