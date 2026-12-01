// Shared F-16 layout constants.
// Leading-edge flap hinge: the swept hinge line runs from 13% chord at the wing
// root (x 0.85, z -0.300) to 34% chord at the tip (x 4.572, z 2.654); it
// crosses the centreline at z = -0.9746 and runs aft at dz/dx = 0.7937.
// (I-C64: wing moved 0.30 m aft and resized to the 27.87 m² reference planform.)
export const LEF_HINGE_Z0 = -0.9746;
export const LEF_HINGE_SLOPE = 0.7937;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
