// Free Cam, inspector map and map-spawn methods of App.
// Split from src/main.js (class App); behaviour unchanged.
import * as THREE from 'three';
import { camYawToHeadingDeg } from '../ui/inspector_map.js';
import { clamp } from '../world/noise.js';
import { CONFIG } from '../config.js';
import { applyClockEntry, formatClockReadout } from '../sim/clock_entry.js';

// Map / Free Cam "Spawn F-16" drop: 5,000 ft and 300 kts, heading wherever the
// Free Camera is looking. The altitude is a floor so a spawn over the Julian
// Alps still clears the peaks by ~1,000 ft.
const MAP_SPAWN_ALT_M = 5000 * 0.3048;       // 1524 m (5,000 ft MSL)
const MAP_SPAWN_SPEED_MS = 300 * 0.514444444; // 154.33 m/s (300 kts)
const MAP_SPAWN_MIN_AGL_M = 305;              // ~1,000 ft AGL floor over high peaks

export class AppFreeCamMethods {
  /** F7: detached 6-DOF spectator camera for fast world inspection without flying. */
  toggleFreeCam() {
    this.autopilotPrompt?.hide(false);
    this.autopilotPrompt?.updatePlanStrip(null);
    if (this.freeCam.active) {
      // Leaving Free Cam also closes the painter: it cannot paint without a
      // streaming camera under the cursor.
      if (this.terrainEditor.active) this.exitTerrainEditor();
      this.exitFreeCam();
      return;
    }
    if (this.photoMode.active) this.exitPhotoMode(true);
    this._freeCamReturnMode = this.mode === 'menu' ? 'menu' : 'fly';

    // Start from the current camera (or slightly above Ajdovščina if in menu).
    const startPos = this.camera.position.clone();
    if (this._freeCamReturnMode === 'menu') {
      const ground = this.world.heightAt(this.spawn.x, this.spawn.z);
      startPos.set(this.spawn.x - 180, ground + 180, this.spawn.z + 240);
      this.ui.hideMenu();
    } else {
      startPos.y = Math.max(startPos.y, this.world.heightAt(startPos.x, startPos.z) + 12);
    }
    const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.freeCam.enter(startPos, euler.y, clamp(euler.x, -1.2, 0.8));

    // The sim clock runs at ×1 in Free Cam, like flight. Reset any faster rate
    // left over from flight or the last Free Cam session, and resume a pause.
    this.time.setScaleIndex(CONFIG.time.scales.indexOf(1));
    this.time.paused = false;

    this.audio.setPaused(true);
    this.hud.setVisible(false);
    this.ui.hidePause();
    if (this.kneeboard.visible) this.kneeboard.toggle();
    this.ui.showFreeCamBar(true);
    this.input.requestPointerLock();
    this.ui.toast('FREE CAM (CTRL+F) · WASD/QE MOVE · M BIG MAP · WHEEL SPEED · SHIFT ×4 · 1-9 JUMP');
    this._saveLastView();
  }

  /** Toggle the big click-to-teleport Environment Inspector Map while in Free Cam. */
  toggleInspectorMap() {
    if (!this.freeCam.active) return;
    if (this.inspectorMap.visible) {
      this.inspectorMap.hide();
    } else {
      this.input.releasePointerLock();
      this.inspectorMap.show(this._inspectorState());
    }
  }

  _inspectorState() {
    const bStats = this.world.buildings.stats;
    const lod = bStats.lod || {};
    const info = this.renderer.info;
    return {
      aircraftPos: this.aircraft.flight.position,
      camPos: this.freeCam.position,
      camYaw: this.freeCam.yaw,
      hour: this.time.hour,
      weather: this.weather.presetName,
      debugStats: {
        fps: Math.round(this.fps),
        calls: info.render.calls,
        tris: Math.round(info.render.triangles / 1000),
        tiles: this.world.terrain.tiles.size,
        buildings: bStats.buildings || 0,
        lodClose: lod.close || 0,
        lodMid: lod.mid || 0,
        lodFar: lod.far || 0,
        roofs: lod.roofs || 0,
        plinths: lod.plinths || 0,
      },
    };
  }

  /** Backquote: toggle pointer lock in Free Cam so the mouse can reach the time panel. */
  toggleFreeCamMouse() {
    if (!this.freeCam.active) return;
    if (this.input.pointerLocked) {
      this.input.releasePointerLock();
      this.ui.toast('FREE CAM · MOUSE FREE (` TO CAPTURE)');
    } else {
      this.input.requestPointerLock();
      this.ui.toast('FREE CAM · MOUSE CAPTURED');
    }
  }

  /** Leave Free Cam and return cleanly to the jet (or menu). */
  exitFreeCam(silent = false) {
    if (!this.freeCam.active) return;
    if (this.inspectorMap.visible) this.inspectorMap.hide();
    this.clockEntry?.close();
    this.freeCam.exit();
    this.ui.showFreeCamBar(false);
    this.camera.up.set(0, 1, 0);
    this.aircraft.setMode(this.aircraft.mode);

    if (this._freeCamReturnMode === 'menu') {
      this.mode = 'menu';
      this.input.releasePointerLock();
      this.ui.showMenu();
    } else {
      this.hud.setVisible(!this.uiHidden);
      this.audio.setPaused(false);
      if (!silent) {
        this.ui.toast('FREE CAM · OFF');
        this.input.requestPointerLock();
      }
    }
    // Feature 41: keep the pose but mark Free Cam inactive, so the next reload
    // opens the menu instead of snapping back onto the camera.
    this._saveLastView();
    this.last = performance.now();
  }

  /**
   * Spawn the F-16 airborne at any map / Free Cam point: 5,000 ft, 300 kts,
   * pointing exactly where the Free Camera was looking. Used by the Inspector
   * Map (left-click in SPAWN mode, right-click, "SPAWN HERE") and by the
   * Free Cam bar's SPAWN F-16 button.
   */
  async spawnAircraftAt(x, z, headingDeg = null) {
    if (!this.ready || !Number.isFinite(x) || !Number.isFinite(z)) return;
    const heading = Number.isFinite(headingDeg)
      ? ((headingDeg % 360) + 360) % 360
      : camYawToHeadingDeg(this.freeCam.yaw);

    // 5,000 ft MSL, but never closer than ~1,000 ft to the ridge under us.
    const ground = this.world.heightAt(x, z);
    const altM = Number.isFinite(ground)
      ? Math.max(MAP_SPAWN_ALT_M, ground + MAP_SPAWN_MIN_AGL_M)
      : MAP_SPAWN_ALT_M;

    // Leave Free Cam FIRST, then hide the map: InspectorMap.hide() fires
    // onClose, which only re-grabs the pointer lock while Free Cam is active.
    // startFlight() asks for the lock itself once the jet exists.
    this.freeCam.exit();
    this._freeCamReturnMode = 'fly';
    this.ui.showFreeCamBar(false);
    if (this.inspectorMap.visible) this.inspectorMap.hide();

    await this.startFlight({
      spawn: {
        x,
        y: altM,
        z,
        alt: altM,
        heading,
        speed: MAP_SPAWN_SPEED_MS,
        throttle: 0.72,
        airborne: true,
      },
    });

    // Snap the chase camera onto the jet immediately, then restream the world
    // around it so the first frame is not floating over empty terrain.
    this.aircraft._updateCamera(0, this.input, true);
    this.world.terrain?.refresh?.(this.camera.position, 24);
    this.world.update(0.016, this.camera, this.sky, this.weather);
    this._saveLastView();
    this.ui.toast(
      `SPAWN F-16 · ${Math.round(altM / 0.3048)} FT · 300 KT · ` +
      `HDG ${String(Math.round(heading)).padStart(3, '0')}°`,
    );
  }

  /** Quick-jump presets (`1`–`9` Vipava highlights, `0` back to aircraft). */
  _freeCamTeleport(slot) {
    if (slot === 0) {
      const p = this.aircraft.flight.position;
      this.freeCam.teleport(p.x - 40, p.y + 30, p.z + 60, -0.5, -0.35);
      this.ui.toast('FREE CAM · AIRCRAFT');
      this._saveLastView();
      return;
    }
    const spots = [
      null,
      { name: 'AJDOVŠČINA & LJAJ', x: -23, z: -176, agl: 220, yaw: -1.2, pitch: -0.35 },
      { name: 'VIPAVA & H4 VIADUCT', x: 5150, z: 4550, agl: 240, yaw: 0.4, pitch: -0.38 },
      { name: 'SOLKAN BRIDGE & GORGE', x: -18325, z: -10035, agl: 190, yaw: 0.8, pitch: -0.42 },
      { name: 'SVETA GORA BASILICA', x: -17930, z: -12391, agl: 140, yaw: 2.4, pitch: -0.38 },
      { name: 'NOVA GORICA & GORIZIA', x: -19400, z: -7000, agl: 340, yaw: 0.3, pitch: -0.36 },
      { name: 'ŠTANJEL HILLTOP VILLAGE', x: -3226, z: 7135, agl: 160, yaw: -0.5, pitch: -0.38 },
      { name: 'NANOS PLATEAU & TOWER', x: 12904, z: 12902, agl: 220, yaw: 0.9, pitch: -0.35 },
      { name: 'VOGRŠČEK DAM & LAKE', x: -12487, z: -1990, agl: 180, yaw: -1.1, pitch: -0.40 },
      { name: 'PIRAN & ADRIATIC COAST', x: -24661, z: 39852, agl: 240, yaw: 0.6, pitch: -0.35 },
    ];
    const s = spots[slot];
    if (!s) return;
    const ground = this.world.heightAt(s.x, s.z);
    this.freeCam.teleport(s.x, ground + s.agl, s.z, s.yaw, s.pitch);
    this.ui.toast('FREE CAM · ' + s.name);
    this._saveLastView();
  }

  /** Step Free Cam controls while keeping terrain/buildings/water streaming. */
  _updateFreeCam(dt) {
    const simDt = Math.min(dt, 0.05);
    const i = this.input;
    const mapOpen = this.inspectorMap.visible;
    // F9 painter: while the editor is open, right-drag owns camera look (the
    // pointerdown/move handlers feed freeCam.look), so the raw locked-pointer
    // deltas must not double-apply.
    const painting = this.terrainEditor.active;
    if (!mapOpen) {
      if (!painting && (i.mouse.dx || i.mouse.dy)) {
        this.freeCam.look(i.mouse.dx, i.mouse.dy);
      }
      if (i.mouse.wheel) {
        // Scroll up (negative deltaY -> wheel = -1) speeds up; scroll down slows down.
        this.freeCam.adjustSpeed(-i.mouse.wheel);
      }
    }

    const move = mapOpen ? {} : {
      forward: (i.isDown('KeyW') ? 1 : 0) - (i.isDown('KeyS') ? 1 : 0),
      right: (i.isDown('KeyD') ? 1 : 0) - (i.isDown('KeyA') ? 1 : 0),
      up: ((i.isDown('KeyE') || i.isDown('Space')) ? 1 : 0) - ((i.isDown('KeyQ') || i.isDown('KeyC')) ? 1 : 0),
      boost: i.anyDown('ShiftLeft', 'ShiftRight'),
      slow: i.anyDown('AltLeft', 'AltRight'),
      lookX: (i.isDown('ArrowRight') ? 1 : 0) - (i.isDown('ArrowLeft') ? 1 : 0),
      lookY: (i.isDown('ArrowUp') ? 1 : 0) - (i.isDown('ArrowDown') ? 1 : 0),
    };
    this.freeCam.update(simDt, this.camera, move, (x, z) => this.world.heightAt(x, z));

    // F9 painter tick: re-pick under the cursor, apply the held brush, and let
    // onHeightChanged rebuild the touched tiles in the same frame.
    if (painting) {
      this.terrainEditor.update(
        simDt, this.camera, this.canvas, (x, z) => this.world.heightAt(x, z),
      );
    }

    // Sim clock and weather advance as in flight (src/app/flight_loop.js), so
    // sun, shadows, sky, clouds, water, traffic and night lights keep moving.
    // The jet stays parked. dt is capped so a slow frame does not jump the sun.
    const envDt = Math.min(dt, 0.25);
    this.time.update(envDt);
    this.weather.update(envDt);

    // Keep sky, terrain quadtree, 53k OSM buildings, roads, bridges, traffic
    // and clouds streaming live around the free camera!
    this.sky.update(simDt, this.time, this.weather, this.camera, this.weather.flash);
    this.world.update(simDt, this.camera, this.sky, this.weather);
    this.clouds.update(simDt, this.camera, this.weather, this.sky);

    // Feature 41: autosave the Free Cam pose roughly twice a second, so a tab
    // crash or a hard reload still lands close to where the user was.
    this._lastViewTimer -= simDt;
    if (this._lastViewTimer <= 0) {
      this._lastViewTimer = 0.5;
      this._saveLastView();
    }

    this._freeCamBarTimer -= simDt;
    if (this._freeCamBarTimer <= 0) {
      this._freeCamBarTimer = 0.12;
      const p = this.freeCam.position;
      const agl = Math.max(0, Math.round(p.y - this.world.heightAt(p.x, p.z)));
      const spd = Math.round(this.freeCam.speed * (move.boost ? 4 : move.slow ? 0.2 : 1));
      const bStats = this.world.buildings.stats;
      this.ui.setFreeCamInfo(
        `${spd} M/S · AGL ${agl} M · (${Math.round(p.x)}, ${Math.round(p.z)}) · ` +
        `BLD ${bStats.buildings} · FPS ${Math.round(this.fps)}`,
      );
      this.ui.setFreeCamClock(formatClockReadout(this.time));
      if (mapOpen) this.inspectorMap.render(this._inspectorState());
    }
  }

  /** T in Free Cam: open the exact HH:MM / YYYY-MM-DD entry overlay. */
  openClockEntry() {
    if (!this.freeCam.active || !this.clockEntry) return;
    this.clockEntry.open();
  }

  /**
   * Apply the overlay's values through the same TimeSystem setters the menu
   * uses, then persist them. Returns the apply result; on failure nothing is
   * written and the overlay stays open with a message.
   */
  commitClockEntry(values) {
    const r = applyClockEntry(this.time, values);
    if (!r.ok) return r;
    this.ui.applySettings({ hour: this.time.hour, date: this.time.dateString });
    this.ui.setFreeCamClock(formatClockReadout(this.time));
    this.ui.toast('TIME ' + r.clock + ' · ' + r.date);
    this._saveSettings();
    this._saveLastView();
    return r;
  }
}
