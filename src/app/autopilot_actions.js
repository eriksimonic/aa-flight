// Autopilot engage/disengage action methods of App.
// Split from src/main.js (class App); behaviour unchanged.
export class AppAutopilotMethods {
  /**
   * Press-and-hold H: open (or close) the Smart Autopilot Command Prompt. The
   * pilot then clicks an option OR presses 1-5 / 0 / Esc. The prompt releases
   * the pointer lock so the OS cursor can hit the rows.
   */
  _engageSmartHoldH() {
    const f = this.aircraft.flight;
    if (!f || f.crashed) return;

    // Holding H again closes the prompt (onClose re-locks the pointer).
    if (this.autopilotPrompt.open) {
      this.autopilotPrompt.hide(true);
      this.audio.click();
      return;
    }

    const fuelPct = this._fuelState
      ? (Number.isFinite(this._fuelState.pct) ? this._fuelState.pct : this._fuelState.fraction ?? 1)
      : 1;

    // Up to three nearest airbases, closest first, with the distance/bearing
    // the prompt renders. The procedural grid can report nothing, so fall back
    // to the airport system's nearest().
    let airports = this.world.airportsNear(f.position.x, f.position.z, 6) || [];
    if (!airports.length && this.world.airports && typeof this.world.airports.nearest === 'function') {
      const near = this.world.airports.nearest(f.position.x, f.position.z, 120000);
      if (near) airports = [near];
    }
    airports = airports
      .filter((ap) => ap && Number.isFinite(ap.x) && Number.isFinite(ap.z))
      .map((ap) => {
        const dx = ap.x - f.position.x;
        const dz = ap.z - f.position.z;
        return Object.assign({}, ap, {
          distM: Math.hypot(dx, dz),
          bearingDeg: (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360,
        });
      })
      .sort((a, b) => a.distM - b.distM)
      .slice(0, 3);

    // Tanker summary: orbit kinematics live on this.tanker, so read it directly.
    let tanker = null;
    if (this.tanker && this.tanker.position) {
      const dx = this.tanker.position.x - f.position.x;
      const dz = this.tanker.position.z - f.position.z;
      tanker = {
        distanceM: Math.hypot(dx, dz),
        distM: Math.hypot(dx, dz),
        bearingDeg: (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360,
        position: this.tanker.position,
        speed: this.tanker.speed,
        altitude: this.tanker.orbitAltitude,
        altitudeM: this.tanker.orbitAltitude,
        altM: this.tanker.orbitAltitude,
        fuelPct,
      };
    }

    this.input.releasePointerLock();
    this.autopilotPrompt.show({
      airports,
      tanker,
      fuelPct,
      onGround: !!f.onGround,
      apMode: this.autopilot.mode,
      apTarget: this.autopilot.targetLabel,
      apPhase: this.autopilot.phase,
    });
  }

  /** Prompt row 1-3: engage the multi-leg auto-land computer for `ap`. */
  _startAutoLand(ap) {
    if (!ap) return;
    if (this.autopilot.engageAutoLand(this.aircraft.flight, ap)) {
      this._autoLandAirport = ap;
      this.audio.click();
      this.ui.toast('AUTO-LAND · ' + (ap.code || ap.name) + ' · PLAN ENGAGED');
    } else {
      this.ui.toast('AUTO-LAND · UNAVAILABLE');
    }
    if (this.mode === 'fly' && !this.freeCam.active && !this.terrainEditor.active) {
      this.input.requestPointerLock();
    }
  }

  /** Prompt row 4: join the KC-135 polar orbit (full tanker kinematics). */
  _startAutoRefuel() {
    if (this.autopilot.engageAutoRefuel(this.aircraft.flight, this.tanker)) {
      this.audio.click();
      this.ui.toast('AUTO-REFUEL · KC-135 PLAN ENGAGED');
    } else {
      this.ui.toast('TANKER UNAVAILABLE');
    }
    if (this.mode === 'fly' && !this.freeCam.active && !this.terrainEditor.active) {
      this.input.requestPointerLock();
    }
  }

  /** Prompt row 5: latch the current altitude + heading as a cruise hold. */
  _startCruiseHold() {
    if (this.autopilot.mode !== 'ALT_HDG') {
      this.autopilot.mode = 'OFF';
      this.autopilot.cycleMode(this.aircraft.flight);
      this.audio.click();
      this.ui.toast('AUTOPILOT · ALT & HDG HOLD');
    }
    if (this.mode === 'fly' && !this.freeCam.active && !this.terrainEditor.active) {
      this.input.requestPointerLock();
    }
  }

  /** Prompt row 0: hand stick and throttle back to the pilot. */
  _disengageAutopilot() {
    this.autopilot.disengage();
    this.audio.click();
    this.ui.toast('AUTOPILOT · MANUAL CONTROL');
    if (this.mode === 'fly' && !this.freeCam.active && !this.terrainEditor.active) {
      this.input.requestPointerLock();
    }
  }
}
