// Master brightness for every night-light EMISSION term (terrain sheen lamps,
// glow, traffic; building and footprint windows; house light points; town
// glow volume; night point sprites). It scales only the lights, never the sky,
// stars, moon, ambient, tone-mapping exposure or aircraft/vfx.
// Node-safe: only tunables.js (no DOM, no three).
import { defineTunable, getTunable, onTunable } from '../core/tunables.js';

defineTunable('night.lights.master', {
  group: 'Night · brightness',
  label: 'All night lights (master)',
  default: 1,
  min: 0,
  max: 3,
  step: 0.01,
});

/**
 * Shared uniform object `{ value }`. Materials reference this same object (do not
 * clone it: THREE.UniformsUtils.merge copies, so assign it after merging).
 */
export const NIGHT_MASTER = { value: getTunable('night.lights.master') };

onTunable('night.lights.master', (v) => {
  NIGHT_MASTER.value = v;
});
