// Master night-light brightness (src/world/night_master.js): default 1 (image unchanged),
// clamped 0..3, live-tracked through NIGHT_MASTER, and every night-emission shader reads it.
// Run: node tests/night_master_test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getTunable, setTunable, clearOverride, defaultValues } from '../src/core/tunables.js';
import { NIGHT_MASTER } from '../src/world/night_master.js';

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

// The registered default is 1 (image unchanged); the effective value is the user's saved
// tuning from src/config/tunables.json, which NIGHT_MASTER must mirror.
const SAVED = getTunable('night.lights.master');
check('default master is 1 (unchanged image); NIGHT_MASTER starts at the saved value', () => {
  assert.equal(defaultValues()['night.lights.master'], 1);
  assert.equal(NIGHT_MASTER.value, SAVED);
});

check('NIGHT_MASTER follows live overrides and clamps to 0..3', () => {
  setTunable('night.lights.master', 2.5);
  assert.equal(NIGHT_MASTER.value, 2.5);
  setTunable('night.lights.master', 9);
  assert.equal(NIGHT_MASTER.value, 3);
  setTunable('night.lights.master', -1);
  assert.equal(NIGHT_MASTER.value, 0);
  clearOverride('night.lights.master');
  assert.equal(NIGHT_MASTER.value, SAVED);
});

const SHADER_FILES = [
  'src/world/terrain/shaders/fragment_pars.glsl.js',
  'src/world/terrain/shaders/sheen.glsl.js',
  'src/world/terrain/detail_material.js',
  'src/world/buildings/house_lights.js',
  'src/world/buildings/materials.js',
  'src/world/footprint_city/material.js',
  'src/world/terrain/town_glow_volume.js',
  'src/world/terrain/night_lights.js',
];

check('every night-emission source declares and reads uNightMaster', () => {
  for (const f of SHADER_FILES) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(src.includes('uNightMaster'), `${f} does not reference uNightMaster`);
  }
});

check('building window emission is multiplied by the master', () => {
  const src = readFileSync(new URL('../src/world/buildings/materials.js', import.meta.url), 'utf8');
  assert.ok(src.includes('lit *= uLightOn * uNightMaster;'));
  assert.ok(src.includes('uniform float uNight, uCullDist, uTime;'));
});

check('master is kept out of the sky, stars and moon sources', () => {
  for (const f of ['src/world/sky.js', 'src/world/stars.js']) {
    try {
      const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      assert.ok(!src.includes('uNightMaster'), `${f} must not use the master`);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
});

console.log(`night_master_test: ${passed} checks passed`);
