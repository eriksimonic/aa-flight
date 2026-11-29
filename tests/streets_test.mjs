// Node-only acceptance test for the baked town streets (FSTR v1).
// Run: node tests/streets_test.mjs
//
// 1. Synthetic FSTR buffer (layout of scripts/bake_streets.py) round-trips:
//    tiles, record counts, class, width (dm -> m), unpaved flag, absolute points.
// 2. Bad magic, bad version, truncated payload and a one-point record -> null.
// 3. loadVipavaStreets fails soft (null) and is not cached on failure.
// 4. If public/media/vipava_streets.bin exists: > 5000 records, finite
//    coordinates, widths within (0, 25.5] m, every record inside its tile.
// 5. Exits 0 and prints ALL STREETS CHECKS PASSED.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  parseStreetsBinary,
  loadVipavaStreets,
  _resetVipavaStreetsCache,
} from '../src/world/dem.js';

const failures = [];
let checks = 0;

function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}

const near = (a, b, eps = 0.06) => Math.abs(a - b) <= eps;

// Writer mirroring scripts/bake_streets.py. `tiles` is [{tx, tz, ways: [...]}],
// each way {x0, z0, widthM, cls, unpaved, pts: [[x, z], ...]} with pts relative
// to (x0, z0) at 0.1 m resolution.
function writeFstr({ tiles, tileSize = 500, originX = -1000, originZ = -500 }) {
  const HEADER = 32;
  const TILE = 16;
  const wayCount = tiles.reduce((s, t) => s + t.ways.length, 0);
  const recs = [];
  const entries = [];
  let first = 0;
  let offset = HEADER + tiles.length * TILE;
  for (const t of tiles) {
    entries.push({ tx: t.tx, tz: t.tz, first, count: t.ways.length, offset });
    for (const w of t.ways) {
      const body = Buffer.alloc(16 + 4 * w.pts.length);
      body.writeFloatLE(w.x0, 0);
      body.writeFloatLE(w.z0, 4);
      body.writeUInt8(Math.round(w.widthM * 10), 8);
      body.writeUInt8(w.cls, 9);
      body.writeUInt8(w.unpaved ? 1 : 0, 10);
      body.writeUInt8(0, 11);
      body.writeUInt16LE(w.pts.length, 12);
      body.writeInt16LE(0, 14);
      w.pts.forEach(([x, z], i) => {
        body.writeInt16LE(Math.round(x * 10), 16 + 4 * i);
        body.writeInt16LE(Math.round(z * 10), 18 + 4 * i);
      });
      recs.push(body);
      offset += body.length;
      first += 1;
    }
  }
  const head = Buffer.alloc(HEADER);
  head.write('FSTR', 0, 'ascii');
  head.writeUInt32LE(1, 4);
  head.writeUInt32LE(wayCount, 8);
  head.writeUInt32LE(tiles.length, 12);
  head.writeFloatLE(tileSize, 16);
  head.writeFloatLE(originX, 20);
  head.writeFloatLE(originZ, 24);
  const table = Buffer.alloc(tiles.length * TILE);
  entries.forEach((e, i) => {
    table.writeInt16LE(e.tx, i * TILE);
    table.writeInt16LE(e.tz, i * TILE + 2);
    table.writeUInt32LE(e.first, i * TILE + 4);
    table.writeUInt32LE(e.count, i * TILE + 8);
    table.writeUInt32LE(e.offset, i * TILE + 12);
  });
  return Buffer.concat([head, table, ...recs]);
}

// ---------------------------------------------------------------- 1. round trip
{
  const buf = writeFstr({
    tiles: [
      {
        tx: 0, tz: 0, ways: [
          { x0: 10.5, z0: -20.25, widthM: 4.5, cls: 7, unpaved: false,
            pts: [[0, 0], [12.3, 0], [12.3, 40.7]] },
          { x0: 100, z0: 100, widthM: 3.0, cls: 9, unpaved: true,
            pts: [[0, 0], [-5, 5]] },
        ],
      },
      {
        tx: -2, tz: 3, ways: [
          { x0: -900, z0: 1400, widthM: 6.0, cls: 4, unpaved: false,
            pts: [[0, 0], [0, 25.6]] },
        ],
      },
    ],
  });
  const parsed = parseStreetsBinary(buf);
  check(parsed !== null, 'valid FSTR buffer must parse');
  if (parsed) {
    check(parsed.count === 3, `count must be 3 records, got ${parsed.count}`);
    check(parsed.tileSize === 500, 'tileSize must round trip');
    check(parsed.originX === -1000 && parsed.originZ === -500, 'origin must round trip');
    check(parsed.tiles.length === 2, 'two tiles expected');
    const t0 = parsed.tiles[0];
    check(t0.tx === 0 && t0.tz === 0, 'tile 0 coordinates');
    check(t0.ways.length === 2, 'tile 0 holds two ways');
    const w0 = t0.ways[0];
    check(w0.cls === 7 && w0.unpaved === false, 'residential paved way flags');
    check(near(w0.width, 4.5, 1e-6), `width must be 4.5 m, got ${w0.width}`);
    check(w0.pts.length === 6, 'three points -> six floats');
    check(near(w0.pts[0], 10.5, 1e-4) && near(w0.pts[1], -20.25, 1e-4), 'first point is (x0, z0)');
    check(near(w0.pts[2], 10.5 + 12.3, 1e-4) && near(w0.pts[3], -20.25, 1e-4), 'second point = (x0 + 12.3, z0)');
    check(near(w0.pts[4], 10.5 + 12.3, 1e-4), 'third point x = x0 + 12.3');
    check(near(w0.pts[5], -20.25 + 40.7, 1e-4), 'third point z = z0 + 40.7');
    const w1 = t0.ways[1];
    check(w1.cls === 9 && w1.unpaved === true, 'living-street gravel way flags');
    check(near(w1.width, 3.0, 1e-6), 'unpaved width round trips');
    const t1 = parsed.tiles[1];
    check(t1.tx === -2 && t1.tz === 3, 'tile 1 coordinates (negative tx)');
    check(near(t1.ways[0].width, 6.0, 1e-6) && t1.ways[0].cls === 4, 'tertiary way in tile 1');
    check(t1.ways[0].pts.every(Number.isFinite), 'tile 1 points finite');
  }
}

// ---------------------------------------------------------------- 2. bad payloads
{
  const good = writeFstr({
    tiles: [{ tx: 0, tz: 0, ways: [{ x0: 0, z0: 0, widthM: 4, cls: 7, unpaved: false, pts: [[0, 0], [5, 0]] }] }],
  });
  const badMagic = Buffer.from(good);
  badMagic.write('FBLD', 0, 'ascii');
  check(parseStreetsBinary(badMagic) === null, 'bad magic must return null');

  const badVersion = Buffer.from(good);
  badVersion.writeUInt32LE(2, 4);
  check(parseStreetsBinary(badVersion) === null, 'unknown version must return null');

  check(parseStreetsBinary(good.subarray(0, good.length - 4)) === null, 'truncated payload must return null');
  check(parseStreetsBinary(good.subarray(0, 16)) === null, 'short header must return null');

  const onePoint = writeFstr({
    tiles: [{ tx: 0, tz: 0, ways: [{ x0: 0, z0: 0, widthM: 4, cls: 7, unpaved: false, pts: [[0, 0]] }] }],
  });
  check(parseStreetsBinary(onePoint) === null, 'a one-point record must return null');

  check(parseStreetsBinary(null) === null, 'null input must return null');
  check(parseStreetsBinary(new ArrayBuffer(0)) === null, 'empty buffer must return null');
}

// ---------------------------------------------------------------- 3. loader
{
  _resetVipavaStreetsCache();
  const missing = await loadVipavaStreets('./media/__no_such_streets__.bin');
  check(missing === null, 'missing file must resolve to null');
  const again = await loadVipavaStreets('./media/__no_such_streets__.bin');
  check(again === null, 'failure must not poison the cache');
  _resetVipavaStreetsCache();
}

// ---------------------------------------------------------------- 4. real file
{
  const realPath = fileURLToPath(new URL('../public/media/vipava_streets.bin', import.meta.url));
  if (existsSync(realPath)) {
    const bytes = readFileSync(realPath);
    const parsed = parseStreetsBinary(bytes);
    check(parsed !== null, 'vipava_streets.bin must parse as FSTR v1');
    if (parsed) {
      check(parsed.count > 5000, `real file must hold > 5000 records, got ${parsed.count}`);
      let finite = true;
      let widthsOk = true;
      let inside = true;
      let records = 0;
      for (const tile of parsed.tiles) {
        const x0 = parsed.originX + tile.tx * parsed.tileSize;
        const z0 = parsed.originZ + tile.tz * parsed.tileSize;
        const eps = 0.5;
        for (const way of tile.ways) {
          records++;
          if (!(way.width > 0 && way.width <= 25.5)) widthsOk = false;
          for (let i = 0; i < way.pts.length; i += 2) {
            const x = way.pts[i];
            const z = way.pts[i + 1];
            if (!Number.isFinite(x) || !Number.isFinite(z)) finite = false;
            if (x < x0 - eps || x > x0 + parsed.tileSize + eps
              || z < z0 - eps || z > z0 + parsed.tileSize + eps) inside = false;
          }
        }
      }
      check(records === parsed.count, `record walk must match header count (${records} vs ${parsed.count})`);
      check(finite, 'every real coordinate must be finite');
      check(widthsOk, 'every real width must be in (0, 25.5] m');
      check(inside, 'every real record must lie inside its tile');
    }
  } else {
    console.log('  (public/media/vipava_streets.bin not present: real-file checks skipped)');
  }
}

if (failures.length) {
  console.error(`STREETS TEST FAILED (${failures.length}/${checks}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`ALL STREETS CHECKS PASSED (${checks} checks)`);
