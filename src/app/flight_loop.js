// Per-frame flight update and main loop methods of App.
// Split from src/main.js (class App); behaviour unchanged.
import { projectHudGlass } from '../ui/hud_glass.js';
import * as THREE from 'three';
import { WEATHER } from '../config.js';
import { settlementsNear } from '../world/settlements.js';
import { clamp, smoothstep } from '../world/noise.js';

const NEUTRAL_CMD = {
  pitch: 0, roll: 0, yaw: 0, throttleDelta: 0,
  gearToggle: false, flapsToggle: false, brake: false,
};

// VIPER-OPTICS: per-frame scratch for projecting the sun disc into screen
// space. Module-level so the render loop never allocates a Vector3.
const _sunProj = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _hazeA = new THREE.Vector3();
const _hazeB = new THREE.Vector3();
const _hazeAft = new THREE.Vector3();
const _hazeV = new THREE.Vector3();
const _hazeQ = new THREE.Quaternion();

export class AppLoopMethods {
  update(dt) {
    // Feature 32: Photo Mode freezes the whole simulation — only the orbit rig
    // and the render loop keep running.
    if (this.photoMode.active) {
      this._updatePhotoMode(dt);
      return;
    }

    // Free Camera (F7): aircraft stays parked/frozen while the world streams
    // live around the detached 6-DOF spectator camera.
    if (this.freeCam.active) {
      this._updateFreeCam(dt);
      return;
    }

    const simDt = Math.min(dt, 0.05);
    const fly = this.mode === 'fly';
    const menu = this.mode === 'menu';

    if (fly || menu) {
      this.time.update(menu ? simDt * 0.25 : simDt);
      this.weather.update(menu ? simDt * 0.5 : simDt);
    }

    let cmd = NEUTRAL_CMD;
    if (fly) {
      // Press-and-hold H: after 380 ms the Smart Autopilot Prompt opens.
      if (!this.ejection.active && this._keyHDownAt > 0 && !this._keyHHeldFired
        && (performance.now() - this._keyHDownAt) >= 380) {
        this._keyHHeldFired = true;
        this._engageSmartHoldH();
      }
      cmd = this.ejection.active ? NEUTRAL_CMD : this.buildCommand();
      this.handleFlightKeys(cmd);
      if (!this.ejection.active) {
        const apCtx = this._apContext;
        apCtx.airport = this._autoLandAirport;
        // The LIVE tanker object is the only one carrying the orbit kinematics
        // (velocity, _omega, radius, anchor) the polar-orbit bank feedforward
        // needs — `_tankerState` is its flat telemetry snapshot.
        apCtx.tanker = this.tanker;
        apCtx.fuel = this._fuelState;
        cmd = this.autopilot.computeCommand(this.aircraft.flight, cmd, apCtx);
        const apNotice = this.autopilot.consumeNotice();
        if (apNotice) {
          this.audio.click();
          this.ui.toast(apNotice);
        }
      }
      const engineOut = !!(this._fuelState && this._fuelState.empty);
      if (engineOut) this.aircraft.flight.targetThrottle = 0;
      // Exterior exhaust (tailpipe glow, heat shimmer) goes cold on flameout.
      this.aircraft.flight.engineOut = engineOut;

      // Live flight-plan strip: AUTO_LAND / AUTO_REFUEL only, rebuilt only when
      // the printed markup changes (safe to call every frame).
      if (!this.ejection.active && typeof this.autopilot.getPlanSummary === 'function') {
        const fuelPct = this._fuelState
          ? (Number.isFinite(this._fuelState.pct) ? this._fuelState.pct : this._fuelState.fraction ?? 1)
          : 1;
        this.autopilotPrompt.updatePlanStrip(this.autopilot.getPlanSummary(), { fuelPct });
      } else {
        this.autopilotPrompt.updatePlanStrip(null);
      }
    } else {
      // Menu / pause / crash: the plan strip is flight-only glass.
      this.autopilotPrompt.updatePlanStrip(null);
    }

    this._replayActive = fly && this.replay.playing && this.replay.count >= 2;

    if (fly) {
      const f = this.aircraft.flight;
      if (this._replayActive) {
        // Playback drives the airframe; live physics, weapons and damage are
        // skipped so the recorded run plays back untouched.
        this._stepReplay(simDt);
      } else {
        const alerts = {
          night: this.sky.night,
          rain: this.weather.state.rain,
          lowFuel: !!this._fuelState?.bingo,
          rwrThreat: this._rwrHighest === 'LOCK' || this._rwrHighest === 'LAUNCH',
          flameout: !!this._fuelState?.empty,
          time: this.time.hour,
        };
        // AERO-2: live fuel + ordnance loadout drives mass, drag and CAT mode.
        // Scratch object reused every frame so the update loop allocates nothing.
        if (typeof f.setLoadout === 'function') {
          const lo = this._loadoutScratch;
          lo.fuelLb = Number.isFinite(this.fuel?.fuelLb) ? this.fuel.fuelLb : 0;
          lo.aim9 = this.weapons?.ammo?.AIM9 ?? 0;
          lo.mk82 = this.weapons?.ammo?.MK82 ?? 0;
          lo.bffg = this.weapons?.ammo?.BFFG ?? 0;
          // Tanks are the loadout flown at the last start/respawn (no mid-air change).
          lo.tanks = (this._flightLoadout ?? this.loadout)?.tanks === true;
          f.setLoadout(lo);
        }
        // Weather mirrors the sky for this frame. The sun direction/colour are
        // handed over *before* the flight model integrates so anything that
        // follows the sun (cockpit sun-shadow rig, lighting consumers in
        // aircraft.js) reads this frame's sun instead of last frame's.
        this.weather.night = this.sky.night;
        this.weather.sunDir = this.sky.sunDir;
        this.weather.sunColor = this.sky.sunColor;
        this.aircraft.update(simDt, cmd, this.weather, this.input, true, alerts);

        // Carrier operations: arresting wires, steam catapult, FLOLS meatball.
        const cRes = this.carrier.update(simDt, f, this.weather);
        this._meatballState = cRes.meatball;
        if (cRes.newlyCaughtWire > 0) {
          this.ui.toast(`CARRIER · OK ${cRes.newlyCaughtWire}-WIRE!`);
          this.audio.thump(0.75);
        }
        if (cRes.catapultLaunched) {
          this.ui.toast('CATAPULT · LAUNCH!');
          this.vfx.spawnTireSmoke(f.position, 1.4);
          this.juice.addImpulse(0.42, 0.35);
        }

        if (f.touchdown > 0.2) {
          this.audio.thump(clamp(f.touchdown / 5, 0.15, 1));
          this.vfx.spawnTireSmoke(
            { x: f.position.x, y: f.position.y - 1.4, z: f.position.z },
            clamp(f.touchdown / 3, 0.5, 1.4),
          );
          const g = this.ils.gradeTouchdown(f.touchdown, f.rollDeg);
          this.ui.toast(`TOUCHDOWN · ${g.grade} (${Math.round(g.fpm)} FPM)`);
        }
        if (this.ejection.active) {
          const ej = this.ejection.update(simDt, this.world, this.weather);
          if (ej && ej.cameraPos && ej.lookAt) {
            this.camera.position.copy(ej.cameraPos);
            this.camera.up.set(0, 1, 0);
            this.camera.lookAt(ej.lookAt);
          }
        }
        if (f.crashed && this.mode === 'fly' && !this.ejection.active) this.onCrash();
      }

      // Feature 32: flight juice — G-LOC, G-strain, Mach crossing and recoil.
      // AERO-2: true ISA Mach so the shockwave pulse fires at M 1.0 at altitude,
      // plus the airframe buffet so high-AoA / transonic shudder is felt.
      const mach = Number.isFinite(f.mach) ? f.mach : f.speed / 340.3;
      this._juiceState = this.juice.update(simDt, {
        gLoad: f.gLoad,
        mach,
        buffet: f.buffet || 0,
        afterburner: f.afterburner,
        onGround: f.onGround,
        speed: f.speed,
      });
      if (this._juiceState.shockwaveCrossed) {
        this.postfx.pulseBloom(0.45);
        const boom = this.combatAudio.playSonicBoom || this.combatAudio.sonicBoom;
        boom?.call(this.combatAudio);
      }

      // Feature 30: Soča Canyon gates — one pass per frame, gate index to HUD.
      if (this.canyonRun.active) {
        const cr = this.canyonRun.update(simDt, f.position, f.speed);
        this._canyonState = this.canyonRun.getState();
        if (cr.gatePassed) {
          this.audio.click();
          this.ui.toast('GATE ' + this._canyonState.gateIndex + '/'
            + this._canyonState.totalGates + ' · ' + cr.gatePassed.name);
          this.postfx.pulseBloom(0.28);
        }
        if (cr.finished && !this._canyonFinishAnnounced) {
          this._canyonFinishAnnounced = true;
          this.ui.toast('COURSE COMPLETE · ' + cr.medal + ' MEDAL');
          this.betty.announce('Course complete, ' + cr.medal + ' medal');
          this.postfx.pulseBloom(0.5);
        }
      }
    } else if (menu) {
      this.aircraft.update(simDt, NEUTRAL_CMD, this.weather, this.input, false);
    } else if (this.mode === 'crash') {
      this.aircraft.update(simDt, NEUTRAL_CMD, this.weather, this.input, true);
    }

    // atmosphere and streaming keep running (frozen during pause)
    if (this.mode !== 'pause' || !this.ready) {
      this.sky.update(simDt, this.time, this.weather, this.camera, this.weather.flash, fly && this.aircraft.mode === 'cockpit');
      this.world.update(simDt, this.camera, this.sky, this.weather);
      this.clouds.update(simDt, this.camera, this.weather, this.sky);
    }

    if (fly) {
      const f = this.aircraft.flight;
      // Combat updates: target lock, firing, ballistics, SAM AI, missions, VFX
      if (!this._replayActive) {
        this._lockedTarget = this.targets.findLockTarget(f, this.weapons.selected);
        const triggerHeld = this.input.isDown('Space')
          || (this.aircraft.mode === 'cockpit' && this.input.pointerLocked && (this.input.mouse.buttons & 1));
        if (triggerHeld && !f.crashed) {
          const fired = this.weapons.fire(f, this._lockedTarget);
          if (fired.fired) {
            if (fired.type === 'GUN') {
              this.combatAudio.cannonShot();
              this.vfx.triggerMuzzleFlash(f);
              this.juice.gunFiring();
            } else if (fired.type === 'AIM9') {
              this.combatAudio.missileLaunch();
              this.juice.addImpulse(0.28, 0.22);
              this.ui.toast('FOX 2 · AIM-9 AWAY');
            } else if (fired.type === 'MK82') {
              this.combatAudio.bombRelease();
              this.juice.addImpulse(0.28, 0.22);
              this.ui.toast('PICKLE · MK-82 AWAY');
            } else if (fired.type === 'BFFG') {
              this.combatAudio.bffgFire();
              this.juice.addImpulse(0.48, 0.35);
              this.postfx.pulseBloom(0.5);
              this.ui.toast('BFFG AWAY — BRACE FOR IMPACT!!');
            }
          }
        }

        const wEvents = this.weapons.update(simDt, f, this.world, this.targets.targets, this._lockedTarget);
        for (const ev of wEvents) {
          if (ev.kind === 'trail') {
            this.vfx.spawnTrail(ev.position, ev.color, ev.size);
          } else if (ev.kind === 'impact') {
            const isBffg = ev.weapon === 'BFFG';
            const scale = isBffg ? 14 : (ev.weapon === 'MK82' ? 4.5 : (ev.weapon === 'AIM9' ? 2.8 : 0.65));
            this.vfx.spawnExplosion(ev.position, scale);
            // Feature 21/24: rising smoke columns that linger after the fireball.
            if (isBffg) {
              this.vfx.spawnSmokePlume(ev.position, 75);
            } else if (ev.weapon === 'MK82') {
              this.vfx.spawnSmokePlume(ev.position, 28);
            } else if (ev.weapon === 'AIM9') {
              this.vfx.spawnSmokePlume(ev.position, 12);
            }
            const dist = Math.hypot(
              ev.position.x - f.position.x,
              ev.position.y - f.position.y,
              ev.position.z - f.position.z,
            );
            // Feature 32: distance-scaled blast shake plus a bloom spike. 20 mm
            // rounds make no shockwave you feel in the cockpit (I-C68): ~100
            // impacts/s used to stack into a violent shake after the burst.
            if (ev.weapon !== 'GUN') {
              this.juice.addImpulse(clamp(1 - dist / 900, 0, 1) * 0.9, 0.38);
              this.postfx.pulseBloom(isBffg ? 0.75 : 0.45);
            }
            if (isBffg) this.combatAudio.megaExplosion(dist);
            else if (ev.weapon !== 'GUN' || ev.hitTargetId) this.combatAudio.explosion(dist);
            const destroyed = this.targets.applyImpact(ev);
            // Feature 20/21/23: the same blast levels any city in the kill zone.
            const bRes = this.world.buildings.applyBlast(ev.position, ev.splashRadius, ev.damage);
            const plumeCount = isBffg ? 6 : 3;
            const plumeDuration = isBffg ? 70 : 55;
            for (let i = 0; i < Math.min(plumeCount, bRes.positions.length); i++) {
              this.vfx.spawnSmokePlume(bRes.positions[i], plumeDuration);
            }
            if (isBffg) {
              this.ui.toast(bRes.destroyedCount > 0
                ? 'WOOPS · ' + bRes.destroyedCount + ' STRUCTURES VAPORIZED!!'
                : 'WOOPS · BFFG DETONATION!!');
            } else if (bRes.destroyedCount > 0 && destroyed.length === 0) {
              this.ui.toast('IMPACT · ' + bRes.destroyedCount
                + (bRes.destroyedCount > 1 ? ' STRUCTURES DESTROYED' : ' STRUCTURE DESTROYED'));
            }
            if (destroyed.length > 0) {
              this.missions.notifyDestroyed(destroyed);
              for (const d of destroyed) {
                this.vfx.spawnExplosion(d.position, 2.5);
                if (d.kind !== 'BANDIT') this.vfx.spawnSmokePlume(d.position, 90);
                this.ui.toast(d.kind === 'BANDIT' ? `SPLASH · ${d.label}` : `SHACK · ${d.label}`);
              }
            }
          }
        }

        const tOut = this.targets.update(simDt, f, this.world, this.weapons.flares);
        this._rwrContacts = tOut.rwrContacts || [];
        for (const m of this.targets.enemyMissiles) {
          if (Math.random() < 0.45) this.vfx.spawnTrail(m.position, 0xf2e8dc, 2.2);
        }
        for (const ev of tOut.events || []) {
          if (ev.kind === 'playerHit') {
            this._playerHits++;
            this.vfx.spawnExplosion(ev.position, 1.8);
            this.combatAudio.explosion(25);
            this.missions.notifyPlayerHit();
            if (this._playerHits >= 2) {
              f._crash('SAM IMPACT — AIRFRAME DESTROYED');
              this.onCrash();
            } else {
              this.ui.toast('WARNING · SAM PROXIMITY HIT — DEFEND & FLARE!');
            }
          }
        }

        const prevRadioHead = this._missionSnap?.radio?.[this._missionSnap.radio.length - 1]?.text;
        this._missionSnap = this.missions.update(simDt, f, this.targets.targets, this._rwrContacts);
        const nextRadioHead = this._missionSnap?.radio?.[this._missionSnap.radio.length - 1]?.text;
        if (nextRadioHead && nextRadioHead !== prevRadioHead) {
          this.combatAudio.radioBeep();
        }

        // Feature 22/24: burning buildings visibly belch flame + smoke while they
        // collapse. Throttled to ~7 Hz so the puff pool is not starved.
        this._collapseFxT = (this._collapseFxT || 0) + simDt;
        if (this._collapseFxT >= 0.14) {
          this._collapseFxT = 0;
          const bld = this.world.buildings;
          if (bld && typeof bld.getCollapsingFirePoints === 'function') {
            const firePoints = bld.getCollapsingFirePoints();
            const n = Math.min(6, firePoints.length);
            for (let i = 0; i < n; i++) this.vfx.spawnFirePuff(firePoints[i], 1.3);
          }
        }

        // Feature 26: levelled blocks keep smouldering for 75 s. Poll the ruin
        // emitters on a 0.35 s timer and feed up to 5 of the freshest into the
        // fire-puff pool so devastated city blocks glow and smoke long after
        // the fireball has gone.
        this._ruinFxT = (this._ruinFxT || 0) + simDt;
        if (this._ruinFxT >= 0.35) {
          this._ruinFxT = 0;
          const bld = this.world.buildings;
          if (bld && typeof bld.getRuinFirePoints === 'function') {
            const ruins = bld.getRuinFirePoints();
            const start = Math.max(0, ruins.length - 5);
            for (let i = start; i < ruins.length; i++) this.vfx.spawnFirePuff(ruins[i], 0.85);
          }
        }
      }

      const vfxState = this.vfx.update(simDt, f, this.weather, this.camera);
      this._applyPlaneFx();
      if (vfxState.sonicBoom) {
        this.combatAudio.sonicBoom();
        this.ui.toast('MACH 1.0 · SONIC BOOM');
      }

      const glocState = this.tactical.update(simDt, f);

      if (!this._replayActive) {
        // Wave 3 systems: Tanker, Fuel, Traffic/Wingman, ILS, Kneeboard & Bitching Betty
        const wasTankerContact = !!this._tankerState?.contact;
        this._tankerState = this.tanker.update(simDt, f);
        if (this._tankerState?.contact && !wasTankerContact) {
          this.combatAudio.boomContact();
          this.ui.toast('TANKER · BOOM CONTACT — FUEL FLOWING');
        }
        this._fuelState = this.fuel.update(simDt, f, !!this._tankerState?.contact);
        if (this._fuelState.bingoTriggered) {
          this.ui.toast('BINGO FUEL · ' + Math.round(this._fuelState.fuelLb) + ' LB');
        }
        if (this._fuelState.empty && !this._flameoutNotified) {
          this._flameoutNotified = true;
          this.ui.toast('FLAMEOUT · OUT OF FUEL');
        }
        this.traffic.update(simDt, f, this.weather);
        this.kneeboard.recordPosition(f.position.x, f.position.z);
      }
      this.replay.record(simDt, f);

      let rwrHighest = 'NONE';
      const rank = { NONE: 0, SEARCH: 1, LOCK: 2, LAUNCH: 3 };
      for (const c of this._rwrContacts) {
        const st = c.isMissile ? 'LAUNCH' : (c.state || 'SEARCH');
        if ((rank[st] || 0) > rank[rwrHighest]) rwrHighest = st;
      }
      this._rwrHighest = rwrHighest;
      this.combatAudio.update(simDt, {
        weapon: this.weapons.selected,
        hasLock: !!this._lockedTarget,
        rwrHighest,
        gStrain: glocState.gStrain,
        paused: false,
      });

      const t = this.aircraft.telemetry(this.weather, this.time, this.sky);
      this._ilsState = this.ils.update(simDt, f, this._divertAirport || t.airport);
      this.betty.update(simDt, {
        onGround: f.onGround,
        crashed: f.crashed,
        aglFt: t.aglFt,
        vsFpm: t.vsFpm,
        stall: f.stall,
        kts: t.kts,
        bingoFuel: !!this._fuelState?.bingo,
        missileLaunch: rwrHighest === 'LAUNCH',
      });

      t.timeScale = this.time.scale;
      t.weather = WEATHER[this.weather.presetName].label;
      t.clock = this.time.clock;
      t.sideSlip = this.aircraft.flight.beta;
      t.fuelLb = this._fuelState?.fuelLb ?? 7000;
      t.fuelFraction = this._fuelState?.fraction ?? 1;
      t.refueling = !!this._fuelState?.refueling;
      if (this.autopilot.mode === 'AUTO_LAND') {
        const label = this._autoLandAirport?.code || this._autoLandAirport?.name
          || this.autopilot.targetLabel || 'AIRBASE';
        t.autopilot = 'AUTO_LAND · ' + label;
      } else if (this.autopilot.mode === 'AUTO_REFUEL') {
        t.autopilot = 'AUTO_REFUEL';
      } else {
        t.autopilot = this.autopilot.mode;
      }
      t.ils = this._ilsState;
      t.meatball = this._meatballState;
      t.cloudMist = this._cloudMist;
      t.replaying = this._replayActive;
      t.replayRate = this.replay.playbackRate;
      t.replayTime = this.replay.playTime;
      t.replayDuration = this.replay.duration;
      // Feature 32/30: juice vignettes, canyon strip and weapon-cam banner.
      t.juice = this._juiceState;
      t.canyon = this._canyonState;
      t.weaponCam = this._weaponCamState;

      // Kneeboard diversion: a picked airport becomes the active steerpoint on
      // free flight (or whenever the mission has none of its own).
      const divert = this._divertAirport
        && (!this._missionSnap?.steerpoint || this._missionSnap.status === 'FREE')
        ? {
          x: this._divertAirport.x,
          z: this._divertAirport.z,
          label: 'DIV ' + this._divertAirport.code,
          kind: 'DIVERT',
        }
        : null;
      // Feature 30: while the canyon run is live the steerpoint box rides the
      // next sky gate instead of the mission objective.
      const canyonSteer = (this._canyonState?.active && this._canyonState.nextGate)
        ? this._gateSteerpoint(this._canyonState.nextGate, f, t)
        : null;
      const steerpoint = canyonSteer || divert || this._missionSnap?.steerpoint || null;
      const missionState = (canyonSteer || divert)
        ? { ...this._missionSnap, steerpoint }
        : this._missionSnap;

      // Cloud-entry mist washes the view; smooth it so deck entry is not a pop.
      const mistTarget = this.clouds.getCloudDensity(this.camera.position, this.weather);
      this._cloudMist += (mistTarget - this._cloudMist) * (1 - Math.exp(-2.5 * simDt));
      if (mistTarget === 0 && this._cloudMist < 0.002) this._cloudMist = 0;

      // Feature 32: the weapon follow-cam takes the camera AFTER the aircraft
      // camera has placed it this frame; otherwise it reports idle.
      if (this.weaponCam.active) {
        this._weaponCamState = this.weaponCam.update(simDt, this.camera, this.weapons, f.position);
      } else {
        this._weaponCamState = null;
      }

      // Recoil / G / Mach shake, never applied in Photo Mode (handled above).
      const juice = this._juiceState;
      if (juice) {
        this.camera.position.x += juice.shakeX * 1.6;
        this.camera.position.y += juice.shakeY * 1.6;
        this.camera.rotation.z += juice.shakeRoll;
        // Vulcan buzz: millimetres in the cockpit, less on the free chase cam.
        const gunScale = this.aircraft.mode === 'cockpit' ? 1 : 0.3;
        this.camera.position.x += ((juice.gunX || 0) + (juice.rumbleX || 0)) * gunScale;
        this.camera.position.y += ((juice.gunY || 0) + (juice.rumbleY || 0)) * gunScale;
      }

      this.camera.updateMatrixWorld();

      // Feature 41: autosave the live airframe roughly twice a second, so a
      // hard reload resumes the exact position, attitude, speed and controls.
      if (!this._replayActive) {
        this._lastViewTimer -= simDt;
        if (this._lastViewTimer <= 0) {
          this._lastViewTimer = 0.5;
          this._saveLastView();
        }
      }

      // Cockpit HUD symbology lives in the combiner glass: project it.
      if (t.mode === 'cockpit' && this.aircraft.cockpit?.hudGlass) {
        if (!this._hudGlassScratch) this._hudGlassScratch = {};
        t.hudGlass = projectHudGlass(this.camera, this.aircraft.cockpit.hudGlass, this.hud.w, this.hud.h, this._hudGlassScratch);
      } else {
        t.hudGlass = null;
      }
      this.hud.update(simDt, t, {
        overlay: this.tactical,
        kneeboard: this.kneeboard,
        kneeboardState: this.kneeboard.visible ? {
          flight: f,
          heading: t.heading,
          heightAt: (x, z) => this.world.heightAt(x, z),
          airports: this._kneeboardAirports(f),
          targets: this.targets.targets,
          tanker: this._tankerState,
          steerpoint,
          windDir: t.windDir,
          windKts: t.windKts,
          geoOrigin: this._vipavaGeoOrigin,
          places: this._vipavaPlaces || settlementsNear(f.position.x, f.position.z, this.kneeboard.rangeM)
            .filter((s) => s.type !== 'hamlet')
            .map((s) => ({ name: s.name, x: s.x, z: s.z, kind: s.type })),
        } : null,
        telemetry: t,
        camera: this.camera,
        weapons: this.weapons,
        lockedTarget: this._lockedTarget,
        targets: this.targets.targets,
        rwrContacts: this._rwrContacts,
        mission: missionState,
      });
      this.audio.update(simDt, {
        throttle: this.aircraft.flight.throttle,
        speed: this.aircraft.flight.speed,
        afterburner: this.aircraft.flight.afterburner,
        rain: this.weather.state.rain,
        stalled: this.aircraft.flight.stall,
        onGround: this.aircraft.flight.onGround,
        mode: this.aircraft.mode,
        aoa: this.aircraft.flight.aoa,
        gForce: this.aircraft.flight.gForce,
        windSpeed: this.aircraft.flight.windSpeed,
        windGust: this.aircraft.flight.windGust,
        crosswind: this.aircraft.flight.crosswind,
        beta: this.aircraft.flight.beta,
        turbulence: this.aircraft.flight.turbulence,
        altitude: this.aircraft.flight.position.y,
        doppler: this.aircraft.dopplerRatio,
      });
      this._atcTimer -= simDt;
      if (this._atcTimer <= 0) {
        this._atcTimer = 1.0;
        const ap = t.airport;
        const mInfo = this._missionSnap && this._missionSnap.status !== 'FREE'
          ? ` · ${this._missionSnap.status} ${this._missionSnap.destroyedCount}/${this._missionSnap.totalObjectives} · PTS ${this._missionSnap.score}`
          : '';
        if (ap) {
          this.ui.setATC(
            `<b>${ap.code}</b> ${ap.name}${mInfo}<br>` +
            `RWY ${String(Math.round(ap.heading / 10) || 36).padStart(2, '0')} · ` +
            `${(t.dist / 1000).toFixed(1)} KM · ${String(Math.round(t.bearing)).padStart(3, '0')}°<br>` +
            `${t.clock} · ×${this.time.scale} · ${WEATHER[this.weather.presetName].label}`,
          );
        } else {
          this.ui.setATC(`NO AIRPORT IN RANGE${mInfo}<br>${t.clock} · ×${this.time.scale}`);
        }
      }
    } else {
      this.vfx.update(simDt, this.aircraft.flight, this.weather, this.camera);
      this._applyPlaneFx();
      this.combatAudio.update(simDt, { paused: true });
      this.hud.update(simDt, null);
    }

    // debug / perf
    this._statTimer -= simDt;
    if (this._statTimer <= 0) {
      this._statTimer = 0.3;
      if (this.debug) {
        const info = this.renderer.info;
        const f = this.aircraft.flight;
        this.ui.setDebug(
          `FPS ${this.fps.toFixed(0)}   ${this.mode.toUpperCase()}\n` +
          `draw ${info.render.calls}  tris ${(info.render.triangles / 1000).toFixed(0)}k\n` +
          `pos ${f.position.x.toFixed(0)} ${f.position.z.toFixed(0)}\n` +
          `alt ${f.position.y.toFixed(0)}m  spd ${(f.speed * 1.944).toFixed(0)}kt\n` +
          `tiles ${this.world.terrain.tiles.size}  bld ${this.world.buildings.stats.buildings}  ` +
          `trees ${this.world.vegetation._trees}\n` +
          `apt ${this.world.airports.built.size}  ` +
          `time ${this.time.clock} ×${this.time.scale}\n` +
          `wx ${this.weather.presetName}  night ${this.sky.night.toFixed(2)}`,
          true,
        );
      }
    }
  }

  onCrash() {
    this.autopilotPrompt?.hide(false);
    this.autopilotPrompt?.updatePlanStrip(null);
    this.mode = 'crash';
    this._crashTimer = 0;
    this.aircraft.setMode('chase');
    this.audio.crash();
    this.input.releasePointerLock();
    this.hud.setVisible(false);
    this.ui.showCrash(this.aircraft.flight.crashReason || 'IMPACT');
    // Feature 41: a crashed jet must never reload back into the crash — the
    // record flips to kind 'none' so a reload opens the menu instead.
    this._saveLastView();
  }

  loop(now) {
    requestAnimationFrame(this.loop);
    // Phones: 30 fps cap (works for 60 and 120 Hz displays; 4 ms tolerance
    // absorbs rAF jitter). Desktop has _frameCapMs = 0 and never skips.
    if (this._frameCapMs > 0) {
      if (now - this._capLast < this._frameCapMs - 4) return;
      this._capLast = now;
    }
    const raw = (now - this.last) / 1000;
    this.last = now;
    if (this._annotatorFreeze) return;
    const dt = Math.min(0.1, Math.max(0.0001, raw));
    this.fps = this.fps * 0.94 + (1 / dt) * 0.06;

    // PERF-19: dynamic resolution. Only steer while actually flying or in Free
    // Cam — boot, menu and pause are not representative loads. Clamp the
    // single-frame spike so a tab switch or a long stall cannot look like
    // sustained slowness and yank the resolution down.
    if (!this.paused && (this.mode === 'fly' || this.mode === 'freecam')) {
      const rawMs = Math.min(100, Math.max(4, raw * 1000));
      this._frameEmaMs += (rawMs - this._frameEmaMs) * (1 - Math.exp(-dt * 2.5));
      this._dynClockSec += dt;

      // Thresholds follow the frame target: 18.5 / 14 ms at 60 fps (desktop).
      // Under the phone 30 fps cap, frame intervals are quantised to ~33 ms
      // while keeping up, so "fast" means holding the cap, "slow" missing it.
      const cap = this._frameCapMs || 0;
      const slowMs = cap > 0 ? cap * 1.2 : 18.5;
      const fastMs = cap > 0 ? cap * 1.08 : 14.0;
      if (this._frameEmaMs > slowMs) {
        this._dynSlowSec += dt;
        this._dynFastSec = 0;
      } else if (this._frameEmaMs < fastMs) {
        this._dynFastSec += dt;
        this._dynSlowSec = 0;
      } else {
        this._dynSlowSec = 0;
        this._dynFastSec = 0;
      }

      const sinceResize = this._dynClockSec - this._dynLastResizeSec;
      const dynMin = this._dynMin ?? 0.75;
      // Phones wait longer before stepping back up so the scale doesn't bounce.
      const fastDwell = cap > 0 ? 8.0 : 4.0;
      if (this._dynSlowSec >= 2.0 && sinceResize >= 1.0 && this._dynScale > dynMin) {
        this._dynScale = Math.max(dynMin, Math.round((this._dynScale - 0.1) * 100) / 100);
        this._dynSlowSec = 0;
        this._dynLastResizeSec = this._dynClockSec;
        this.resize();
      } else if (this._dynFastSec >= fastDwell && sinceResize >= 1.0 && this._dynScale < 1.0) {
        this._dynScale = Math.min(1.0, Math.round((this._dynScale + 0.05) * 100) / 100);
        this._dynFastSec = 0;
        this._dynLastResizeSec = this._dynClockSec;
        this.resize();
      }
    }

    // Layers > Freeze: skip the simulation so animated time stays put.
    if (this.ready && !this.layers?.frozen) this.update(dt);
    this.layers?.apply();
    this.postfx.setNight(this.sky.night);

    // VIPER-OPTICS: hand the helmet-cam lens this frame's flight state. One
    // preallocated scratch object is reused, so the render loop allocates
    // nothing. setOptics() only writes targets; update() glides and uploads.
    {
      const fl = this.aircraft && this.aircraft.flight;
      const opt = this._opticsScratch;
      if (fl) {
        const speed = Number.isFinite(fl.speed) ? fl.speed : 0;
        const agl = Number.isFinite(fl.agl) ? fl.agl : 1000;
        opt.cockpitView = this.aircraft.mode === 'cockpit' && this.mode === 'fly';
        opt.speedNorm = clamp(speed / 350, 0, 1.4);
        opt.gLoad = Number.isFinite(fl.gForce) ? fl.gForce : 1;
        opt.afterburner = !!fl.afterburner;
        opt.machPulse = this._juiceState?.machPulse || 0;
        // Low altitude + speed is the classic "ground rush" cue.
        opt.aglNorm = 1 - smoothstep(15, 220, agl);
        opt.freeCam = !!(this.freeCam && this.freeCam.active);
        // Menu/boot only: the frozen pause frame and crash cam keep the lens
        // they had, so pausing never pops the image back to rectilinear.
        opt.menu = !opt.freeCam && (this.mode === 'menu' || this.mode === 'boot');
        opt.night = this.sky.night;
      }

      // VIPER-OPTICS sun flare: project sky.sunDir through the live camera so
      // the analytical starburst / anamorphic streak / bokeh ghosts in the
      // optics shader sit exactly on the sun disc. Scratch vectors only — the
      // render loop still allocates nothing.
      const sun = this.sky && this.sky.sunDir;
      const cam = this.camera;
      if (sun && cam) {
        // Refresh the camera matrices so the projection matches this frame's
        // pose (the renderer would otherwise only update them in render()).
        cam.updateWorldMatrix(true, false);
        const e = cam.matrixWorld.elements;
        // World-space point 10 km down the sun ray, then project to NDC.
        _sunProj.set(e[12], e[13], e[14]).addScaledVector(sun, 10000).project(cam);
        const ndcX = Number.isFinite(_sunProj.x) ? _sunProj.x : 0;
        const ndcY = Number.isFinite(_sunProj.y) ? _sunProj.y : 0;

        cam.getWorldDirection(_camFwd);
        const sunFacing = _camFwd.dot(sun);
        const sunElev = sun.y;
        // Above the cloud deck the sun is unobstructed again.
        const overcast = (this.weather?.state?.overcast ?? 0) * (1 - (this.sky?.aboveDeck ?? 0));

        // Only a sun that is actually in front of the camera, above the
        // horizon and not buried in overcast (or Free Cam / menu) flares. The
        // NDC term fades the flare smoothly as the disc leaves the frame.
        let sunFlare = 0;
        if (!opt.freeCam && this.mode !== 'menu' && this.mode !== 'boot' &&
            sunFacing > 0.12 && sunElev > -0.02) {
          sunFlare = smoothstep(0.12, 0.55, sunFacing)
            * smoothstep(-0.02, 0.18, sunElev)
            * (1 - overcast * 0.85)
            * (1 - Math.min(1, Math.hypot(ndcX, ndcY) * 0.55))
            // Volumetric clouds between the eye and the sun kill the flare.
            * (this.clouds?.sunTransmittance ?? 1);
        }

        opt.sunScreenX = ndcX * 0.5 + 0.5;
        opt.sunScreenY = ndcY * 0.5 + 0.5;
        opt.sunFlare = sunFlare;
        opt.sunColor = this.sky.sunColor;
      } else {
        opt.sunFlare = 0;
      }

      this.postfx.setOptics(this._opticsScratch);
      this._updateHeatHaze(opt);
    }

    this.postfx.update(dt);
    this.postfx.render(this.scene, this.camera);
    this.input.endFrame();
  }

  /**
   * I key (hide plane): the jet model is hidden via Aircraft; here the
   * jet-attached VFX are cleared after their per-frame update and the small
   * state indicator is refreshed. Heat haze already switches off because
   * _updateHeatHaze() bails when the model is invisible.
   */
  _applyPlaneFx() {
    if (this.aircraft.isFxHiddenNow()) this.vfx.hideJetFx();
    const menuish = this.mode === 'menu' || this.mode === 'boot';
    const pm = this.aircraft.planeFxMode;
    let label = '';
    if (pm > 0 && !menuish && !this.uiHidden) {
      const what = pm === 2 ? 'PLANE + FX HIDDEN' : 'FX HIDDEN';
      label = this.aircraft.mode === 'cockpit'
        ? what + ' · COCKPIT VIEW SHOWS IT · I = NEXT'
        : what + ' · I = NEXT';
    }
    this.ui.setPlaneFxIndicator(label);
  }

  /**
   * Project the player's exhaust plume to screen space for the optics-pass
   * heat shimmer: nozzle exit -> a plume that lengthens with engine heat and
   * afterburner. Off in the cockpit, menu and whenever the nozzle is behind
   * the camera. Scratch vectors only.
   */
  _updateHeatHaze(opt) {
    const pf = this.postfx;
    if (!pf || typeof pf.setHeatHaze !== 'function') return;
    const model = this.aircraft && this.aircraft.model;
    const ud = model && model.userData;
    const cam = this.camera;
    const anchor = ud && ud.burnerGroup;
    if (!anchor || !cam || !cam.isPerspectiveCamera || !model.visible ||
        this.aircraft.isFxHiddenNow() ||
        opt.cockpitView || opt.menu) {
      pf.setHeatHaze(0.5, 0.5, 0.5, 0.5, 0, 0, 0);
      return;
    }
    const heat = Number.isFinite(ud._heat) ? ud._heat : 0;
    const ab = Number.isFinite(ud._ab) ? ud._ab : 0;
    anchor.getWorldPosition(_hazeA);
    _hazeAft.set(0, 0, 1).applyQuaternion(model.getWorldQuaternion(_hazeQ));
    const len = 7 + 9 * heat + 12 * ab;
    _hazeB.copy(_hazeA).addScaledVector(_hazeAft, len);

    cam.updateWorldMatrix(true, false);
    const depthOf = (p) => -_hazeV.copy(p).applyMatrix4(cam.matrixWorldInverse).z;
    const near = 0.6;
    const dA = depthOf(_hazeA);
    let dB = depthOf(_hazeB);
    if (!(dA > near)) {
      pf.setHeatHaze(0.5, 0.5, 0.5, 0.5, 0, 0, 0);
      return;
    }
    let lenEff = len;
    if (!(dB > near)) {
      const f = (dA - near) / Math.max(1e-6, dA - dB);
      _hazeB.lerpVectors(_hazeA, _hazeB, f);
      lenEff = len * f;
      dB = near;
    }
    const p5 = cam.projectionMatrix.elements[5];
    const r0 = 0.45 * p5 / (2 * dA);
    const r1 = (1.0 + 0.07 * lenEff) * p5 / (2 * dB);
    _hazeA.project(cam);
    _hazeB.project(cam);
    const lit = Number.isFinite(ud._lit) ? ud._lit : 1;
    const amt = (0.30 + 0.55 * heat + 0.45 * ab) * lit;
    if (amt < 0.01) {
      pf.setHeatHaze(0.5, 0.5, 0.5, 0.5, 0, 0, 0);
      return;
    }
    pf.setHeatHaze(
      _hazeA.x * 0.5 + 0.5, _hazeA.y * 0.5 + 0.5,
      _hazeB.x * 0.5 + 0.5, _hazeB.y * 0.5 + 0.5,
      Math.min(r0, 0.25), Math.min(r1, r0 * 5, 0.3), amt);
  }

}
