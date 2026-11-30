// Node-only test for fine time-of-day stepping (src/sim/time.js).
// Run: node tests/time_step_test.mjs
//   1. setHour wraps into [0, 24) for negative and >24 inputs.
//   2. addHours takes fractional steps: +1 min / +10 min / +1 h.
//   3. 60 one-minute steps from 09:00 land on 10:00 (no float drift to 09:59).
//   4. Wrap-around: 23:55 + 5 min = 00:00, and 00:00 - 1 min = 23:59.
//   5. clock and formatHourClock show HH:MM, truncated to the minute.
//   6. The slider's 5-minute grid (step 1/12 h) formats to whole 5-minute labels.

import assert from 'node:assert/strict';
import { TimeSystem, formatHourClock } from '../src/sim/time.js';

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

const at = (h) => {
  const t = new TimeSystem();
  t.setHour(h);
  return t;
};

check('setHour wraps negative and >24 values into [0, 24)', () => {
  assert.equal(at(25).hour, 1);
  assert.equal(at(-0.5).hour, 23.5);
  assert.equal(at(24).hour, 0);
  assert.equal(at(-24).hour, 0);
});

check('addHours steps by fractional hours (1 min, 10 min, 1 h)', () => {
  const t = at(12);
  t.addHours(1 / 60);
  assert.equal(t.clock, '12:01');
  t.addHours(10 / 60);
  assert.equal(t.clock, '12:11');
  t.addHours(1);
  assert.equal(t.clock, '13:11');
  t.addHours(-10 / 60);
  assert.equal(t.clock, '13:01');
});

check('60 one-minute steps from 09:00 give exactly 10:00', () => {
  const t = at(9);
  for (let k = 0; k < 60; k++) t.addHours(1 / 60);
  assert.equal(t.clock, '10:00');
});

check('60 one-minute steps back from 10:00 give exactly 09:00', () => {
  const t = at(10);
  for (let k = 0; k < 60; k++) t.addHours(-1 / 60);
  assert.equal(t.clock, '09:00');
});

check('wrap-around at midnight in both directions', () => {
  const up = at(23 + 55 / 60);
  up.addHours(5 / 60);
  assert.equal(up.clock, '00:00');
  const down = at(0);
  down.addHours(-1 / 60);
  assert.equal(down.clock, '23:59');
});

check('clock formats HH:MM with zero padding', () => {
  assert.equal(at(0).clock, '00:00');
  assert.equal(at(6.2).clock, '06:12');
  assert.equal(at(17.6).clock, '17:36');
  assert.equal(at(23.99).clock, '23:59');
});

check('formatHourClock truncates to the minute and absorbs float drift', () => {
  assert.equal(formatHourClock(10.999999999), '11:00');
  assert.equal(formatHourClock(10.5), '10:30');
  assert.equal(formatHourClock(10.4999), '10:29');
  assert.equal(formatHourClock(24), '00:00');
  assert.equal(formatHourClock(-1 / 60), '23:59');
});

check('5-minute slider grid (k * 5 min) formats to exact whole-minute labels', () => {
  for (let k = 0; k < 288; k++) {
    const minutes = k * 5;
    const h = minutes / 60;
    const expected = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
    assert.equal(formatHourClock(h), expected, `k=${k}`);
  }
  assert.equal(formatHourClock(17 + 7 / 12), '17:35');
});

if (failures.length) {
  console.log(`\n${failures.length} failure(s): ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nall time step tests passed');
