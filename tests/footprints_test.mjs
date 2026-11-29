// Node-only test for the FPRT v1 footprint parser (scripts/bake_footprints.py).
//
// Run: node tests/footprints_test.mjs
//
// 1. A synthetic 2-tile buffer (3 buildings, one L-shaped) parses back to the
//    exact header, tile table, attributes and absolute polygon coordinates.
// 2. Bad magic, bad version, header/table/record truncation and an inconsistent
//    tile table all resolve to null.
// 3. If public/media/vipava_footprints.bin has been baked, it parses, holds more
//    than 30k buildings, and every polygon has >= 3 finite vertices and a
//    positive (counter-clockwise) shoelace area.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseFootprintsBinary,
  loadVipavaFootprints,
  _resetVipavaFootprintsCache,
} from '../src/world/dem/footprints_bin.js';

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}
function near(a, b, eps = 1e-3) {
  return Math.abs(a - b) <= eps;
}

// ---------------------------------------------------------------------------
// Synthetic FPRT builder (mirrors the layout documented in bake_footprints.py)
// ---------------------------------------------------------------------------
const TILE = 500;

function encodeRecord(b) {
  // b.verts are offsets from (cx, cz) in decimetres.
  const n = b.verts.length / 2;
  const size = 20 + 4 * n;
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  dv.setFloat32(0, b.cx, true);
  dv.setFloat32(4, b.cz, true);
  dv.setUint16(8, Math.round(b.h * 10), true);
  dv.setUint16(10, Math.round(b.minH * 10), true);
  dv.setUint8(12, b.kind);
  dv.setUint8(13, b.roof);
  dv.setUint8(14, b.levels);
  dv.setUint8(15, b.colorSeed);
  dv.setUint16(16, n, true);
  dv.setUint16(18, b.flags, true);
  for (let v = 0; v < n; v++) {
    dv.setInt16(20 + 4 * v, b.verts[2 * v], true);
    dv.setInt16(20 + 4 * v + 2, b.verts[2 * v + 1], true);
  }
  return new Uint8Array(buf);
}

function buildFprt(tiles, opts = {}) {
  const { magic = 'FPRT', version = 1, origin = [0, 0], count = null } = opts;
  const total = tiles.reduce((s, t) => s + t.buildings.length, 0);
  const tileCount = tiles.length;
  const headerBytes = 32;
  const tableBytes = 16 * tileCount;
  const recs = tiles.map((t) => t.buildings.map(encodeRecord));
  const recBytes = recs.map((list) => list.reduce((s, r) => s + r.length, 0));
  const totalBytes = headerBytes + tableBytes + recBytes.reduce((s, v) => s + v, 0);
  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = magic.charCodeAt(i);
  dv.setUint32(4, version, true);
  dv.setUint32(8, count === null ? total : count, true);
  dv.setUint32(12, tileCount, true);
  dv.setFloat32(16, TILE, true);
  dv.setFloat32(20, origin[0], true);
  dv.setFloat32(24, origin[1], true);
  dv.setUint32(28, 0, true);
  let offset = headerBytes + tableBytes;
  let first = 0;
  for (let t = 0; t < tileCount; t++) {
    const o = headerBytes + 16 * t;
    dv.setInt16(o, tiles[t].tx, true);
    dv.setInt16(o + 2, tiles[t].tz, true);
    dv.setUint32(o + 4, first, true);
    dv.setUint32(o + 8, tiles[t].buildings.length, true);
    dv.setUint32(o + 12, offset, true);
    let p = offset;
    for (const r of recs[t]) {
      out.set(r, p);
      p += r.length;
    }
    offset = p;
    first += tiles[t].buildings.length;
  }
  return out.buffer;
}

function shoelace(pts) {
  let s = 0;
  const n = pts.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    s += pts[2 * i] * pts[2 * j + 1] - pts[2 * j] * pts[2 * i + 1];
  }
  return 0.5 * s;
}

// ---------------------------------------------------------------------------
// 1. Synthetic round trip
// ---------------------------------------------------------------------------
// Tile (0,0): a 10 m square at (100, 100) and an L-shape centred at (220, 260).
// Tile (1,0): a triangle at (640, 120).
const square = {
  cx: 100, cz: 100, h: 12.5, minH: 0, kind: 1, roof: 1, levels: 4, colorSeed: 17, flags: 0,
  // 10 m x 10 m, CCW: (-5,-5) (5,-5) (5,5) (-5,5) in decimetres = +-50
  verts: [-50, -50, 50, -50, 50, 50, -50, 50],
};
const lshape = {
  cx: 220, cz: 260, h: 7.0, minH: 3.0, kind: 0, roof: 3, levels: 0, colorSeed: 201, flags: 1,
  // L: 20 m wide, 10 m deep bottom bar + 10 m tall left stem, CCW, 6 vertices
  // (-10,-5) (10,-5) (10,-0)... expressed as dm offsets from centre:
  verts: [-100, -50, 100, -50, 100, 0, 0, 0, 0, 100, -100, 100],
};
const triangle = {
  cx: 640, cz: 120, h: 30.0, minH: 0, kind: 3, roof: 2, levels: 8, colorSeed: 3, flags: 0,
  verts: [-30, -30, 30, -30, 0, 40],
};
const buf = buildFprt([
  { tx: 0, tz: 0, buildings: [square, lshape] },
  { tx: 1, tz: 0, buildings: [triangle] },
], { origin: [0, 0] });

const fprt = parseFootprintsBinary(buf);
check(fprt !== null, 'synthetic FPRT buffer must parse');
if (fprt) {
  check(fprt.count === 3, `count must be 3, got ${fprt.count}`);
  check(fprt.tileSize === 500, `tileSize must be 500, got ${fprt.tileSize}`);
  check(fprt.origin.x === 0 && fprt.origin.z === 0, 'origin must be (0,0)');
  check(fprt.tiles.length === 2, `tiles length must be 2, got ${fprt.tiles.length}`);
  if (fprt.tiles.length === 2) {
    const [t0, t1] = fprt.tiles;
    check(t0.tx === 0 && t0.tz === 0 && t0.first === 0 && t0.count === 2,
      `tile 0 table entry wrong: ${JSON.stringify(t0)}`);
    check(t1.tx === 1 && t1.tz === 0 && t1.first === 2 && t1.count === 1,
      `tile 1 table entry wrong: ${JSON.stringify(t1)}`);
    check(t1.offset > t0.offset, 'tile offsets must increase');
  }

  const t0 = fprt.buildingsInTile(0);
  check(t0.length === 2, `tile 0 must hold 2 buildings, got ${t0.length}`);
  const sq = t0[0];
  check(near(sq.cx, 100) && near(sq.cz, 100), 'square centroid must be (100,100)');
  check(near(sq.h, 12.5, 1e-6) && near(sq.minH, 0, 1e-6), 'square heights wrong');
  check(sq.kind === 1 && sq.roof === 1 && sq.levels === 4 && sq.colorSeed === 17 && sq.flags === 0,
    `square attributes wrong: ${JSON.stringify({ ...sq, pts: undefined })}`);
  check(sq.pts instanceof Float32Array && sq.pts.length === 8, 'square must have 4 vertices');
  check(near(sq.pts[0], 95) && near(sq.pts[1], 95) && near(sq.pts[4], 105) && near(sq.pts[5], 105),
    `square absolute vertices wrong: ${Array.from(sq.pts)}`);
  check(near(shoelace(sq.pts), 100, 1e-3), `square area must be 100 m2, got ${shoelace(sq.pts)}`);

  const L = t0[1];
  check(L.pts.length === 12, `L-shape must have 6 vertices, got ${L.pts.length / 2}`);
  check(near(L.cx, 220) && near(L.cz, 260), 'L centroid wrong');
  check(near(L.h, 7.0, 1e-6) && near(L.minH, 3.0, 1e-6), 'L heights wrong');
  check(L.kind === 0 && L.roof === 3 && L.levels === 0 && L.colorSeed === 201 && L.flags === 1,
    'L attributes wrong');
  check(near(L.pts[0], 210) && near(L.pts[1], 255), 'L first absolute vertex wrong');
  // Area: bottom bar 20 x 5 = 100 m2 plus stem 10 x 10 = 100 m2 -> 200 m2.
  check(near(shoelace(L.pts), 200, 1e-2), `L area must be 200 m2, got ${shoelace(L.pts)}`);

  const t1b = fprt.buildingsInTile(1);
  check(t1b.length === 1, `tile 1 must hold 1 building, got ${t1b.length}`);
  const tri = t1b[0];
  check(near(tri.cx, 640) && near(tri.cz, 120), 'triangle centroid wrong');
  check(near(tri.h, 30.0, 1e-6) && tri.kind === 3 && tri.roof === 2 && tri.levels === 8,
    'triangle attributes wrong');
  check(tri.pts.length === 6 && near(tri.pts[4], 640) && near(tri.pts[5], 124),
    `triangle vertices wrong: ${Array.from(tri.pts)}`);
  check(shoelace(tri.pts) > 0, 'triangle must be CCW (positive area)');
  check(fprt.buildingsInTile(99).length === 0, 'out-of-range tile index must be empty');
}

// ---------------------------------------------------------------------------
// 2. Invalid buffers resolve to null
// ---------------------------------------------------------------------------
check(parseFootprintsBinary(buildFprt([{ tx: 0, tz: 0, buildings: [square] }], { magic: 'FBLD' })) === null,
  'bad magic must be null');
check(parseFootprintsBinary(buildFprt([{ tx: 0, tz: 0, buildings: [square] }], { version: 2 })) === null,
  'bad version must be null');
check(parseFootprintsBinary(buildFprt([{ tx: 0, tz: 0, buildings: [square] }], { count: 5 })) === null,
  'header count disagreeing with tiles must be null');
const good = buildFprt([{ tx: 0, tz: 0, buildings: [square, lshape] }, { tx: 1, tz: 0, buildings: [triangle] }]);
check(parseFootprintsBinary(good) !== null, 'control buffer must parse');
check(parseFootprintsBinary(good.slice(0, 20)) === null, 'header truncation must be null');
check(parseFootprintsBinary(good.slice(0, 32 + 16)) === null, 'tile-table truncation must be null');
check(parseFootprintsBinary(good.slice(0, good.byteLength - 4)) === null,
  'record truncation must be null');
check(parseFootprintsBinary(good.slice(0, good.byteLength - 1)) === null,
  'single-byte truncation must be null');
check(parseFootprintsBinary(new ArrayBuffer(0)) === null, 'empty buffer must be null');
check(parseFootprintsBinary(null) === null, 'null input must be null');

// A tile whose byte offset points back into the tile table must be rejected.
const corrupt = new Uint8Array(good.slice(0));
new DataView(corrupt.buffer).setUint32(32 + 12, 40, true);
check(parseFootprintsBinary(corrupt.buffer) === null, 'tile offset inside the table must be null');

// Loader: a missing file resolves to null (no DOM, no cache poisoning).
_resetVipavaFootprintsCache();
const missing = await loadVipavaFootprints('./media/__no_such_footprints__.bin');
check(missing === null, 'loader must resolve to null for a missing file');
_resetVipavaFootprintsCache();

// ---------------------------------------------------------------------------
// 3. Baked payload (only when it exists)
// ---------------------------------------------------------------------------
const here = path.dirname(fileURLToPath(import.meta.url));
const baked = path.join(here, '..', 'public', 'media', 'vipava_footprints.bin');
let bakedChecked = false;
if (fs.existsSync(baked)) {
  bakedChecked = true;
  const raw = fs.readFileSync(baked);
  const real = parseFootprintsBinary(new Uint8Array(raw));
  check(real !== null, 'baked vipava_footprints.bin must parse as FPRT v1');
  if (real) {
    check(real.count > 30000, `baked footprint count must exceed 30000, got ${real.count}`);
    let seen = 0;
    let badVerts = 0;
    let badCoords = 0;
    let badArea = 0;
    for (let t = 0; t < real.tiles.length; t++) {
      for (const b of real.buildingsInTile(t)) {
        seen++;
        const n = b.pts.length / 2;
        if (n < 3) badVerts++;
        let finite = Number.isFinite(b.cx) && Number.isFinite(b.cz);
        for (let k = 0; finite && k < b.pts.length; k++) finite = Number.isFinite(b.pts[k]);
        if (!finite) badCoords++;
        if (!(shoelace(b.pts) > 0)) badArea++;
      }
    }
    check(seen === real.count, `walked ${seen} buildings, header says ${real.count}`);
    check(badVerts === 0, `${badVerts} baked footprints have fewer than 3 vertices`);
    check(badCoords === 0, `${badCoords} baked footprints have non-finite coordinates`);
    check(badArea === 0, `${badArea} baked footprints have non-positive area`);
  }
}

// ---------------------------------------------------------------------------
if (failures.length) {
  console.error(`footprints_test: ${failures.length} of ${checks} checks FAILED`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`footprints_test: all ${checks} checks passed` +
  (bakedChecked ? ' (baked payload verified)' : ' (no baked payload found; synthetic only)'));
