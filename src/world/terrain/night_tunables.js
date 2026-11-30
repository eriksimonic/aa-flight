// Live tuning knobs for the terrain night lights (I-C34). Every constant the
// user wanted to tune live (distant brightness, light diffusion, the baked
// night texture) is a tunable packed into a few vec4 uniforms read by
// sheen.glsl.js and citylights.glsl.js. Defaults equal the former hard-coded
// constants, so the look is unchanged until a knob moves.
// Node-safe: only tunables.js and three.
import * as THREE from 'three';
import { defineTunable, getTunable, onTunable } from '../../core/tunables.js';

const G_FAR = 'Night · distance';
const G_DIFF = 'Night · light diffusion';
const G_GAIN = 'Night · brightness';
const G_BAKE = 'Night · baked texture';

// [id, uniform, component, spec]
const KNOBS = [
  // C3 distant layer
  ['night.far.rampStart', 'uNlFar', 'x', { group: G_FAR, label: 'Far layer fade-in start (m)', default: 3500, min: 0, max: 15000, step: 100 }],
  ['night.far.rampEnd', 'uNlFar', 'y', { group: G_FAR, label: 'Far layer fully on (m)', default: 6000, min: 100, max: 30000, step: 100 }],
  ['night.far.haze', 'uNlFar', 'z', { group: G_FAR, label: 'Far town haze', default: 0.012, min: 0, max: 0.2, step: 0.001 }],
  ['night.far.dotDensity', 'uNlFar', 'w', { group: G_FAR, label: 'Far dot density', default: 0.5, min: 0, max: 1, step: 0.01 }],
  ['night.far.dotAmp', 'uNlFar2', 'x', { group: G_FAR, label: 'Far dot brightness', default: 1.1, min: 0, max: 6, step: 0.05 }],
  ['night.far.dotCell', 'uNlFar2', 'y', { group: G_FAR, label: 'Far dot spacing (m)', default: 120, min: 30, max: 400, step: 5 }],
  ['night.far.gain', 'uNlFar2', 'z', { group: G_FAR, label: 'Far layer overall gain', default: 1, min: 0, max: 5, step: 0.05 }],
  ['night.far.spillFloor', 'uNlFar2', 'w', { group: G_FAR, label: 'Far ground-spill floor', default: 0.95, min: 0, max: 3, step: 0.01 }],
  // Point disc profile (street lamps, windows, far dots)
  ['night.disc.minRadius', 'uNlDisc', 'x', { group: G_DIFF, label: 'Lamp min radius (m)', default: 1, min: 0.2, max: 8, step: 0.1 }],
  ['night.disc.pxScale', 'uNlDisc', 'y', { group: G_DIFF, label: 'Lamp radius per pixel', default: 0.6, min: 0.2, max: 3, step: 0.05 }],
  ['night.disc.core', 'uNlDisc', 'z', { group: G_DIFF, label: 'Lamp hard core (0 soft .. 1 hard)', default: 0.25, min: 0, max: 0.95, step: 0.01 }],
  ['night.disc.halo', 'uNlDisc', 'w', { group: G_DIFF, label: 'Lamp halo strength', default: 0, min: 0, max: 1, step: 0.01 }],
  ['night.disc.haloRadius', 'uNlHalo', 'x', { group: G_DIFF, label: 'Lamp halo radius (x lamp radius)', default: 4, min: 1, max: 12, step: 0.25 }],
  ['night.spill.haze', 'uNlGain', 'w', { group: G_DIFF, label: 'Ground spill around towns', default: 0.035, min: 0, max: 0.3, step: 0.001 }],
  // Layer gains
  ['night.lamps.gain', 'uNlGain', 'x', { group: G_GAIN, label: 'Street lamps', default: 0.85, min: 0, max: 4, step: 0.05 }],
  ['night.windows.gain', 'uNlGain', 'y', { group: G_GAIN, label: 'Window / yard lights', default: 1, min: 0, max: 4, step: 0.05 }],
  ['night.streets.gain', 'uNlGain', 'z', { group: G_GAIN, label: 'Lit street asphalt', default: 2.2, min: 0, max: 8, step: 0.05 }],
  // Baked city/night texture (uCityNight: G = urban fabric, B = light energy)
  ['night.bake.glowGain', 'uNlBake', 'x', { group: G_BAKE, label: 'Baked light energy gain', default: 1, min: 0, max: 4, step: 0.05 }],
  ['night.bake.glowGamma', 'uNlBake', 'y', { group: G_BAKE, label: 'Baked light energy contrast (gamma)', default: 1, min: 0.25, max: 4, step: 0.05 }],
  ['night.bake.urbanGain', 'uNlBake', 'z', { group: G_BAKE, label: 'Baked urban fabric gain', default: 1, min: 0, max: 4, step: 0.05 }],
  ['night.bake.urbanGamma', 'uNlBake', 'w', { group: G_BAKE, label: 'Baked urban fabric contrast (gamma)', default: 1, min: 0.25, max: 4, step: 0.05 }],
];

for (const [id, , , spec] of KNOBS) defineTunable(id, spec);

/** Uniform objects for the night knobs, kept live from the tunables registry. */
export function createNightUniforms() {
  const u = {
    uNlFar: { value: new THREE.Vector4() },
    uNlFar2: { value: new THREE.Vector4() },
    uNlDisc: { value: new THREE.Vector4() },
    uNlHalo: { value: new THREE.Vector4(4, 0, 0, 0) },
    uNlGain: { value: new THREE.Vector4() },
    uNlBake: { value: new THREE.Vector4() },
  };
  for (const [id, name, comp] of KNOBS) {
    u[name].value[comp] = getTunable(id);
    onTunable(id, (v) => { u[name].value[comp] = v; });
  }
  return u;
}

export const NIGHT_KNOB_IDS = KNOBS.map((k) => k[0]);
