// Keyboard and flight-command input methods of App.
// Split from src/main.js (class App); behaviour unchanged.
import { WEATHER, WIND } from '../config.js';
import { on } from '../core/events.js';
import { getTunable } from '../core/tunables.js';
import '../core/mouse_stick.js';
import { updateStickIndicator } from '../ui/mouse_stick_indicator.js';

export class AppInputMethods {
  onKey(e) {
    const code = e.code;
    // Smart Autopilot Command Prompt owns 1-5 / 0 / Esc while it is open, so
    // digits never reach the camera views and Esc never pauses the sim.
    if (this.autopilotPrompt && this.autopilotPrompt.open) {
      if (this.autopilotPrompt.handleKey(code)) {
        e.preventDefault();
        return;
      }
    }
    // F9: in-game Terrain & Color Paint Editor (works from flight and Free Cam).
    if (code === 'F9' && this.ready) {
      e.preventDefault();
      this.toggleTerrainEditor();
      return;
    }
    const isFreeCamToggle = (e.ctrlKey && !e.shiftKey && !e.altKey && code === 'KeyF') || code === 'F7';
    if (isFreeCamToggle && this.ready) {
      e.preventDefault();
      this.toggleFreeCam();
      return;
    }
    if (this.freeCam.active) {
      if (this.terrainEditor.active) {
        if ((e.ctrlKey || e.metaKey) && code === 'KeyZ') {
          e.preventDefault();
          this.terrainEditor.triggerUndo();
          return;
        }
        if (code === 'BracketLeft') {
          e.preventDefault();
          this.terrainEditor.adjustRadius(0.82);
          return;
        }
        if (code === 'BracketRight') {
          e.preventDefault();
          this.terrainEditor.adjustRadius(1.22);
          return;
        }
        if (code === 'Escape') {
          this.exitTerrainEditor();
          return;
        }
      }
      if (code === 'KeyM' || code === 'Tab') {
        e.preventDefault();
        this.toggleInspectorMap();
        return;
      }
      if (code === 'Escape') {
        if (this.inspectorMap.visible) {
          this.inspectorMap.hide();
        } else {
          this.exitFreeCam();
        }
        return;
      }
      // T: exact clock entry (HH:MM + date). Plain T only; Ctrl/Alt/Meta chords pass through.
      if (code === 'KeyT' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        this.openClockEntry();
        return;
      }
      // `: free the mouse (release pointer lock) so the time panel can be clicked; press again to re-capture.
      if (code === 'Backquote' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        this.toggleFreeCamMouse();
        return;
      }
      if (this.inspectorMap.visible) return;
      if (code === 'BracketLeft') {
        this._stepTime(-1);
        return;
      }
      if (code === 'BracketRight') {
        this._stepTime(1);
        return;
      }
      if (code === 'KeyY') {
        const names = Object.keys(WEATHER);
        const idx = names.indexOf(this.weather.presetName);
        const next = names[(idx + 1) % names.length];
        this.weather.setPreset(next, true);
        this.ui.toast('WEATHER · ' + WEATHER[next].label);
        return;
      }
      if (code === 'Equal' || code === 'NumpadAdd') {
        this.freeCam.adjustSpeed(2);
        return;
      }
      if (code === 'Minus' || code === 'NumpadSubtract') {
        this.freeCam.adjustSpeed(-2);
        return;
      }
      if (code === 'F3') {
        this.debug = !this.debug;
        if (!this.debug) this.ui.setDebug('', false);
        return;
      }
      if (/^Digit[0-9]$/.test(code)) {
        this._freeCamTeleport(Number(code.slice(5)));
        return;
      }
      return;
    }
    if (this.mode === 'menu') {
      if (code === 'Enter') { this.ui.theater = 'vipava'; this.startFlight(); }
      // Controls overlay: H or ? toggles it, ESC closes only the overlay.
      if (code === 'KeyH' || (code === 'Slash' && e.key === '?')) {
        if (!e.repeat) this.ui.toggleHelp();
      } else if (code === 'Escape' && this.ui.helpOpen()) {
        this.ui.hideHelp();
      } else if (code === 'BracketLeft' || code === 'BracketRight') {
        // [ / ] step the plane selector (I-C39). Brackets are free in the menu.
        this.ui.stepPlane?.(code === 'BracketLeft' ? -1 : 1);
      } else if ((code === 'ArrowLeft' || code === 'ArrowRight') && !/^(SELECT|INPUT)$/.test(document.activeElement?.tagName || '')) {
        // Arrow keys step the plane unless a select or date field has focus.
        this.ui.stepPlane?.(code === 'ArrowLeft' ? -1 : 1);
      }
      return;
    }
    if (this.mode === 'crash') {
      if (code === 'KeyR') this.respawn();
      if (code === 'Escape') this.returnToMenu();
      if (code === 'F3') {
        this.debug = !this.debug;
        if (!this.debug) this.ui.setDebug('', false);
      }
      return;
    }
    if (code === 'F3') {
      this.debug = !this.debug;
      if (!this.debug) this.ui.setDebug('', false);
      return;
    }
    if (code === 'F5') {
      e.preventDefault();
      this.toggleWeaponCam();
      return;
    }
    if (code === 'F6') {
      e.preventDefault();
      this.togglePhotoMode();
      return;
    }
    if (this.photoMode.active) {
      // Simulation is frozen: only the photo rig listens.
      if (code === 'Escape') { this.exitPhotoMode(); return; }
      if (code === 'KeyS') { this._savePhoto(); return; }
      if (code === 'BracketLeft') {
        this.photoMode.adjustFov(-2);
        this.ui.toast('FOV · ' + Math.round(this.photoMode.fov) + '°');
        return;
      }
      if (code === 'BracketRight') {
        this.photoMode.adjustFov(2);
        this.ui.toast('FOV · ' + Math.round(this.photoMode.fov) + '°');
        return;
      }
      e.preventDefault();
      return;
    }
    if (code === 'F1') {
      this.uiHidden = !this.uiHidden;
      this.hud.setVisible(!this.uiHidden);
      if (this.uiHidden) this.ui.setATC('');
      return;
    }
    if (code === 'F2') {
      e.preventDefault();
      this.toggleReplay();
      return;
    }
    if (code === 'F4') {
      if (!this.replay.playing) return;
      e.preventDefault();
      this.ui.toast('REPLAY SPEED · ' + this.replay.cycleSpeed() + '×');
      return;
    }
    if (code === 'Backslash') {
      e.preventDefault();
      this.input.setMouseFlight(!this.input.stick.enabled);
      this.ui.toast(this.input.stick.enabled ? 'MOUSE FLIGHT · ON (RMB = LOOK, WHEEL = THROTTLE)' : 'MOUSE FLIGHT · OFF');
      return;
    }
    if (code === 'KeyM') {
      this.muted = !this.muted;
      this.audio.setMuted(this.muted);
      this.betty.setMuted(this.muted);
      this.ui.toast(this.muted ? 'AUDIO MUTED' : 'AUDIO ON');
      return;
    }
    if (code === 'KeyH') {
      // Quick tap toggles help on keyup; holding hands over to the smart
      // autopilot from update(). Never toggle here.
      if (e.repeat) return;
      this._keyHDownAt = performance.now();
      this._keyHHeldFired = false;
      return;
    }
    if (code === 'Slash' && e.key === '?') {
      if (!e.repeat) this.ui.toggleHelp();
      return;
    }
    if (code === 'Escape' || code === 'KeyP') {
      if (this.ui.helpOpen()) {
        this.ui.hideHelp();
        return;
      }
      if (this.mode === 'fly') this.pause();
      else if (this.mode === 'pause') this.resume();
      return;
    }
  }

  /** Keyup companion for press-and-hold H: a quick tap toggles Controls Help. */
  onKeyUp(e) {
    if (e.code !== 'KeyH') return;
    if (!this._keyHHeldFired && this._keyHDownAt > 0) this.ui.toggleHelp();
    this._keyHDownAt = 0;
    this._keyHHeldFired = false;
  }

  /**
   * [ / ] step the simulated clock: plain = ±1 h, Shift = ±10 min, Ctrl = ±1 min.
   * Shift and Ctrl also drive the throttle in flight, so the throttle ignores them
   * while a bracket key is held (see buildCommand).
   */
  _stepTime(dir) {
    const i = this.input;
    const ctrl = i.anyDown('ControlLeft', 'ControlRight');
    const shift = i.anyDown('ShiftLeft', 'ShiftRight');
    const stepH = ctrl ? 1 / 60 : shift ? 10 / 60 : 1;
    this.time.addHours(dir * stepH);
    this.ui.toast('TIME ' + this.time.clock);
  }

  buildCommand() {
    const i = this.input;
    // Alt+arrows drive the camera, so they must never nudge the throttle.
    const alt = i.anyDown('AltLeft', 'AltRight');
    // Shift/Ctrl are also the time-step modifiers, so they only move the throttle
    // when no bracket key is down.
    const timeChord = i.anyDown('BracketLeft', 'BracketRight');
    const up = (!timeChord && i.anyDown('ShiftLeft', 'ShiftRight')) || (!alt && i.isDown('ArrowUp'));
    const down = (!timeChord && i.anyDown('ControlLeft', 'ControlRight')) || (!alt && i.isDown('ArrowDown'));
    const t = i.touch;
    // Mouse flight (virtual stick): axes ADD to keys/touch, sum clamped to ±1.
    const now = performance.now();
    const mdt = Math.min(0.1, Math.max(0, (now - (this._mouseStickT || now)) / 1000));
    this._mouseStickT = now;
    const ms = i.stick.update(mdt, { dx: i.mouse.sdx, dy: i.mouse.sdy, rightHeld: !!(i.mouse.buttons & 4) },
      this.mode === 'fly' && !this.freeCam.active && !this.photoMode.active);
    const tp = (t ? t.pitch : 0) + ms.pitch;
    const tr = (t ? t.roll : 0) + ms.roll;
    // Wheel throttle: each notch moves the target throttle by a fixed step
    // (throttleDelta is a rate: 0.8/s, so convert via 1 frame at 1/0.8).
    updateStickIndicator(ms, getTunable('mouse.showStick') >= 0.5);
    const wheelThr = i.mouse.throttleWheel * getTunable('mouse.throttleWheelStep');
    return {
      pitch: Math.max(-1, Math.min(1, (i.isDown('KeyS') ? 1 : 0) - (i.isDown('KeyW') ? 1 : 0) + tp)),
      roll: Math.max(-1, Math.min(1, (i.isDown('KeyA') ? 1 : 0) - (i.isDown('KeyD') ? 1 : 0) + tr)),
      yaw: Math.max(-1, Math.min(1, (i.isDown('KeyQ') ? 1 : 0) - (i.isDown('KeyE') ? 1 : 0) + (t ? t.yaw || 0 : 0))),
      throttleDelta: (up ? 1 : 0) - (down ? 1 : 0),
      throttleStep: wheelThr,
      gearToggle: i.wasPressed('KeyG'),
      flapsToggle: i.wasPressed('KeyF'),
      brake: i.isDown('KeyB'),
    };
  }

  handleFlightKeys(cmd) {
    const f = this.aircraft.flight;
    const i = this.input;
    if (cmd.gearToggle && !f.onGround) this.audio.gear(!f.gearDown);
    if (cmd.flapsToggle) this.ui.toast('FLAPS ' + (f.flapsIndex + 1) % 3);
    if (i.wasPressed('KeyV')) {
      const res = this.aircraft.snapFollowCamera();
      const m = res.mode;
      // Legacy toast line is asserted by tests/cinematic_juice_test.mjs and must
      // sit immediately before _saveLastView(); the rich preset toast is emitted
      // last so it is the one the player actually sees.
      this.ui.toast('VIEW · ' + m.toUpperCase());
      this._saveLastView();
      if (res.mode === 'chase') {
        this.ui.toast(`FOLLOW ${res.index + 1}/${res.count} · ${res.preset.label} · ${res.preset.dist}M · ${res.preset.elevLabel}`);
      }
    }
    if (i.wasPressed('KeyC')) {
      const m = this.aircraft.nextMode();
      this.ui.toast('CAMERA · ' + m.toUpperCase());
      this._saveLastView();
    }
    if (i.wasPressed('KeyI')) {
      const pm = this.aircraft.cyclePlaneFx();
      this.ui.toast(['PLANE + FX · SHOWN', 'FX · HIDDEN (I = NEXT)', 'PLANE + FX · HIDDEN (I = SHOW)'][pm]);
    }
    if (i.wasPressed('KeyT')) {
      const s = this.time.cycleScale();
      this.ui.toast('TIME SCALE ×' + s);
    }
    if (i.wasPressed('BracketLeft')) this._stepTime(-1);
    if (i.wasPressed('BracketRight')) this._stepTime(1);
    if (i.wasPressed('KeyR')) this.respawn();
    if (i.wasPressed('KeyY')) {
      const names = Object.keys(WEATHER);
      const idx = names.indexOf(this.weather.presetName);
      const next = names[(idx + 1) % names.length];
      this.weather.setPreset(next, true);
      this.ui.toast('WEATHER · ' + WEATHER[next].label);
    }
    if (i.wasPressed('KeyU')) {
      const names = Object.keys(WIND);
      const idx = names.indexOf(this.weather.windPresetName);
      const next = names[(idx + 1) % names.length];
      this.weather.setWindPreset(next, true);
      this.ui.toast('WIND · ' + WIND[next].label);
    }
    if (i.wasPressed('Tab')) {
      const w = this.weapons.cycleWeapon();
      this.audio.click();
      this.ui.toast('WEAPON · ' + w);
    }
    if (i.wasPressed('Digit1')) { this.weapons.selectWeapon('GUN'); this.audio.click(); this.ui.toast('WEAPON · GUN'); }
    if (i.wasPressed('Digit2')) { this.weapons.selectWeapon('AIM9'); this.audio.click(); this.ui.toast('WEAPON · AIM-9'); }
    if (i.wasPressed('Digit3')) { this.weapons.selectWeapon('MK82'); this.audio.click(); this.ui.toast('WEAPON · MK-82'); }
    if (i.wasPressed('Digit4')) { this.weapons.selectWeapon('BFFG'); this.audio.click(); this.ui.toast('WEAPON · BFFG-9000'); }
    if (i.wasPressed('KeyX')) {
      const res = this.weapons.deployFlare(f);
      if (res.deployed) {
        this.combatAudio.flarePop();
        this.ui.toast('FLARES · ' + this.weapons.ammo.FLARE);
      }
    }
    if (i.wasPressed('KeyN')) {
      const on = this.tactical.toggleNVG();
      this.audio.click();
      this.ui.toast(on ? 'NVG · ON' : 'NVG · OFF');
    }
    if (i.wasPressed('KeyZ')) {
      const apMode = this.autopilot.cycleMode(f);
      this.audio.click();
      this.ui.toast('AUTOPILOT · ' + apMode);
    }
    if (i.wasPressed('KeyK')) {
      const vis = this.kneeboard.toggle();
      this.audio.click();
      if (vis) this.input.releasePointerLock();
      this.ui.toast(vis ? 'KNEEBOARD · ON (O = ZOOM, CLICK AIRPORT)' : 'KNEEBOARD · OFF');
    }
    if (i.wasPressed('KeyO') && this.kneeboard.visible) {
      const rng = this.kneeboard.cycleZoom();
      this.audio.click();
      this.ui.toast('MAP RANGE · ' + Math.round(rng / 1000) + ' KM');
    }
    if (i.wasPressed('KeyL')) {
      const wOn = this.traffic.toggleWingman();
      this.audio.click();
      this.ui.toast(wOn ? 'WINGMAN · VIPER 1-2 JOINING' : 'WINGMAN · STAND DOWN');
    }
    if (i.wasPressed('KeyJ') && !f.crashed && !this.ejection.active) {
      if (this.ejection.trigger(f)) {
        this.autopilot.disengage();
        this.combatAudio.missileLaunch();
        this.ui.toast('EJECTION · ACES II — PRESS R TO RESET');
      }
    }
  }
}
