// Cloud climatology per weather preset — real meteorology, not tuning knobs.
//
// Heights are metres ASL for the Vipava valley (floor ~100 m ASL, Nanos /
// Trnovski gozd rims 1100-1300 m). Coverage is the METAR sky fraction
// (oktas / 8). Cell spacing is the typical distance between neighbouring
// clouds; the weather map has 14 primary cells per tile, so the tile period
// is spacing * 14.
//
// Sources for the typical values (mid-latitude, warm season):
//   Cu humilis      base at the LCL ~1.2-1.6 km AGL by midday, depth 0.2-0.6 km,
//                   width 0.3-1 km, spacing ~2-3x depth.        (WMO Cloud Atlas)
//   Cu mediocris /  depth 0.6-1.5 km (mediocris) to 1.5-4 km (congestus),
//   congestus       width 1-3 km, bases rise through the day.
//   Stratocumulus   base 0.5-1.5 km, depth 0.2-0.8 km, flat tops under an
//                   inversion, cells / rolls 0.5-2 km.
//   Cumulonimbus    base 0.6-1.5 km, tops at the tropopause (10-12 km over
//                   Slovenia in summer), cells 5-15 km wide, anvil spreading
//                   downwind; pannus / scud fragments 100-500 m below the
//                   raining base.
//
// Life (s) is one grow -> mature -> decay cycle of a single cloud: Cu humilis
// lives 10-20 min, congestus 20-40, a Cb cell 30-60; a stratocumulus deck
// just breathes slowly (lifeAmp = how strongly coverage follows the cycle).
// Rise (m/s) is the convective churn of the turrets (updrafts 1-5 m/s in
// cumulus, 10+ in a Cb; the visible billows move slower than the air). Conv
// is how readily sunlit high ground triggers extra cumulus over it.
// Detail (m) is the period of the fine billow noise: cauliflower turrets on a
// cumulus are ~50-200 m across, the cells of a Sc deck a little larger, the
// bulges on a Cb tower bigger still.
// Showers: how readily mature, tall towers rain below their base (local
// showers you can fly into; with a low sun behind you they carry a rainbow).
export const CLOUD_CLIMATOLOGY = {
  clear: {
    genus: 'SKC (isolated Cu humilis)',
    coverage: 0.02, base: 1800, top: 2100,
    spacing: 1300, shapePeriod: 2000,
    cumulus: 1, storm: 0, scud: 0, sigma: 0.05,
    life: 900, lifeAmp: 1, rise: 1.0, conv: 0.9, detail: 200, showers: 0,
  },
  few: {
    genus: 'FEW Cu humilis / mediocris (1-2 oktas)',
    coverage: 0.19, base: 1500, top: 2200,
    spacing: 1300, shapePeriod: 2200,
    cumulus: 1, storm: 0, scud: 0, sigma: 0.06,
    life: 1000, lifeAmp: 1, rise: 1.2, conv: 1.0, detail: 220, showers: 0,
  },
  scattered: {
    genus: 'SCT Cu mediocris / congestus (3-4 oktas)',
    coverage: 0.44, base: 1400, top: 3600,
    spacing: 2500, shapePeriod: 3000,
    cumulus: 1, storm: 0, scud: 0, sigma: 0.07,
    life: 1600, lifeAmp: 0.9, rise: 1.8, conv: 1.0, detail: 250, showers: 0.55,
  },
  overcast: {
    genus: 'OVC stratocumulus deck (8 oktas)',
    coverage: 0.96, base: 1000, top: 1600,
    spacing: 1500, shapePeriod: 1800,
    cumulus: 0.1, storm: 0, scud: 0, sigma: 0.07,
    life: 3000, lifeAmp: 0.3, rise: 0.15, conv: 0.15, detail: 260, showers: 0,
  },
  storm: {
    genus: 'Cb in a BKN/OVC nimbostratus deck, pannus below',
    coverage: 0.9, base: 1200, top: 10800,
    spacing: 8000, shapePeriod: 6000,
    cumulus: 1, storm: 1, scud: 1, sigma: 0.09,
    life: 2400, lifeAmp: 0.5, rise: 3.0, conv: 0.5, detail: 420, showers: 1.2,
  },
  thunderstorm: {
    genus: 'SCT Cu congestus, isolated Cb over Caven / Lokavec',
    coverage: 0.16, base: 1300, top: 3800,
    spacing: 2600, shapePeriod: 3200,
    cumulus: 1, storm: 0, scud: 0, sigma: 0.07,
    life: 1400, lifeAmp: 0.9, rise: 2.2, conv: 1.2, detail: 250, showers: 1.0,
  },
};

const KEYS = ['coverage', 'base', 'top', 'spacing', 'shapePeriod', 'cumulus', 'storm', 'scud', 'sigma',
  'life', 'lifeAmp', 'rise', 'conv', 'detail', 'showers'];

/** Copy of a preset's climatology (falls back to FEW). */
export function climatologyFor(name) {
  return { ...(CLOUD_CLIMATOLOGY[name] || CLOUD_CLIMATOLOGY.few) };
}

/** Ease `cur` toward the preset `name` by blend factor t (0..1). */
export function blendClimatology(cur, name, t) {
  const tgt = CLOUD_CLIMATOLOGY[name] || CLOUD_CLIMATOLOGY.few;
  for (const k of KEYS) cur[k] += (tgt[k] - cur[k]) * t;
  cur.genus = tgt.genus;
  return cur;
}
