// Pilot-selected stores (menu ARMAMENT panel, I-C42). Mixin of App.
// Owner: worker lo1. Contract: src/aircraft/loadout.js.
import { DEFAULT_LOADOUT, normalizeLoadout } from '../aircraft/loadout.js';

export class AppLoadoutMethods {
  /** Called once at boot, before the menu shows. */
  _initLoadout() {
    this.loadout = normalizeLoadout(this._savedSettings?.loadout ?? DEFAULT_LOADOUT);
  }

  /** Menu ARMAMENT panel pick (ui callback onLoadout). */
  setLoadout(lo) {
    this.loadout = normalizeLoadout(lo);
  }
}
