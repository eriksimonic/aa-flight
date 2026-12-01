import assert from 'node:assert/strict';
import { MouseStick, shape, mergeAxis } from '../src/core/mouse_stick.js';

const T = { 'mouse.sensitivity': 2, 'mouse.centring': 0, 'mouse.deadzone': 0.1, 'mouse.expo': 0, 'mouse.invert': 0 };
const mk = (over = {}) => {
  const t = { ...T, ...over };
  const s = new MouseStick((id) => t[id]);
  s.setEnabled(true);
  return s;
};
const m = (dx, dy, rightHeld = false) => ({ dx, dy, rightHeld });

// integrator: 250 px * 2/1000 = 0.5 deflection; back (dy+) = nose up (+), right (dx+) = roll right (-)
let s = mk({ 'mouse.deadzone': 0 });
s.update(0.016, m(250, 250));
assert.ok(Math.abs(s.py - 0.5) < 1e-9 && Math.abs(s.px + 0.5) < 1e-9);
assert.ok(s.pitch > 0 && s.roll < 0);
s.update(0.016, m(0, -100)); // forward = nose down
assert.ok(Math.abs(s.py - 0.3) < 1e-9);
s.update(0.016, m(0, 100000));
assert.equal(s.py, 1);

// invert
s = mk({ 'mouse.invert': 1, 'mouse.deadzone': 0 });
s.update(0.016, m(0, 100));
assert.ok(s.pitch < 0);

// deadzone + expo
assert.equal(shape(0.05, 0.1, 0), 0);
assert.ok(Math.abs(shape(1, 0.1, 0.5) - 1) < 1e-9);
assert.ok(shape(0.5, 0, 1) < 0.5 && Math.abs(shape(0.5, 0, 1) - 0.125) < 1e-9);

// spring return
s = mk({ 'mouse.centring': 4, 'mouse.deadzone': 0 });
s.update(0.016, m(0, 400));
const before = s.py;
for (let i = 0; i < 120; i++) s.update(0.016, m(0, 0));
assert.ok(s.py < before * 0.01, 'spring returns to centre');
s = mk({ 'mouse.deadzone': 0 }); // centring off
s.update(0.016, m(0, 400));
for (let i = 0; i < 120; i++) s.update(0.016, m(0, 0));
assert.ok(Math.abs(s.py - 0.8) < 1e-9, 'no spring when off');

// merge with keyboard: add + clamp
assert.equal(mergeAxis(1, 0.5), 1);
assert.equal(mergeAxis(-1, 0.25), -0.75);
assert.equal(mergeAxis(0, 0), 0);

// right button pan: stick unchanged, deltas ignored
s = mk({ 'mouse.deadzone': 0 });
s.update(0.016, m(100, 100));
const px = s.px, py = s.py;
s.update(0.016, m(900, 900, true));
assert.equal(s.px, px);
assert.equal(s.py, py);
assert.ok(s.panning);
s.update(0.016, m(0, 0, false));
assert.ok(!s.panning);

// inactive (menus / free cam / photo) forces zero
s.update(0.016, m(50, 50), false);
assert.equal(s.pitch, 0);
assert.equal(s.px, 0);

// reset (blur / pointerlockchange) and disable
s = mk({ 'mouse.deadzone': 0 });
s.update(0.016, m(300, 300));
s.reset();
assert.deepEqual([s.px, s.py, s.pitch, s.roll, s.panning], [0, 0, 0, 0, false]);
s.update(0.016, m(300, 300));
s.setEnabled(false);
assert.equal(s.pitch, 0);
s.update(0.016, m(300, 300));
assert.equal(s.py, 0, 'disabled ignores input');

console.log('mouse_stick_test ok');
