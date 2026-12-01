// Shared F-16 layout constants.
// Leading-edge flap hinge: the swept hinge line runs from 13% chord at the wing
// root (x 0.85, z -0.300) to 34% chord at the tip (x 4.572, z 2.654); it
// crosses the centreline at z = -0.9746 and runs aft at dz/dx = 0.7937.
// (I-C64: wing moved 0.30 m aft and resized to the 27.87 m² reference planform.)
export const LEF_HINGE_Z0 = -0.9746;
export const LEF_HINGE_SLOPE = 0.7937;

// Planform outlines (jet space, metres: +x right, +y up, +z aft). One source
// for the geometry builders (wings.js, tail.js, forebody.js) and the skin
// layout sheets (textures.js), so panel lines stay on the real edges.
/** Wing: 40° LE, straight TE, 27.87 m² reference planform (I-C64). */
export const WING = {
  X0: 0.85, X1: 4.572,   // root / structural tip stations
  ROOT_LE_Z: -0.853,     // at X0 (root chord 4.253 m)
  TIP_LE_Z: 2.27,        // at X1 (tip chord 1.13 m)
  TE_Z: 3.40,
  FLAP_HINGE_Z: 3.40 - 0.46,
  FLAP_X0: 1.24, FLAP_X1: 3.55,
};
/** Wing-root blended fillet fairing. */
export const WING_FILLET = { X0: 0.60, X1: 1.22, ROOT_LE_Z: -1.063, ROOT_TE_Z: 2.75, TIP_LE_Z: -0.542, TIP_TE_Z: 3.22 };
/** Stabilator: pivot position and the pivot-local outline. */
export const STAB = {
  PIVOT_X: 0.64, PIVOT_Y: 0.02, PIVOT_Z: 5.45,
  HALF_SPAN: 2.145, TIP_DROP: 0.38,
  ROOT_LE_Z: -1.08, ROOT_TE_Z: 1.40, TIP_LE_Z: 0.72, TIP_TE_Z: 1.67,
};
/** Vertical fin (rudder = aft of HINGE_C between span fractions RUD_S0..RUD_S1). */
export const FIN = {
  ROOT_Y: 0.56, TIP_Y: 3.50,
  ROOT_LE_Z: 2.62, ROOT_TE_Z: 5.62, TIP_LE_Z: 5.83, TIP_TE_Z: 7.00,
  HINGE_C: 0.70, RUD_S0: 0.13, RUD_S1: 0.90,
};
/** Dorsal fin-root fillet. */
export const DORSAL_FILLET = { ROOT_Y: 0.585, TIP_Y: 0.985, ROOT_LE_Z: 1.55, TIP_LE_Z: 2.98, TE_Z: 3.90 };
/** Radome / forebody joint station. */
export const RADOME_JOINT_Z = -5.55;
export const clamp =(v, lo, hi) => Math.min(hi, Math.max(lo, v));
