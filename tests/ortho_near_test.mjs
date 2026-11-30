// Near ortho tier (I-C38, docs/features/48-near-ortho-tier.md): layer maths, meta compatibility,
// inert-when-absent, window placement and tunable defaults. Node-safe (no DOM / WebGL).
// Run: node tests/ortho_near_test.mjs

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  OrthoTileStreamer, createOrthoTileUniforms, orthoNearCompatible,
  ORTHO_NEAR_K, ORTHO_LAYER_SLOTS, ORTHO_TILE_MAX_LAYERS,
} from '../src/world/terrain/ortho_tiles.js';
import { getTunable } from '../src/core/tunables.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    console.error(`FAIL ${name}\n${err.stack}`);
    process.exitCode = 1;
  }
}

// Synthetic far meta shaped like public/media/vipava_ortho_tiles.json.
const FAR = {
  version: 1, x0: -50000, z0: -70000, tileM: 8000, cols: 14, rows: 17,
  tilePx: 1024, gutterPx: 32, blendM: 1500, urlPattern: './media/ortho_tiles/{c}_{r}.jpg',
  tiles: [],
};
// Synthetic near meta shaped like public/media/vipava_ortho_near.json.
const NEAR = {
  version: 1, x0: -25600, z0: -16000, tileM: 3200, cols: 13, rows: 10,
  tilePx: 1024, gutterPx: 32, blendM: 1500, urlPattern: './media/ortho_near/{c}_{r}.jpg',
  tiles: [{ id: 0, c: 0, r: 0, field: 0.27 }, { id: 13 * 3 + 4, c: 4, r: 3, field: 0.6 }],
};

check('tunable defaults match the shader-side defaults', () => {
  assert.equal(getTunable('ortho.near.enabled'), 1);
  assert.equal(getTunable('ortho.near.fpLo'), 3.5);
  assert.equal(getTunable('ortho.near.fpHi'), 9);
  assert.equal(getTunable('ortho.near.strength'), 1);
  assert.equal(getTunable('ortho.near.maskLo'), 0.10);
  assert.equal(getTunable('ortho.near.maskHi'), 0.16);
  assert.equal(getTunable('ortho.near.landuseMask'), 0);
  assert.ok(getTunable('ortho.near.fpLo') < getTunable('ortho.near.fpHi'));
  assert.ok(getTunable('ortho.near.maskLo') < getTunable('ortho.near.maskHi'));
});

check('uniform defaults: near grid disabled, slot arrays sized for far + near', () => {
  const u = createOrthoTileUniforms(null);
  assert.equal(u.uOrthoTileId.value.length, ORTHO_LAYER_SLOTS);
  assert.equal(ORTHO_LAYER_SLOTS, ORTHO_TILE_MAX_LAYERS + ORTHO_NEAR_K * ORTHO_NEAR_K);
  assert.equal(ORTHO_LAYER_SLOTS, 45);
  assert.equal(u.uOrthoNearGrid.value.w, 0);
  assert.ok(u.uOrthoTileId.value.every((v) => v === -1));
});

check('orthoNearCompatible: rejects missing, mismatched and empty metas', () => {
  assert.equal(orthoNearCompatible(null, FAR), false);
  assert.equal(orthoNearCompatible(NEAR, null), false);
  assert.equal(orthoNearCompatible({ ...NEAR, version: 2 }, FAR), false);
  assert.equal(orthoNearCompatible({ ...NEAR, tilePx: 512 }, FAR), false);
  assert.equal(orthoNearCompatible({ ...NEAR, gutterPx: 16 }, FAR), false);
  assert.equal(orthoNearCompatible({ ...NEAR, tiles: [] }, FAR), false);
  assert.equal(orthoNearCompatible(NEAR, FAR), true);
});

check('absent near meta: inert, far-only texture depth N*N', () => {
  const u = createOrthoTileUniforms(null);
  const s = new OrthoTileStreamer(FAR, u, 5, null);
  assert.equal(s.near, null);
  assert.equal(s.slots, 25);
  assert.equal(s.tex.image.depth, 25);
  assert.equal(u.uOrthoNearGrid.value.w, 0);
  assert.equal(s.busy(), false);
  s.dispose();
});

check('incompatible near meta is ignored', () => {
  const u = createOrthoTileUniforms(null);
  const s = new OrthoTileStreamer(FAR, u, 5, { ...NEAR, tilePx: 512 });
  assert.equal(s.near, null);
  assert.equal(s.slots, 25);
  s.dispose();
});

check('near meta: texture holds N*N far + K*K near layers', () => {
  const u = createOrthoTileUniforms(null);
  const s = new OrthoTileStreamer(FAR, u, 5, NEAR);
  assert.ok(s.near);
  assert.equal(s.nearBase, 25);
  assert.equal(s.slots, 25 + ORTHO_NEAR_K * ORTHO_NEAR_K);
  assert.equal(s.tex.image.depth, 34);
  assert.equal(u.uOrthoNearGrid.value.w, ORTHO_NEAR_K);
  assert.equal(u.uOrthoNearGrid.value.z, NEAR.tileM);
  s.dispose();
});

check('far layer maths is toroidal over N and never leaves [0, N*N)', () => {
  const s = new OrthoTileStreamer(FAR, createOrthoTileUniforms(null), 5, null);
  for (let tx = -12; tx < 30; tx++) {
    for (let tz = -12; tz < 30; tz++) {
      const l = s._layer(tx, tz);
      assert.ok(l >= 0 && l < 25, `far layer ${l} out of range at ${tx},${tz}`);
      assert.equal(l, s._layer(tx + 5, tz + 5), 'far layer must repeat every N');
    }
  }
  s.dispose();
});

check('near layer maths is toroidal over K and stays in the near block', () => {
  const s = new OrthoTileStreamer(FAR, createOrthoTileUniforms(null), 5, NEAR);
  const seen = new Set();
  for (let tx = -7; tx < 20; tx++) {
    for (let tz = -7; tz < 20; tz++) {
      const l = s._nearLayer(tx, tz);
      assert.ok(l >= s.nearBase && l < s.slots, `near layer ${l} out of block`);
      assert.equal(l, s._nearLayer(tx + ORTHO_NEAR_K, tz + ORTHO_NEAR_K));
      seen.add(l);
    }
  }
  assert.equal(seen.size, ORTHO_NEAR_K * ORTHO_NEAR_K, 'every near slot is reachable');
  s.dispose();
});

check('near window is centred on the camera tile (tx0 = cx - 1)', () => {
  const u = createOrthoTileUniforms(null);
  const s = new OrthoTileStreamer(FAR, u, 5, NEAR);
  // Camera in near tile (4, 3): x in [4*3200, 5*3200) from x0, z likewise.
  const camX = NEAR.x0 + 4.5 * NEAR.tileM;
  const camZ = NEAR.z0 + 3.5 * NEAR.tileM;
  s._updateNearWindow(camX, camZ);
  assert.deepEqual(s._nwin, { tx0: 3, tz0: 2 });
  // uOrthoNearWin = (xMin, zMin, xMax, zMax) in metres.
  const w = u.uOrthoNearWin.value;
  assert.equal(w.x, NEAR.x0 + 3 * NEAR.tileM);
  assert.equal(w.y, NEAR.z0 + 2 * NEAR.tileM);
  assert.equal(w.z, NEAR.x0 + 6 * NEAR.tileM);
  assert.equal(w.w, NEAR.z0 + 5 * NEAR.tileM);
  s.dispose();
});

check('bundled near meta (if baked) is compatible with the far meta', () => {
  const nearPath = join(root, 'public/media/vipava_ortho_near.json');
  const farPath = join(root, 'public/media/vipava_ortho_tiles.json');
  if (!existsSync(nearPath) || !existsSync(farPath)) return;
  const near = JSON.parse(readFileSync(nearPath, 'utf8'));
  const far = JSON.parse(readFileSync(farPath, 'utf8'));
  assert.equal(orthoNearCompatible(near, far), true);
  assert.equal(near.tiles.length, near.present);
});

console.log(`ortho_near_test: ${passed} passed${process.exitCode ? ' (with failures)' : ''}`);
