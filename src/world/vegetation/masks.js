// Water / road / river / sea exclusion masks and the blocked-stem test, as VegetationSystem methods.
// Split from vegetation.js (pure move, no behaviour change).

import { clamp } from '../noise.js';
import { RIVER_MIN_WIDTH_M, RIVER_WATER_STEP_M, ROAD_CROWN_MARGIN, ROAD_MIN_WIDTH_M, ROAD_SHOULDER_MARGIN, SEA_MASK_ALPHA, WATER_BANK_MARGIN, WATER_GRID_CELL, WATER_SHORE_MARGIN } from './constants.js';
import { _nearRing, _rasterOut, _roadPolyline, _segDist2, cellKey, makeRaster, pointInRing, sampleRaster } from './raster.js';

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
}
