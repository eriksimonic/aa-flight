// Headless acceptance tests for the pilot loadout (I-C42): loadout contract,
// weapon ammo table, flight mass/drag, model store visibility + release order,
// fuel capacity with drop tanks, and the App mixin's apply-now / defer rules.
// Run: node tests/loadout_test.mjs
import * as THREE from 'three';
import {
  DEFAULT_LOADOUT, LOADOUT_PRESETS, normalizeLoadout, loadoutAmmo, matchPreset,
} from '../src/aircraft/loadout.js';
import { WeaponSystem, DEFAULT_AMMO } from '../src/combat/weapons.js';
import { FlightModel } from '../src/aircraft/flight.js';
import { FuelSystem, fuelCapacityLb, MAX_FUEL_LB, EXTERNAL_TANK_LB } from '../src/sim/fuel.js';
import { createF16, updateF16Visual } from '../src/aircraft/f16.js';
import { updateStores } from '../src/aircraft/f16/stores.js';
import { AppLoadoutMethods } from '../src/app/loadout.js';

let checks = 0;
const failures = [];
function ok(cond, msg, detail = '') {
  checks++;
  if (!cond) failures.push(msg + (detail ? ' — ' + detail : ''));
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const CLEAN = { aim9: 0, mk82: 0, bffg: 0, tanks: false };
const FULL = { aim9: 4, mk82: 6, bffg: 2, tanks: true };

// ---------------------------------------------------------------- 1. contract
{
  ok(same(DEFAULT_LOADOUT, CLEAN), 'DEFAULT_LOADOUT is CLEAN (no stores, no tanks)', JSON.stringify(DEFAULT_LOADOUT));
  ok(Object.isFrozen(DEFAULT_LOADOUT), 'DEFAULT_LOADOUT is frozen');
  ok(same(normalizeLoadout(undefined), CLEAN), 'normalizeLoadout(undefined) is CLEAN');
  ok(same(normalizeLoadout('junk'), CLEAN), 'normalizeLoadout(non-object) is CLEAN');
  ok(same(normalizeLoadout({ aim9: 9, mk82: -3, bffg: 1.6, tanks: true }), { aim9: 4, mk82: 0, bffg: 2, tanks: true }),
    'normalizeLoadout clamps counts to the store maxima');
  ok(same(normalizeLoadout({ aim9: '2', mk82: NaN, bffg: 'x', tanks: 'yes' }), { aim9: 2, mk82: 0, bffg: 0, tanks: false }),
    'normalizeLoadout: strings coerce, NaN becomes 0, tanks must be literal true');
  ok(same(normalizeLoadout({ mk82: 5.4 }), { aim9: 0, mk82: 5, bffg: 0, tanks: false }),
    'normalizeLoadout rounds fractional counts');
  ok(normalizeLoadout(FULL) !== FULL, 'normalizeLoadout returns a fresh object');
}

// ------------------------------------------------------------- 2. loadoutAmmo
{
  ok(same(loadoutAmmo(CLEAN), { GUN: 510, AIM9: 0, MK82: 0, BFFG: 0, FLARE: 30 }),
    'CLEAN ammo: gun and flares only');
  ok(same(loadoutAmmo(FULL), { GUN: 510, AIM9: 4, MK82: 6, BFFG: 2, FLARE: 30 }),
    'FULL ammo matches the combat load');
  ok(same(loadoutAmmo({ aim9: 2, mk82: 2, bffg: 1 }), { GUN: 510, AIM9: 2, MK82: 2, BFFG: 1, FLARE: 30 }),
    'partial ammo maps counts one-to-one (tanks do not carry rounds)');
  ok(same(loadoutAmmo(FULL), DEFAULT_AMMO), 'FULL ammo equals DEFAULT_AMMO (headless tests keep their baseline)');
}

// --------------------------------------------------------------- 3. presets
{
  ok(matchPreset(CLEAN) === 'clean', 'CLEAN matches the clean preset');
  ok(matchPreset(LOADOUT_PRESETS.ferry.loadout) === 'ferry', 'ferry preset matches itself');
  ok(matchPreset({ aim9: 2, mk82: 0, bffg: 0, tanks: false }) === null, 'a loadout with no preset is custom (null)');
  ok(matchPreset({ aim9: 9, mk82: 0, bffg: 0, tanks: true }) === 'air', 'matchPreset normalises before comparing');
  ok(matchPreset(FULL) === 'full', 'full preset matches FULL');
}

// ------------------------------------------- 4. Weapons.setLoadout + reset
{
  const ws = new WeaponSystem(null);
  ok(same(ws.ammo, DEFAULT_AMMO), 'a bare WeaponSystem still loads DEFAULT_AMMO');
  ws.setLoadout(CLEAN).reset();
  ok(ws.ammo.AIM9 === 0 && ws.ammo.MK82 === 0 && ws.ammo.BFFG === 0 && ws.ammo.GUN === 510 && ws.ammo.FLARE === 30,
    'CLEAN reset: no A/G rounds, gun and flares kept', JSON.stringify(ws.ammo));

  const shooter = { position: new THREE.Vector3(0, 3000, 0), velocity: new THREE.Vector3(0, 0, -200),
    quaternion: new THREE.Quaternion(), onGround: false };
  ws.selectWeapon('AIM9');
  const r = ws.fire(shooter, null);
  ok(r.fired === false && r.reason === 'empty', 'firing an empty AIM-9 rail is refused, not a crash', JSON.stringify(r));
  ws.selectWeapon('GUN');
  ok(ws.fire(shooter, null).fired === true, 'the gun still fires on a CLEAN jet');

  ws.setLoadout({ aim9: 2, mk82: 0, bffg: 0, tanks: true });
  ok(ws.ammo.AIM9 === 0, 'setLoadout does not touch the rounds in the rails until reset()');
  ws.reset();
  ok(ws.ammo.AIM9 === 2 && ws.ammo.MK82 === 0, 'reset() loads the stored loadout ammo', JSON.stringify(ws.ammo));
  ws.setLoadout(FULL).reset();
  ok(same({ ...ws.ammo, GUN: 0, FLARE: 0 }, { ...DEFAULT_AMMO, GUN: 0, FLARE: 0 }), 'FULL reset equals the combat load');
}

// ------------------------------------------- 5. FlightModel mass and drag
{
  const base = new FlightModel();
  base.reset({ x: 0, y: 1.58, z: 0, heading: 0 });
  base.setLoadout({ fuelLb: 4916 });
  const noTanks = new FlightModel();
  noTanks.reset({ x: 0, y: 1.58, z: 0, heading: 0 });
  noTanks.setLoadout({ fuelLb: 4916, aim9: 0, mk82: 0, bffg: 0, tanks: false });
  ok(Math.abs(noTanks.massKg - 10800) < 0.5, 'CLEAN loadout is the 10800 kg baseline', noTanks.massKg.toFixed(2));
  ok(noTanks.catMode === 'CAT I' && noTanks.storesDragCd === 0, 'CLEAN: CAT I and no store drag');

  const tanks = new FlightModel();
  tanks.reset({ x: 0, y: 1.58, z: 0, heading: 0 });
  tanks.setLoadout({ fuelLb: 4916, tanks: true });
  const dm = tanks.massKg - noTanks.massKg;
  ok(Math.abs(dm - 2 * 150) < 1e-6, 'two empty tanks add 2 × 150 kg (≈ 660 lb)', dm.toFixed(3) + ' kg');
  ok(Math.abs(tanks.storesDragCd - 2 * 0.0055) < 1e-12, 'two tanks add 2 × 0.0055 drag Cd', String(tanks.storesDragCd));
  ok(tanks.storesDragCd > 2 * 0.0022 && tanks.storesDragCd < 3 * 2 * 0.0022,
    'tank drag sits between 2 and 3 Mk-82s per tank');
  ok(tanks.catMode === 'CAT I', 'tanks alone stay CAT I', tanks.catMode);
  ok(tanks.loadout && tanks.loadout.tanks === true, 'flight.loadout.tanks is set');

  tanks.setLoadout({ fuelLb: 4916, aim9: 2, mk82: 0, bffg: 0 });
  ok(tanks.loadout.tanks === false && tanks.storesDragCd === 2 * 0.0008,
    'omitting tanks clears them from loadout and drag');
  tanks.setLoadout({ fuelLb: 4916, mk82: 2, tanks: true });
  ok(tanks.catMode === 'CAT III', 'Mk-82 selects CAT III even with tanks', tanks.catMode);
  ok(Math.abs(tanks.storesMassKg - (2 * 241 + 2 * 150)) < 1e-9, 'stores mass = Mk-82s + tanks', String(tanks.storesMassKg));
  ok(Math.abs(tanks.massKg - (10800 + 2 * 241 + 2 * 150)) < 0.5, 'mass = empty + fuel + stores (with tanks)',
    tanks.massKg.toFixed(2));
}

// ---------------------------------------------- 6. updateStores visibility
const vis = (arr) => arr.filter((m) => m.visible).length;
const allVis = (arr) => arr.every((m) => m.visible);
const noneVis = (arr) => arr.every((m) => !m.visible);
{
  const jet = createF16();
  const st = jet.userData.stores;
  ok(st.tanks.length === 2 && st.terRacks.length === 2 && st.aim9Racks.length === 1 && st.bffgRack.length === 2,
    'racks and tanks are registered as holder groups');

  updateStores(jet.userData, CLEAN);
  ok(vis(st.aim9) === 0 && vis(st.mk82) === 0 && vis(st.bffg) === 0, 'CLEAN: no A/G rounds shown');
  ok(noneVis(st.tanks), 'CLEAN: tanks hidden');
  ok(noneVis(st.terRacks) && noneVis(st.aim9Racks) && noneVis(st.bffgRack), 'CLEAN: all empty racks hidden');

  updateStores(jet.userData, { aim9: 0, mk82: 0, bffg: 0, tanks: true });
  ok(allVis(st.tanks), 'tanks only: both tanks and swept pylons shown');
  ok(noneVis(st.terRacks) && noneVis(st.aim9Racks) && noneVis(st.bffgRack), 'tanks only: no other racks shown');

  updateStores(jet.userData, { aim9: 2, mk82: 0, bffg: 0, tanks: false });
  const shownTip = st.aim9.filter((m) => m.visible);
  ok(shownTip.length === 2, '2 × AIM-9: two rounds shown', String(shownTip.length));
  // I-C64: wingtip rounds at x ±4.76 (structural tip 4.572 + LAU-129 rail), was ±4.88.
  ok(shownTip.every((m) => Math.abs(Math.abs(m.position.x) - 4.76) < 0.05),
    '2 × AIM-9: the two visible rounds are the wingtip ones', shownTip.map((m) => m.position.x.toFixed(2)).join(','));
  ok(shownTip.some((m) => m.position.x > 0) && shownTip.some((m) => m.position.x < 0),
    '2 × AIM-9: one wingtip per side');
  ok(noneVis(st.aim9Racks), '2 × AIM-9: outboard underwing pylons and rails hidden');

  updateStores(jet.userData, { aim9: 4, mk82: 0, bffg: 0, tanks: false });
  ok(vis(st.aim9) === 4 && allVis(st.aim9Racks), '4 × AIM-9: all rounds and the outboard pylons shown');

  updateStores(jet.userData, { aim9: 0, mk82: 2, bffg: 0, tanks: false });
  ok(vis(st.mk82) === 2 && allVis(st.terRacks), '2 × Mk-82: TER-9A racks shown');
  const mk = st.mk82.filter((m) => m.visible);
  ok(mk.some((m) => m.position.x > 0) && mk.some((m) => m.position.x < 0), '2 × Mk-82: one per side');
  ok(noneVis(st.bffgRack), '2 × Mk-82: BFFG adapter hidden');

  updateStores(jet.userData, { aim9: 0, mk82: 0, bffg: 1, tanks: false });
  ok(vis(st.bffg) === 1 && st.bffgRack[0].visible && !st.bffgRack[1].visible && noneVis(st.terRacks),
    '1 × BFFG: left wing pylon only, TER racks hidden');

  updateStores(jet.userData, FULL);
  ok(vis(st.aim9) === 4 && vis(st.mk82) === 6 && vis(st.bffg) === 2, 'FULL: every round shown');
  ok(allVis(st.tanks) && allVis(st.terRacks) && allVis(st.aim9Racks) && allVis(st.bffgRack), 'FULL: every rack and tank shown');

  // Wingman / menu without telemetry: full combat load, no tanks (tanks need the flag).
  updateStores(jet.userData, undefined);
  ok(vis(st.aim9) === 4 && vis(st.mk82) === 6 && vis(st.bffg) === 2 && noneVis(st.tanks),
    'no loadout: full combat load, tanks hidden');

  // updateF16Visual drives the same path from flight.loadout.
  const fm = new FlightModel();
  fm.reset({ x: 0, y: 1.58, z: 0, heading: 0 });
  fm.setLoadout({ fuelLb: 4916, tanks: true });
  updateF16Visual(jet, {
    aoa: 0, gearPos: 1, throttle: 0.45, afterburner: false, controls: { pitch: 0, roll: 0, yaw: 0 },
    flapPos: 0, speed: 0, onGround: true, brake: false, loadout: fm.loadout,
  }, 1 / 60);
  ok(allVis(st.tanks) && vis(st.aim9) === 0, 'updateF16Visual shows tanks from flight.loadout.tanks');
}

// --------------------------- 7. release order removes the round that is shown
{
  const jet = createF16();
  const st = jet.userData.stores;
  const ws = new WeaponSystem(null);
  ws.setLoadout(FULL).reset();
  const shooter = { position: new THREE.Vector3(0, 3000, 0), velocity: new THREE.Vector3(0, 0, -200),
    quaternion: new THREE.Quaternion(), onGround: false };
  const snapshot = () => ({ aim9: st.aim9.slice(), mk82: st.mk82.slice(), bffg: st.bffg.slice() });
  const hiddenNow = (before) => {
    const after = snapshot();
    const out = [];
    for (const k of ['aim9', 'mk82', 'bffg']) {
      after[k].forEach((m, i) => { if (before[k][i].visible && !m.visible) out.push(m); });
    }
    return out;
  };
  const cycle = (type, n) => {
    const res = [];
    ws.selectWeapon(type);
    const sync = () => updateStores(jet.userData, { aim9: ws.ammo.AIM9, mk82: ws.ammo.MK82, bffg: ws.ammo.BFFG, tanks: true });
    for (let k = 0; k < n; k++) {
      for (const key of Object.keys(ws._cooldown)) ws._cooldown[key] = 0;
      sync(); // the flight loop re-syncs the model with the live ammo every frame
      const before = { aim9: st.aim9.map((m) => ({ visible: m.visible })), mk82: st.mk82.map((m) => ({ visible: m.visible })),
        bffg: st.bffg.map((m) => ({ visible: m.visible })) };
      const r = ws.fire(shooter, null);
      sync();
      res.push({ r, gone: hiddenNow(before) });
    }
    return res;
  };

  // AIM-9: each shot's release point must match the rail that just emptied.
  const aim = cycle('AIM9', 4);
  const aimOk = aim.every((e) =>e.r.fired && e.gone.length === 1 && Math.abs(e.gone[0].position.x - e.r.position.x) < 0.2);
  ok(aimOk, '4 × AIM-9: each shot empties the rail it leaves from',
    aim.map((e) => (e.gone[0] ? e.gone[0].position.x.toFixed(2) + '/' + e.r.position.x.toFixed(2) : 'none')).join(' '));
  ok(vis(st.aim9) === 0 && noneVis(st.aim9Racks), 'after 4 shots: no AIM-9 and the outboard pylons are gone');

  // Mk-82: six shots, release x matches the store that disappears.
  const mk = cycle('MK82', 6);
  const mkOk = mk.every((e) => e.r.fired && e.gone.length === 1 && Math.abs(e.gone[0].position.x - e.r.position.x) < 0.2);
  ok(mkOk, '6 × Mk-82: each drop empties the station it leaves from',
    mk.map((e) => (e.gone[0] ? e.gone[0].position.x.toFixed(2) + '/' + e.r.position.x.toFixed(2) : 'none')).join(' '));
  ok(vis(st.mk82) === 0, 'after 6 drops: no Mk-82 left');

  // BFFG: two shots, each from the side that empties.
  const bf = cycle('BFFG', 2);
  const bfOk = bf.every((e) => e.r.fired && e.gone.length === 1 && Math.abs(e.gone[0].position.x - e.r.position.x) < 0.2);
  ok(bfOk, '2 × BFFG: each shot empties the side it leaves from',
    bf.map((e) => (e.gone[0] ? e.gone[0].position.x.toFixed(2) + '/' + e.r.position.x.toFixed(2) : 'none')).join(' '));

  // 2 × AIM-9 load: the first two rounds must come from the wingtips.
  const jet2 = createF16();
  const ws2 = new WeaponSystem(null).setLoadout({ aim9: 2, mk82: 0, bffg: 0, tanks: false }).reset();
  ws2.selectWeapon('AIM9');
  const s2 = jet2.userData.stores;
  const first = ws2.fire(shooter, null);
  ok(first.fired && Math.abs(Math.abs(first.position.x) - 4.83) < 0.01, '2 × AIM-9: first round leaves a wingtip rail',
    first.position.x.toFixed(2));
  updateStores(jet2.userData, { aim9: ws2.ammo.AIM9, mk82: 0, bffg: 0, tanks: false });
  ok(vis(s2.aim9) === 1 && Math.abs(Math.abs(s2.aim9.find((m) => m.visible).position.x) - 4.76) < 0.05,
    '2 × AIM-9: the remaining visible round is a wingtip one');
}

// ---------------------------------------------------------- 8. fuel capacity
{
  ok(EXTERNAL_TANK_LB === 2500, 'drop tank fuel is 2,500 lb each');
  ok(fuelCapacityLb(false) === MAX_FUEL_LB && fuelCapacityLb(true) === MAX_FUEL_LB + 2 * EXTERNAL_TANK_LB,
    'capacity: internal alone, or internal + 2 drop tanks', String(fuelCapacityLb(true)));

  const fs = new FuelSystem();
  ok(fs.reset() === undefined && fs.fuelLb === 7000 && fs.fraction === 1, 'reset() keeps the 7000 lb default');
  fs.reset(undefined, fuelCapacityLb(true));
  ok(fs.capacityLb === 12000 && fs.fuelLb === 12000 && fs.fraction === 1, 'reset(_, 12000) fills to 7000 + 2 × 2500 lb',
    fs.fuelLb + ' lb');
  fs.reset(13000);
  ok(fs.fuelLb === 12000, 'reset clamps to the tank capacity', String(fs.fuelLb));
  fs.reset(9800);
  const st = fs.update(30, { onGround: true, speed: 0, throttle: 0, position: { x: 0, y: 0, z: 0 } }, false);
  ok(fs.fuelLb === 12000 && st.maxFuelLb === 12000, 'ground refuel fills up to the drop-tank capacity', String(fs.fuelLb));
  fs.setCapacity(fuelCapacityLb(false));
  ok(fs.fuelLb === 7000 && fs.fraction === 1, 'removing tanks clamps fuel to 7000 lb', String(fs.fuelLb));
  fs.reset(3000, fuelCapacityLb(true));
  ok(fs.fuelLb === 3000 && Math.abs(fs.fraction - 3000 / 12000) < 1e-9, 'fraction uses the live capacity', fs.fraction.toFixed(4));
  const drained = fs.update(0.1, { throttle: 0.9, speed: 200, onGround: false, position: { x: 0, y: 3000, z: 0 } }, false);
  ok(drained.fraction < 3000 / 12000 + 1e-9 && drained.maxFuelLb === 12000, 'update() reports the tank capacity');
}

// ---------------------------------------------- 9. App mixin: apply-now rules
{
  const mkApp = (mode) => {
    const app = {
      mode,
      _savedSettings: undefined,
      weapons: new WeaponSystem(null),
      fuel: new FuelSystem(),
      aircraft: { flight: new FlightModel() },
      saves: 0,
      _saveSettings() { this.saves++; },
    };
    app.aircraft.flight.reset({ x: 0, y: 1.58, z: 0, heading: 0 });
    // The App copies its mixins onto the instance; do the same for the mock.
    for (const k of ['_initLoadout', 'setLoadout', '_applyLoadoutToJet']) app[k] = AppLoadoutMethods.prototype[k];
    return app;
  };
  // Boot with no saved loadout: CLEAN.
  const app = mkApp(undefined);
  AppLoadoutMethods.prototype._initLoadout.call(app);
  ok(same(app.loadout, CLEAN), 'boot without saved settings: CLEAN');
  ok(app.weapons.ammo.AIM9 === 0 && app.weapons.ammo.MK82 === 0 && app.weapons.ammo.BFFG === 0,
    'boot: CLEAN means no A/G rounds loaded');
  ok(app.fuel.capacityLb === 7000, 'boot: CLEAN fuel capacity is internal only');

  // Boot with a saved loadout.
  const saved = mkApp(undefined);
  saved._savedSettings = { loadout: { aim9: 2, mk82: 2, bffg: 0, tanks: true } };
  AppLoadoutMethods.prototype._initLoadout.call(saved);
  ok(same(saved.loadout, { aim9: 2, mk82: 2, bffg: 0, tanks: true }), 'boot restores the saved loadout');
  ok(saved.weapons.ammo.AIM9 === 2 && saved.weapons.ammo.MK82 === 2, 'boot: saved rounds loaded');
  ok(saved.fuel.capacityLb === 12000, 'boot: saved tanks set fuel capacity');
  ok(saved.aircraft.flight.loadout.tanks === true && saved.aircraft.flight.massKg > 10800,
    'boot: parked jet carries the saved stores and tanks');

  // Menu pick applies immediately and saves.
  const menu = mkApp('menu');
  AppLoadoutMethods.prototype._initLoadout.call(menu);
  AppLoadoutMethods.prototype.setLoadout.call(menu, FULL);
  ok(same(menu.loadout, FULL) && menu.saves === 1, 'menu pick: stored and saved');
  ok(menu.weapons.ammo.AIM9 === 4 && menu.weapons.ammo.MK82 === 6 && menu.weapons.ammo.BFFG === 2,
    'menu pick: parked jet is armed now');
  ok(menu.fuel.capacityLb === 12000, 'menu pick: tanks raise the fuel capacity now');

  // Pick in flight: stored and saved, but the flown jet is untouched until the next start.
  const flying = mkApp('fly');
  AppLoadoutMethods.prototype._initLoadout.call(flying);
  AppLoadoutMethods.prototype.setLoadout.call(flying, FULL);
  ok(same(flying.loadout, FULL) && flying.saves === 1, 'in flight: the pick is stored and saved');
  ok(flying.weapons.ammo.AIM9 === 0 && flying.fuel.capacityLb === 7000 && flying.aircraft.flight.loadout.tanks !== true,
    'in flight: no refill and no tank change mid-air');

  // Invalid pick is normalised.
  const junk = mkApp('menu');
  AppLoadoutMethods.prototype.setLoadout.call(junk, { aim9: 99, mk82: 'x', tanks: 1 });
  ok(same(junk.loadout, { aim9: 4, mk82: 0, bffg: 0, tanks: false }), 'invalid pick normalised to valid counts');
}

console.log(`loadout checks: ${checks}, failures: ${failures.length}`);
for (const f of failures) console.log('  FAIL ' + f);
if (failures.length) process.exitCode = 1;
else console.log('ALL LOADOUT CHECKS PASSED');
