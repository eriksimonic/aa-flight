// Settlement site evaluation: slope/airport/clearance checks and site picking.
// Split from src/world/settlements.js (pure move; no behaviour change).
import { ensureSite } from '../settlements.js';
import { CFG, LEVELS, MIN_SITE_HEIGHT } from './tables.js';
import { AIRPORT_GRID, airportAtCell, baseHeight, terrainHeight } from '../terrain.js';

// ---------------------------------------------------------------------------
// Site evaluation
// ---------------------------------------------------------------------------
function meanSlope(x, z, R, points) {
  const e = Math.max(30, R * 0.1);
  const off = R * 0.55;
  let sum = 0;
  let n = 0;
  const sample = (px, pz) => {
    const hx = baseHeight(px + e, pz) - baseHeight(px - e, pz);
    const hz = baseHeight(px, pz + e) - baseHeight(px, pz - e);
    sum += len(hx, hz) / (2 * e);
    n++;
  };
  sample(x, z);
  if (points >= 3) {
    sample(x + off, z);
    sample(x, z + off);
  }
  if (points >= 5) {
    sample(x - off, z);
    sample(x, z - off);
  }
  return sum / n;
}

// Airport candidates are scanned around the *corner* (cx*G, cz*G) of their
// nominal cell (see buildAirport), so an airport can sit up to ~4.4 km on
// either side of that corner, including just outside its own cell. Culling by
// the nominal cell rectangle is therefore wrong; cull by that corner box.
export const AIRPORT_BOX = 4400;

/**
 * True when an airport pad (plus 400 m and 80% of the settlement radius) is
 * close enough to matter.
 */
function nearAirport(x, z, R) {
  const margin = 400 + R * 0.8;
  const cx = Math.floor(x / AIRPORT_GRID);
  const cz = Math.floor(z / AIRPORT_GRID);
  const reach = 4000;
  for (let dx = -1; dx <= 1; dx++) {
    const bx = (cx + dx) * AIRPORT_GRID;
    let ddx = Math.abs(x - bx) - AIRPORT_BOX;
    if (ddx < 0) ddx = 0;
    if (ddx > reach) continue;
    for (let dz = -1; dz <= 1; dz++) {
      const bz = (cz + dz) * AIRPORT_GRID;
      let ddz = Math.abs(z - bz) - AIRPORT_BOX;
      if (ddz < 0) ddz = 0;
      if (ddx * ddx + ddz * ddz > reach * reach) continue;
      const ap = airportAtCell(cx + dx, cz + dz);
      if (!ap) continue;
      const ax = x - ap.x;
      const az = z - ap.z;
      const lim = ap.padRadius + margin;
      if (ax * ax + az * az < lim * lim) return true;
    }
  }
  return false;
}

function evalSite(x, z, R, level) {
  const cfg = CFG[level];
  if (nearAirport(x, z, R)) return null;
  // Airport pads are excluded above, so plain baseHeight is the ground height.
  const h = baseHeight(x, z);
  if (h < MIN_SITE_HEIGHT || h > cfg.elevMax) return null;
  const slope = meanSlope(x, z, R, cfg.slopePoints);
  if (slope > cfg.slopeMax) return null;
  // Prefer flat ground, then lower ground; a hilltop town is allowed but rare.
  return { h, slope, score: -slope * 6 - h * 0.001 };
}

export function pickSite(level, cx, cz, R, rng) {
  const cfg = CFG[level];
  const size = LEVELS.get(level).cell;
  // Metros keep to the inner half of their cell, which also guarantees the
  // 6 km metro-to-metro spacing.
  const margin = level === 'metro' ? 0.25 : 0.1;
  let best = null;
  for (let i = 0; i < cfg.attempts; i++) {
    const x = (cx + margin + rng() * (1 - 2 * margin)) * size;
    const z = (cz + margin + rng() * (1 - 2 * margin)) * size;
    const site = evalSite(x, z, R, level);
    if (!site) continue;
    const score = site.score + rng() * 0.4;
    if (!best || score > best.score) best = { x, z, h: site.h, slope: site.slope, score };
    // Good enough: stop scanning. Most cells find a comfortable site early.
    if (site.slope <= cfg.slopeMax * 0.85) return best;
  }
  return best;
}

// The origin area is hand-seeded so the player always sees life on takeoff:
// a town inside cell (0,0) within ~5 km of the runway and a village inside the
// same cell within 3 km. A metro is forced into cell (0,0) further out so the
// first flight has a city on the horizon.
export function forcedMetroSite(R, rng) {
  const normal = pickSite('metro', 0, 0, R, rng);
  if (normal) return normal;
  // Fallback: broad scan of the cell, keeping well clear of the origin.
  let best = null;
  for (let x = 9000; x <= 30000; x += 1600) {
    for (let z = 9000; z <= 30000; z += 1600) {
      if (len(x, z) < 7000) continue;
      if (nearAirport(x, z, R)) continue;
      const h = terrainHeight(x, z);
      if (h < 4 || h > 900) continue;
      const slope = meanSlope(x, z, R, 5);
      if (slope > 0.2) continue;
      const score = -slope * 8 - h * 0.001;
      if (!best || score > best.score) best = { x, z, h, slope, score };
    }
  }
  return best;
}

export function forcedTownSite(R, rng) {
  const a0 = rng() * Math.PI * 2;
  let best = null;
  for (let d = 1000; d <= 2700; d += 90) {
    for (let k = 0; k < 48; k++) {
      const a = a0 + (k / 48) * Math.PI * 2;
      const x = Math.cos(a) * d;
      const z = Math.sin(a) * d;
      if (x < 120 || z < 120 || x > 8060 || z > 8060) continue;
      if (nearAirport(x, z, R)) continue;
      if (hasLargerNear(x, z, ['metro'], 2200)) continue;
      const site = evalSite(x, z, R, 'town');
      if (!site) continue;
      const score = site.score - Math.abs(d - 1650) * 0.002;
      if (!best || score > best.score) best = { x, z, h: site.h, slope: site.slope, score };
      if (best.score > -0.5) return best;
    }
  }
  return best;
}

export function forcedVillageSite(R, rng) {
  const town = ensureSite('town', 0, 0);
  const a0 = rng() * Math.PI * 2;
  let best = null;
  for (let d = 1500; d <= 2950; d += 70) {
    for (let k = 0; k < 56; k++) {
      const a = a0 + (k / 56) * Math.PI * 2;
      const x = Math.cos(a) * d;
      const z = Math.sin(a) * d;
      if (x < 90 || z < 90 || x > 4000 || z > 4000) continue;
      if (town && len(x - town.x, z - town.z) < 1320) continue;
      if (nearAirport(x, z, R)) continue;
      if (hasLargerNear(x, z, ['metro'], 1200)) continue;
      const site = evalSite(x, z, R, 'village');
      if (!site) continue;
      const score = site.score - Math.abs(d - 2300) * 0.002;
      if (!best || score > best.score) best = { x, z, h: site.h, slope: site.slope, score };
      if (best.score > -0.6) return best;
    }
  }
  return best;
}

/**
 * True when a settlement of any of `levels` sits within `dist` metres.
 * Used to enforce the nested-type clearance rules. One-way dependencies only
 * (town -> metro, village -> town/metro, hamlet -> village/town/metro), so
 * there is no recursion cycle.
 */
export function hasLargerNear(x, z, levels, dist) {
  for (const level of levels) {
    const cell = LEVELS.get(level).cell;
    const cx0 = Math.floor((x - dist) / cell);
    const cx1 = Math.floor((x + dist) / cell);
    const cz0 = Math.floor((z - dist) / cell);
    const cz1 = Math.floor((z + dist) / cell);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const s = ensureSite(level, cx, cz);
        if (s && len(s.x - x, s.z - z) < dist) return true;
      }
    }
  }
  return false;
}
export const len = (a, b) => Math.sqrt(a * a + b * b);
