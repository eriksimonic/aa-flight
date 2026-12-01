// Plane selector + hangar preview behind the main menu (I-C44). Mixin of App.
// Owner: worker hg1. Contract: src/aircraft/registry.js.
import { DEFAULT_AIRCRAFT, aircraftById } from '../aircraft/registry.js';
import { MenuHangarPreview } from '../hangar/menu_preview.js';
import { isAgentShotPage } from '../core/agentshot.js';

// The preview's own render loop stops while it is hidden, so show/hide is driven by
// this light poll of app.mode (and visibilitychange), not by the preview's loop.
const SYNC_MS = 120;

export class AppHangarMenuMethods {
  /** Called once at boot, after _initLoadout, before the menu shows. */
  _initHangarMenu() {
    this.planeId = aircraftById(this._savedSettings?.plane ?? DEFAULT_AIRCRAFT).id;
    this.ui?.setPlane?.(this.planeId);
    this.hangarPreview = null;
    // True while the hangar canvas is shown and opaque over the whole frame.
    // flight_loop.js may skip world rendering while this is true (perf; not wired yet).
    this._hangarCoversScreen = false;
    if (typeof document === 'undefined') return;
    if (isAgentShotPage()) return;
    if (document.documentElement.classList.contains('touch-device')) return;

    this.hangarPreview = new MenuHangarPreview({ app: this });
    this.hangarPreview.setPlane(this.planeId);
    this._syncHangarPreview();
    this._hangarTimer = setInterval(() => this._syncHangarPreview(), SYNC_MS);
    document.addEventListener('visibilitychange', () => this._syncHangarPreview());
  }

  /** Shows the hangar only on the menu with a visible document; follows the menu clock. */
  _syncHangarPreview() {
    const p = this.hangarPreview;
    if (!p) {
      this._hangarCoversScreen = false;
      return;
    }
    const want = this.mode === 'menu' && !document.hidden;
    p.setTimeOfDay(this.time?.hour ?? 12);
    if (want) p.show();
    else p.hide();
    this._hangarCoversScreen = want && p.visible;
  }

  /** Menu plane selector pick (ui callback onPlane). */
  setPlane(id) {
    this.planeId = aircraftById(id).id;
    this.hangarPreview?.setPlane(this.planeId);
  }
}
