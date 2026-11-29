// Town glow volume: only bright towns (building-density peaks) get a volume.
import { findBrightTowns, TownGlowVolume } from '../src/world/terrain/town_glow_volume.js';

let fails = 0;
const check = (c, m) => { if (!c) { fails++; console.log('FAIL ' + m); } };
const rec = [];
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
// A 900-building town at (0, 0), a 120-building village at (8000, 0).
for (let i = 0; i < 900; i++) rec.push([(rnd() - 0.5) * 1000, (rnd() - 0.5) * 1000]);
for (let i = 0; i < 120; i++) rec.push([8000 + (rnd() - 0.5) * 400, (rnd() - 0.5) * 400]);
const towns = findBrightTowns(rec);
check(towns.length === 1, `one bright town expected, got ${towns.length}`);
check(towns[0] && Math.hypot(towns[0].x, towns[0].z) < 200, 'town centred on the dense cluster');
check(towns[0] && towns[0].strength === 1, 'biggest town has strength 1');
check(findBrightTowns(null).length === 0, 'null input -> no towns');
const vol = new TownGlowVolume({ add() {}, remove() {} });
vol.setNight(1);
check(vol.mesh === null, 'no mesh before towns are set');
console.log(fails ? `town_glow_test: ${fails} failures` : 'town_glow_test: all checks passed');
process.exit(fails ? 1 : 0);
