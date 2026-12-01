// Last-view and settings persistence methods of App.
// Split from src/main.js (class App); behaviour unchanged.
import * as THREE from 'three';
import { QUALITY, WEATHER, WIND, THEATERS } from '../config.js';
import { MISSIONS } from '../combat/missions.js';
import { clamp } from '../world/noise.js';
import { parseDateString } from '../sim/time.js';
import { isAgentShotPage } from '../core/agentshot.js';
import { normalizeLoadout } from '../aircraft/loadout.js';
import { aircraftById } from '../aircraft/registry.js';

// Feature 41: localStorage slot holding the last Free Cam pose + environment.
const LAST_VIEW_KEY = 'falcon.lastView.v1';
// Sticky menu choices (quality/theater/mission/weather/wind/hour) live in their
// own slot so a restored camera pose can never overwrite them.
const SETTINGS_KEY = 'falcon.settings.v1';
// FreeCamController clamps its speed to 15..5000 m/s; mirror that on restore.
const LAST_VIEW_SPEED_MIN = 15;
const LAST_VIEW_SPEED_MAX = 5000;

// I-C42 / I-C44: validated loadout and plane from the sticky settings record.
function readArmament(saved, out) {
  if (saved.loadout && typeof saved.loadout === 'object') out.loadout = normalizeLoadout(saved.loadout);
  if (typeof saved.plane === 'string' && aircraftById(saved.plane).id === saved.plane) out.plane = saved.plane;
}

export class AppPersistenceMethods {
  /**
   * Feature 41: write the Free Cam pose (or the live airframe) plus the active
   * environment into localStorage so a reload can drop the user back where they
   * were. `kind` tags the record: 'freecam' for the spectator camera, 'flight'
   * for a live jet (with a full airframe snapshot) and 'none' for a clean menu
   * start (crash, menu, boot). Everything is inside try/catch — private mode,
   * disabled storage, a quota error or a headless run must never break a frame.
   */
  _saveLastView() {
    // Never write while a restore is in progress, and never write before the
    // app is ready: a reload during boot would otherwise overwrite the record
    // _restoreLastView() has not read yet with a blank 'none' snapshot.
    if (this._restoringLastView || !this.ready || this.mode === 'boot') return;
    // A live-capture tab must not overwrite the user's saved view.
    if (isAgentShotPage()) return;
    try {
      const fc = this.freeCam;
      if (!fc) return;
      const p = fc.position;
      const f = this.aircraft?.flight;
      let kind = 'none';
      let flight = null;
      if (fc.active) {
        kind = 'freecam';
      } else if ((this.mode === 'fly' || this.mode === 'pause') && f && !f.crashed && !this.ejection?.active) {
        kind = 'flight';
        flight = {
          px: f.position.x, py: f.position.y, pz: f.position.z,
          qx: f.quaternion.x, qy: f.quaternion.y, qz: f.quaternion.z, qw: f.quaternion.w,
          vx: f.velocity.x, vy: f.velocity.y, vz: f.velocity.z,
          rx: f.rates.x, ry: f.rates.y, rz: f.rates.z,
          throttle: f.throttle, targetThrottle: f.targetThrottle,
          gearDown: !!f.gearDown, gearPos: f.gearPos, gearTarget: f.gearTarget,
          flapsIndex: f.flapsIndex, flapPos: f.flapPos,
          brake: !!f.brake, onGround: !!f.onGround, afterburner: !!f.afterburner,
          cameraMode: this.aircraft.mode || 'cockpit',
          mission: this.ui?.mission || 'free',
          fuelInternal: this.fuel?.internal ?? this.fuel?.fuelLb,
          fuelExternal: this.fuel?.external,
        };
      }
      const record = {
        active: kind !== 'none',
        kind,
        x: p.x,
        y: p.y,
        z: p.z,
        yaw: fc.yaw,
        pitch: fc.pitch,
        speed: fc.speed,
        theater: this._activeTheater || this.ui.theater || 'vipava',
        hour: this.time.hour,
        date: this.time.dateString,
        weather: this.weather.presetName,
        quality: this.preset.name,
      };
      if (flight) record.flight = flight;
      localStorage.setItem(LAST_VIEW_KEY, JSON.stringify(record));
    } catch {
      // Storage unavailable (private mode, Safari, headless) — persistence is optional.
    }
  }

  /** Feature 41: read back the saved view, or null when absent / corrupt. */
  _loadLastView() {
    if (isAgentShotPage()) return null;
    try {
      const raw = localStorage.getItem(LAST_VIEW_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      return saved && typeof saved === 'object' ? saved : null;
    } catch {
      return null;
    }
  }

  /**
   * Feature 41: read the sticky menu choices. Every field is validated against
   * the live preset tables, so a stale or hand-edited record can never inject
   * an unknown quality / theater / mission into the boot path.
   */
  _loadSettings() {
    // A live-capture tab boots on defaults (like headless shots), not the user's picks.
    if (isAgentShotPage()) return {};
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return {};
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return {};
      const out = {};
      if (QUALITY[saved.quality]) out.quality = saved.quality;
      // The menu offers Vipava only (I-C39); old temperate/desert picks are dropped.
      if (THEATERS[saved.theater] && saved.theater === 'vipava') out.theater = saved.theater;
      if (MISSIONS[saved.mission]) out.mission = saved.mission;
      if (WEATHER[saved.weather]) out.weather = saved.weather;
      if (WIND[saved.wind]) out.wind = saved.wind;
      if (Number.isFinite(saved.hour) && saved.hour >= 0 && saved.hour <= 24) out.hour = saved.hour;
      if (typeof saved.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.date) && parseDateString(saved.date)) {
        out.date = saved.date;
      }
      readArmament(saved, out);
      return out;
    } catch {
      return {};
    }
  }

  /** Feature 41: persist the sticky menu choices after every menu pick. */
  _saveSettings() {
    if (isAgentShotPage()) return;
    try {
      const settings = {
        quality: this.preset?.name || this.ui?.quality || 'medium',
        theater: this.ui?.theater || this._activeTheater || 'vipava',
        mission: this.ui?.mission || 'free',
        weather: this.ui?.weather || 'few',
        wind: this.ui?.wind || 'auto',
        hour: Number.isFinite(this.ui?.hour) ? this.ui.hour : 17.6,
        date: this.ui?.date || this.time?.dateString || undefined,
        // Fall back to the boot-time values so an early save cannot overwrite them.
        loadout: normalizeLoadout(this.loadout ?? this._savedSettings?.loadout),
        plane: this.planeId ?? this._savedSettings?.plane,
      };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      this._savedSettings = settings;
    } catch {
      // Private mode / headless: sticky settings are a nicety, not a contract.
    }
  }

  /**
   * Feature 41: after boot, put the user straight back into the Free Cam pose
   * they reloaded from. Returns true when a restore actually happened.
   */
  async _restoreLastView() {
    const saved = this._loadLastView();
    if (!saved || saved.active !== true) return false;
    const flightRestore = saved.kind === 'flight' && !!saved.flight;
    if (!flightRestore && ![saved.x, saved.y, saved.z].every((v) => Number.isFinite(v))) return false;
    // A last view saved in a theater the menu no longer offers is not restored (I-C39).
    if (saved.theater && saved.theater !== 'vipava') return false;

    // Suppress autosaves until the camera is actually in place, so the
    // setTheater/setQuality calls below cannot overwrite the saved pose.
    this._restoringLastView = true;
    try {
      // Environment first, using exactly the calls the Inspector Map makes.
      // Sticky settings win over a stale last-view record: a session that has
      // already moved to `high` (or another theater) must not be dragged back
      // by an older autosave.
      const sticky = this._savedSettings || {};
      const wantTheater = THEATERS[sticky.theater] ? sticky.theater : saved.theater;
      if (THEATERS[wantTheater] && wantTheater !== (this._activeTheater || this.ui.theater)) {
        await this.setTheater(wantTheater);
      }
      if (THEATERS[wantTheater]) this.ui.applySettings({ theater: wantTheater });
      const stickyQuality = this._savedSettings?.quality;
      const wantQuality = QUALITY[stickyQuality] ? stickyQuality : saved.quality;
      if (QUALITY[wantQuality] && wantQuality !== this.preset.name) {
        this.setQuality(wantQuality);
      }
      this.ui.applySettings({ quality: this.preset.name });
      const restoredHour = Number.isFinite(saved.hour) ? saved.hour : null;
      if (restoredHour !== null) this.time.setHour(saved.hour);
      if (restoredHour !== null) this.ui.applySettings({ hour: restoredHour });
      // Sticky date wins over the last-view record, like the other menu choices.
      const wantDate = this._savedSettings?.date || saved.date;
      if (typeof wantDate === 'string' && this.time.setDateString(wantDate)) {
        this.ui.applySettings({ date: wantDate });
      }
      if (saved.weather && WEATHER[saved.weather]) {
        this.weather.setPreset(saved.weather, true);
        this.ui.applySettings({ weather: saved.weather });
      }

      if (flightRestore) {
        // Validate the airframe snapshot before touching any live system.
        const fl = saved.flight;
        const required = ['px', 'py', 'pz', 'qx', 'qy', 'qz', 'qw', 'vx', 'vy', 'vz'];
        if (!required.every((k) => Number.isFinite(fl[k]))) return false;
        const qLen = Math.hypot(fl.qx, fl.qy, fl.qz, fl.qw);
        if (!(qLen > 1e-6)) return false;

        // Mission + theater must match the instant the jet was saved.
        if (fl.mission && MISSIONS[fl.mission]) this.ui.mission = fl.mission;
        // Menu pill must match if the player later returns to the menu.
        this.ui.applySettings?.({ mission: this.ui.mission });
        this.ui.theater = THEATERS[saved.theater] ? saved.theater : this.ui.theater;

        const ground = this.world.heightAt(fl.px, fl.pz);
        const safeY = fl.onGround
          ? Math.max(fl.py, ground + 1.8)
          : Math.max(fl.py, ground + 12);

        // Enter flight through the normal path so HUD, mission, targets,
        // weapons, autopilot, fuel and replay all initialise — flagged as a
        // restore so it never steals a pointer lock (needs a user gesture) and
        // never re-runs setTheater over the environment applied above.
        await this.startFlight({
          restore: true,
          spawn: { x: fl.px, y: safeY, z: fl.pz, heading: 0 },
        });

        // Overwrite the freshly placed airframe with the saved instant.
        const f = this.aircraft.flight;
        f.position.set(fl.px, safeY, fl.pz);
        f.quaternion.set(fl.qx / qLen, fl.qy / qLen, fl.qz / qLen, fl.qw / qLen).normalize();
        f.velocity.set(fl.vx, fl.vy, fl.vz);
        if ([fl.rx, fl.ry, fl.rz].every((v) => Number.isFinite(v))) {
          f.rates.set(fl.rx, fl.ry, fl.rz);
        }
        f.speed = f.velocity.length();
        if (Number.isFinite(fl.throttle)) f.throttle = clamp(fl.throttle, 0, 1);
        if (Number.isFinite(fl.targetThrottle)) f.targetThrottle = clamp(fl.targetThrottle, 0, 1);
        f.gearDown = !!fl.gearDown;
        if (Number.isFinite(fl.gearPos)) f.gearPos = clamp(fl.gearPos, 0, 1);
        if (Number.isFinite(fl.gearTarget)) f.gearTarget = clamp(fl.gearTarget, 0, 1);
        if (Number.isFinite(fl.flapsIndex)) f.flapsIndex = clamp(Math.round(fl.flapsIndex), 0, 2);
        if (Number.isFinite(fl.flapPos)) f.flapPos = clamp(fl.flapPos, 0, 1);
        f.brake = !!fl.brake;
        f.onGround = !!fl.onGround;
        // f.reset() inside startFlight() leaves _lastOnGround true; sync it to
        // the restored state so an airborne restore does not read as a landing.
        f._lastOnGround = f.onGround;
        f.afterburner = !!fl.afterburner;
        f.crashed = false;
        f.crashReason = '';
        f.agl = Math.max(0, f.position.y - ground);

        // Fuel load: internal (+ modelled external) tanks survive the reload.
        const fuelLb = Number.isFinite(fl.fuelInternal)
          ? fl.fuelInternal + (Number.isFinite(fl.fuelExternal) ? fl.fuelExternal : 0)
          : NaN;
        if (Number.isFinite(fuelLb)) this.fuel.reset(fuelLb);

        const camModes = ['cockpit', 'chase', 'wing', 'orbit', 'flyby'];
        this.aircraft.setMode(camModes.includes(fl.cameraMode) ? fl.cameraMode : 'cockpit');
        this._syncAircraftModel();
        this.aircraft._updateCamera(0, this.input, true);

        // Re-ground the world around the restored jet before the first frame.
        this.world.terrain?.refresh?.(this.camera.position, 24);
        this.world.update(0.016, this.camera, this.sky, this.weather);
        this.sky.update(0.016, this.time, this.weather, this.camera, this.weather.flash,
          this.aircraft.mode === 'cockpit');
        this.clouds.update(0.016, this.camera, this.weather, this.sky);

        this.mode = 'fly';
        this.audio.setPaused(false);
        this.ui.hideBoot();
        this.ui.hideMenu();
        this.hud.setVisible(!this.uiHidden);
        this.ui.toast('RESTORED LAST FLIGHT · CLICK TO CONTROL · ESC PAUSE');
        this._lastViewTimer = 0.5;
      } else {
        // Camera pose, lifted clear of the height field so it never starts buried.
        const ground = this.world.heightAt(saved.x, saved.z);
        const y = Number.isFinite(ground) ? Math.max(saved.y, ground + 4) : saved.y;
        this.freeCam.enter(new THREE.Vector3(saved.x, y, saved.z), saved.yaw, saved.pitch);
        if (Number.isFinite(saved.speed)) {
          this.freeCam.speed = clamp(saved.speed, LAST_VIEW_SPEED_MIN, LAST_VIEW_SPEED_MAX);
        }
        this._freeCamReturnMode = 'menu';
        this.freeCam.update(0, this.camera, {}, (x, z) => this.world.heightAt(x, z));

        // Re-ground the world around the restored camera before the first frame.
        this.world.terrain?.refresh?.(this.camera.position, 24);
        this.world.update(0.016, this.camera, this.sky, this.weather);
        this.sky.update(0.016, this.time, this.weather, this.camera, this.weather.flash);
        this.clouds.update(0.016, this.camera, this.weather, this.sky);

        this.mode = 'menu';
        this.audio.setPaused(true);
        this.ui.hideBoot();
        this.ui.hideMenu();
        this.hud.setVisible(false);
        this.ui.showFreeCamBar(true);
        this.ui.toast('RESTORED LAST POSITION · CLICK TO LOOK · CTRL+F / ESC TO EXIT');
        this._lastViewTimer = 0.5;
      }
    } catch (err) {
      console.warn('LAST VIEW · restore failed, opening menu', err);
      this.freeCam.exit();
      this.mode = 'menu';
      this.hud.setVisible(false);
      this.ui.showMenu();
      return false;
    } finally {
      this._restoringLastView = false;
    }
    return true;
  }
}
