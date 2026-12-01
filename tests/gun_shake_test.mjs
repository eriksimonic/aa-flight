// Gun firing camera shake (I-C68). Run: node tests/gun_shake_test.mjs
import { FlightJuiceSystem } from '../src/sim/juice.js';

const failures = [];
const ok = (c, m) => { if (!c) failures.push(m); };
const dt = 1 / 60;

function burst(fire) {
  const j = new FlightJuiceSystem();
  let max = 0, sq = 0, n = 0;
  for (let i = 0; i < 120; i++) { // 2 s burst, one fired step per frame
    fire(j);
    const s = j.update(dt, {});
    const x = (s.shakeX + (s.gunX || 0)) * (fire.legacy ? 1.6 : 1);
    const y = (s.shakeY + (s.gunY || 0)) * (fire.legacy ? 1.6 : 1);
    const m = Math.hypot(x, y);
    max = Math.max(max, m); sq += m * m; n++;
  }
  // decay after release
  let tail = 0;
  for (let i = 0; i < 12; i++) { const s = j.update(dt, {}); tail = Math.hypot(s.gunX, s.gunY); }
  return { max, rms: Math.sqrt(sq / n), tail };
}
const legacy = (j) => j.addImpulse(0.16, 0.14);
legacy.legacy = true;
const before = burst(legacy);
const after = burst((j) => j.gunFiring());
console.log('before (m)', before, '\nafter  (m)', after);

ok(after.max < 0.01, `cockpit gun shake max ${after.max} should be mm-scale`);
ok(after.max < before.max / 20, 'much smaller than legacy stacked impulses');
ok(after.tail < 3e-4, 'decays quickly after release');
const j = new FlightJuiceSystem();
j.addImpulse(0.4, 0.4);
ok(Math.abs(j.update(dt, {}).shakeX) > 0, 'other impulses still work');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('gun_shake_test ok');
