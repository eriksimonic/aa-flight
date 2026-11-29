// Terrain colour palettes, per-theater detail tuning, and the per-vertex colour ramp.
// Split out of terrainview.js (pure move, no behaviour change).

import * as THREE from 'three';
import { clamp, fbm01, smoothstep } from '../noise.js';

export const PALETTES = {
  temperate: {
    sand: new THREE.Color(0xd9c69c).convertSRGBToLinear(),
    grassLow: new THREE.Color(0x86a05e).convertSRGBToLinear(),
    grassHigh: new THREE.Color(0xa7b874).convertSRGBToLinear(),
    forest: new THREE.Color(0x4a6b3d).convertSRGBToLinear(),
    rock: new THREE.Color(0x8a8377).convertSRGBToLinear(),
    rockDark: new THREE.Color(0x67625a).convertSRGBToLinear(),
    snow: new THREE.Color(0xf2f5f6).convertSRGBToLinear(),
    dirt: new THREE.Color(0xa18b64).convertSRGBToLinear(),
    seabed: new THREE.Color(0x30473f).convertSRGBToLinear(),
    snowLineBase: 1280,
  },
  desert: {
    sand: new THREE.Color(0xd8b989).convertSRGBToLinear(),
    grassLow: new THREE.Color(0xc9a36f).convertSRGBToLinear(),
    grassHigh: new THREE.Color(0xb88b58).convertSRGBToLinear(),
    forest: new THREE.Color(0x6e7346).convertSRGBToLinear(), // dry scrub / river oases
    rock: new THREE.Color(0x9a7756).convertSRGBToLinear(),
    rockDark: new THREE.Color(0x745842).convertSRGBToLinear(),
    snow: new THREE.Color(0xd9c3a5).convertSRGBToLinear(),   // pale arid limestone peaks
    dirt: new THREE.Color(0xa87c4f).convertSRGBToLinear(),
    seabed: new THREE.Color(0x3a524a).convertSRGBToLinear(),
    snowLineBase: 1650,
  },
  // Vipava Valley / Slovenian Karst: sunlit Mediterranean sage meadows,
  // warm vineyard earth, natural pine/oak hillsides, pale Karst limestone.
  vipava: {
    sand: new THREE.Color(0xdcc9a2).convertSRGBToLinear(),
    grassLow: new THREE.Color(0x7c8c5e).convertSRGBToLinear(),   // sunlit sage-green valley floor
    grassHigh: new THREE.Color(0x959d76).convertSRGBToLinear(),  // warm sunlit hillside meadow
    forest: new THREE.Color(0x465b3f).convertSRGBToLinear(),     // natural Mediterranean pine/oak
    rock: new THREE.Color(0xc4bfb2).convertSRGBToLinear(),       // pale sunlit Karst limestone
    rockDark: new THREE.Color(0x8e897d).convertSRGBToLinear(),   // weathered limestone shadow
    snow: new THREE.Color(0xf0f3f0).convertSRGBToLinear(),
    dirt: new THREE.Color(0xa8987b).convertSRGBToLinear(),       // warm Karst earth
    seabed: new THREE.Color(0x24475b).convertSRGBToLinear(),
    snowLineBase: 1550,
    forestMix: 0.72,
    dryMix: 0.24,
    // Northern Adriatic / Gulf of Trieste: the Monfalcone bay is a muted
    // emerald-teal slate, never the electric mid-blue of open ocean.
    waterDeep: 0x143c48,
    waterShallow: 0x26595b,
  },
};
// ---------------------------------------------------------------------------
// Fragment-side surface detail, one tuning block per theater.
// rockColors: [sunlit strata, mid limestone, shadowed member, scree]
// fieldColors: [olive grove, tilled earth, sunlit meadow, vine rows]
// ---------------------------------------------------------------------------
export const TERRAIN_DETAILS = {
  temperate: {
    detailAlbedo: 0.72,
    bump: 0.26,
    rock: 0.88,
    field: 0.46,
    sheen: 0.04,
    strataPeriod: 9.5,
    strataContrast: 0.75,
    rockColors: [0xb6ae9c, 0x8f887b, 0x6c665c, 0x9d9484],
    fieldColors: [0x7f9450, 0xa58d60, 0xaeb96f, 0x5c783d],
  },
  desert: {
    detailAlbedo: 0.68,
    bump: 0.30,
    rock: 1.0,
    field: 0.12,
    sheen: 0.03,
    strataPeriod: 12.5,
    strataContrast: 0.65,
    rockColors: [0xb38d64, 0x96714f, 0x6a513b, 0xa2805c],
    fieldColors: [0x8f8a58, 0xb29a6b, 0xa9a06b, 0x76794a],
  },
  vipava: {
    detailAlbedo: 0.68,
    bump: 0.28,
    rock: 0.95,
    field: 0.78,
    sheen: 0.04,
    strataPeriod: 9.0,
    strataContrast: 0.72,
    rockColors: [0xd8d2c1, 0xb6afa0, 0x867f73, 0xc3bbb0],
    // sunlit vineyards, warm soil, golden meadow, Mediterranean olive groves
    // (deepened from pale straw: cleared parcels must stay rich olive/earth)
    fieldColors: [0x758554, 0x9c8a68, 0x8f9a68, 0x5c6e46],
  },
};


export function vertexColor(h, slope, x, z, out, pal = PALETTES.temperate) {
  const n = fbm01(x * 0.00042, z * 0.00042, 3, 881);
  // Continuous noise only: a world-aligned blocky hash here painted 20 m
  // square checkerboard patches across hillsides at every LOD.
  const fine = fbm01(x * 0.0035, z * 0.0035, 2, 71);
  const snowLine = pal.snowLineBase + fbm01(x * 0.0006, z * 0.0009, 2, 991) * 260;

  if (h < 0.15) {
    out.copy(pal.seabed);
  } else if (h < 1.6) {
    out.copy(pal.sand);
  } else {
    out.copy(pal.grassLow).lerp(pal.grassHigh, n);
    // forest / irrigated oasis patches
    const forest = smoothstep(0.52, 0.74, fbm01(x * 0.0011, z * 0.0011, 3, 1201));
    const forestMix = pal.forestMix ?? (pal === PALETTES.desert ? 0.35 : 0.8);
    // Broad smoothstep instead of a binary slope<0.55 gate: a hard threshold
    // flipped whole quadtree quads between pine green and sage meadow wherever
    // the hillside sat near ~29 deg, producing a square checkerboard.
    const forestSlope = 1 - smoothstep(0.32, 0.78, slope);
    out.lerp(pal.forest, forest * forestMix * forestSlope);
    // dry / dirt in low flat basins
    const dry = smoothstep(0.62, 0.84, fbm01(x * 0.00022, z * 0.00022, 2, 1311));
    const dryMix = pal.dryMix ?? (pal === PALETTES.desert ? 0.55 : 0.35);
    out.lerp(pal.dirt, dry * dryMix);
  }

  // rock on steep slopes
  const rockT = smoothstep(0.42, 0.86, slope);
  if (h > 1) out.lerp(pal.rock, rockT * 0.92);
  // high altitude rock then snow/limestone
  if (h > 700) {
    out.lerp(pal.rockDark, smoothstep(700, 1150, h) * 0.65);
    out.lerp(pal.snow, smoothstep(snowLine, snowLine + 320, h) * (1 - clamp((slope - 0.7) * 1.6, 0, 1)));
  }
  // subtle per-vertex tonal noise
  const v = 0.95 + fine * 0.10;
  out.multiplyScalar(v);
  return out;
}
