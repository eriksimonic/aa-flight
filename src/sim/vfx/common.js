// Module-level constants, scratch objects and helpers shared by the CombatVFX split files.
// Split from src/sim/vfx.js.

// Feature 21: explosions are a multi-stage effect, not a 0.45 s flash.
// A big fire is unmistakable from 5 km away: a normal-blended orange fireball
// shell (the part that survives daylight), an additive incandescent core, an
// expanding condensation ring, and a rising charcoal/orange smoke column.
export const EXPLOSION_DURATION = 5.5;

export const CORE_TIME = 1.8;

export const FIREBALL_TIME = 1.8;

export const RING_TIME = 1.35;

export const SMOKE_COLUMN_TIME = 2.4;

export const MAX_PLUMES = 16; // a single Mk-82 blast can claim 4 (impact + 3 rubble columns)

// Feature 25: the blast is a five-lobe fireball cluster, a dynamic flash light
// and a ballistic field of tumbling 3D chunks. Every lobe/chunk lives in a
// preallocated pool, so a busy battlefield still allocates nothing per frame.
export const TAU = Math.PI * 2;

export const DEBRIS_CAPACITY = 160;

export const DEBRIS_SMOKE_PERIOD = 0.045;

export function hasPose(flight) {
  return !!(
    flight
    && flight.position
    && flight.position.x !== undefined
    && flight.quaternion
    && flight.quaternion.w !== undefined
  );
}
