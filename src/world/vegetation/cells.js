// Per-cell deterministic sampling, cell cache and instance emission, as VegetationSystem methods.
// Split from vegetation.js (pure move, no behaviour change).

import { terrainHeight, slopeAt, airportNear, getActiveDEM, getCustomAirports } from '../terrain.js';
import { hash2, mulberry32, clamp, smoothstep, fbm01, valueNoise } from '../noise.js';
import {
  BROADLEAF_COLORS, BROADLEAF_TREELINE_END_M, BROADLEAF_TREELINE_START_M, CONIFER_COLORS, MAX_CELL_CACHE,
  SEA_MAX_TREE_Y, TREE_STRIDE, TREELINE_END_M, TREELINE_JITTER_M, TREELINE_START_M, TREELINE_STUNT_KEEP,
  TREELINE_STUNT_MIN, VEG_CELL, _c, _e, _m, _p, _q, _s,
} from './constants.js';
import { cellKeyX, cellKeyZ } from './raster.js';
import { K_FOREST, LU_BROAD_HEIGHT, LU_NONE, LU_ORCHARD, LU_URBAN, luOrchardNodes } from './masks.js';

// Treeline tuning as an object so tests can override it per instance
// (`sys._treeline = {...}`). Production never sets it.
const TREELINE_DEFAULT = {
  start: TREELINE_START_M,
  end: TREELINE_END_M,
  jitter: TREELINE_JITTER_M,
  broadStart: BROADLEAF_TREELINE_START_M,
  broadEnd: BROADLEAF_TREELINE_END_M,
};

// Treeline noise: value noise at ~300 m scale (own seed, decorrelated from the
// forest masks) and a per-stem acceptance hash. Neither touches the stem rng.
const TREELINE_NOISE_M = 300;
const TREELINE_NOISE_SEED = 4417;
const TREELINE_HASH_SEED = 6143;

/**
 * Probability that a stem at ground height `y` survives a treeline ramp
 * [start, end]. The ramp is evaluated on a smoothly jittered height, so the
 * edge wanders by up to +/- jitter metres across the landscape.
 */
function treelineKeep(x, z, y, start, end, jitter) {
  const n = valueNoise(x / TREELINE_NOISE_M, z / TREELINE_NOISE_M, TREELINE_NOISE_SEED);
  const yEff = y + (n - 0.5) * 2 * jitter;
  return 1 - smoothstep(start, end, yEff);
}

export class VegetationCellMethods {
  /**
   * Drop every cached cell. Cell payloads depend on the active DEM and on the
   * baked airport set (pad radii modify `terrainHeight`, `airportNear` gates the
   * cell), so a theater switch must invalidate them; `rebuild()` also detects a
   * swapped DEM / airport object by identity and calls this automatically.
   */
  clearCellCache() {
    this._cellCache.clear();
    this._cachePruneX = Infinity;
    this._cachePruneZ = Infinity;
    this._cellHits = 0;
    this._cellMisses = 0;
  }

  /** Invalidate the cache when the DEM, airports, water or surface masks change. */
  _syncTerrainEpoch() {
    const dem = getActiveDEM();
    const airports = getCustomAirports();
    if (dem === this._epochDEM && airports === this._epochAirports
        && this._waterData === this._epochWater
        && this._roadData === this._epochRoad
        && this._bakedMasks === this._epochMasks
        && this._landuseSrc === this._epochLanduse) return;
    this._epochDEM = dem;
    this._epochAirports = airports;
    this._epochWater = this._waterData;
    this._epochRoad = this._roadData;
    this._epochMasks = this._bakedMasks;
    this._epochLanduse = this._landuseSrc;
    this.clearCellCache();
  }

  /**
   * Bound the cache to the streamed neighborhood: cells more than
   * `1.5 * treeRadius` from the camera are dropped. Runs at most every
   * `0.25 * treeRadius` of travel, so the scan is amortized over several
   * rebuilds and costs nothing while hovering.
   */
  _pruneCellCache(camX, camZ, radius) {
    if (this._cellCache.size === 0) {
      this._cachePruneX = camX;
      this._cachePruneZ = camZ;
      return;
    }
    const px = camX - this._cachePruneX;
    const pz = camZ - this._cachePruneZ;
    const step = radius * 0.25;
    if (px * px + pz * pz < step * step) return;
    this._cachePruneX = camX;
    this._cachePruneZ = camZ;

    const keep = radius * 1.5;
    const keep2 = keep * keep;
    for (const key of this._cellCache.keys()) {
      const dx = (cellKeyX(key) + 0.5) * VEG_CELL - camX;
      if (dx > keep || dx < -keep) {
        this._cellCache.delete(key);
        continue;
      }
      const dz = (cellKeyZ(key) + 0.5) * VEG_CELL - camZ;
      if (dz > keep || dz < -keep) {
        this._cellCache.delete(key);
        continue;
      }
      if (dx * dx + dz * dz > keep2) this._cellCache.delete(key);
    }
  }

  /** Insert a cell result, evicting the oldest entry at the hard bound. */
  _storeCell(key, trees) {
    if (this._cellCache.size >= MAX_CELL_CACHE) {
      // Map iterates in insertion order, so this is FIFO: on a straight flight
      // the entry dropped first is the cell visited longest ago, i.e. the one
      // furthest behind the camera.
      const oldest = this._cellCache.keys().next();
      if (!oldest.done) this._cellCache.delete(oldest.value);
    }
    this._cellCache.set(key, trees);
  }

  /**
   * Evaluate one cell from scratch. Deterministic on `(cx, cz)` alone: the
   * grove masks, the cell hash and the stem rng are all seeded from the cell
   * indices, and terrain / slope / airport queries are pure functions of the
   * cell centre. That is what makes caching the result exact.
   *
   * Returns a packed Float32Array of accepted trees, or `null` for an empty
   * cell. The per-species pool caps are applied at emission time rather than
   * here: the uncached walk let a saturated cap steer the stem rng stream
   * mid-cell, which cannot be cached, so the cache samples the cap-free stream.
   */
  _sampleCell(cx, cz) {
    const cell = VEG_CELL;
    const baseX = cx * cell + cell * 0.5;
    const baseZ = cz * cell + cell * 0.5;

    // Organic groves: primary forest mask + secondary grove noise, so the
    // valley floor and Karst slopes break into irregular stands.
    const forest = fbm01(baseX * 0.0009, baseZ * 0.0009, 3, 1201);
    const grove = fbm01(baseX * 0.0027 + 31.7, baseZ * 0.0027 - 17.3, 2, 7717);
    const legacy = smoothstep(0.44, 0.76, forest) * (0.55 + 0.9 * grove);
    // With a baked land-use map the cell gate and every stem come from the real
    // land cover; without one the legacy noise density is used unchanged.
    const hasLu = this._hasLanduse();
    const cls0 = hasLu ? this._luClassAt(baseX, baseZ) : LU_NONE;
    const density = hasLu ? this._luCellGate(baseX, baseZ, cls0, legacy) : legacy;
    if (hash2(cx, cz, 5521) > density) return null;

    const hCell = terrainHeight(baseX, baseZ);
    this._heightSamples++;
    // Sea / open-water rejection: at or below the 1.5 m sea datum, or a texel
    // the baked EMODnet sea mask flags as water.
    if (hCell <= SEA_MAX_TREE_Y) return null;
    if (this._seaMask && this.isSea(baseX, baseZ)) return null;
    const cellSlope = slopeAt(baseX, baseZ);
    if (cellSlope > 0.65) return null; // cliffs / scree

    const ap = airportNear(baseX, baseZ, 2400);
    if (ap) {
      const d = Math.hypot(ap.x - baseX, ap.z - baseZ);
      if (d < ap.padRadius + 160 + cell) return null;
    }

    const rng = mulberry32(((cx * 73856093) ^ (cz * 19349663) ^ 0x51ed) >>> 0);
    const count0 = 3 + Math.floor(rng() * 7); // 3..9 stems per wooded cell
    // Land-use cells: an orchard is a regular lattice (one candidate per node),
    // a town cell carries 12-17 garden candidates; everything else keeps the walk.
    const lattice = hasLu && cls0 === LU_ORCHARD ? luOrchardNodes(baseX, baseZ, cell) : null;
    const count = lattice ? lattice.length / 2
      : (hasLu && cls0 === LU_URBAN ? 12 + Math.floor(rng() * 6) : count0);

    const out = [];
    const tl = this._treeline || TREELINE_DEFAULT;
    for (let k = 0; k < count; k++) {
      let x;
      let z;
      if (lattice) {
        x = lattice[2 * k];
        z = lattice[2 * k + 1];
      } else {
        x = baseX + (rng() - 0.5) * cell;
        z = baseZ + (rng() - 0.5) * cell;
      }
      // Land-use rule first: rejected stems cost no terrain query.
      let kind = K_FOREST;
      if (hasLu) {
        kind = this._luStemKind(x, z, grove, rng, lattice !== null);
        if (kind < 0) continue;
      }
      const y = terrainHeight(x, z);
      this._heightSamples++;
      if (y <= SEA_MAX_TREE_Y) continue;
      // Fine-grained cliff rejection only where the cell is already steep.
      if (cellSlope > 0.3 && slopeAt(x, z) > 0.65) continue;
      if (ap) {
        const d = Math.hypot(ap.x - x, ap.z - z);
        if (d < ap.padRadius + 160) continue;
      }

      // Treeline survival, decided without touching the stem rng: the stem's
      // draws below all still run, and the reject happens after them, so a
      // dropped stem never shifts the stream seen by its cell-mates.
      const keepTree = treelineKeep(x, z, y, tl.start, tl.end, tl.jitter);
      const keepBroad = treelineKeep(x, z, y, tl.broadStart, tl.broadEnd, tl.jitter);
      const acceptU = hash2(Math.floor(x), Math.floor(z), TREELINE_HASH_SEED);

      // Broadleaf owns the 30-500 m valley/Karst belt; conifers take over
      // above ~450 m, with a sparse planted-pine fraction down low. Only forest
      // stems may be conifers: orchard, garden, scrub and hedge stems are broadleaf.
      const coniferProb = 0.04 + 0.96 * smoothstep(420, 700, y);
      const isConifer = rng() < coniferProb && kind === K_FOREST;
      const rot = rng() * Math.PI * 2;

      // The rng draw order below is exactly the pre-cache order (species
      // decision, rotation, then that species' size / colour draws), so the
      // accepted trees stay identical to a cold walk.
      let trunkH;
      let thick;
      let crownY;
      let crownH;
      let crownW;
      if (isConifer) {
        const hgt = 9 + rng() * 13;
        trunkH = hgt * 0.22;
        thick = 0.5 + hgt * 0.03;
        crownW = hgt * (0.36 + rng() * 0.14);
        crownY = y - 0.2;
        crownH = hgt;
        // setHex already converts sRGB -> linear (ColorManagement); a second
        // convertSRGBToLinear() crushed the albedo to ~0.003-0.04 => black crowns.
        _c.setHex(CONIFER_COLORS[(rng() * CONIFER_COLORS.length) | 0]);
        // Higher altitudes read darker and cooler.
        _c.multiplyScalar(clamp(1.06 - (y - 450) * 0.00035, 0.78, 1.06) * (0.9 + rng() * 0.16));
      } else {
        const hgt = LU_BROAD_HEIGHT[kind][0] + rng() * LU_BROAD_HEIGHT[kind][1];
        trunkH = hgt * (0.34 + rng() * 0.08);
        crownH = hgt * (0.62 + rng() * 0.12);
        thick = 0.55 + hgt * 0.045;
        crownW = hgt * (0.30 + rng() * 0.14);
        crownY = y + trunkH * 0.95;
        _c.setHex(BROADLEAF_COLORS[(rng() * BROADLEAF_COLORS.length) | 0]);
        _c.multiplyScalar(0.86 + rng() * 0.26);
      }

      // Treeline: species-specific survival (no rng), applied after every draw
      // above so the stream is the same with or without this stem.
      const keep = isConifer ? keepTree : keepBroad;
      if (keep <= 0 || acceptU >= keep) continue;
      // Stunting near the limit: conifers inside the ramp lose height linearly
      // from 100 % at keep = TREELINE_STUNT_KEEP down to TREELINE_STUNT_MIN.
      if (isConifer && keep < TREELINE_STUNT_KEEP) {
        const stunt = TREELINE_STUNT_MIN + (1 - TREELINE_STUNT_MIN) * (keep / TREELINE_STUNT_KEEP);
        trunkH *= stunt;
        crownH *= stunt;
        crownW *= stunt;
        thick = 0.5 + crownH * 0.03;
      }

      // Strict 3D exclusion (roads, rivers, lakes, sea). Checked once the crown
      // is sized so the road margin can include this tree's crown radius: a
      // trunk clears the asphalt edge by halfWidth + 4.5 m and its canopy
      // stays entirely off the carriageway. The vector water mask keeps the
      // same 6 m shoreline rule as the All-Water-in-Terrain pass, and the
      // baked SDF rasters catch any reach missing from the vector extract.
      if (this._isBlocked(x, z, crownW * 0.5)) continue;

      out.push(
        x - baseX,
        z - baseZ,
        y,
        crownY,
        trunkH,
        thick,
        crownH,
        crownW,
        rot,
        isConifer ? 1 : 0,
        _c.r,
        _c.g,
        _c.b,
      );
    }

    return out.length ? new Float32Array(out) : null;
  }

  /**
   * Emit the cached trees of one cell. Near/far routing is a pure distance test
   * (no rng), and the species caps are applied here, so this reproduces the
   * uncached walk instance for instance. Returns false when the walk must stop
   * (`n >= limit`, or both species pools saturated).
   */
  _emitCell(trees, baseX, baseZ, acc) {
    const nearR2 = acc.nearR2;
    const limit = acc.limit;

    for (let t = 0; t < trees.length; t += TREE_STRIDE) {
      if (acc.n >= limit) return false;

      const x = baseX + trees[t];
      const z = baseZ + trees[t + 1];
      const y = trees[t + 2];
      const crownY = trees[t + 3];
      const trunkH = trees[t + 4];
      const thick = trees[t + 5];
      const crownH = trees[t + 6];
      const crownW = trees[t + 7];

      const ddx = x - acc.camX;
      const ddz = z - acc.camZ;
      const near = ddx * ddx + ddz * ddz <= nearR2;

      // A saturated species pool reroutes the stem to the other species so the
      // tree budget is still spent. The cached size / colour fields are reused
      // as-is: the cap only picks which crown geometry draws them. Caps are only
      // reachable on broadleaf-heavy low ground, and keeping the sampling
      // independent of walk order is what makes the cache exact.
      let conifer = trees[t + 9] > 0.5;
      const broadFull = acc.nb >= this.broadCap;
      const coniferFull = acc.nc >= this.coniferCap;
      if (broadFull && coniferFull) return false;
      if (conifer && coniferFull) conifer = false;
      else if (!conifer && broadFull) conifer = true;

      _e.set(0, trees[t + 8], 0);
      _q.setFromEuler(_e);
      _c.r = trees[t + 10];
      _c.g = trees[t + 11];
      _c.b = trees[t + 12];

      if (conifer) {
        const crown = near ? this.conifersNear : this.conifersFar;
        const ci = near ? acc.ncN : acc.ncF;

        // Trunks only under near crowns: past 2.4 km a trunk is under a pixel
        // tall (PERF-05).
        if (near) {
          _p.set(x, y - 0.25, z);
          _s.set(thick, trunkH, thick);
          _m.compose(_p, _q, _s);
          this.trunks.setMatrixAt(acc.tn++, _m);
        }

        _p.set(x, crownY, z);
        _s.set(crownW, crownH, crownW);
        _m.compose(_p, _q, _s);
        crown.setMatrixAt(ci, _m);
        crown.setColorAt(ci, _c);
        if (near) acc.ncN++;
        else acc.ncF++;
        acc.nc++;
      } else {
        const crown = near ? this.leavesNear : this.leavesFar;
        const bi = near ? acc.nbN : acc.nbF;

        if (near) {
          _p.set(x, y - 0.3, z);
          _s.set(thick, trunkH, thick);
          _m.compose(_p, _q, _s);
          this.trunks.setMatrixAt(acc.tn++, _m);
        }

        _p.set(x, crownY, z);
        _s.set(crownW, crownH, crownW);
        _m.compose(_p, _q, _s);
        crown.setMatrixAt(bi, _m);
        crown.setColorAt(bi, _c);
        if (near) acc.nbN++;
        else acc.nbF++;
        acc.nb++;
      }
      acc.n++;
    }
    return true;
  }
}
