// Node-only tests for the sun / moon ephemerides (src/sim/astro.js) and the
// date-aware clock (src/sim/time.js).
// Run: node tests/astro_test.mjs
//   1. Ljubljana (46.0569 N, 14.5058 E) sunrise / sunset / noon for a summer and a winter date.
//   2. Polar day returns null sunrise and sunset.
//   3. Moon phase fraction for three dates (full, new, quarter).
//   4. Central European DST switches at 01:00 UTC on the last Sundays of March and October.
//   5. Day presets are clamped into [0, 24) and the label is formatted.
//   6. The clock rolls the calendar date over at midnight in both directions.
//   7. Local clock to UTC conversion and world direction axes.

import assert from 'node:assert/strict';
import {
  sunTimes, sunPosition, moonIllumination, dayPresets, formatDayLabel,
  localClockToMs, centralEuropeOffsetHours, toWorldDir,
} from '../src/sim/astro.js';
import { TimeSystem, parseDateString } from '../src/sim/time.js';

const LJU = { lat: 46.0569, lon: 14.5058 };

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

function near(actual, expected, tol, label) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: got ${actual.toFixed(3)}, expected ${expected} ±${tol}`,
  );
}

check('Ljubljana summer solstice: sunrise ≈05:12, sunset ≈20:58 CEST', () => {
  const t = sunTimes('2024-06-21', LJU.lat, LJU.lon);
  near(t.sunrise, 5 + 12 / 60, 4 / 60, 'sunrise (h)');
  near(t.sunset, 20 + 58 / 60, 4 / 60, 'sunset (h)');
});

check('Ljubljana summer solstice: noon elevation ≈67.4°', () => {
  const t = sunTimes('2024-06-21', LJU.lat, LJU.lon);
  const p = sunPosition(new Date(localClockToMs(2024, 6, 21, t.solarNoon)), LJU.lat, LJU.lon);
  near(p.elevationDeg, 67.4, 0.5, 'noon elevation (deg)');
});

check('Ljubljana winter solstice: sunrise ≈07:41, sunset ≈16:21 CET, noon ≈20.5°', () => {
  const t = sunTimes('2024-12-21', LJU.lat, LJU.lon);
  near(t.sunrise, 7 + 41 / 60, 4 / 60, 'sunrise (h)');
  near(t.sunset, 16 + 21 / 60, 4 / 60, 'sunset (h)');
  const p = sunPosition(new Date(localClockToMs(2024, 12, 21, t.solarNoon)), LJU.lat, LJU.lon);
  near(p.elevationDeg, 20.5, 0.5, 'noon elevation (deg)');
});

check('polar day (Tromsø, midsummer) has no sunrise or sunset', () => {
  const t = sunTimes('2024-06-21', 69.65, 18.96);
  assert.equal(t.sunrise, null);
  assert.equal(t.sunset, null);
  assert.ok(Number.isFinite(t.solarNoon));
});

check('moon phase: 2024-01-25 full (fraction > 0.99)', () => {
  assert.ok(moonIllumination(new Date('2024-01-25T17:54:00Z')).fraction > 0.99);
});

check('moon phase: 2024-01-11 new (fraction < 0.01)', () => {
  assert.ok(moonIllumination(new Date('2024-01-11T11:57:00Z')).fraction < 0.01);
});

check('moon phase: 2024-01-18 quarter (fraction 0.45..0.55)', () => {
  const f = moonIllumination(new Date('2024-01-18T03:52:00Z')).fraction;
  assert.ok(f >= 0.45 && f <= 0.55, `fraction ${f}`);
});

check('DST: 2024-03-31 switches to CEST at 01:00 UTC', () => {
  assert.equal(centralEuropeOffsetHours(new Date('2024-03-31T00:59:00Z')), 1);
  assert.equal(centralEuropeOffsetHours(new Date('2024-03-31T01:00:00Z')), 2);
});

check('DST: 2024-10-27 switches back to CET at 01:00 UTC', () => {
  assert.equal(centralEuropeOffsetHours(new Date('2024-10-27T00:59:00Z')), 2);
  assert.equal(centralEuropeOffsetHours(new Date('2024-10-27T01:00:00Z')), 1);
});

check('localClockToMs uses CEST in summer and CET in winter', () => {
  assert.equal(localClockToMs(2024, 6, 21, 12), Date.UTC(2024, 5, 21, 10));
  assert.equal(localClockToMs(2024, 12, 21, 12), Date.UTC(2024, 11, 21, 11));
});

check('dayPresets: clamped into [0, 23.99] and ordered around sunrise/sunset', () => {
  const p = dayPresets({ sunrise: 0.1, sunset: 23.9, solarNoon: 12 });
  for (const k of Object.keys(p)) {
    assert.ok(p[k] >= 0 && p[k] <= 23.99, `${k} = ${p[k]}`);
  }
  assert.equal(p.dawn, 0);
  const q = dayPresets({ sunrise: 5.2, sunset: 20.97, solarNoon: 13.08 });
  assert.ok(q.dawn < q.morning && q.morning < q.afternoon && q.afternoon < q.golden);
  assert.ok(q.golden < q.dusk && q.dusk < q.night);
});

check('formatDayLabel shows sun range and moon percent', () => {
  const s = formatDayLabel({ sunrise: 5.2, sunset: 20.97, solarNoon: 13 }, 0.63);
  assert.equal(s, '☀ 05:12–20:58  ☾ 63%');
});

check('parseDateString rejects impossible dates', () => {
  assert.deepEqual(parseDateString('2024-02-29'), { y: 2024, m: 2, d: 29 });
  assert.equal(parseDateString('2023-02-29'), null);
  assert.equal(parseDateString('2024-13-01'), null);
  assert.equal(parseDateString('24-06-21'), null);
});

check('TimeSystem: +0.2 h across midnight moves the date forward', () => {
  const t = new TimeSystem();
  t.setDateString('2024-06-21');
  t.setHour(23.9);
  t.addHours(0.2);
  assert.equal(t.dateString, '2024-06-22');
  near(t.hour, 0.1, 1e-6, 'hour after rollover');
});

check('TimeSystem: -0.5 h across midnight moves the date back', () => {
  const t = new TimeSystem();
  t.setDateString('2024-06-22');
  t.setHour(0.2);
  t.addHours(-0.5);
  assert.equal(t.dateString, '2024-06-21');
  near(t.hour, 23.7, 1e-6, 'hour after rollback');
});

check('TimeSystem: month and year boundaries roll correctly', () => {
  const t = new TimeSystem();
  t.setDateString('2024-12-31');
  t.setHour(23.5);
  t.addHours(1);
  assert.equal(t.dateString, '2025-01-01');
  assert.equal(t.setDateString('2024-02-30'), false);
  assert.equal(t.dateString, '2025-01-01');
});

check('toWorldDir: south is +Z, north is -Z, up is +Y', () => {
  const south = toWorldDir(180, 30);
  assert.ok(south.z > 0 && south.y > 0, JSON.stringify(south));
  const north = toWorldDir(0, 0);
  assert.ok(north.z < 0 && Math.abs(north.y) < 1e-12);
  const east = toWorldDir(90, 0);
  assert.ok(east.x > 0);
});

if (failures.length) {
  console.log(`\n${failures.length} astro test(s) failed`);
  process.exit(1);
}
console.log('\nall astro tests passed');
