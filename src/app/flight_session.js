// Flight session lifecycle and spawn methods of App.
// Split from src/main.js (class App); behaviour unchanged.
import { CONFIG, WEATHER } from '../config.js';
import { MISSIONS } from '../combat/missions.js';
import { spawnPoint, airportNear, airportsNear } from '../world/terrain.js';
import { settlementsNear } from '../world/settlements.js';

export class AppSessionMethods {
  async startFlight(opts = {}) {
    if (!this.ready) return;
    // A reload restore enters flight without a user gesture, so it must never
    // ask for the pointer lock (the browser would reject it anyway) — the
    // first canvas click grabs it as usual.
    const restore = opts?.restore === true;
    if (!restore) this.input.requestPointerLock();
    this.audio.start().then(() => {
      if (this.audio.ctx && this.audio.nodes?.sfxBus) {
        this.combatAudio.attach(this.audio.ctx, this.audio.nodes.sfxBus);
      }
    });
    this.audio.resetEngine();
    this.audio.setPaused(false);
    // Wait for the baked theater (DEM + OSM) so the spawn is the real runway.
    // A restore already applied its theater through setTheater(), and reloading
    // the DEM again would only stall boot and churn the world.
    if (!(restore && this._activeTheater === (this.ui.theater || 'vipava'))) {
      await this.setTheater(this.ui.theater || 'vipava');
    }
    this.aircraft.setMode('cockpit');
    // Feature 30: the Soča Canyon Run starts airborne right outside Gate 1.
    // A restore passes its own origin so mission targets/steerpoints sit around
    // the recovered jet instead of the default runway.
    const spawn = opts?.spawn || (this.ui.mission === 'soca_run' ? this._socaRunSpawn() : this.spawn);
    this._placeAtSpawn(spawn);
    this._startActiveMission(spawn);
    this.ui.hideMenu();
    this.ui.hidePause();
    this.ui.hideCrash();
    this.hud.setVisible(true);
    this.mode = 'fly';
    this.weather.night = this.sky.night;
    if (!restore) {
      // Persist the fresh spawn right away, so a reload before the first
      // autosave tick still resumes into flight.
      this._saveLastView();
      const mLabel = MISSIONS[this.ui.mission]?.label || 'FREE FLIGHT';
      this.ui.toast(`${mLabel} · SHIFT THROTTLE · SPACE FIRE · TAB WEAPON`);
    }
    this.last = performance.now();
  }

  pause() {
    if (this.mode !== 'fly') return;
    // The prompt/strip are flight-only glass: never linger over the pause card.
    this.autopilotPrompt?.hide(false);
    this.autopilotPrompt?.updatePlanStrip(null);
    this.mode = 'pause';
    // ESC unlocks the pointer so the player can click Reload — persist the
    // exact flight pose here, before the unload flush can see 'pause' mode.
    this._saveLastView();
    this.audio.setPaused(true);
    this.input.releasePointerLock();
    const t = this.aircraft.telemetry(this.weather, this.time, this.sky);
    const ap = t.airport;
    this.ui.showPause(`
      ${Math.round(t.kts)} KTS · ${Math.round(t.altFt).toLocaleString()} FT · HDG ${String(Math.round(t.heading)).padStart(3, '0')}<br>
      ${ap ? ap.name.toUpperCase() + ' · ' + ap.code : 'NO AIRPORT IN RANGE'}<br>
      TIME ${t.clock} · ×${this.time.scale} · ${WEATHER[this.weather.presetName].label}
    `);
  }

  resume() {
    if (this.mode !== 'pause') return;
    this.mode = 'fly';
    this.audio.setPaused(false);
    this.ui.hidePause();
    this.input.requestPointerLock();
    this.last = performance.now();
  }

  /**
   * Pick a starting airport that has a real city nearby, so the first flight
   * shows off the world instead of an empty field.
   */
  chooseSpawn() {
    let best = null;
    const candidates = airportsNear(0, 0, 3);
    for (const ap of candidates) {
      const setts = settlementsNear(ap.x, ap.z, 9000);
      let city = null;
      let cityD = Infinity;
      for (const s of setts) {
        if (s.type !== 'metro') continue;
        const d = Math.hypot(s.x - ap.x, s.z - ap.z);
        if (d < cityD) { cityD = d; city = s; }
      }
      if (!city) continue;
      const runwayBonus = ap.length >= 1800 ? 0 : 2500;
      const score = cityD + runwayBonus + Math.hypot(ap.x, ap.z) * 0.012;
      if (!best || score < best.score) best = { ap, city, cityD, score };
    }
    if (best) {
      const sp = this.spawnForAirport(best.ap, best.city);
      sp.city = best.city;
      sp.airport = best.ap;
      return sp;
    }
    return spawnPoint();
  }

  spawnForAirport(ap, city = null) {
    if (!ap) return spawnPoint();
    let heading = ap.heading;
    if (city) {
      const cityBearing = (Math.atan2(city.x - ap.x, -(city.z - ap.z)) * 180 / Math.PI + 360) % 360;
      const diff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
      if (diff(cityBearing, (heading + 180) % 360) < diff(cityBearing, heading)) {
        heading = (heading + 180) % 360;
      }
    }
    const rad = (heading * Math.PI) / 180;
    const dirX = Math.sin(rad);
    const dirZ = -Math.cos(rad);
    const back = ap.length * 0.5 - 90;
    return {
      x: ap.x - dirX * back,
      z: ap.z - dirZ * back,
      y: ap.elevation + CONFIG.aircraft.gearHeight + 0.02,
      heading,
      airport: ap,
      city,
    };
  }

  /**
   * Feature 30/33: flying start for the Soča Canyon Run. Spawns already
   * airborne west of LJAJ, 185 m/s, heading 270 so Gate 1 is dead ahead.
   */
  _socaRunSpawn() {
    return {
      x: 200,
      y: 230,
      z: 0,
      alt: 230,
      heading: 270,
      speed: 185,
      airborne: true,
    };
  }

  /**
   * Place the jet on any spawn point. Airborne spawns arrive clean: gear up,
   * throttle set, and the velocity vector pointing down the nose.
   */
  _placeAtSpawn(sp) {
    const spawn = Number.isFinite(sp.y)
      ? sp
      : { ...sp, y: (sp.alt ?? 0) + CONFIG.aircraft.gearHeight };
    const f = this.aircraft.flight;
    this.aircraft.reset(spawn);
    if (sp.airborne) {
      const throttle = Number.isFinite(sp.throttle) ? sp.throttle : 0.85;
      f.gearDown = false;
      f.gearPos = 0;
      f.gearTarget = 0;
      f.onGround = false;
      f._lastOnGround = false;
      // Clean wing: a 5,000 ft / 300 kt map spawn must not take off with flaps.
      f.flapsIndex = 0;
      f.flapPos = 0;
      f.throttle = throttle;
      f.targetThrottle = throttle;
      f.speed = sp.speed;
      f.velocity.copy(f.forward).multiplyScalar(sp.speed);
      this._syncAircraftModel();
    }
    return f;
  }

  /**
   * Feature 30: steerpoint snapshot for the next canyon gate, shaped exactly
   * like the mission steerpoint the HUD / tactical overlay already consume.
   */
  _gateSteerpoint(gate, f, t = null) {
    const dx = gate.x - f.position.x;
    const dz = gate.z - f.position.z;
    const distM = Math.hypot(dx, dz);
    const heading = Number.isFinite(t?.heading) ? t.heading : f.heading;
    const brg = (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;
    const idx = (this._canyonState?.gateIndex ?? 0) + 1;
    const total = this._canyonState?.totalGates ?? 8;
    return {
      label: 'GATE ' + Math.min(idx, total) + ' · ' + (gate.name || 'SKY GATE'),
      kind: 'GATE',
      x: gate.x,
      y: gate.y,
      z: gate.z,
      bearingDeg: brg,
      relBearingDeg: ((brg - heading + 540) % 360) - 180,
      distanceM: distM,
      distanceNm: distM / 1852,
      etaSec: distM / Math.max(f.speed, 40),
    };
  }

  respawn() {
    const f = this.aircraft.flight;
    const socaRun = this.ui.mission === 'soca_run';
    const ap = socaRun ? null : airportNear(f.position.x, f.position.z, 80000);
    const sp = socaRun ? this._socaRunSpawn() : this.spawnForAirport(ap);
    this._placeAtSpawn(sp);
    this.aircraft.setMode('cockpit');
    this._startActiveMission(sp);
    this.audio.resetEngine();
    this.audio.setPaused(false);
    this.ui.hideCrash();
    this.ui.hidePause();
    this.hud.setVisible(!this.uiHidden);
    this.mode = 'fly';
    this._crashTimer = 0;
    this.input.requestPointerLock();
    this.ui.toast('RESET · ' + (socaRun
      ? 'SOČA CANYON START'
      : (ap ? ap.name.toUpperCase() : 'RUNWAY')));
  }

  returnToMenu() {
    this.autopilotPrompt?.hide(false);
    this.autopilotPrompt?.updatePlanStrip(null);
    this.mode = 'menu';
    this.audio.setPaused(true);
    // Feature 30/32/33: tear down every in-flight overlay system before the
    // menu flyover takes the camera back.
    this.canyonRun.stop();
    this._canyonState = null;
    this._canyonFinishAnnounced = false;
    this.exitPhotoMode(true);
    this.exitFreeCam(true);
    this.weaponCam.reset();
    this._weaponCamState = null;
    this.juice.reset();
    this._juiceState = null;
    this.ui.showMenu();
    this.ui.hidePause();
    this.ui.hideCrash();
    this.hud.setVisible(false);
    this.input.releasePointerLock();
    this._placeAtSpawn(this.spawn);
    this.aircraft.setMode('cockpit');
    // Feature 41: reloading from the menu must reopen the menu, not the jet.
    this._saveLastView();
  }
}
