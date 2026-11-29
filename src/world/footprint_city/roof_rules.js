// Roof choice for footprint buildings (pure JS, Node-safe).
// Most OSM footprints carry no roof:shape (98% code 0), so the defaults below
// decide the look. Explicit roof codes from the bake override them.
//
// Shapes: 'flat' (cap + parapet ring), 'gable' (ridge along the long OBB axis,
// profile W-|t| in the across direction) and 'hip' (height = pitch * distance
// to the footprint boundary, which is exact for equal-pitch hip roofs and a
// good approximation for complex outlines).

export const FLAT_PARAPET_M = 0.6;
const RESIDENTIAL_MAX_AREA = 400;
const RECT_MIN = 0.82;

const DEG = Math.PI / 180;

/** Stable 0..1 hash from three integers (no coordinate precision issues). */
export function hash01(a, b, c) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b9);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const flat = () => ({ shape: 'flat', pitch: 0, parapet: FLAT_PARAPET_M });
const pitched = (shape, deg) => ({ shape, pitch: deg * DEG, parapet: 0 });

/**
 * @param {{kind:number, roof:number, colorSeed:number, cx:number, cz:number}} rec
 * @param {{area:number, rectangularity:number}} an footprint analysis
 * @returns {{shape:'flat'|'gable'|'hip', pitch:number, parapet:number}}
 *   pitch in radians (0 for flat).
 */
export function planRoof(rec, an) {
  const A = an.area;
  const r = an.rectangularity;
  const seedR = hash01(rec.colorSeed, Math.round(rec.cx * 10), Math.round(rec.cz * 10));
  const pitchJ = 30 + 10 * hash01(rec.colorSeed, 7, Math.round(rec.cx));

  // Explicit OSM roof shapes win over the defaults.
  switch (rec.roof) {
    case 1: return flat();
    case 2: return pitched('gable', pitchJ);
    case 3:
    case 4: return pitched('hip', 35);
    case 5: return pitched('gable', 20);
    case 6: return pitched('hip', 50);
    default: break;
  }

  // Default rules for unknown roof shapes.
  if (rec.kind === 2) { // industrial: low-pitch gable on true rectangles only
    return r >= 0.9 ? pitched('gable', 8) : flat();
  }
  if (rec.kind === 4) { // church: steep, but a big nave is flat-capped
    if (A >= RESIDENTIAL_MAX_AREA) return flat();
    return r >= RECT_MIN && seedR < 0.5 ? pitched('gable', 45) : pitched('hip', 45);
  }
  if (rec.kind === 1 || rec.kind === 3 || A >= RESIDENTIAL_MAX_AREA) return flat();
  if (rec.kind === 5) { // shed
    return r >= RECT_MIN ? pitched('gable', 25 + 6 * seedR) : pitched('hip', 28);
  }
  // Houses ('other'): rectangular -> gable or 35% hip; complex -> hip.
  if (r >= RECT_MIN) {
    return seedR < 0.35 ? pitched('hip', pitchJ) : pitched('gable', pitchJ);
  }
  return pitched('hip', 35);
}
