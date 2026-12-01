// Pilot-selected stores (menu ARMAMENT panel, I-C42). Mixin of App.
// Owner: worker lo1. Contract: src/aircraft/loadout.js.
//
// Where the loadout lands:
//   menu / boot   applied now: weapon ammo table + rounds, fuel capacity,
//                 model stores (via flight.loadout) and mass on the parked jet.
//   in flight     stored and saved only. The next startFlight() / respawn()
//                 (theater.js _startActiveMission) takes it; nothing refills mid-air.
import { DEFAULT_LOADOUT, normalizeLoadout } from '../aircraft/loadout.js';
import { fuelCapacityLb } from '../sim/fuel.js';

export class AppLoadoutMethods {
  /** Called once at boot, before the menu shows. */
  _initLoadout() {
    this.loadout = normalizeLoadout(this._savedSettings?.loadout ?? DEFAULT_LOADOUT);
    this._applyLoadoutToJet();
    this.ui?.setLoadout?.(this.loadout);
  }

  /** Menu ARMAMENT panel pick (ui callback onLoadout). */
  setLoadout(lo) {
    this.loadout = normalizeLoadout(lo);
    if (!this.mode || this.mode === 'menu' || this.mode === 'boot') this._applyLoadoutToJet();
    this._saveSettings();
  }

  /**
   * Push this.loadout onto the parked jet: ammo table + rounds, fuel capacity
   * and the flight model's mass/drag/stores. Only called while parked.
   */
  _applyLoadoutToJet() {
    const lo = this.loadout;
    this.weapons?.setLoadout?.(lo);
    this.weapons?.reset?.();
    this.fuel?.setCapacity?.(fuelCapacityLb(lo.tanks));
    this.aircraft?.flight?.setLoadout?.({
      fuelLb: this.fuel?.fuelLb,
      aim9: lo.aim9,
      mk82: lo.mk82,
      bffg: lo.bffg,
      tanks: lo.tanks,
    });
  }
}
