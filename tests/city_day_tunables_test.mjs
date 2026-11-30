// Daytime urban weight knobs (I-A54): code defaults give a footprint-only grade,
// the uniform packs x=lo, y=hi, z=landuse weight, w=strength, and night shaders
// do not read the day ramp.
// Run: node tests/city_day_tunables_test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultValues, getTunable } from '../src/core/tunables.js';
import { createCityDayUniforms, CITY_DAY_KNOB_IDS } from '../src/world/terrain/city_day_tunables.js';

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

const D = defaultValues();

check('registered defaults are footprint-only (lo 0.95, hi 1.0, landuse 0, strength 1)', () => {
  assert.equal(D['city.day.urbanLo'], 0.95);
  assert.equal(D['city.day.urbanHi'], 1.0);
  assert.equal(D['city.day.landuseUrban'], 0);
  assert.equal(D['city.day.strength'], 1);
});

check('all four knob ids are registered', () => {
  assert.deepEqual(CITY_DAY_KNOB_IDS.slice().sort(), [
    'city.day.landuseUrban', 'city.day.strength', 'city.day.urbanHi', 'city.day.urbanLo',
  ]);
  for (const id of CITY_DAY_KNOB_IDS) assert.ok(id in D, `${id} missing from defaultValues()`);
});

check('uCityDay packs lo, hi, landuse, strength in x, y, z, w', () => {
  const { uCityDay } = createCityDayUniforms();
  // Effective values may carry saved tuning, so compare against getTunable.
  assert.equal(uCityDay.value.x, getTunable('city.day.urbanLo'));
  assert.equal(uCityDay.value.y, getTunable('city.day.urbanHi'));
  assert.equal(uCityDay.value.z, getTunable('city.day.landuseUrban'));
  assert.equal(uCityDay.value.w, getTunable('city.day.strength'));
});

check('base albedo reads uCityDay for the daytime urban weight', () => {
  const src = readFileSync(new URL('../src/world/terrain/shaders/albedo/base.glsl.js', import.meta.url), 'utf8');
  assert.match(src, /uCityDay\.w \* max\( uCityDay\.z \* luGate/);
  assert.match(src, /smoothstep\( uCityDay\.x, max\( uCityDay\.y, uCityDay\.x \+ 0\.001 \), cityUrban \)/);
});

check('fragment parameters declare uCityDay', () => {
  const src = readFileSync(new URL('../src/world/terrain/shaders/fragment_pars.glsl.js', import.meta.url), 'utf8');
  assert.match(src, /uniform vec4 uCityDay;/);
});

check('night shaders do not read the daytime ramp', () => {
  for (const f of ['sheen.glsl.js', 'citylights.glsl.js']) {
    const src = readFileSync(new URL(`../src/world/terrain/shaders/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /uCityDay/, f);
  }
});

console.log(`city_day_tunables_test: ${passed} passed${process.exitCode ? ' (with failures)' : ''}`);
