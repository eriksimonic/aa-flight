// Cockpit palette, helpers and the pure (headless) indicator logic.

export const HAS_DOM = typeof document !== 'undefined';

// FS 37038 instrument faces, FS 36231 gull-grey structure, dead-matte glare
// shield, ACES II olive shell (reference §6).
export const C = {
  body: 0x464a4d, // FS 36231 dark gull grey tub, sidewalls, coaming sides
  panel: 0x141617, // FS 37038 lusterless black instrument / console faces
  panelLight: 0x35393c, // lighter FS 36231 bezels and knee panels
  shield: 0x232526, // dead-matte black glare shield
  seat: 0x2f3429,
  cushion: 0x4b5140,
  harness: 0x3a3d33,
  metal: 0x8b8f92,
  anodized: 0x1b1d1f,
  suit: 0x4b5340,
  glove: 0x2c3229,
  hudGreen: '#7dff9f',
};

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const smoothstep = (edge0, edge1, x) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Pure cockpit indicator logic (headless-safe: no DOM / WebGL touched)
// ---------------------------------------------------------------------------
export function computeCockpitIndicators(flight, env = {}) {
  const f = flight || {};
  const e = env || {};

  const aoaDeg = (f.aoa || 0) * (180 / Math.PI);
  const gearDown = (f.gearPos ?? 0) > 0.5;

  // AoA indexer: amber up-chevron = slow/high AoA, green donut = on-speed,
  // red down-chevron = fast/low AoA. Only lit airborne with gear down.
  let aoaState = 'off';
  if (gearDown && !f.onGround) {
    if (aoaDeg > 13.0) aoaState = 'slow';
    else if (aoaDeg >= 10.0) aoaState = 'onspeed';
    else aoaState = 'fast';
  }

  // Master caution: stall, overspeed, low fuel, RWR threat or flameout.
  const kts = (f.speed || 0) * 1.94384;
  const cautionActive = !!(f.stall || kts > 620 || e.lowFuel || e.rwrThreat || e.flameout);
  const cautionFlash = cautionActive ? (Math.sin((e.time || 0) * 10) > -0.25) : false;

  // Night backlighting / NVG-friendly flood.
  const night = Math.max(0, Math.min(1, e.night || 0));
  const panelEmissive = 0.7 + night * 1.4;
  const floodIntensity = 1.6 + night * 2.4;

  // Canopy rain streaks.
  const rain = Math.max(0, Math.min(1, e.rain || 0));
  const rainOpacity = rain > 0.05 ? Math.min(0.65, rain * 0.65) : 0;
  const rainScrollSpeed = 0.6 + Math.min(3.5, (f.speed || 0) / 70);

  return {
    aoaState,
    cautionActive,
    cautionFlash,
    panelEmissive,
    floodIntensity,
    rainOpacity,
    rainScrollSpeed,
  };
}

// ---------------------------------------------------------------------------
// Screen / decal canvases
