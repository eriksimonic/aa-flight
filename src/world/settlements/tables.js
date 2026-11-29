// Settlement layer tables, generation knobs, naming and building palette.
// Split from src/world/settlements.js (pure move; no behaviour change).

/**
 * Settlement layers. `cell` is the world-cell size in metres; every cell can
 * hold at most one settlement of that layer. `clearance` is the centre-to-centre
 * distance that separates this type from the next larger type (metres).
 */
export const SETTLEMENT_LAYERS = [
  {
    level: 'metro',
    cell: 32768,
    radius: [900, 1500],
    population: [60000, 400000],
    buildings: [260, 520],
    clearance: 6000,
    description: 'Regional city: orthogonal grid, tower core, mid-rise ring, low suburbs.',
  },
  {
    level: 'town',
    cell: 8192,
    radius: [280, 520],
    population: [2000, 20000],
    buildings: [70, 180],
    clearance: 2200,
    description: 'Market town: main street and plaza, low frontage, small industrial edge.',
  },
  {
    level: 'village',
    cell: 4096,
    radius: [120, 230],
    population: [120, 1200],
    buildings: [18, 55],
    clearance: 1200,
    description: 'Village: houses and sheds strung along one or two roads.',
  },
  {
    level: 'hamlet',
    cell: 2048,
    radius: [45, 110],
    population: [5, 60],
    buildings: [3, 9],
    clearance: 600,
    description: 'Hamlet: a dirt lane with a few farmhouses, barns and sheds.',
  },
];

export const LEVELS = new Map(SETTLEMENT_LAYERS.map((l) => [l.level, l]));

// Per-layer generation knobs. slopeMax is the mean slope over the site footprint.
export const CFG = {
  metro: { elevMax: 900, slopeMax: 0.115, slopePoints: 5, attempts: 8, chance: 0.25 },
  town: { elevMax: 1000, slopeMax: 0.14, slopePoints: 3, attempts: 6, chance: 0.45 },
  village: { elevMax: 1200, slopeMax: 0.19, slopePoints: 1, attempts: 4, chance: 0.45 },
  hamlet: { elevMax: 1500, slopeMax: 0.24, slopePoints: 1, attempts: 3, chance: 0.35 },
};

export const SALT = {
  metro: 0x2c1b3c6d,
  town: 0x9e3779b1,
  village: 0x85ebca6b,
  hamlet: 0xc2b2ae35,
};

// Site centres must sit this far above sea level (metres). evalSite and the
// cached-site revalidation in settlementAtCell both use it, so a site cached
// before a real DEM loaded can never be built on top of water.
export const MIN_SITE_HEIGHT = 3.5;

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------
const NAME_A = [
  'Ash', 'Bel', 'Bran', 'Cald', 'Cran', 'Dray', 'Dun', 'Elm', 'Esk', 'Fal',
  'Fen', 'Gars', 'Glen', 'Har', 'Hav', 'Hol', 'Ing', 'Jar', 'Kel', 'Kes',
  'Lark', 'Lom', 'Mar', 'Mill', 'Nev', 'Nor', 'Oak', 'Ork', 'Ost', 'Pel',
  'Pem', 'Quen', 'Rav', 'Roth', 'Rus', 'Sel', 'Stan', 'Til', 'Thorn', 'Tor',
  'Val', 'Ver', 'Wes', 'Wil', 'Wold', 'Yar', 'Yew', 'Zel',
];
const NAME_B = [
  'ford', 'ton', 'vale', 'mere', 'burg', 'field', 'wick', 'moor', 'dale',
  'brook',
];

export function makeName(rng, type) {
  const a = NAME_A[(rng() * NAME_A.length) | 0];
  const b = NAME_B[(rng() * NAME_B.length) | 0];
  return type === 'metro' ? a + b + ' City' : a + b;
}
const PALETTE = {
  house: [0xd9cdb6, 0xcfc0a6, 0xe3d9c8, 0xc4b49a, 0xb9a88c, 0xd6c1a3],
  shop: [0xc2a98f, 0xb89c83, 0xd0bda6, 0xa8907a, 0xbca78f],
  apartment: [0xa9a49a, 0xb8b2a6, 0x9b9a93, 0xc0b6a8, 0x8f9095],
  tower: [0x8fa6ba, 0x7d93a8, 0xa6b8c6, 0x93a3b3, 0x8298a8, 0xb3c2cc],
  industrial: [0x8e918c, 0x9c978b, 0x82857f, 0xa39a86],
  shed: [0x8d7d66, 0x7c6c55, 0x9a8d7c, 0x6f604d],
};

export function pickColor(rng, kind) {
  const p = PALETTE[kind] || PALETTE.house;
  return p[(rng() * p.length) | 0];
}
