// Live tuning knobs for the daytime urban weight (I-A54). The daytime grade on
// the ground (karst_city grey wash, roof de-tint, stony exclusion, field masks)
// reads urbW, which is driven by the city map's G halo. These knobs pack into
// one vec4 (uCityDay) read by base.glsl.js. Defaults give a footprint-only
// grade; night lights do not read these knobs.
// Node-safe: only tunables.js and three.
import * as THREE from 'three';
import { defineTunable, getTunable, onTunable } from '../../core/tunables.js';

const G_DAY = 'Day · urban grade';

// [id, component, spec]; all live in uCityDay.
const KNOBS = [
  ['city.day.urbanLo', 'x', { group: G_DAY, label: 'Urban halo ramp start (cityUrban)', default: 0.95, min: 0, max: 1, step: 0.005 }],
  ['city.day.urbanHi', 'y', { group: G_DAY, label: 'Urban halo ramp full (cityUrban)', default: 1.0, min: 0, max: 1, step: 0.005 }],
  ['city.day.landuseUrban', 'z', { group: G_DAY, label: 'OSM landuse urban fabric weight', default: 0, min: 0, max: 1, step: 0.01 }],
  ['city.day.strength', 'w', { group: G_DAY, label: 'Daytime urban grade strength', default: 1, min: 0, max: 2, step: 0.01 }],
];

for (const [id, , spec] of KNOBS) defineTunable(id, spec);

/** Uniform object for the daytime urban knobs, kept live from the tunables registry. */
export function createCityDayUniforms() {
  const v = new THREE.Vector4();
  for (const [id, comp] of KNOBS) {
    v[comp] = getTunable(id);
    onTunable(id, (value) => { v[comp] = value; });
  }
  return { uCityDay: { value: v } };
}

export const CITY_DAY_KNOB_IDS = KNOBS.map((k) => k[0]);
