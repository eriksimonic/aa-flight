// Plane selector + hangar preview behind the main menu (I-C44). Mixin of App.
// Owner: worker hg1. Contract: src/aircraft/registry.js.
import { DEFAULT_AIRCRAFT, aircraftById } from '../aircraft/registry.js';

export class AppHangarMenuMethods {
  /** Called once at boot, after _initLoadout, before the menu shows. */
  _initHangarMenu() {
    this.planeId = aircraftById(this._savedSettings?.plane ?? DEFAULT_AIRCRAFT).id;
  }

  /** Menu plane selector pick (ui callback onPlane). */
  setPlane(id) {
    this.planeId = aircraftById(id).id;
  }
}
