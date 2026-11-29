// Deterministic procedural settlements for the infinite world.
//
// Everything here is a pure function of the terrain seed, the settlement layer
// and the integer cell coordinates: the same cell always yields the same town,
// the same buildings and the same roads. No Math.random anywhere; the only
// entropy source is mulberry32 seeded from hashU32(cx, cz, layerSalt).
//
// World conventions (see ARCHITECTURE.md): metres, Y up, North = -Z, East = +X.
// Settlements are flat data; the renderer is responsible for meshes and for
// applying `building.y` (terrainHeight at the footprint centre) as the base.
//
// Layout character by layer:
//   metro   - orthogonal street grid with clipped (circular) street ends,
//             avenues every 4-6 blocks, park blocks, tower/apartment core,
//             mid-rise ring, low suburban fringe, industrial edge.
//   town    - one main street with a central plaza, 2 side streets, 1-2 cross
//             streets, low-rise frontage plus a few taller buildings near the
//             plaza and an industrial pair at the edge.
//   village - one main road plus a cross road / parallel lane, houses and
//             sheds packed along the frontage.
//   hamlet  - a single dirt lane with 3-9 farm buildings (barns are 'shed').
//
// Site rules: land (terrainHeight > ~3 m), mean slope below the layer limit,
// and clear of every airport pad by padRadius + 400 m plus 80% of the
// settlement radius, so no building or road can ever sit inside a pad.
//
// Clearance between nested types (larger type wins):
//   town    rejected within 2.2 km of a metro
//   village rejected within 1.2 km of a town or metro
//   hamlet  rejected within 600 m of a village, town or metro
//   metro   metro cells are 32.8 km and sites are kept in the inner half of
//           the cell, so two metros are always > 6 km apart by construction.
import { clamp, hashU32, mulberry32 } from './noise.js';
import { heightSampler, r2 } from './settlements/layout_common.js';
import { layoutMetro, layoutTown } from './settlements/layout_large.js';
import { layoutHamlet, layoutVillage } from './settlements/layout_small.js';
import { forcedMetroSite, forcedTownSite, forcedVillageSite, hasLargerNear, pickSite } from './settlements/sites.js';
import { CFG, LEVELS, makeName, MIN_SITE_HEIGHT, SALT, SETTLEMENT_LAYERS } from './settlements/tables.js';
import { baseHeight } from './terrain.js';

export { SETTLEMENT_LAYERS };

// ---------------------------------------------------------------------------
// Settlement assembly + caches
// ---------------------------------------------------------------------------
const settlementCaches = {
  metro: new Map(),
  town: new Map(),
  village: new Map(),
  hamlet: new Map(),
};

const MAX_CELL_CACHE = 24000;

function store(cache, key, value) {
  if (cache.size > MAX_CELL_CACHE) {
    let drop = 4000;
    for (const k of cache.keys()) {
      cache.delete(k);
      if (--drop <= 0) break;
    }
  }
  cache.set(key, value);
  return value;
}

// Site selection and layout generation are separate phases. Clearance checks
// (and settlementsNear's distance test) only need positions/radii, so they use
// the cheap site phase; building/road arrays are generated once, lazily, for
// settlements that are actually returned.
const siteCaches = {
  metro: new Map(),
  town: new Map(),
  village: new Map(),
  hamlet: new Map(),
};

const SITE_MIX = 0x27d4eb2f;
const LAYOUT_MIX = 0x165667b1;

function buildSite(level, cx, cz) {
  const cfg = CFG[level];
  const seed = hashU32(cx, cz, SALT[level]);
  const rng = mulberry32((seed ^ SITE_MIX) >>> 0);
  const span = LEVELS.get(level).radius;
  const R = span[0] + rng() * (span[1] - span[0]);

  // The origin cells are hand-seeded so the player always sees life on
  // takeoff; every other cell goes through the sparsity gate.
  const forcedOrigin =
    (level === 'metro' || level === 'town' || level === 'village') && cx === 0 && cz === 0;

  // Cheap gate: most cells carry no settlement of a given layer at all.
  if (!forcedOrigin && rng() > cfg.chance) return null;

  let site;
  if (level === 'metro' && cx === 0 && cz === 0) {
    site = forcedMetroSite(R, rng);
  } else if (level === 'town' && cx === 0 && cz === 0) {
    site = forcedTownSite(R, rng);
  } else if (level === 'village' && cx === 0 && cz === 0) {
    site = forcedVillageSite(R, rng);
  } else {
    site = pickSite(level, cx, cz, R, rng);
  }
  if (!site) return null;

  // Nested-type clearance (one-way: only larger types are consulted).
  if (level === 'town' && hasLargerNear(site.x, site.z, ['metro'], 2200)) return null;
  if (level === 'village' && hasLargerNear(site.x, site.z, ['town', 'metro'], 1200)) return null;
  if (level === 'hamlet' && hasLargerNear(site.x, site.z, ['village', 'town', 'metro'], 600)) return null;

  const t = clamp((R - span[0]) / (span[1] - span[0]), 0, 1);
  const popSpan = LEVELS.get(level).population;
  let population;
  if (level === 'hamlet') {
    population = 5 + Math.round(rng() * 55);
  } else if (level === 'village') {
    population = Math.round((120 + 1080 * t) * (0.6 + rng() * 0.8));
  } else if (level === 'town') {
    population = Math.round((2000 + 18000 * t) * (0.65 + rng() * 0.7));
  } else {
    population = Math.round((60000 + 340000 * t) * (0.7 + rng() * 0.6));
  }
  population = Math.round(clamp(population, popSpan[0], popSpan[1]));

  return {
    id: `${level}:${cx},${cz}`,
    level,
    x: site.x,
    z: site.z,
    radius: R,
    population,
    name: makeName(rng, level),
    seed,
  };
}

export function ensureSite(level, cx, cz) {
  const cache = siteCaches[level];
  if (!cache) throw new Error(`unknown settlement level: ${level}`);
  const key = cx + ',' + cz;
  if (cache.has(key)) return cache.get(key);
  return store(cache, key, buildSite(level, cx, cz));
}

/**
 * Settlement in the given layer cell, or null. Deterministic and cached.
 * Levels: 'metro' (32768 m), 'town' (8192 m), 'village' (4096 m), 'hamlet' (2048 m).
 */
export function settlementAtCell(level, cx, cz) {
  const cache = settlementCaches[level];
  if (!cache) throw new Error(`unknown settlement level: ${level}`);
  const key = cx + ',' + cz;
  if (cache.has(key)) return cache.get(key);

  const site = ensureSite(level, cx, cz);
  if (!site) return store(cache, key, null);

  // Sites are cached by cell and may predate a real DEM load, when open sea
  // was still procedural dry land. Re-validate the centre against the current
  // ground before generating a layout, so a stale site can never build a
  // floating city on water.
  if (baseHeight(site.x, site.z) < MIN_SITE_HEIGHT) return store(cache, key, null);

  // Layout randomness is independent of the site-phase draws, so building
  // arrays can be generated later without replaying the site RNG.
  const rng = mulberry32((site.seed ^ LAYOUT_MIX) >>> 0);
  const heightAt = heightSampler(site.x, site.z, site.radius);
  let layout;
  if (level === 'metro') layout = layoutMetro(site.x, site.z, site.radius, rng, heightAt);
  else if (level === 'town') layout = layoutTown(site.x, site.z, site.radius, rng, heightAt);
  else if (level === 'village') layout = layoutVillage(site.x, site.z, site.radius, rng, heightAt);
  else layout = layoutHamlet(site.x, site.z, site.radius, rng, heightAt);

  return store(cache, key, {
    id: site.id,
    type: level,
    x: r2(site.x),
    z: r2(site.z),
    radius: r2(site.radius),
    population: site.population,
    name: site.name,
    seed: site.seed,
    buildings: layout.buildings,
    roads: layout.roads,
  });
}

const NEAR_CACHE = new Map();
const NEAR_CACHE_MAX = 512;

const dist2 = (s, x, z) => {
  const dx = s.x - x;
  const dz = s.z - z;
  return dx * dx + dz * dz;
};

/**
 * All settlements whose disc intersects the query circle, nearest first.
 * Queries are quantised to 512 m buckets, so per-frame calls are a Map hit.
 * The returned array is cached and shared: treat it as read-only.
 */
export function settlementsNear(x, z, radius) {
  const rad = Math.max(1, Math.round(radius));
  const qx = Math.floor(x / 512);
  const qz = Math.floor(z / 512);
  const key = qx + ',' + qz + ',' + rad;
  const hit = NEAR_CACHE.get(key);
  if (hit) return hit;

  const seen = new Set();
  const out = [];
  for (const layer of SETTLEMENT_LAYERS) {
    const cell = layer.cell;
    const reach = rad + layer.radius[1];
    const cx0 = Math.floor((x - rad) / cell);
    const cx1 = Math.floor((x + rad) / cell);
    const cz0 = Math.floor((z - rad) / cell);
    const cz1 = Math.floor((z + rad) / cell);
    for (let cx = cx0; cx <= cx1; cx++) {
      // Distance from the query point to this cell's rectangle: cells whose
      // rectangle is entirely too far can be skipped before generating.
      const nearX = Math.max(cx * cell, Math.min(x, (cx + 1) * cell));
      const ddx = nearX - x;
      for (let cz = cz0; cz <= cz1; cz++) {
        const nearZ = Math.max(cz * cell, Math.min(z, (cz + 1) * cell));
        const ddz = nearZ - z;
        if (ddx * ddx + ddz * ddz > reach * reach) continue;
        const site = ensureSite(layer.level, cx, cz);
        if (!site || seen.has(site.id)) continue;
        const lim = rad + site.radius;
        if (dist2(site, x, z) > lim * lim) continue;
        const s = settlementAtCell(layer.level, cx, cz);
        if (!s) continue;
        seen.add(s.id);
        out.push(s);
      }
    }
  }
  out.sort((a, b) => dist2(a, x, z) - dist2(b, x, z));

  if (NEAR_CACHE.size >= NEAR_CACHE_MAX) {
    const first = NEAR_CACHE.keys().next().value;
    NEAR_CACHE.delete(first);
  }
  NEAR_CACHE.set(key, out);
  return out;
}

const NEAREST_CACHE = new Map();

/** Closest settlement centre to (x,z), or null. Cached per 512 m bucket. */
export function nearestSettlement(x, z) {
  const key = Math.floor(x / 512) + ',' + Math.floor(z / 512);
  const hit = NEAREST_CACHE.get(key);
  if (hit !== undefined) return hit;
  const list = settlementsNear(x, z, 24000);
  let best = null;
  let bestD = Infinity;
  for (const s of list) {
    const d = dist2(s, x, z);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  if (NEAREST_CACHE.size > 256) NEAREST_CACHE.clear();
  NEAREST_CACHE.set(key, best);
  return best;
}

/**
 * Drop every cached procedural site, layout and proximity result.
 *
 * Site selection reads the active terrain, so a cache filled before a real DEM
 * (or live Terrarium tile) loaded can describe land that is now sea. Callers
 * that swap theaters should clear it; generation itself is deterministic, so
 * the next query simply rebuilds the same sites against the new terrain.
 */
export function clearSettlementCaches() {
  for (const level of SETTLEMENT_LAYERS) {
    settlementCaches[level.level].clear();
    siteCaches[level.level].clear();
  }
  NEAR_CACHE.clear();
  NEAREST_CACHE.clear();
}
