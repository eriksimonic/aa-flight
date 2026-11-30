// Dev agent bridge — browser side: tab presence (C1) and world probe tools (C3).
//
//   node tests/dev_probe_test.mjs
//
// Headless: no browser, no server. Part A checks get_position / probe_screen /
// measure against a fake app with a real THREE camera. Part B checks that the
// Node poll stays in legacy form (no presence params). Part C stubs window /
// document / navigator globals to check presence params, focus-driven re-poll,
// pagehide beacon and listener cleanup.

import * as THREE from 'three';
import { McpBridge } from '../src/core/mcp_bridge.js';

let checks = 0;
const failures = [];
function ok(cond, msg, detail = '') {
  checks++;
  if (!cond) failures.push(msg + (detail ? ' — ' + detail : ''));
}
function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function expectCode(promise, code, label) {
  try {
    await promise;
    ok(false, label + ' should throw ' + code);
  } catch (err) {
    ok(err && err.code === code, label + ' -> ' + code, err ? err.code + ': ' + err.message : 'no error');
  }
}
function angleClose(a, b, tol = 0.5) {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d < tol;
}

// ===========================================================================
// Part A — C3 tools on a fake app
// ===========================================================================

// Camera at (0,100,0) pitched -45 deg, looking north over flat ground (y = 0).
// Centre ray hits (0, 0, -100), 141.4 m away.
function makeApp({ lookUp = false } = {}) {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 300000);
  camera.position.set(0, 100, 0);
  camera.rotation.set(lookUp ? 0.5 : -Math.PI / 4, 0, 0);
  camera.updateMatrixWorld();
  return {
    ready: true,
    mode: 'fly',
    camera,
    world: { heightAt: () => 0 },
    aircraft: {
      mode: 'cockpit',
      flight: { position: { x: 0, y: 50, z: 0 }, heading: 0, speed: 0, throttle: 0, quaternion: { x: 0, y: 0, z: 0, w: 1 } },
    },
    _vipavaPlaces: [{ name: 'Ajdovščina', x: 0, z: -1000 }],
    _activeTheater: 'vipava',
  };
}

{
  const app = makeApp();
  const bridge = new McpBridge(app, { autoConnect: false, autoTick: false, telemetryMs: 0 });

  // probe_screen centre
  const probe = await bridge.execute('probe_screen', { points: [{ u: 0.5, v: 0.5 }] });
  const centre = probe.points[0];
  ok(probe.camera && typeof probe.camera.pitch === 'number', 'probe_screen returns camera view');
  ok(probe.viewport === null, 'probe_screen viewport is null in Node', JSON.stringify(probe.viewport));
  ok(Array.isArray(probe.points) && probe.points.length === 1, 'probe_screen returns one result per point');
  ok(centre.hit === true, 'centre probe hits terrain', JSON.stringify(centre));
  ok(Math.abs(centre.x) < 0.5 && Math.abs(centre.y) < 0.5 && Math.abs(centre.z + 100) < 0.5,
    'centre probe hits ~(0,0,-100)', JSON.stringify(centre));
  ok(centre.fromCamera && Math.abs(centre.fromCamera.distM - 141.4) < 0.5,
    'centre probe distance ~141.4 m', JSON.stringify(centre.fromCamera));

  // Top row near the horizon: either a far hit or a sky miss; only the shape is asserted.
  const top = await bridge.execute('probe_screen', { points: [{ u: 0.5, v: 0 }] });
  ok(typeof top.points[0].hit === 'boolean' && top.points[0].v === 0, 'top-row probe has hit/v shape');
  if (top.points[0].hit) ok(top.points[0].fromCamera.distM > 141, 'top-row hit is farther than centre');

  // measure jet -> place (case/diacritic-insensitive)
  const jetToPlace = await bridge.execute('measure', { from: 'jet', to: { place: 'ajdovscina' } });
  ok(Math.abs(jetToPlace.rangeM - 1000) < 0.5, 'jet -> Ajdovscina rangeM ~1000', JSON.stringify(jetToPlace));
  ok(angleClose(jetToPlace.bearingDeg, 0), 'jet -> Ajdovscina bearing ~0', String(jetToPlace.bearingDeg));
  ok(Math.abs(jetToPlace.dyM - -50) < 0.5, 'jet -> place dyM ~ -50 (ground under place)', String(jetToPlace.dyM));
  ok(jetToPlace.to.nearest && jetToPlace.to.nearest[0].name === 'Ajdovščina', 'measure target carries nearest place');

  const placeUpper = await bridge.execute('measure', { from: { place: 'AJDOVSCINA' }, to: 'jet' });
  ok(Math.abs(placeUpper.rangeM - 1000) < 0.5, 'place match is case-insensitive as a from ref too');

  // measure {x,z} -> {x,z}: bearing 90 is due east
  const east = await bridge.execute('measure', { from: { x: 0, z: 0 }, to: { x: 100, z: 0 } });
  ok(angleClose(east.bearingDeg, 90), 'x/z measure bearing 90 (east)', String(east.bearingDeg));
  ok(Math.abs(east.rangeM - 100) < 0.1 && Math.abs(east.distM - 100) < 0.1, 'x/z measure range 100 m');
  ok(east.dyM === 0 && east.from.y === 0, 'x/z measure defaults y to ground height');

  // measure with a screen point and the camera
  const uvToCam = await bridge.execute('measure', { from: { u: 0.5, v: 0.5 }, to: 'camera' });
  ok(Math.abs(uvToCam.distM - 141.4) < 0.5, 'measure {u,v} -> camera distM ~141.4', String(uvToCam.distM));

  // get_position shape
  const pos = await bridge.execute('get_position', {});
  ok(pos.theater === 'vipava', 'get_position theater from _activeTheater');
  ok(pos.jet && pos.jet.x === 0 && pos.jet.y === 50 && typeof pos.jet.headingDeg === 'number'
    && typeof pos.jet.altFt === 'number' && typeof pos.jet.kts === 'number', 'get_position jet shape', JSON.stringify(pos.jet));
  ok(pos.camera && pos.camera.y === 100 && Math.abs(pos.camera.pitch + 45) < 0.5 && pos.camera.fov === 60,
    'get_position camera heading/pitch/fov', JSON.stringify(pos.camera));
  ok(pos.camera.freeCam === false && angleClose(pos.camera.heading, 0), 'get_position camera heading 0 / freeCam false');
  ok(pos.lookAt && pos.lookAt.hit === true && Math.abs(pos.lookAt.z + 100) < 0.5, 'get_position lookAt hits centre');
  ok(pos.viewport === null, 'get_position viewport null in Node');
  ok(JSON.stringify(JSON.parse(JSON.stringify(pos))) === JSON.stringify(pos), 'get_position is JSON-safe');
  ok(JSON.stringify(JSON.parse(JSON.stringify(jetToPlace))) === JSON.stringify(jetToPlace), 'measure is JSON-safe');

  // invalid arguments
  await expectCode(bridge.execute('probe_screen', { points: [] }), 'INVALID_ARGUMENT', 'probe_screen empty points');
  await expectCode(bridge.execute('probe_screen', {}), 'INVALID_ARGUMENT', 'probe_screen missing points');
  await expectCode(bridge.execute('probe_screen', { points: Array.from({ length: 33 }, () => ({ u: 0.5, v: 0.5 })) }),
    'INVALID_ARGUMENT', 'probe_screen 33 points');
  await expectCode(bridge.execute('probe_screen', { points: [{ u: 1.5, v: 0 }] }), 'INVALID_ARGUMENT', 'probe_screen u > 1');
  await expectCode(bridge.execute('probe_screen', { points: [{ u: 0.2, v: NaN }] }), 'INVALID_ARGUMENT', 'probe_screen NaN v');
  await expectCode(bridge.execute('measure', { from: 'jet' }), 'INVALID_ARGUMENT', 'measure missing to');
  await expectCode(bridge.execute('measure', { from: 'nope', to: 'jet' }), 'INVALID_ARGUMENT', 'measure unknown string ref');
  await expectCode(bridge.execute('measure', { from: { place: 'Nowhere' }, to: 'jet' }), 'INVALID_ARGUMENT', 'measure unknown place');
  await expectCode(bridge.execute('measure', { from: { x: 'a', z: 0 }, to: 'jet' }), 'INVALID_ARGUMENT', 'measure non-numeric x');
  await expectCode(bridge.execute('measure', { from: { u: 2, v: 0.5 }, to: 'jet' }), 'INVALID_ARGUMENT', 'measure u out of range');
}

{
  // Sky: camera pitched up, centre ray never hits terrain.
  const bridge = new McpBridge(makeApp({ lookUp: true }), { autoConnect: false, autoTick: false, telemetryMs: 0 });
  const sky = await bridge.execute('probe_screen', { points: [{ u: 0.5, v: 0.5 }] });
  ok(sky.points[0].hit === false, 'sky centre probe reports hit:false', JSON.stringify(sky.points[0]));
  await expectCode(bridge.execute('measure', { from: 'look', to: 'camera' }), 'NO_HIT', 'measure look over sky');
  await expectCode(bridge.execute('measure', { from: { u: 0.5, v: 0.5 }, to: 'camera' }), 'NO_HIT', 'measure {u,v} over sky');
}

// ===========================================================================
// Shared fetch stub
// ===========================================================================

function jsonResponse(obj) {
  return { ok: true, status: 200, json: async () => obj };
}

/**
 * Stub fetch. Every /commands poll stays pending until its signal aborts
 * (like a real long-poll), so the test controls when a re-poll happens.
 */
function makeFetch() {
  const calls = [];
  let polls = 0;
  const fetchFn = (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    if (url.includes('/commands')) {
      polls++;
      return new Promise((_resolve, reject) => {
        const signal = init.signal;
        if (!signal) return;
        const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (signal.aborted) reject(abortErr);
        else signal.addEventListener('abort', () => reject(abortErr), { once: true });
      });
    }
    return Promise.resolve(jsonResponse({ ok: true }));
  };
  return { fetchFn, calls, polls: () => polls };
}

// ===========================================================================
// Part B — Node presence: legacy poll, no presence params
// ===========================================================================

{
  const app = makeApp();
  const stub = makeFetch();
  const bridge = new McpBridge(app, { fetch: stub.fetchFn, autoTick: false, telemetryMs: 0, autoConnect: false, pollWaitMs: 1000 });
  bridge.start();
  await delay(10);
  const polls = stub.calls.filter((c) => c.url.includes('/commands'));
  ok(polls.length >= 1, 'Node start() issues a /commands poll');
  ok(polls.length >= 1 && !polls[0].url.includes('visible='), 'Node /commands has no visible= param', polls[0] && polls[0].url);
  ok(polls.length >= 1 && !polls[0].url.includes('focus'), 'Node /commands has no focus params');
  ok(polls.length >= 1 && polls[0].url.includes('client=' + bridge.clientId), 'Node /commands keeps client= param');
  const tel = stub.calls.find((c) => c.url.endsWith('/telemetry'));
  ok(tel && JSON.parse(tel.body).client === bridge.clientId, 'telemetry POST carries client id');
  bridge.stop();
  await delay(10);
}

// ===========================================================================
// Part C — browser presence with stubbed globals
// ===========================================================================

function makeTarget(extra = {}) {
  const map = new Map();
  const capOf = (opts) => (typeof opts === 'object' && opts !== null ? !!opts.capture : !!opts);
  return Object.assign(
    {
      addEventListener(type, fn, opts) {
        if (!map.has(type)) map.set(type, []);
        map.get(type).push({ fn, opts });
      },
      removeEventListener(type, fn, opts) {
        const list = map.get(type) || [];
        const i = list.findIndex((e) => e.fn === fn && capOf(e.opts) === capOf(opts));
        if (i >= 0) list.splice(i, 1);
      },
      fire(type, ev = {}) {
        for (const e of [...(map.get(type) || [])]) e.fn({ type, ...ev });
      },
      count() {
        let n = 0;
        for (const list of map.values()) n += list.length;
        return n;
      },
    },
    extra,
  );
}

{
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const beacons = [];

  let docFocus = true;
  const win = makeTarget({ location: { pathname: '/falcon/', search: '?mcp=1' }, innerWidth: 1280, innerHeight: 720 });
  const doc = makeTarget({ hidden: false, title: 'Falcon Test', hasFocus: () => docFocus });
  globalThis.window = win;
  globalThis.document = doc;
  Object.defineProperty(globalThis, 'navigator', {
    value: { sendBeacon: (url, body) => { beacons.push({ url, body }); return true; } },
    configurable: true,
    writable: true,
  });

  try {
    const app = makeApp();
    const stub = makeFetch();
    const bridge = new McpBridge(app, { fetch: stub.fetchFn, autoTick: false, telemetryMs: 0, autoConnect: false, pollWaitMs: 1000 });
    const startedAt = Date.now();
    bridge.start();
    await delay(5);

    const pollUrl = (i) => stub.calls.filter((c) => c.url.includes('/commands'))[i].url;
    const presencePosts = () => stub.calls.filter((c) => c.url.endsWith('/presence') && c.method === 'POST');

    const first = new URL(pollUrl(0));
    ok(first.searchParams.get('visible') === '1', 'browser poll visible=1');
    ok(first.searchParams.get('focus') === '1', 'browser poll focus=1 (document.hasFocus at start)');
    ok(Number(first.searchParams.get('focusAt')) >= startedAt - 1000 && Number(first.searchParams.get('focusAt')) > 0,
      'browser poll focusAt set from start when focused');
    ok(first.searchParams.get('inputAt') === '0', 'browser poll inputAt 0 before any input');
    ok(first.searchParams.get('href') === '/falcon/?mcp=1', 'browser poll href is encoded path+query', first.searchParams.get('href'));
    ok(first.searchParams.get('client') === bridge.clientId, 'browser poll client=');
    const tel = stub.calls.find((c) => c.url.endsWith('/telemetry'));
    ok(tel && JSON.parse(tel.body).client === bridge.clientId, 'browser telemetry POST carries client id');

    // blur: immediate POST /presence, poll aborted and re-registered without backoff
    docFocus = false;
    win.fire('blur');
    await delay(60);
    ok(stub.polls() === 2, 'blur re-registers the poll without backoff (300 ms)', 'polls=' + stub.polls());
    ok(presencePosts().length === 1, 'blur POSTs /presence once', 'posts=' + presencePosts().length);
    const blurBody = presencePosts()[0] && JSON.parse(presencePosts()[0].body);
    ok(blurBody && blurBody.focus === false && blurBody.visible === true && blurBody.client === bridge.clientId,
      'presence POST body shape on blur', JSON.stringify(blurBody));
    ok(blurBody && typeof blurBody.title === 'string' && blurBody.href === '/falcon/?mcp=1', 'presence POST carries title and href');
    ok(new URL(pollUrl(1)).searchParams.get('focus') === '0', 'next poll reports focus=0 after blur');

    // visibilitychange: hidden tab
    doc.hidden = true;
    doc.fire('visibilitychange');
    await delay(60);
    ok(stub.polls() === 3, 'visibilitychange re-registers the poll', 'polls=' + stub.polls());
    ok(presencePosts().length === 2 && JSON.parse(presencePosts()[1].body).visible === false, 'visibilitychange POSTs visible:false');
    ok(new URL(pollUrl(2)).searchParams.get('visible') === '0', 'poll after hide reports visible=0');
    doc.hidden = false;

    // input: pointerdown POSTs once; a burst within 2 s is throttled; inputAt reaches the next poll
    win.fire('pointerdown');
    win.fire('keydown');
    win.fire('wheel');
    await delay(5);
    ok(presencePosts().length === 3, 'input burst POSTs at most once per 2 s', 'posts=' + presencePosts().length);

    // focus again: focusAt moves and the poll carries inputAt
    docFocus = true;
    win.fire('focus');
    await delay(60);
    ok(stub.polls() === 4, 'focus re-registers the poll', 'polls=' + stub.polls());
    const last = new URL(pollUrl(3));
    ok(Number(last.searchParams.get('inputAt')) > 0, 'poll after input carries inputAt', last.searchParams.get('inputAt'));
    ok(Number(last.searchParams.get('focusAt')) >= Number(last.searchParams.get('inputAt')) - 5000
      && last.searchParams.get('focus') === '1', 'poll after focus carries focus=1 and focusAt');

    // pagehide: sendBeacon with gone:true
    win.fire('pagehide');
    ok(beacons.length === 1 && beacons[0].url === bridge.url + '/presence', 'pagehide sends beacon to /presence', JSON.stringify(beacons));
    const beaconBody = beacons[0] && JSON.parse(beacons[0].body);
    ok(beaconBody && beaconBody.gone === true && beaconBody.client === bridge.clientId, 'pagehide beacon body {client, gone:true}');

    // stop: pending poll aborts, all listeners removed
    ok(win.count() > 0 && doc.count() > 0, 'listeners attached while running');
    bridge.stop();
    await delay(10);
    ok(win.count() === 0 && doc.count() === 0, 'stop() removes all presence listeners',
      'window=' + win.count() + ' document=' + doc.count());
    const before = presencePosts().length;
    win.fire('focus');
    await delay(10);
    ok(presencePosts().length === before && stub.polls() === 4, 'no presence POST or re-poll after stop()');
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
    if (savedDocument === undefined) delete globalThis.document;
    else globalThis.document = savedDocument;
    if (savedNavDesc) Object.defineProperty(globalThis, 'navigator', savedNavDesc);
    else delete globalThis.navigator;
  }
}

// ===========================================================================
// Summary
// ===========================================================================

if (failures.length) {
  console.log('FAIL dev_probe_test: ' + failures.length + ' of ' + checks + ' checks failed');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('PASS dev_probe_test: ' + checks + ' checks');
