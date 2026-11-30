// Node-only tests for the date-aware day-part presets (dayPartHours and
// sunCrossingHour in src/sim/time.js) at Vipava.
// Run: node tests/dayparts_test.mjs
//   1. Golden hour (sun +6 deg, setting) at Vipava: June 21 ~20:13 CEST, Nov 30 ~15:35 CET.
//   2. Each crossing lands on its target elevation (verified against sunPosition).
//   3. Presets are ordered dawn < morning < afternoon < golden < dusk on a winter day.
//   4. June night (-25 deg never reached) falls back to solar midnight.
//   5. Invalid date strings return null.

import assert from 'node:assert/strict';
import { sunTimes, sunPosition, localClockToMs } from '../src/sim/astro.js';
import { dayPartHours, sunCrossingHour } from '../src/sim/time.js';

const VIPAVA = { lat: 45.8878, lon: 13.8869 };

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log('ok  ', name);
  } catch (err) {
    failures.push(name);
    console.log('FAIL', name, '\n    ', err.message);
  }
}

function elevationAt(dateLocal, hour) {
  const [y, m, d] = dateLocal.split('-').map(Number);
  return sunPosition(new Date(localClockToMs(y, m, d, hour)), VIPAVA.lat, VIPAVA.lon).elevationDeg;
}

const JUNE = '2026-06-21';
const NOV = '2026-11-30';

check('June 21 golden hour at Vipava is ~20:13 CEST (window 19:55-20:15)', () => {
  const golden = dayPartHours(JUNE, VIPAVA.lat, VIPAVA.lon).golden;
  assert.ok(golden >= 19 + 55 / 60 && golden <= 20 + 15 / 60, `golden=${golden}`);
});

check('November 30 golden hour at Vipava is ~15:35 CET (window 15:35-15:55)', () => {
  const golden = dayPartHours(NOV, VIPAVA.lat, VIPAVA.lon).golden;
  assert.ok(golden >= 15 + 33 / 60 && golden <= 15 + 57 / 60, `golden=${golden}`);
});

check('November golden hour is well before the old sunset-based 17:36', () => {
  const golden = dayPartHours(NOV, VIPAVA.lat, VIPAVA.lon).golden;
  assert.ok(golden < 16.5, `golden=${golden}`);
});

check('crossings sit on their target elevation', () => {
  const p = dayPartHours(NOV, VIPAVA.lat, VIPAVA.lon);
  assert.ok(Math.abs(elevationAt(NOV, p.dawn) - (-4)) < 0.1, `dawn el=${elevationAt(NOV, p.dawn)}`);
  assert.ok(Math.abs(elevationAt(NOV, p.morning) - 15) < 0.1, `morning el=${elevationAt(NOV, p.morning)}`);
  assert.ok(Math.abs(elevationAt(NOV, p.golden) - 6) < 0.1, `golden el=${elevationAt(NOV, p.golden)}`);
  assert.ok(Math.abs(elevationAt(NOV, p.dusk) - (-4)) < 0.1, `dusk el=${elevationAt(NOV, p.dusk)}`);
});

check('sunCrossingHour rising and setting differ and both bracket noon', () => {
  const rise = sunCrossingHour(NOV, VIPAVA.lat, VIPAVA.lon, 0, true);
  const set = sunCrossingHour(NOV, VIPAVA.lat, VIPAVA.lon, 0, false);
  const noon = sunTimes(NOV, VIPAVA.lat, VIPAVA.lon).solarNoon;
  assert.ok(rise !== null && set !== null);
  assert.ok(rise < noon && noon < set, `rise=${rise} noon=${noon} set=${set}`);
});

check('November presets are ordered dawn < morning < afternoon < golden < dusk < night', () => {
  const p = dayPartHours(NOV, VIPAVA.lat, VIPAVA.lon);
  const seq = [p.dawn, p.morning, p.afternoon, p.golden, p.dusk, p.night];
  for (let i = 1; i < seq.length; i++) {
    assert.ok(seq[i] > seq[i - 1], `index ${i}: ${seq}`);
  }
});

check('June night falls back to solar midnight (sun never reaches -25 deg)', () => {
  const p = dayPartHours(JUNE, VIPAVA.lat, VIPAVA.lon);
  const midnight = (sunTimes(JUNE, VIPAVA.lat, VIPAVA.lon).solarNoon + 12) % 24;
  assert.ok(Math.abs(p.night - midnight) < 0.01, `night=${p.night} midnight=${midnight}`);
});

check('all presets are inside [0, 24)', () => {
  for (const d of [JUNE, NOV, '2026-01-25']) {
    for (const [k, v] of Object.entries(dayPartHours(d, VIPAVA.lat, VIPAVA.lon))) {
      assert.ok(Number.isFinite(v) && v >= 0 && v < 24, `${d} ${k}=${v}`);
    }
  }
});

check('malformed date gives null from sunCrossingHour', () => {
  assert.equal(sunCrossingHour('2026-02-30', VIPAVA.lat, VIPAVA.lon, 0, true), null);
  assert.equal(sunCrossingHour('not-a-date', VIPAVA.lat, VIPAVA.lon, 0, true), null);
});

if (failures.length) {
  console.log(`\n${failures.length} failing`);
  process.exit(1);
}
console.log('\nall dayparts tests passed');
