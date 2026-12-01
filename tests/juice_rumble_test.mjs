// Continuous rumble (afterburner / buffet / ground roll) camera offset. Run: node tests/juice_rumble_test.mjs
import { FlightJuiceSystem } from '../src/sim/juice.js';

const failures = [];
const ok = (c, m) => { if (!c) failures.push(m); };
const dt = 1 / 60;

function run(state, legacy) {
  const j = new FlightJuiceSystem();
  let max = 0, sq = 0, n = 0;
  for (let i = 0; i < 300; i++) {
    const s = j.update(dt, state);
    let x, y;
    if (legacy) { // old: rumble folded into shakeX/Y * 1.6 (reconstructed)
      const t = j.time;
      let r = 0;
      if (state.afterburner) r += 0.012 + Math.min(0.02, state.speed / 40000);
      if (state.onGround && state.speed > 30) r += 0.01 + Math.min(0.012, state.speed / 6000);
      if (state.buffet) r += state.buffet * 0.045;
      x = (Math.sin(t * 51.7) * 0.65 + Math.sin(t * 27.3 + 1.1) * 0.35) * r * 1.6;
      y = (Math.sin(t * 43.1 + 2.3) * 0.55 + Math.sin(t * 17.9 + 0.4) * 0.45) * r * 1.6;
    } else {
      x = s.shakeX + s.rumbleX; y = s.shakeY + s.rumbleY;
    }
    const m = Math.hypot(x, y);
    max = Math.max(max, m); sq += m * m; n++;
  }
  return { max: +max.toFixed(5), rms: +Math.sqrt(sq / n).toFixed(5) };
}

const cases = {
  afterburner: { afterburner: true, speed: 250 },
  buffet: { buffet: 1, speed: 200 },
  ground: { onGround: true, speed: 70 },
};
for (const [name, st] of Object.entries(cases)) {
  const before = run(st, true), after = run(st, false);
  console.log(name, 'before (m)', before, 'after (m)', after);
  ok(after.max < 0.008, `${name} max ${after.max} should be mm-scale`);
  ok(after.max < before.max / 4, `${name} much smaller than before`);
  ok(after.max > 0.0005, `${name} still noticeable`);
}

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('juice_rumble_test ok');
