// F-16C store-station layout shared by the exterior model (f16/stores.js) and
// the weapon release points (combat/weapons.js), so every round leaves from
// the store you can see on the jet. Pure data: no three.js, headless-safe.
//
//   1/9  wingtip LAU-129 rails        AIM-9X           x = ±4.86
//   2/8  outboard underwing LAU-129   AIM-9X           x = ±3.85
//   3/7  mid underwing TER-9A         3 × Mk-82 each   x = ±3.05
//   4/6  inboard wet stations         370-gal tanks    x = ±2.28
//   5    centreline twin adapter      2 × BFFG-9000    x = ±0.27
//   5L/5R chin (intake) stations      HTS / Sniper ATP

export const STATIONS = {
  tipX: 4.86,
  aim2X: 3.85,
  terX: 3.05,
  tankX: 2.28,
  bffgX: 0.27,
};

// Mk-82 positions on one TER-9A (side = +1 right): outboard shoulder,
// inboard shoulder, bottom. Bomb centres; long axis along +Z.
export const TER_SLOTS = {
  outboard: { dx: 0.215, y: -0.505, roll: 0.82 },
  inboard: { dx: -0.215, y: -0.505, roll: -0.82 },
  bottom: { dx: 0, y: -0.725, roll: 0 },
};
export const MK82_Z = 1.62; // bomb centre (nose z ≈ 0.52)

/**
 * Release point (aircraft-local) of the next AIM-9, given ammo before firing.
 * The outboard underwing rails (2/8) are emptied first (4 → 3 → 2 rounds), so
 * a 2 × AIM-9 load is always the two wingtip rounds. Sides alternate R, L, …
 * from a full load, matching the index order in f16/stores.js (aim9[] visible
 * while i < ammo: index 3 = right outboard, 2 = left outboard, 1 = right
 * wingtip, 0 = left wingtip).
 */
export function aim9Release(side, ammoBefore, out) {
  if (ammoBefore > 2) return out.set(side * STATIONS.aim2X, -0.62, 0.35);
  return out.set(side * 4.95, -0.1, -0.2);
}

/** Release point of the next Mk-82: shoulders first (outboard, inboard), then bottom. */
export function mk82Release(side, ammoBefore, out) {
  const slot = ammoBefore > 4 ? TER_SLOTS.outboard : ammoBefore > 2 ? TER_SLOTS.inboard : TER_SLOTS.bottom;
  return out.set(side * (STATIONS.terX + slot.dx), slot.y, MK82_Z);
}

/** Release point of the next BFFG-9000 (right round first, then left). */
export function bffgRelease(side, out) {
  return out.set(side * STATIONS.bffgX, -1.12, -2.2);
}
