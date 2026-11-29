// Shared F-16 layout constants.
// Leading-edge flap hinge: the swept hinge line (parallel to the 40° wing LE)
// crosses the centreline at z = -1.458 and runs aft at dz/dx = 0.8455.
export const LEF_HINGE_Z0 = -1.458;
export const LEF_HINGE_SLOPE = 0.8455;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
