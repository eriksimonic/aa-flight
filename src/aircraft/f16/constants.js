// Shared F-16 layout constants.
// Leading-edge flap hinge: the swept hinge line runs from 13% chord at the wing
// root (x 0.85, z -0.702) to 34% chord at the tip (x 4.725, z 2.361); it
// crosses the centreline at z = -1.374 and runs aft at dz/dx = 0.7904.
export const LEF_HINGE_Z0 = -1.374;
export const LEF_HINGE_SLOPE = 0.7904;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
