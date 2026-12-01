// F-16C store-station layout shared by the exterior model (f16/stores.js) and
// the weapon release points (combat/weapons.js), so every round leaves from
// the store you can see on the jet. Pure data: no three.js, headless-safe.
//
//   1/9  wingtip LAU-129 rails        AIM-9X           x = ±4.74
//   2/8  outboard underwing LAU-129   AIM-9X           x = ±3.85
//   3/7  mid underwing TER-9A         3 × Mk-82 each   x = ±3.05
//   4/6  inboard wet stations         370-gal tanks    x = ±2.28
//   5    inboard underwing pylons     1 × BFFG-9000 each   x = ±1.72 (outboard of the main gear)
//   5L/5R chin (intake) stations      HTS / Sniper ATP

export const STATIONS = {
  tipX: 4.74,
  aim2X: 3.85,
  terX: 3.05,
  tankX: 2.28,
  bffgX: 1.72,
};

// I-C64: the wing moved 0.30 m aft (TE z 3.10 -> 3.40) and every wing station
// moved with it. The outboard AIM-9 station moves 0.38 m, because the leading
// edge moved 0.42 m there (the wing is also 5% smaller) and its pylon must stay
// under the wing.
export const WING_DZ = 0.30;
export const AIM2_DZ = 0.38;

// BFFG-9000 hung on its own pylon under each wing (aircraft-local). The body
// centre sits under the wing at y -0.48 (clear of the ground and the gear
// wheels, which are at x ±1.18 and y ≤ -0.94). The PYLON stays at its wing
// station (BFFG_PYLON_Z: the original station, moved only with the wing).
// Only the STORE slides forward on the pylon by 20% of its 3.3 m length
// (BFFG_SLIDE, I-C59 8qj), so it hangs visibly forward of its attachment:
// store nose z -0.06, pylon foot z 0.75..2.30.
// Its outer x (1.55..1.89) clears the main wheels (x ≤ 1.29) and the 370-gal
// tank (inner x 2.02).
export const BFFG_Y = -0.48;
export const BFFG_PYLON_Z = WING_DZ; // z offset of the pylon mesh (its root runs z 0.10..2.30 + this)
export const BFFG_SLIDE = 0.66;      // forward slide of the store on its pylon (m)
export const BFFG_Z = 0.3 + BFFG_PYLON_Z - BFFG_SLIDE; // store nose

// Mk-82 positions on one TER-9A (side = +1 right): outboard shoulder,
// inboard shoulder, bottom. Bomb centres; long axis along +Z.
export const TER_SLOTS = {
  outboard: { dx: 0.215, y: -0.505, roll: 0.82 },
  inboard: { dx: -0.215, y: -0.505, roll: -0.82 },
  bottom: { dx: 0, y: -0.725, roll: 0 },
};
export const MK82_Z = 1.62 + WING_DZ; // bomb centre (nose z ≈ 0.82)

/**
 * Release point (aircraft-local) of the next AIM-9, given ammo before firing.
 * The outboard underwing rails (2/8) are emptied first (4 → 3 → 2 rounds), so
 * a 2 × AIM-9 load is always the two wingtip rounds. Sides alternate R, L, …
 * from a full load, matching the index order in f16/stores.js (aim9[] visible
 * while i < ammo: index 3 = right outboard, 2 = left outboard, 1 = right
 * wingtip, 0 = left wingtip).
 */
export function aim9Release(side, ammoBefore, out) {
  if (ammoBefore > 2) return out.set(side * STATIONS.aim2X, -0.62, 0.35 + AIM2_DZ);
  return out.set(side * (STATIONS.tipX + 0.09), -0.1, -0.2 + WING_DZ);
}

/** Release point of the next Mk-82: shoulders first (outboard, inboard), then bottom. */
export function mk82Release(side, ammoBefore, out) {
  const slot = ammoBefore > 4 ? TER_SLOTS.outboard : ammoBefore > 2 ? TER_SLOTS.inboard : TER_SLOTS.bottom;
  return out.set(side * (STATIONS.terX + slot.dx), slot.y, MK82_Z);
}

/**
 * Release point of the next BFFG-9000 (right round first, then left). It is
 * the STORE's position (BFFG_Z includes the forward slide), not the pylon's.
 */
export function bffgRelease(side, out) {
  return out.set(side * STATIONS.bffgX, BFFG_Y, BFFG_Z);
}
