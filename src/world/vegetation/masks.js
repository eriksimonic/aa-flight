// Water / road / river / sea exclusion masks and the blocked-stem test, as VegetationSystem methods.
// Split from vegetation.js (pure move, no behaviour change).

import { clamp, hash2, smoothstep } from '../noise.js';
import { RIVER_MIN_WIDTH_M, RIVER_WATER_STEP_M, ROAD_CROWN_MARGIN, ROAD_MIN_WIDTH_M, ROAD_SHOULDER_MARGIN, SEA_MASK_ALPHA, VEG_CELL, WATER_BANK_MARGIN, WATER_GRID_CELL, WATER_SHORE_MARGIN } from './constants.js';
import { _nearRing, _rasterOut, _roadPolyline, _segDist2, cellKey, makeRaster, pointInRing, sampleRaster } from './raster.js';

// ---------------------------------------------------------------------------
// Land-use density (baked OSM landuse map, installed by setLanduse()).
// ---------------------------------------------------------------------------

/** Dominant land-cover class of one texel (see luClassOfTexel). */
export const LU_NONE = 0;
export const LU_FOREST = 1;
export const LU_SCRUB = 2;
export const LU_MEADOW = 3;
export const LU_FARM = 4;
export const LU_ORCHARD = 5;
export const LU_VINE = 6;
export const LU_URBAN = 7;
export const LU_ROCK = 8;

/** Neighbour-presence bits gathered by luProbeBits(). */
export const LU_BIT_FOREST = 1;
export const LU_BIT_SCRUB = 2;
export const LU_BIT_MEADOW = 4;
export const LU_BIT_FIELD = 8;
export const LU_BIT_URBAN = 16;
export const LU_BIT_ROCK = 32;
const LU_BIT_WOODY_OR_MEADOW = LU_BIT_FOREST | LU_BIT_SCRUB | LU_BIT_MEADOW;
const LU_BIT_NON_WOODY = LU_BIT_MEADOW | LU_BIT_FIELD | LU_BIT_URBAN | LU_BIT_ROCK;
const LU_BIT_OF = [0, LU_BIT_FOREST, LU_BIT_SCRUB, LU_BIT_MEADOW, LU_BIT_FIELD,
  LU_BIT_FIELD, LU_BIT_FIELD, LU_BIT_URBAN, LU_BIT_ROCK];

/** Stem kinds: which crown size / species block the emitter uses. */
export const K_FOREST = 0;
export const K_SCRUB = 1;
export const K_ORCHARD = 2;
export const K_GARDEN = 3;
export const K_HEDGE = 4;
/** Broadleaf height as [base, span] metres per stem kind (K_FOREST is the legacy range). */
export const LU_BROAD_HEIGHT = [[6.5, 10.5], [3.5, 2.0], [4.2, 1.0], [5.5, 3.0], [6.0, 3.5]];

/**
 * Distance (m) of the 8 neighbour probes that detect a land-use boundary: one
 * HD texel (19.5 m), so only stems hugging a boundary see it. Larger values
 * mark most of a small valley parcel as "edge" and turn fields into hedges.
 */
export const LU_EDGE_M = 20;
/** Orchard lattice pitch (m) and the parcel block that sets its row angle. */
export const LU_ORCHARD_SPACING_M = 11;
export const LU_PARCEL_M = 210;

const LU_DIR_X = [1, 0.7071, 0, -0.7071, -1, -0.7071, 0, 0.7071];
const LU_DIR_Z = [0, 0.7071, 1, 0.7071, 0, -0.7071, -1, -0.7071];

/**
 * Class of one RGBA texel. Channels are exclusive inside one channel and
 * overlap across channels, so the woody / urban channels win over cultivation:
 * A urban > G forest (255) > G scrub (160) > B rock/sand > R cultivation ramp
 * (64 meadow, 128 farmland, 192 orchard, 255 vineyard).
 */
export function luClassOfTexel(d, i) {
  if (d[i + 3] >= 128) return LU_URBAN;
  if (d[i + 1] >= 224) return LU_FOREST;
  if (d[i + 1] >= 96) return LU_SCRUB;
  if (d[i + 2] >= 96) return LU_ROCK;
  const r = d[i];
  if (r >= 224) return LU_VINE;
  if (r >= 160) return LU_ORCHARD;
  if (r >= 96) return LU_FARM;
  if (r >= 32) return LU_MEADOW;
  return LU_NONE;
}

/** Validate one land-use spec and precompute its world -> texel scale. */
export function makeLanduseTier(spec) {
  if (!spec || typeof spec !== 'object') return null;
  const w = spec.width | 0;
  const h = spec.height | 0;
  const data = spec.data;
  if (!(w > 1) || !(h > 1) || !data || data.length < w * h * 4) return null;
  const xMin = Number(spec.xMin);
  const xMax = Number(spec.xMax);
  const zMin = Number(spec.zMin);
  const zMax = Number(spec.zMax);
  if (!(xMax > xMin) || !(zMax > zMin)) return null;
  return {
    w, h, data, xMin, xMax, zMin, zMax,
    invX: w / (xMax - xMin),
    invZ: h / (zMax - zMin),
  };
}

/**
 * Orchard lattice nodes inside one `cell`-metre cell (centred on baseX/baseZ),
 * as a flat [x0, z0, x1, z1, ...] list. The lattice is rotated by a per-parcel
 * hash angle (210 m blocks, like the terrain shader's cultivation rows) and is
 * global, so neighbouring cells of one parcel meet on the same rows.
 */
export function luOrchardNodes(baseX, baseZ, cell) {
  const S = LU_ORCHARD_SPACING_M;
  const th = (hash2(Math.floor(baseX / LU_PARCEL_M), Math.floor(baseZ / LU_PARCEL_M), 7313) - 0.5) * 2.4;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const ic = Math.round((baseX * c + baseZ * s) / S);
  const jc = Math.round((-baseX * s + baseZ * c) / S);
  const R = Math.ceil((cell * 0.75) / S) + 1;
  const half = cell * 0.5;
  const out = [];
  for (let i = ic - R; i <= ic + R; i++) {
    for (let j = jc - R; j <= jc + R; j++) {
      const x = (i * c - j * s) * S;
      const z = (i * s + j * c) * S;
      if (x < baseX - half || x >= baseX + half || z < baseZ - half || z >= baseZ + half) continue;
      out.push(x, z);
    }
  }
  return out;
}

export class VegetationMaskMethods {
  /**
   * Install (or clear) the baked OSM water extract used to keep trees out of
   * every lake bed and river channel. Headless-safe: tolerates `null`, missing
   * keys, malformed rings and non-finite coordinates.
   *
   * The mask is a 500 m spatial hash:
   *   * lake/water polygons -- AABB + point-in-polygon, plus a 6 m shoreline
   *     ring measured by exact point-to-edge distance;
   *   * river polylines -- subdivided every ~200 m and indexed per segment
   *     with `halfWidth + 6 m` reach.
   *
   * Installing new data invalidates the deterministic cell cache, so a rebuild
   * re-samples forests against the new shoreline.
   */
  setWaterData(data) {
    // Same extract identity: keep the built mask and the forest cache (the
    // terrain-edit re-ground passes this exact object repeatedly).
    if (data === this._waterData && (data === null || this._waterGrid !== null)) return this;

    this.clearCellCache();
    this._waterData = null;
    this._waterGrid = null;
    this._epochWater = null;
    this._waterStats = null;
    if (!data || typeof data !== 'object') return this;

    const grid = new Map();
    const register = (minX, maxX, minZ, maxZ, entry) => {
      const cx0 = Math.floor(minX / WATER_GRID_CELL);
      const cx1 = Math.floor(maxX / WATER_GRID_CELL);
      const cz0 = Math.floor(minZ / WATER_GRID_CELL);
      const cz1 = Math.floor(maxZ / WATER_GRID_CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cellKey(cx, cz);
          const list = grid.get(key);
          if (list) list.push(entry);
          else grid.set(key, [entry]);
        }
      }
    };

    // -- Lake / water polygons ------------------------------------------
    const lakes = Array.isArray(data.lakes) ? data.lakes : [];
    let lakeCount = 0;
    for (const raw of lakes) {
      if (!Array.isArray(raw) || raw.length < 3) continue;
      const pts = [];
      let ok = true;
      for (const p of raw) {
        if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
          ok = false;
          break;
        }
        pts.push([p[0], p[1]]);
      }
      if (!ok) continue;
      if (pts.length > 3) {
        const a = pts[0];
        const b = pts[pts.length - 1];
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) pts.pop();
      }
      if (pts.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [x, z] of pts) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const entry = {
        pts,
        minX: minX - WATER_SHORE_MARGIN,
        maxX: maxX + WATER_SHORE_MARGIN,
        minZ: minZ - WATER_SHORE_MARGIN,
        maxZ: maxZ + WATER_SHORE_MARGIN,
      };
      register(entry.minX, entry.maxX, entry.minZ, entry.maxZ, entry);
      lakeCount++;
    }

    // -- River centrelines ----------------------------------------------
    const rivers = Array.isArray(data.rivers) ? data.rivers : [];
    let riverSegments = 0;
    for (const river of rivers) {
      if (!river || !Array.isArray(river.pts) || river.pts.length < 2) continue;
      const halfWidth = Math.max(1.5, (Number.isFinite(river.w) ? river.w : 15) * 0.5)
        + WATER_SHORE_MARGIN;
      const reach = halfWidth;
      const pts = river.pts;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (!Array.isArray(a) || !Array.isArray(b)) continue;
        if (!Number.isFinite(a[0]) || !Number.isFinite(a[1])
            || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) continue;
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!(segLen > 1e-6)) continue;
        // Subdivide long OSM ways so each micro-segment only touches the cells
        // it actually crosses (a 40 km straight reach must not register its
        // whole bounding box in thousands of cells).
        const pieces = Math.max(1, Math.ceil(segLen / RIVER_WATER_STEP_M));
        for (let k = 0; k < pieces; k++) {
          const t0 = k / pieces;
          const t1 = (k + 1) / pieces;
          const ax = a[0] + (b[0] - a[0]) * t0;
          const az = a[1] + (b[1] - a[1]) * t0;
          const bx = a[0] + (b[0] - a[0]) * t1;
          const bz = a[1] + (b[1] - a[1]) * t1;
          if (Math.hypot(bx - ax, bz - az) < 1e-6) continue;
          const entry = { ax, az, bx, bz, reach };
          register(
            Math.min(ax, bx) - reach, Math.max(ax, bx) + reach,
            Math.min(az, bz) - reach, Math.max(az, bz) + reach,
            entry,
          );
          riverSegments++;
        }
      }
    }

    if (lakeCount === 0 && riverSegments === 0) return this;
    this._waterData = data;
    this._waterGrid = grid;
    this._epochWater = data;
    this._waterStats = { lakes: lakeCount, riverSegments };
    return this;
  }

  /**
   * True when (x, z) is inside (or within the 6 m shore margin of) any river,
   * lake or reservoir in the installed water extract. Always false when no
   * data is installed.
   */
  isWater(x, z) {
    const grid = this._waterGrid;
    if (!grid) return false;
    const list = grid.get(cellKey(
      Math.floor(x / WATER_GRID_CELL), Math.floor(z / WATER_GRID_CELL)));
    if (!list) return false;

    for (let k = 0; k < list.length; k++) {
      const e = list[k];
      if (x < e.minX || x > e.maxX || z < e.minZ || z > e.maxZ) continue;

      if (!e.pts) {
        // River micro-segment: exact squared point-to-segment distance.
        const dx = e.bx - e.ax;
        const dz = e.bz - e.az;
        const l2 = dx * dx + dz * dz;
        const t = clamp(((x - e.ax) * dx + (z - e.az) * dz) / (l2 || 1), 0, 1);
        const ex = x - (e.ax + t * dx);
        const ez = z - (e.az + t * dz);
        if (ex * ex + ez * ez <= e.reach * e.reach) return true;
        continue;
      }

      if (pointInRing(x, z, e.pts)) return true;
      if (_nearRing(x, z, e.pts)) return true;
    }
    return false;
  }

  /**
   * Install the baked OSM road network used to keep 3D trees off every
   * carriageway and its shoulder. Accepts the raw extract (`{ roads: [...] }`),
   * a bare roads array, or `RoadNetwork`-style polylines
   * (`{ width | w, points | pts }`). Headless-safe: tolerates null, missing
   * keys, malformed polylines and non-finite coordinates.
   *
   * The index is the same 500 m spatial hash used for water: each way is cut
   * into ~200 m micro-segments and every segment is registered with
   * `halfWidth + 4.5 m + crown radius` reach, so `isRoad()` only visits the
   * handful of segments crossing the queried cell.
   */
  setRoadData(data) {
    const src = data || null;
    if (src === this._roadData) return this;

    this.clearCellCache();
    this._roadData = null;
    this._roadGrid = null;
    this._roadStats = null;
    this._epochRoad = src;
    if (!src) return this;

    const roads = Array.isArray(src) ? src : (Array.isArray(src.roads) ? src.roads : null);
    if (!roads || roads.length === 0) return this;

    const grid = new Map();
    const register = (minX, maxX, minZ, maxZ, entry) => {
      const cx0 = Math.floor(minX / WATER_GRID_CELL);
      const cx1 = Math.floor(maxX / WATER_GRID_CELL);
      const cz0 = Math.floor(minZ / WATER_GRID_CELL);
      const cz1 = Math.floor(maxZ / WATER_GRID_CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cellKey(cx, cz);
          const list = grid.get(key);
          if (list) list.push(entry);
          else grid.set(key, [entry]);
        }
      }
    };

    const baseReach = ROAD_SHOULDER_MARGIN + ROAD_CROWN_MARGIN;
    let wayCount = 0;
    let segmentCount = 0;
    for (let r = 0; r < roads.length; r++) {
      const road = roads[r];
      if (!road || typeof road !== 'object') continue;
      const pts = _roadPolyline(road);
      if (!pts) continue;
      const rawW = Number.isFinite(road.w) ? road.w : road.width;
      const width = Number.isFinite(rawW) ? Math.max(2, rawW) : 9;
      const half = width * 0.5;
      const reach = half + baseReach;
      wayCount++;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!(segLen > 1e-6)) continue;
        const pieces = Math.max(1, Math.ceil(segLen / RIVER_WATER_STEP_M));
        for (let k = 0; k < pieces; k++) {
          const t0 = k / pieces;
          const t1 = (k + 1) / pieces;
          const ax = a[0] + (b[0] - a[0]) * t0;
          const az = a[1] + (b[1] - a[1]) * t0;
          const bx = a[0] + (b[0] - a[0]) * t1;
          const bz = a[1] + (b[1] - a[1]) * t1;
          if (Math.hypot(bx - ax, bz - az) < 1e-6) continue;
          const entry = {
            ax,
            az,
            bx,
            bz,
            half,
            minX: Math.min(ax, bx) - reach,
            maxX: Math.max(ax, bx) + reach,
            minZ: Math.min(az, bz) - reach,
            maxZ: Math.max(az, bz) + reach,
          };
          register(entry.minX, entry.maxX, entry.minZ, entry.maxZ, entry);
          segmentCount++;
        }
      }
    }

    if (segmentCount === 0) return this;
    this._roadData = src;
    this._roadGrid = grid;
    this._roadStats = { ways: wayCount, segments: segmentCount };
    return this;
  }

  /**
   * Install the baked CPU-side exclusion rasters from `vipava_roads_sdf*.png`,
   * `vipava_rivers_sdf*.png` and `vipava_sea.png` (see
   * `loadVipavaSurfaceMasks()` in dem.js). Each SDF spec is
   * `{ width, height, xMin, xMax, zMin, zMax, sdfRangeM, widthMaxM, sdfMode,
   * data }` with two interleaved bytes per texel (`r` distance, `a` width); the
   * road R channel is the signed distance to the asphalt edge
   * (`sdfMode: 'signedEdge'`, 0.5 == edge; `'unsigned'` legacy bakes carry a
   * distance to the centreline), the river R channel signed (0.5 = bank); the
   * sea mask spec is
   * `{ width, height, xMin..., data }` with one alpha byte per texel. Extra
   * tiers are allowed; the smallest box (the HD inset) wins, matching the
   * terrain shader.
   *
   * Headless-safe: plain typed arrays only, no Image / canvas / document.
   */
  setBakedMasks(masks) {
    if (masks === this._bakedMasks) return this;
    this.clearCellCache();
    this._bakedMasks = null;
    this._roadSdfs = [];
    this._riverSdfs = [];
    this._seaMask = null;
    this._epochMasks = masks || null;
    if (!masks || typeof masks !== 'object') return this;

    const push = (list, spec, kind) => {
      const mode = spec && spec.sdfMode;
      const sdfMode = kind === 'road'
        // Roads bake a signed edge distance; a legacy spec is still decoded as
        // the unsigned centreline field, an explicit signed cross-track one as
        // that. An absent mode keeps the old unsigned default.
        ? (mode === 'signedEdge' || mode === 'signedCrossTrack'
          ? mode
          : 'unsigned')
        : 'signedCrossTrack';
      const ras = makeRaster(spec, {
        sdfRangeM: Number.isFinite(spec && spec.sdfRangeM)
          ? spec.sdfRangeM
          : (kind === 'road' ? 60 : 120),
        widthMaxM: Number.isFinite(spec && spec.widthMaxM) ? spec.widthMaxM : (kind === 'road' ? 32 : 80),
        sdfMode,
      });
      if (ras) list.push(ras);
    };
    const each = (value, fn) => {
      if (Array.isArray(value)) {
        for (const spec of value) fn(spec);
      } else if (value) {
        fn(value);
      }
    };
    each(masks.roads, (spec) => push(this._roadSdfs, spec, 'road'));
    each(masks.rivers, (spec) => push(this._riverSdfs, spec, 'river'));
    this._seaMask = makeRaster(masks.sea, {});
    // Finest (smallest world box) tier first: the HD inset is authoritative
    // inside its box exactly like the shader's HD/regional hand-over.
    const area = (r) => (r.xMax - r.xMin) * (r.zMax - r.zMin);
    this._roadSdfs.sort((a, b) => area(a) - area(b));
    this._riverSdfs.sort((a, b) => area(a) - area(b));
    return this;
  }

  /**
   * True when (x, z) is on (or within `ROAD_SHOULDER_MARGIN + extra` metres of)
   * a baked road centreline. `extra` is the tree's crown radius, so a canopy
   * can never hang over the asphalt.
   */
  isRoad(x, z, extra = 0) {
    const margin = ROAD_SHOULDER_MARGIN + (extra > 0 ? extra : 0);

    const grid = this._roadGrid;
    if (grid) {
      const list = grid.get(cellKey(
        Math.floor(x / WATER_GRID_CELL), Math.floor(z / WATER_GRID_CELL)));
      if (list) {
        for (let k = 0; k < list.length; k++) {
          const e = list[k];
          if (x < e.minX || x > e.maxX || z < e.minZ || z > e.maxZ) continue;
          const reach = e.half + margin;
          if (_segDist2(x, z, e.ax, e.az, e.bx, e.bz) <= reach * reach) return true;
        }
      }
    }

    const sdfs = this._roadSdfs;
    for (let k = 0; k < sdfs.length; k++) {
      const ras = sdfs[k];
      if (x < ras.xMin || x > ras.xMax || z < ras.zMin || z > ras.zMax) continue;
      if (!sampleRaster(ras, x, z, _rasterOut)) continue;
      const halfW = (_rasterOut.a / 255) * ras.widthMaxM * 0.5;
      // Neutral texel (no baked carriageway here): this tier is authoritative.
      if (halfW * 2 < ROAD_MIN_WIDTH_M) return false;
      const rNorm = _rasterOut.r / 255;
      if (ras.sdfMode === 'signedEdge') {
        // Signed distance to the asphalt EDGE (0.5 == edge): negative on the
        // carriageway, positive on the shoulder / land. One comparison covers
        // the asphalt and the 4.5 m + crown margin outside it.
        const edgeDistM = (rNorm - 0.5) * ras.rangeM2;
        return edgeDistM <= margin;
      }
      // Legacy fields carry a distance from the CENTRELINE: unsigned (R = 0 at
      // the centreline) or signed cross-track (R = 0.5 there), so the
      // carriageway half width is still needed to reach the edge.
      const distM = ras.sdfMode === 'unsigned'
        ? rNorm * ras.rangeM
        : Math.abs((rNorm - 0.5) * ras.rangeM2);
      return distM <= halfW + margin;
    }
    return false;
  }

  /**
   * True when (x, z) is in (or within `WATER_BANK_MARGIN` of) a baked river /
   * lake channel from `vipava_rivers_sdf*.png`. The SDF is negative inside the
   * water and zero at the bank, so the test is `sdf <= bankMargin`.
   */
  isRiver(x, z) {
    const sdfs = this._riverSdfs;
    for (let k = 0; k < sdfs.length; k++) {
      const ras = sdfs[k];
      if (x < ras.xMin || x > ras.xMax || z < ras.zMin || z > ras.zMax) continue;
      if (!sampleRaster(ras, x, z, _rasterOut)) continue;
      const widthM = (_rasterOut.a / 255) * ras.widthMaxM;
      if (widthM < RIVER_MIN_WIDTH_M) return false; // no baked water here
      const d = (_rasterOut.r / 255 - 0.5) * ras.rangeM2;
      return d <= WATER_BANK_MARGIN;
    }
    return false;
  }

  /** True when (x, z) falls on an active baked sea-mask texel. */
  isSea(x, z) {
    const ras = this._seaMask;
    if (!ras) return false;
    if (x < ras.xMin || x > ras.xMax || z < ras.zMin || z > ras.zMax) return false;
    if (!sampleRaster(ras, x, z, _rasterOut)) return false;
    return _rasterOut.a >= SEA_MASK_ALPHA;
  }

  /**
   * Combined strict exclusion for one stem. `crownR` widens the road margin so
   * no crown overhangs asphalt; the water mask mirrors water.js's
   * point-in-polygon / half-width rules, and the baked rasters catch features
   * missing from the vector extract (and the sea).
   */
  _isBlocked(x, z, crownR) {
    if ((this._roadGrid || this._roadSdfs.length) && this.isRoad(x, z, crownR)) return true;
    if (this._waterGrid && this.isWater(x, z)) return true;
    if (this._riverSdfs.length && this.isRiver(x, z)) return true;
    if (this._seaMask && this.isSea(x, z)) return true;
    return false;
  }

  /**
   * Install (or clear) the baked OSM land-use map: `{ tiers: [spec, ...] }` from
   * loadVipavaLanduse() (a bare spec is accepted too). The smallest box (the HD
   * inset) is authoritative inside its extent, the regional tier covers the
   * rest. With no map installed, tree placement keeps the legacy noise density.
   */
  setLanduse(data) {
    const src = data || null;
    if (src === (this._landuseSrc ?? null)) return this;
    this.clearCellCache();
    this._landuseSrc = src;
    this._landuseTiers = null;
    if (!src || typeof src !== 'object') return this;
    const specs = Array.isArray(src.tiers) ? src.tiers : [src];
    const tiers = [];
    for (const spec of specs) {
      const t = makeLanduseTier(spec);
      if (t) tiers.push(t);
    }
    if (!tiers.length) return this;
    tiers.sort((a, b) => (a.xMax - a.xMin) * (a.zMax - a.zMin)
      - (b.xMax - b.xMin) * (b.zMax - b.zMin));
    this._landuseTiers = tiers;
    return this;
  }

  /** True when a land-use map is installed (cheap gate for the emitter). */
  _hasLanduse() {
    return !!this._landuseTiers;
  }

  /** Nearest-texel land-use class at (x, z); LU_NONE outside every tier. */
  _luClassAt(x, z) {
    const tiers = this._landuseTiers;
    if (!tiers) return LU_NONE;
    for (let k = 0; k < tiers.length; k++) {
      const t = tiers[k];
      if (x < t.xMin || x >= t.xMax || z < t.zMin || z >= t.zMax) continue;
      const i = clamp(Math.floor((x - t.xMin) * t.invX), 0, t.w - 1);
      const j = clamp(Math.floor((z - t.zMin) * t.invZ), 0, t.h - 1);
      return luClassOfTexel(t.data, (j * t.w + i) * 4);
    }
    return LU_NONE;
  }

  /** Union of neighbour class bits over 8 probes at `dist` metres around (x, z). */
  _luProbeBits(x, z, dist) {
    let bits = 0;
    for (let k = 0; k < 8; k++) {
      bits |= LU_BIT_OF[this._luClassAt(x + LU_DIR_X[k] * dist, z + LU_DIR_Z[k] * dist)];
    }
    return bits;
  }

  /**
   * Acceptance gate of one cell (deterministic on the cell, compared against a
   * cell hash). Woody and urban cells always walk; a field or meadow cell walks
   * at half rate only when woody or meadow land lies within one cell, so the
   * tree lines along boundaries exist and pure fields stay empty. Unmapped
   * cells keep the legacy noise gate.
   */
  _luCellGate(x, z, cls, legacyGate) {
    switch (cls) {
      case LU_NONE: return legacyGate;
      case LU_FOREST:
      case LU_SCRUB:
      case LU_URBAN:
      case LU_ORCHARD:
        return 1;
      case LU_MEADOW:
      case LU_FARM:
      case LU_VINE:
        return (this._luProbeBits(x, z, VEG_CELL) & LU_BIT_WOODY_OR_MEADOW) ? 0.5 : 0;
      default:
        return 0;
    }
  }

  /**
   * Per-stem land-use rule. Returns a K_* stem kind, or -1 to reject.
   *   * forest/wood: full density, grove noise thins it by up to 30 %; at a
   *     boundary with open land the stem is accepted at half rate (soft edge);
   *   * scrub: sparse (25 %);
   *   * orchard: lattice node accepted at 75 % (only on orchard texels when
   *     `lattice` is set, so a node never turns into a forest tree);
   *   * urban: garden tree at 90 % (the cell itself carries 12-17 stems);
   *   * meadow beside forest and farmland / vineyard beside woody or meadow
   *     land: sparse hedgerow / tree-line stems (6-10 %, within one texel);
   *   * rock, sand: never.
   * An unmapped stem (LU_NONE) takes the legacy broadleaf rule.
   */
  _luStemKind(x, z, grove, rng, lattice) {
    const cls = this._luClassAt(x, z);
    if (lattice && cls !== LU_ORCHARD) return -1;
    switch (cls) {
      case LU_NONE:
        return K_FOREST;
      case LU_FOREST: {
        const soft = (this._luProbeBits(x, z, LU_EDGE_M) & LU_BIT_NON_WOODY) !== 0;
        const p = soft ? 0.5 : 0.72 + 0.28 * smoothstep(0.3, 0.7, grove);
        return rng() < p ? K_FOREST : -1;
      }
      case LU_SCRUB:
        return rng() < 0.25 ? K_SCRUB : -1;
      case LU_ORCHARD:
        return rng() < 0.75 ? K_ORCHARD : -1;
      case LU_URBAN:
        return rng() < 0.9 ? K_GARDEN : -1;
      case LU_MEADOW:
        if ((this._luProbeBits(x, z, LU_EDGE_M) & LU_BIT_FOREST) && rng() < 0.08) return K_HEDGE;
        return -1;
      case LU_FARM:
      case LU_VINE: {
        const bits = this._luProbeBits(x, z, LU_EDGE_M);
        const p = cls === LU_VINE ? 0.06 : 0.1;
        if ((bits & LU_BIT_WOODY_OR_MEADOW) && rng() < p) return K_HEDGE;
        return -1;
      }
      default:
        return -1;
    }
  }
}
