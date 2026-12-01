// Node tests for the menu plane selector and hangar preview (I-C44, worker hg1):
// registry helpers, headless-safe import of the preview, the builder map, and the
// App mixin with no DOM. Real rendering is checked by the visual shots, not here.

import { AIRCRAFT, DEFAULT_AIRCRAFT, aircraftById, stepAircraft } from '../src/aircraft/registry.js';
import { MenuHangarPreview, PLANE_BUILDERS, todForHour } from '../src/hangar/menu_preview.js';
import { AppHangarMenuMethods } from '../src/app/hangar_menu.js';

let failures = 0;
let passes = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passes++;
  } else {
    failures++;
    console.error(`FAIL: ${name}${detail ? ' — ' + detail : ''}`);
  }
}

// Registry helpers.
check('registry has at least one aircraft', AIRCRAFT.length >= 1);
check('default aircraft is in the registry', AIRCRAFT.some((a) => a.id === DEFAULT_AIRCRAFT));
check('aircraftById finds the default', aircraftById(DEFAULT_AIRCRAFT).id === DEFAULT_AIRCRAFT);
check('aircraftById falls back on unknown id', aircraftById('nope').id === AIRCRAFT[0].id);
check('aircraftById falls back on undefined', aircraftById(undefined).id === AIRCRAFT[0].id);
check('stepAircraft wraps right', stepAircraft(AIRCRAFT[AIRCRAFT.length - 1].id, 1) === AIRCRAFT[0].id);
check('stepAircraft wraps left', stepAircraft(AIRCRAFT[0].id, -1) === AIRCRAFT[AIRCRAFT.length - 1].id);
check('stepAircraft stays on a registry id', AIRCRAFT.some((a) => a.id === stepAircraft('nope', 1)));
for (const a of AIRCRAFT) {
  const pv = a.preview;
  check(`${a.id} has preview framing`, !!pv && pv.distance > 0 && Number.isFinite(pv.azimuthDeg), JSON.stringify(pv));
}

// Builder map: one entry per aircraft id.
for (const a of AIRCRAFT) {
  check(`builder for ${a.id}`, typeof PLANE_BUILDERS[a.id] === 'function');
}
// Every builder must run headless and return a posed model with stores to drive.
for (const a of AIRCRAFT) {
  const model = PLANE_BUILDERS[a.id]();
  check(`${a.id} builds a model`, !!model && !!model.userData && !!model.userData.stores);
  check(`${a.id} model stands on the apron`, Math.abs(model.position.y - 1.56) < 1e-6, String(model.position.y));
}

// Headless construction: no document/window, so the preview must be inert, not throw.
check('no DOM in node', typeof document === 'undefined');
const preview = new MenuHangarPreview({});
check('preview constructs inert without DOM', preview.renderer === null && preview.visible === false);
preview.setPlane(DEFAULT_AIRCRAFT);
preview.setTimeOfDay(12);
preview.show();
check('inert preview never shows', preview.visible === false);
check('inert drawInto draws nothing', preview.drawInto(null, 1, 1) === false);
preview.hide();
preview.resize();
preview.dispose();

// Time of day mapping.
check('noon is day', todForHour(12) === 'day');
check('07:00 is day', todForHour(7) === 'day');
check('18:00 is dusk', todForHour(18) === 'dusk');
check('23:00 is night', todForHour(23) === 'night');
check('03:00 is night', todForHour(3) === 'night');
check('24 wraps to midnight (night)', todForHour(24) === 'night');
check('NaN falls back to night', todForHour(NaN) === 'night');

// App mixin with no DOM: picks the plane from saved settings and creates no preview.
const fake = {
  _savedSettings: { plane: AIRCRAFT[0].id },
  mode: 'menu',
  ui: { picked: null, setPlane(id) { this.picked = id; } },
};
AppHangarMenuMethods.prototype._initHangarMenu.call(fake);
check('mixin sets planeId from settings', fake.planeId === AIRCRAFT[0].id);
check('mixin reports the plane to the menu', fake.ui.picked === AIRCRAFT[0].id);
check('no preview without DOM', fake.hangarPreview === null);
check('mixin does not cover the screen without DOM', fake._hangarCoversScreen === false);
AppHangarMenuMethods.prototype.setPlane.call(fake, 'bogus');
check('setPlane falls back to a registry id', fake.planeId === AIRCRAFT[0].id);

console.log(`hangar_menu_test: ${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
