// Headless test for the baked per-lake colour tier (task L1, scripts/bake_lake_colors.py).
// Run: node tests/lake_tier_test.mjs
//
// No DOM and no WebGL:
//   1. Without vipava_lakes.png the tier is inert: uHasLakes = 0, the neutral
//      map has A = 0, and the water binder with no lake bind leaves it off.
//   2. A bound lake map switches uHasLakes on, carries the box and the texel
//      size, and clearWaterTextures() switches it off again.
//   3. The shader carries the lake uniforms and the drawdown / clarity wiring.
//   4. If the baked meta file exists, its box and grid match LAKE_TIER.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createDetailUniforms } from '../src/world/terrain/detail_material.js';
import { TerrainTextureMethods } from '../src/world/terrain/view_textures.js';
import { LAKE_TIER, neutralLakeTexture } from '../src/world/terrain/textures.js';
import { DETAIL_FRAGMENT_PARS, DETAIL_WATER } from '../src/world/terrain/shaders/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}

// -- 1. inert without the baked file --------------------------------------
const view = {};
const u = createDetailUniforms(view);
check(u.uHasLakes.value === 0, 'uHasLakes must default to 0 (no lake file yet)');
check(view._neutralLake instanceof THREE.DataTexture, 'createDetailUniforms must create the shared neutral lake map');
check(u.uLakeColor.value === view._neutralLake, 'uLakeColor must start on the shared neutral map');
const neutralPx = view._neutralLake.image.data;
check(view._neutralLake.image.width === 1 && view._neutralLake.image.height === 1, 'neutral lake map must be 1x1');
check(neutralPx[3] === 0, 'neutral lake map must have A = 0 (not a lake)');
check(neutralLakeTexture().image.data[3] === 0, 'neutralLakeTexture() must encode A = 0');

// Binder with no lake bind: the water chain runs without a lake file.
const fake = Object.assign(Object.create(TerrainTextureMethods.prototype), {
  detailUniforms: u,
  _neutralSea: new THREE.DataTexture(new Uint8Array(4), 1, 1),
  _neutralRiver: new THREE.DataTexture(new Uint8Array(4), 1, 1),
  _neutralCoast: new THREE.DataTexture(new Uint8Array(4), 1, 1),
  _neutralLake: view._neutralLake,
});
fake.setWaterTextures({ sea: null, hd: null, reg: null, coast: null, lakes: null, meta: null });
check(u.uHasLakes.value === 0, 'setWaterTextures without lakes must keep the lake tier off');
check(u.uLakeColor.value === view._neutralLake, 'lake sampler must fall back to the neutral map');

// -- 2. bound lake map on / off --------------------------------------------
const tex = { image: { width: 4096, height: 3072 } };
const meta = { xMin: LAKE_TIER.xMin, xMax: LAKE_TIER.xMax, zMin: LAKE_TIER.zMin, zMax: LAKE_TIER.zMax,
  width: LAKE_TIER.width, height: LAKE_TIER.height };
fake.setWaterTextures({ lakes: { tex, meta } });
check(u.uHasLakes.value === 1, 'a bound lake map must switch uHasLakes on');
check(u.uLakeColor.value === tex, 'bound lake map must reach uLakeColor');
check(u.uLakeSize.value.x === 4096 && u.uLakeSize.value.y === 3072, 'uLakeSize must carry the texel grid');
const b = u.uLakeBounds.value;
check(Math.abs(b.x - LAKE_TIER.xMin) < 1e-6 && Math.abs(b.y - LAKE_TIER.zMin) < 1e-6,
  'uLakeBounds.xy must be (xMin, zMin)');
check(Math.abs(b.z - 1 / (LAKE_TIER.xMax - LAKE_TIER.xMin)) < 1e-12
  && Math.abs(b.w - 1 / (LAKE_TIER.zMax - LAKE_TIER.zMin)) < 1e-12,
  'uLakeBounds.zw must be 1/span');
check(tex.colorSpace === THREE.NoColorSpace && tex.flipY === false,
  'lake map must be linear NoColorSpace with flipY = false');
fake.clearWaterTextures();
check(u.uHasLakes.value === 0, 'clearWaterTextures() must switch the lake tier off');

// -- 3. shader wiring -----------------------------------------------------
for (const decl of ['uniform sampler2D uLakeColor;', 'uniform vec4 uLakeBounds;',
  'uniform vec2 uLakeSize;', 'uniform float uHasLakes;']) {
  check(DETAIL_FRAGMENT_PARS.includes(decl), `fragment pars must declare: ${decl}`);
}
for (const tok of ['swLkHas', 'swLkRes', 'swLkClar', 'swMud', 'swBankRefl', 'uLakeColor', 'uHasLakes']) {
  check(DETAIL_WATER.includes(tok), `water chunk must use ${tok}`);
}
check(DETAIL_WATER.includes('pow( swLkRgbTex.rgb, vec3( 2.2 ) )'),
  'lake photo colour must be decoded from sRGB in the shader');

// -- 4. baked meta matches the tier, when present -------------------------
const metaPath = path.join(root, 'public', 'media', 'vipava_lakes_meta.json');
if (fs.existsSync(metaPath)) {
  const baked = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  check(baked.xMin === LAKE_TIER.xMin && baked.xMax === LAKE_TIER.xMax
    && baked.zMin === LAKE_TIER.zMin && baked.zMax === LAKE_TIER.zMax,
  'vipava_lakes_meta.json box must match LAKE_TIER');
  check(baked.width === LAKE_TIER.width && baked.height === LAKE_TIER.height,
    'vipava_lakes_meta.json grid must match LAKE_TIER');
}

if (failures.length) {
  console.error(`lake_tier_test: ${failures.length} of ${checks} checks failed`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`lake_tier_test: ${checks} checks passed`);
