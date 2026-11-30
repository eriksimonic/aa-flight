// One appearance per building, shared by the footprint LOD (walls + roofs from
// geometry.js) and the box LOD (instanced boxes, buildings.js). Pure JS, no
// THREE, Node-safe.
//
// The footprint record decides: kind, colorSeed, roof shape (roof_rules.js
// planRoof) and height. Both LODs read the same colours and roof type from
// here, so the hand-off from box to footprint is a geometric simplification
// only: same wall colour, roof colour, roof shape and height.

import { minAreaRect, polygonArea } from './poly.js';
import { hash01, planRoof } from './roof_rules.js';

// Linear albedo, Slovenian / Goriska stock. Walls 0.30-0.60 (plaster, render,
// pastel), roofs 0.10-0.30 (aged clay tile, dark slate, grey concrete tile).
// Terracotta is kept desaturated (R/G ratio about 2).
export const WALL_PALETTE = [
  [0.52, 0.49, 0.42], // off-white render
  [0.55, 0.47, 0.34], // cream
  [0.47, 0.36, 0.22], // pale ochre
  [0.36, 0.37, 0.36], // light grey render
  [0.50, 0.44, 0.30], // pastel yellow
  [0.48, 0.35, 0.30], // faded peach
  [0.37, 0.40, 0.34], // pale sage
  [0.42, 0.39, 0.32], // beige render
  [0.56, 0.53, 0.46], // off-white, bright
  [0.50, 0.46, 0.37], // cream, bright
  [0.42, 0.31, 0.19], // dark ochre
  [0.33, 0.33, 0.32], // grey render
];
// Post-war blocks (apartments, tall commercial): concrete panels and beige render.
export const CONCRETE_PALETTE = [
  [0.40, 0.40, 0.38],
  [0.44, 0.41, 0.34],
  [0.34, 0.34, 0.33],
  [0.46, 0.44, 0.40],
  [0.42, 0.37, 0.29], // sand-coloured render
  [0.37, 0.32, 0.26], // weathered ochre concrete
];
// Rare "extravagant" houses (about 6.5% of houses): saturated render colours
// seen in Goriška villages, picked by hash so most of a street stays earthy.
export const EXTRAVAGANT_PALETTE = [
  [0.62, 0.30, 0.16], // terracotta-orange render
  [0.56, 0.20, 0.13], // brick red
  [0.20, 0.42, 0.40], // teal
  [0.60, 0.48, 0.13], // mustard
  [0.24, 0.30, 0.52], // muted blue
  [0.56, 0.22, 0.34], // raspberry pink
];
// Colourful accent tints for about 25% of tall blocks (blended 55% into the wall).
export const TALL_ACCENT_PALETTE = [
  [0.22, 0.40, 0.46], // teal glass tint
  [0.30, 0.42, 0.56], // steel blue
  [0.50, 0.36, 0.18], // bronze
  [0.52, 0.26, 0.16], // brick accent
];
/** Share of houses that take an EXTRAVAGANT_PALETTE colour. */
export const EXTRAVAGANT_SHARE = 0.065;
/** Share of tall (kind 3) blocks that take a TALL_ACCENT_PALETTE tint. */
export const TALL_ACCENT_SHARE = 0.25;
// Aged clay tile (brighter brick to dark brown), then grey concrete tile and
// dark slate (2 of 10, about 20%).
export const TILE_PALETTE = [
  [0.38, 0.15, 0.085], // aged terracotta (Goriška coppo)
  [0.34, 0.14, 0.080],
  [0.31, 0.13, 0.080], // weathered brick-red
  [0.36, 0.17, 0.110], // faded, dusty
  [0.27, 0.12, 0.075], // brown-red
  [0.33, 0.16, 0.100], // desaturated
  [0.29, 0.14, 0.095], // mauve-brown
  [0.40, 0.18, 0.100], // newer tile
  [0.20, 0.19, 0.18],  // grey concrete tile
  [0.12, 0.125, 0.13], // dark slate
];
// Flat roofs: bitumen and gravel greys with lighter patches.
export const FLAT_PALETTE = [
  [0.11, 0.11, 0.105],
  [0.16, 0.155, 0.15],
  [0.075, 0.072, 0.07],
  [0.20, 0.19, 0.17],
];
export const INDUSTRIAL_PALETTE = [
  [0.30, 0.30, 0.285],
  [0.33, 0.325, 0.31],
  [0.26, 0.26, 0.25],
];

/** Footprint kind codes (bake_footprints.py KIND_NAMES): tall = 3. */
export const KIND_TALL = 3;
/** Only tall commercial / office blocks get glazing in either LOD. */
export function isGlassKind(kind) {
  return (kind & 7) === KIND_TALL;
}

/** Footprint analysis shared by roof planning and emission. */
export function analyseFootprint(pts) {
  const area = Math.abs(polygonArea(pts));
  const rect = minAreaRect(pts);
  const rectangularity = rect.rectArea > 0 ? Math.min(1, area / rect.rectArea) : 0;
  return { area, rect, rectangularity };
}

const srgbEncode = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

/** Linear RGB triple to the 0xRRGGBB hex the box palette code takes (sRGB). */
export function linearToSrgbHex(lin) {
  const q = (v) => Math.round(255 * srgbEncode(Math.min(1, Math.max(0, v))));
  return (q(lin[0]) << 16) | (q(lin[1]) << 8) | q(lin[2]);
}

/** Per-building colour jitter: value +-13 %, a few percent hue shift. */
export function jitterCol(c, seed, cx, cz) {
  const v = 0.87 + 0.26 * hash01(seed, Math.round(cx), Math.round(cz) + 11);
  const h = hash01(seed, Math.round(cz), Math.round(cx) + 5) - 0.5;
  return [c[0] * v * (1 + 0.06 * h), c[1] * v, c[2] * v * (1 - 0.06 * h)];
}

/**
 * Which rare wall treatment a building takes, from a stable hash of its seed
 * and centroid. 'extravagant' for ~6.5% of kind-0 houses, 'accent' for ~25% of
 * kind-3 towers, null otherwise. Pure function of the record, so a rebuild
 * (or the box LOD and footprint LOD) always agrees.
 * @returns {'extravagant'|'accent'|null}
 */
export function wallTreatment(kind, seedCol, cx, cz) {
  const ci = Math.round(cx), cj = Math.round(cz);
  if (kind === 0 && hash01(seedCol, ci + 101, cj + 7) < EXTRAVAGANT_SHARE) return 'extravagant';
  if (kind === KIND_TALL && hash01(seedCol, ci + 202, cj + 13) < TALL_ACCENT_SHARE) return 'accent';
  return null;
}

/**
 * The shared appearance of one footprint building.
 * @param {{kind:number, roof:number, colorSeed:number, cx:number, cz:number, h:number, pts:ArrayLike<number>}} rec
 * @param {{area:number, rect:object, rectangularity:number}} [an] analyseFootprint(rec.pts)
 * @returns {{wallLinear:number[], roofLinear:number[], roofType:'flat'|'gable'|'hip',
 *   pitch:number, heightM:number, isGlass:boolean, kind:number}}
 */
export function footprintAppearance(rec, an = analyseFootprint(rec.pts)) {
  const kind = rec.kind & 7;
  const seedCol = rec.colorSeed & 255;
  const cx = rec.cx, cz = rec.cz;
  const plan = planRoof(rec, an);
  const isFlat = plan.shape === 'flat';
  const isIndustrialLarge = kind === 2 && an.area >= 400;
  const isBlock = kind === 1 || kind === 3;
  const wallPal = isBlock ? CONCRETE_PALETTE : WALL_PALETTE;
  const treatment = wallTreatment(kind, seedCol, cx, cz);
  let wallBase = wallPal[seedCol % wallPal.length];
  if (treatment === 'extravagant') {
    const pick = Math.floor(hash01(seedCol, Math.round(cx) + 303, Math.round(cz) + 5) * EXTRAVAGANT_PALETTE.length);
    wallBase = EXTRAVAGANT_PALETTE[pick];
  } else if (treatment === 'accent') {
    const pick = Math.floor(hash01(seedCol, Math.round(cx) + 404, Math.round(cz) + 9) * TALL_ACCENT_PALETTE.length);
    const acc = TALL_ACCENT_PALETTE[pick];
    wallBase = wallBase.map((v, i) => 0.45 * v + 0.55 * acc[i]);
  }
  const wallLinear = jitterCol(wallBase, seedCol, cx, cz);
  let roofLinear;
  if (isFlat) {
    const pal = isIndustrialLarge ? INDUSTRIAL_PALETTE : FLAT_PALETTE;
    roofLinear = jitterCol(pal[seedCol % pal.length], seedCol, cx, cz);
  } else {
    roofLinear = jitterCol(TILE_PALETTE[seedCol % TILE_PALETTE.length], seedCol, cx, cz);
  }
  return {
    wallLinear,
    roofLinear,
    roofType: plan.shape,
    pitch: plan.pitch,
    heightM: Math.max(rec.h, 2.5),
    isGlass: isGlassKind(kind),
    kind,
  };
}
