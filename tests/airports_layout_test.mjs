// Node-only layout test for airport furniture (LJAJ tower/hangars on the highway).
//
// Run: node tests/airports_layout_test.mjs
//
// Checks, for every airport in theaters/vipava.json:
//   - grass strips build no generic furniture (only configured ap.buildings);
//   - every placed structure keeps >= AIRPORT_ROAD_CLEARANCE_M from every road
//     centreline in public/media/vipava_osm.json (guard active);
//   - LJAJ has no structure north of its centreline (the reported tower/hangar
//     placement was north of the strip in the annotated view);
//   - configured ap.buildings are placed at their local offsets;
//   - the road guard really removes an item it would otherwise place.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
  buildAirport,
  setAirportRoadLines,
  distanceToRoadLines,
  AIRPORT_ROAD_CLEARANCE_M,
} from '../src/world/airports.js';

// buildAirport makes canvas textures for asphalt fields; Node has no canvas.
// The textures are never sampled here, so a no-op 2D context is enough.
if (typeof globalThis.document === 'undefined') {
  // Any draw call or gradient returns a chainable no-op; image data is a real buffer.
  const sink = new Proxy(function sinkFn() {}, {
    get: () => sink,
    apply: () => sink,
    set: () => true,
  });
  const makeCtx = () => new Proxy({}, {
    get(t, p) {
      if (p === 'getImageData' || p === 'createImageData') {
        return (...args) => {
          const w = p === 'getImageData' ? args[2] : args[0];
          const h = p === 'getImageData' ? args[3] : args[1];
          return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
        };
      }
      return p in t ? t[p] : sink;
    },
    set(t, p, v) {
      t[p] = v;
      return true;
    },
  });
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => makeCtx() }),
  };
}

const here = fileURLToPath(new URL('.', import.meta.url));
const root = here + '../';
const theater = JSON.parse(readFileSync(root + 'theaters/vipava.json', 'utf8'));
const osm = JSON.parse(readFileSync(root + 'public/media/vipava_osm.json', 'utf8'));
const roadLines = osm.roads.map((r) => r.pts);

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}
const fmt = (n) => (Math.round(n * 10) / 10).toFixed(1);

// World-space centres of every mesh tagged userData.structure by buildAirport.
function structuresOf(ap) {
  const group = buildAirport(ap);
  group.updateMatrixWorld(true);
  const out = [];
  for (const child of group.children) {
    if (!child.userData.structure) continue;
    const p = child.getWorldPosition(new THREE.Vector3());
    out.push({ x: p.x, y: p.y, z: p.z });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Every configured airport: guard on, roads from the OSM bake.
setAirportRoadLines(roadLines);
for (const ap of theater.airports) {
  const surface = ap.surface === 'grass' ? 'grass' : 'asphalt';
  const s = structuresOf(ap);
  if (surface === 'grass') {
    check(s.length === (ap.buildings || []).length,
      `${ap.id}: grass strip built ${s.length} structures, expected only the ${(ap.buildings || []).length} configured`);
  }
  let worst = Infinity;
  for (const p of s) worst = Math.min(worst, distanceToRoadLines(p.x, p.z));
  check(worst >= AIRPORT_ROAD_CLEARANCE_M,
    `${ap.id}: structure ${fmt(worst)} m from nearest road (need >= ${AIRPORT_ROAD_CLEARANCE_M} m)`);
  console.log(`${ap.id} (${surface}): ${s.length} structures, nearest road ${fmt(worst)} m`);

  // 2. LJAJ: nothing north of the centreline (z < ap.z is north).
  if (ap.id === 'LJAJ') {
    const north = s.filter((p) => p.z < ap.z);
    check(north.length === 0, `LJAJ: ${north.length} structure(s) north of z=${ap.z}`);
  }
}

// ---------------------------------------------------------------------------
// 3. Configured buildings on a grass strip are placed at local offsets.
{
  const heading = 90;
  const ap = {
    id: 'TEST_GRASS', code: 'TEST', name: 'test', heading, length: 800, width: 50,
    x: 0, z: 0, elevation: 0, surface: 'grass',
    buildings: [
      { type: 'hangar', x: 0, z: 120 },
      { type: 'tower', x: -200, z: 40 },
    ],
  };
  setAirportRoadLines(null);
  const s = structuresOf(ap);
  check(s.length === 2, `configured grass: expected 2 structures, got ${s.length}`);
  // heading 90 -> rotation.y = 0, so local (lx, lz) maps to world (lx, lz).
  const near = (x, z) => s.some((p) => Math.hypot(p.x - x, p.z - z) < 1e-3);
  check(near(0, 120), 'configured hangar not at local (0,120)');
  check(near(-200, 40), 'configured tower not at local (-200,40)');
}

// ---------------------------------------------------------------------------
// 4. Road guard removes a would-be item sitting on a road.
{
  const heading = 90;
  const ap = {
    id: 'TEST_ASPHALT', code: 'TESA', name: 'test', heading, length: 1000, width: 60,
    x: 0, z: 0, elevation: 0, surface: 'asphalt', kind: 'regional',
  };
  setAirportRoadLines(null);
  const free = structuresOf(ap);
  // Tower sits at local (-0.28 L, taxiZ + 430); with heading 90 that is world (-280, taxiZ+430).
  const taxiZ = ap.width * 0.5 + 110;
  const tx = -ap.length * 0.28;
  const tz = taxiZ + 430;
  const towerCount = (list) => list.filter((p) => Math.abs(p.x - tx) < 1e-3 && Math.abs(p.z - tz) < 1e-3).length;
  check(towerCount(free) === 1, 'asphalt without guard: tower missing');

  // A road through the tower site, 5 m away from its centre.
  setAirportRoadLines([[[tx - 300, tz + 5], [tx + 300, tz + 5]]]);
  const guarded = structuresOf(ap);
  check(towerCount(guarded) === 0, 'asphalt with road 5 m from tower: tower not removed');
  check(guarded.length < free.length, 'asphalt guard removed nothing');
  setAirportRoadLines(null);
}

setAirportRoadLines(null);

if (failures.length) {
  console.error(`airports_layout_test: ${failures.length} failure(s) of ${checks} checks`);
  for (const f of failures) console.error('  FAIL ' + f);
  process.exit(1);
}
console.log(`airports_layout_test: OK (${checks} checks)`);
