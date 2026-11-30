// Free Cam clock entry: parsing, validated apply, readout text.
import assert from 'node:assert/strict';
import { TimeSystem, formatHourClock } from '../src/sim/time.js';
import {
  parseClockEntry, parseDateEntry, applyClockEntry, formatClockReadout,
} from '../src/sim/clock_entry.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

check('parseClockEntry accepts H:MM and HH:MM', () => {
  assert.deepEqual(parseClockEntry('5:07'), { hour: 5, minute: 7 });
  assert.deepEqual(parseClockEntry(' 05:40 '), { hour: 5, minute: 40 });
  assert.deepEqual(parseClockEntry('23:59'), { hour: 23, minute: 59 });
  assert.deepEqual(parseClockEntry('0:00'), { hour: 0, minute: 0 });
});

check('parseClockEntry rejects out-of-range and malformed input', () => {
  for (const bad of ['24:00', '23:60', '12', '12:5:1', 'ab:cd', '', '-1:00', '1.5:00', null]) {
    assert.equal(parseClockEntry(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

check('parseDateEntry validates real calendar days', () => {
  assert.deepEqual(parseDateEntry('2026-11-30'), { y: 2026, m: 11, d: 30 });
  assert.deepEqual(parseDateEntry(' 2024-02-29 '), { y: 2024, m: 2, d: 29 });
  assert.equal(parseDateEntry('2025-02-29'), null);
  assert.equal(parseDateEntry('2026-13-01'), null);
  assert.equal(parseDateEntry('30-11-2026'), null);
});

check('applyClockEntry sets exact minute and keeps date when date is blank', () => {
  const t = new TimeSystem();
  t.setDateString('2026-06-15');
  const r = applyClockEntry(t, { time: '05:40', date: '' });
  assert.equal(r.ok, true);
  assert.equal(r.clock, '05:40');
  assert.equal(t.clock, '05:40');
  assert.equal(t.dateString, '2026-06-15');
});

check('applyClockEntry sets minute precision across the full day', () => {
  const t = new TimeSystem();
  for (let h = 0; h < 24; h++) {
    for (const m of [0, 1, 29, 30, 59]) {
      const text = `${h}:${String(m).padStart(2, '0')}`;
      const r = applyClockEntry(t, { time: text });
      assert.equal(r.ok, true, text);
      assert.equal(t.clock, formatHourClock((h * 60 + m) / 60));
      assert.equal(t.clock, `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, text);
    }
  }
});

check('applyClockEntry sets date together with time', () => {
  const t = new TimeSystem();
  const r = applyClockEntry(t, { time: '18:05', date: '2027-01-02' });
  assert.deepEqual(r, { ok: true, clock: '18:05', date: '2027-01-02' });
  assert.equal(t.dateString, '2027-01-02');
});

check('applyClockEntry writes nothing when any field is invalid', () => {
  const t = new TimeSystem();
  t.setDateString('2026-03-10');
  t.setHour(9.5);
  assert.deepEqual(applyClockEntry(t, { time: '25:00', date: '2027-01-02' }), { ok: false, field: 'time' });
  assert.deepEqual(applyClockEntry(t, { time: '07:15', date: '2027-02-30' }), { ok: false, field: 'date' });
  assert.equal(t.clock, '09:30');
  assert.equal(t.dateString, '2026-03-10');
});

check('formatClockReadout shows time and date', () => {
  const t = new TimeSystem();
  t.setDateString('2026-11-30');
  t.setHour(5 + 40 / 60);
  t.scaleIndex = 0;
  t.paused = false;
  assert.equal(formatClockReadout(t), '05:40 · 2026-11-30');
});

check('formatClockReadout adds rate above x1 and PAUSED when stopped', () => {
  const t = new TimeSystem();
  t.setDateString('2026-11-30');
  t.setHour(12);
  t.setScaleIndex(2);
  assert.equal(formatClockReadout(t), '12:00 · 2026-11-30 · ×20');
  t.paused = true;
  assert.equal(formatClockReadout(t), '12:00 · 2026-11-30 · PAUSED');
});

console.log(`clock_entry_test: ${passed} checks passed`);
