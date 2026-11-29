// Weapon cam, photo mode and replay methods of App.
// Split from src/main.js (class App); behaviour unchanged.
import { on } from '../core/events.js';
import { updateF16Visual } from '../aircraft/f16.js';
import { clamp } from '../world/noise.js';

export class AppCameraModeMethods {
  /** F5: weapon follow-cam rides the last live round to its impact. */
  toggleWeaponCam() {
    if (this.mode !== 'fly') {
      this.ui.toast('WEAPON CAM · AVAILABLE IN FLIGHT');
      return;
    }
    const on = this.weaponCam.toggle();
    this.audio.click();
    this.ui.toast(on ? 'WEAPON CAM · ON — F5 TO RELEASE' : 'WEAPON CAM · OFF');
  }

  /** F6: freeze the sim and orbit a detached camera for the snapshot. */
  togglePhotoMode() {
    if (this.photoMode.active) {
      this.exitPhotoMode();
      return;
    }
    if (this.mode !== 'fly') return;
    const f = this.aircraft.flight;
    const cam = this.camera;
    const dx = cam.position.x - f.position.x;
    const dz = cam.position.z - f.position.z;
    const horiz = Math.hypot(dx, dz);
    const yaw = horiz > 1e-3 ? Math.atan2(dx, dz) : 0;
    const pitch = Math.atan2(cam.position.y - f.position.y, Math.max(horiz, 1e-3));
    this.photoMode.enter(f.position, yaw, clamp(pitch, -1.3, 1.3));
    this.photoMode.dist = clamp(horiz, 18, 90);
    this.photoMode.fov = cam.fov;
    cam.up.set(0, 1, 0);
    this.input.releasePointerLock();
    this._photoDrag = null;
    if (this.kneeboard.visible) this.kneeboard.toggle();
    this.hud.setVisible(false);
    this.ui.showPhotoBar(true);
    this.audio.click();
    this.ui.toast('PHOTO MODE · DRAG ORBIT · SCROLL ZOOM · [ ] FOV · S SNAPSHOT');
  }

  /** Leave Photo Mode, restore the live view and hand the jet back. */
  exitPhotoMode(silent = false) {
    if (!this.photoMode.active) return;
    this.photoMode.exit();
    this._photoDrag = null;
    this.camera.up.set(0, 1, 0);
    // Restore the FOV / near plane of the active chase or cockpit view.
    this.aircraft.setMode(this.aircraft.mode);
    this.ui.showPhotoBar(false);
    this.hud.setVisible(!this.uiHidden);
    if (!silent) {
      this.audio.click();
      this.ui.toast('PHOTO MODE · OFF');
      this.input.requestPointerLock();
    }
    this.last = performance.now();
  }

  /** Wheel-zoom the photo rig and re-place its camera on the orbit shell. */
  _updatePhotoMode(dt) {
    const wheel = this.input.mouse.wheel;
    if (wheel) this.photoMode.zoom(-wheel * 0.6);
    this.photoMode.updateCamera(this.camera, dt);
  }

  /**
   * Snapshot the frozen frame. The WebGL drawing buffer is cleared when the
   * browser presents, so the scene is rendered synchronously here and the
   * canvas is read in the same task — the PNG is never blank.
   */
  _savePhoto() {
    if (!this.photoMode.active) return null;
    this.postfx.render(this.scene, this.camera);
    const n = this.photoMode.snapshotCount + 1;
    const url = this.photoMode.captureSnapshot(this.canvas, `falcon-infinite-vipava-${n}.png`);
    this.audio.click();
    this.ui.toast(url ? 'SNAPSHOT · PNG SAVED' : 'SNAPSHOT · FAILED');
    return url;
  }

  /** F2: start / stop the instant replay. F4 cycles its playback rate. */
  toggleReplay() {
    if (this.replay.playing) {
      const snap = this.replay.stopPlayback();
      this._replayActive = false;
      // Restore the live airframe exactly where it was when playback started.
      if (snap) this.replay.applyToFlight(this.aircraft.flight, snap);
      this._syncAircraftModel();
      this.ui.toast('REPLAY · LIVE');
      return;
    }
    if (this.mode !== 'fly') return;
    if (!this.replay.startPlayback(30, this.aircraft.flight)) {
      this.ui.toast('REPLAY · NO HISTORY YET');
      return;
    }
    this._replayActive = true;
    // A cockpit view replays inside the pilot's head; switch out so the run is visible.
    if (this.aircraft.mode === 'cockpit') this.aircraft.setMode('chase');
    this.ui.toast('REPLAY · 30s (F2 EXIT · F4 SPEED)');
  }

  _stepReplay(simDt) {
    const sample = this.replay.stepPlayback(simDt);
    if (!sample) return;
    const f = this.aircraft.flight;
    this.replay.applyToFlight(f, sample);
    // Replay bypasses flight.update(), so refresh the derived values the HUD
    // and visual layer read every frame.
    f.agl = Math.max(0, f.position.y - this.world.heightAt(f.position.x, f.position.z));
    f.verticalSpeed = f.velocity.y;
    this._syncAircraftModel();
    updateF16Visual(this.aircraft.model, f, simDt, this.aircraft.mode, this.ready);
    this.aircraft._updateCamera(simDt, this.input, true);
    // Loop the recorded window until F2 exits.
    if (sample.done) this.replay.playTime = 0;
  }

  _syncAircraftModel() {
    this.aircraft.model.position.copy(this.aircraft.flight.position);
    this.aircraft.model.quaternion.copy(this.aircraft.flight.quaternion);
  }
}
