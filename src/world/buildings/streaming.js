import { CUSTOM_KINDS, CUSTOM_PALETTE, CUSTOM_SETTLEMENT_ID, CUSTOM_SETTLEMENT_RADIUS, LARGE_SETTLEMENT_MIN_SIZE, LJAJ_RUNWAY_HALF_LENGTH_M, LJAJ_RUNWAY_HALF_WIDTH_M, SPATIAL_CELL_SIZE, cellKey } from './constants.js';
import { clamp, hash2 } from '../noise.js';
import { settlementsNear } from '../settlements.js';
import { getCustomAirports, terrainHeight } from '../terrain.js';
import * as THREE from 'three';

// Settlement streaming, ground-height cache and LOD selection methods for BuildingSystem.
export class BuildingStreamingMethods {
  // -------------------------------------------------------------------------
  // Baked real-world city (OSM)
  // -------------------------------------------------------------------------
  /**
   * Swap the procedural city for a baked real-world building set.
   *
   * Accepts both legacy 7-element tuples `[x, z, w, d, h, rot, kindCode]` and
   * compact binary 10-element tuples
   * `[x, z, w, d, h, rot, kindCode, roofCode, tier, colorSeed]`.
   * Builds a 1 km spatial chunk index so 50k+ buildings stream in O(visible).
   *
   * Passing `null` (or an empty list) reverts cleanly to procedural cities.
   *
   * @param {Array<number[]>|null} rawList
   * @param {Array|null} urbanZones optional town/village ground footprints
   * @returns {object|null} the virtual settlement, or null when reverting
   */
  setCustomBuildings(rawList, urbanZones = null) {
    if (!Array.isArray(rawList) || rawList.length === 0) {
      this.customSettlement = null;
      this._needsRebuild = true;
      return null;
    }

    // Prepare runway exclusion strips for every active custom airport (in
    // addition to the fixed LJAJ strip at the DEM centre).
    const customAps = getCustomAirports();
    const apStrips = [];
    if (Array.isArray(customAps)) {
      for (const ap of customAps) {
        if (!ap || !Number.isFinite(ap.x) || !Number.isFinite(ap.z)) continue;
        const rad = ((Number(ap.heading) || 0) * Math.PI) / 180;
        const halfLen = (Number(ap.length) || 1600) * 0.5 + 80;
        const halfWid = Math.max((Number(ap.width) || 36) * 1.5, 65);
        apStrips.push({
          x: ap.x,
          z: ap.z,
          dirX: Math.sin(rad),
          dirZ: -Math.cos(rad),
          halfLen,
          halfWid,
        });
      }
    }

    const buildings = [];
    const cells = new Map();
    for (const item of rawList) {
      if (!Array.isArray(item) || item.length < 7) continue;
      const x = Number(item[0]);
      const z = Number(item[1]);
      const w = Number(item[2]);
      const d = Number(item[3]);
      const h = Number(item[4]);
      const rot = Number(item[5]);
      if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(rot)) continue;
      if (!(w > 0) || !(d > 0) || !(h > 0)) continue;
      // When no custom airport list is installed (headless unit tests), keep
      // the fallback LJAJ runway-strip exclusion at the DEM centre; when real
      // custom airports ARE active, exclude along each airport's exact runway
      // and apron footprint so downtown Ajdovščina is never clipped.
      if (apStrips.length === 0) {
        if (Math.abs(x) < LJAJ_RUNWAY_HALF_LENGTH_M && Math.abs(z) < LJAJ_RUNWAY_HALF_WIDTH_M) continue;
      } else {
        let onRunway = false;
        for (let ai = 0; ai < apStrips.length; ai++) {
          const st = apStrips[ai];
          const dx = x - st.x;
          const dz = z - st.z;
          const along = dx * st.dirX + dz * st.dirZ;
          const across = -dx * st.dirZ + dz * st.dirX;
          if (Math.abs(along) < st.halfLen && Math.abs(across) < st.halfWid) {
            onRunway = true;
            break;
          }
        }
        if (onRunway) continue;
      }

      const kindCode = Math.floor(Number(item[6])) | 0;
      const kind = CUSTOM_KINDS[kindCode] || 'house';
      const palette = CUSTOM_PALETTE[kind] || CUSTOM_PALETTE.house;

      const area = w * d;
      let roofCode;
      if (item.length >= 8 && Number.isFinite(Number(item[7]))) {
        roofCode = Math.floor(Number(item[7])) | 0;
      } else if (kind === 'church') roofCode = 4;
      else if (kind === 'industrial') roofCode = 3;
      else if (kind === 'tower' || (kind === 'apartment' && h >= 14)) roofCode = 2;
      else roofCode = 0;

      let tier;
      if (item.length >= 9 && Number.isFinite(Number(item[8]))) {
        tier = clamp(Math.floor(Number(item[8])) | 0, 0, 2);
      } else if (kind === 'church' || kind === 'tower' || h >= 12 || area >= 320) {
        tier = 2;
      } else if (kind === 'shed' || area < 55) {
        tier = 0;
      } else {
        tier = 1;
      }

      const colorSeed = item.length >= 10 && Number.isFinite(Number(item[9]))
        ? (Math.floor(Number(item[9])) & 255)
        : Math.floor(hash2(Math.round(x), Math.round(z), 0x51ed270b) * 256);

      const b = {
        x,
        z,
        w,
        d,
        h,
        rot,
        kind,
        roofCode,
        tier,
        colorSeed,
        color: palette[colorSeed % palette.length],
      };
      buildings.push(b);

      const cx = Math.floor(x / SPATIAL_CELL_SIZE);
      const cz = Math.floor(z / SPATIAL_CELL_SIZE);
      const ck = cellKey(cx, cz);
      let bucket = cells.get(ck);
      if (!bucket) {
        bucket = [];
        cells.set(ck, bucket);
      }
      bucket.push(b);
    }

    const zones = [];
    if (Array.isArray(urbanZones)) {
      for (let i = 0; i < urbanZones.length; i++) {
        const zItem = urbanZones[i];
        if (!zItem) continue;
        const zx = Array.isArray(zItem) ? Number(zItem[0]) : Number(zItem.x);
        const zz = Array.isArray(zItem) ? Number(zItem[1]) : Number(zItem.z);
        const zr = Array.isArray(zItem) ? Number(zItem[2]) : Number(zItem.radius ?? zItem.r);
        const zd = Array.isArray(zItem) ? Number(zItem[3] ?? 1) : Number(zItem.density ?? 1);
        if (!Number.isFinite(zx) || !Number.isFinite(zz) || !(zr > 20)) continue;
        zones.push({
          id: `uz:${i}`,
          x: zx,
          z: zz,
          radius: Math.min(zr * 0.72, 280),
          density: Number.isFinite(zd) ? zd : 1,
        });
      }
    }

    this.customSettlement = {
      id: CUSTOM_SETTLEMENT_ID,
      type: 'metro',
      name: 'Vipava Valley',
      x: 0,
      z: 0,
      // Reach every baked building: the bake area is configurable (140 km
      // square around LJAJ for Grado - Ljubljana - Alps - Rijeka), so the
      // 100 km-era constant is only the floor.
      radius: buildings.reduce(
        (r, b) => Math.max(r, Math.hypot(b.x, b.z) + 500),
        CUSTOM_SETTLEMENT_RADIUS,
      ),
      population: buildings.length * 3,
      buildings,
      cells,
      urbanZones: zones,
      roads: [],
    };
    this._fpIndex = null;
    this._matchFootprintLooks();
    this._needsRebuild = true;
    return this.customSettlement;
  }

  /**
   * Install the baked town street centre lines (parseStreetsBinary output).
   * They are drawn as real-width ribbons near the camera; `null` removes them.
   * The terrain's paved SDF paint must fade out over the same radius, which the
   * caller sets with terrain.setStreetMeshRange(STREET_MESH_RANGE) or 0.
   *
   * @param {{tiles: Array, tileSize: number, originX: number, originZ: number}|null} parsed
   */
  setCustomStreets(parsed) {
    const valid = parsed && Array.isArray(parsed.tiles) && parsed.tiles.length > 0
      && parsed.tileSize > 0;
    this.customStreets = valid ? parsed : null;
    // Force a ribbon rebuild on the next rebuild pass (and drop the old set).
    this._customStreetX = undefined;
    this._customStreetZ = undefined;
    this._needsRebuild = true;
    return this.customStreets;
  }

  /** Iterate buildings of `s` overlapping the square `(cx ± r, cz ± r)`. */
  _buildingsInBox(s, cx, cz, r) {
    if (!s.cells) return s.buildings;
    const x0 = Math.floor((cx - r) / SPATIAL_CELL_SIZE);
    const x1 = Math.floor((cx + r) / SPATIAL_CELL_SIZE);
    const z0 = Math.floor((cz - r) / SPATIAL_CELL_SIZE);
    const z1 = Math.floor((cz + r) / SPATIAL_CELL_SIZE);
    const out = [];
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const bucket = s.cells.get(cellKey(ix, iz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) out.push(bucket[i]);
      }
    }
    return out;
  }

  /**
   * Settlements visible in the query circle, with the baked OSM city swapped in.
   * While it is active the real-world theater owns the whole map: no invented
   * procedural grid is returned at any distance, because the baked DEM/ortho
   * (and the live Terrarium stream) now covers coasts, sea and far terrain that
   * the procedural site cache once treated as dry land.
   */
  _settlementsNear(x, z, radius) {
    const custom = this.customSettlement;
    if (!custom) return settlementsNear(x, z, radius);

    const dx = custom.x - x;
    const dz = custom.z - z;
    const reach = radius + custom.radius;
    return dx * dx + dz * dz <= reach * reach ? [custom] : [];
  }

  /**
   * Drop cached building ground elevations so rebuild() re-samples edited
   * terrain. Called after a height stroke, undo, import or reset.
   */
  invalidateGroundCache() {
    this._groundCache = new WeakMap();
    this._lastX = Infinity;
    this._lastZ = Infinity;
  }

  // -------------------------------------------------------------------------
  // Grounding cache: 5-point rotated corners + center + terrain-LOD sag margin.
  // -------------------------------------------------------------------------
  _ground(b) {
    let g = this._groundCache.get(b);
    if (g) return g;
    const c = Math.cos(b.rot);
    const s = Math.sin(b.rot);
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    // Exact Three.js Euler(0, rot, 0) world transform:
    //   wx = x + su * cos(rot) + sv * sin(rot)
    //   wz = z - su * sin(rot) + sv * cos(rot)
    const h0 = terrainHeight(b.x - hw * c - hd * s, b.z + hw * s - hd * c);
    const h1 = terrainHeight(b.x + hw * c - hd * s, b.z - hw * s - hd * c);
    const h2 = terrainHeight(b.x - hw * c + hd * s, b.z + hw * s + hd * c);
    const h3 = terrainHeight(b.x + hw * c + hd * s, b.z - hw * s + hd * c);
    const centerH = terrainHeight(b.x, b.z);

    let lo = h0;
    if (h1 < lo) lo = h1;
    if (h2 < lo) lo = h2;
    if (h3 < lo) lo = h3;
    if (centerH < lo) lo = centerH;

    let hi = h0;
    if (h1 > hi) hi = h1;
    if (h2 > hi) hi = h2;
    if (h3 > hi) hi = h3;
    if (centerH > hi) hi = centerH;

    const avgCorner = (h0 + h1 + h2 + h3) * 0.25;
    const curvMargin = Math.abs(centerH - avgCorner) * 1.5;
    const slopeRelief = hi - lo;
    const plinthDepth = Math.max(6.0, Math.min(36.0, 4.5 + slopeRelief * 0.55 + curvMargin * 2.0));

    let floorY;
    if (slopeRelief <= 3.0) {
      floorY = lo + slopeRelief * 0.35;
    } else {
      floorY = Math.max(centerH, hi - Math.min(b.h * 0.45, 3.2));
    }
    // Guarantee the roof is never buried below the uphill corner (even for
    // short sheds on steep terrain) while keeping habitable walls proportional.
    const minRoofClear = Math.min(b.h * 0.72, 1.8);
    if (floorY + b.h < hi + minRoofClear) {
      floorY = hi + minRoofClear - b.h;
    }
    if (floorY < lo) floorY = lo;

    const plinthBase = lo - plinthDepth;
    g = {
      base: plinthBase,
      floorY,
      top: floorY + b.h,
      ground: lo,
      hi,
      relief: slopeRelief,
    };
    this._groundCache.set(b, g);
    return g;
  }

  // -------------------------------------------------------------------------
  // Per-building distance streaming for the big baked OSM city
  // -------------------------------------------------------------------------
  /**
   * Buildings of `s` that should be drawn from the current camera position.
   *
   * Uses the 1 km spatial cell index when present (`O(visible cells)` instead
   * of scanning 50k+ buildings). Returns buildings within `radius` capped to
   * the nearest `budget`.
   *
   * @param {object} s settlement
   * @param {number} camX
   * @param {number} camZ
   * @param {number} radius stream radius in metres
   * @param {number} budget remaining instance slots
   * @returns {Array} buildings to instance
   */
  _streamBuildings(s, camX, camZ, radius, budget) {
    if (s.id !== CUSTOM_SETTLEMENT_ID && !(s.radius > LARGE_SETTLEMENT_MIN_SIZE)) {
      return s.buildings;
    }
    if (!(budget > 0)) return [];

    const r2 = radius * radius;
    const picks = [];
    if (s.cells) {
      const x0 = Math.floor((camX - radius) / SPATIAL_CELL_SIZE);
      const x1 = Math.floor((camX + radius) / SPATIAL_CELL_SIZE);
      const z0 = Math.floor((camZ - radius) / SPATIAL_CELL_SIZE);
      const z1 = Math.floor((camZ + radius) / SPATIAL_CELL_SIZE);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const bucket = s.cells.get(cellKey(ix, iz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const b = bucket[i];
            const dx = b.x - camX;
            const dz = b.z - camZ;
            const d2 = dx * dx + dz * dz;
            if (d2 > r2) continue;
            picks.push({ b, d2 });
          }
        }
      }
    } else {
      for (const b of s.buildings) {
        const dx = b.x - camX;
        const dz = b.z - camZ;
        const d2 = dx * dx + dz * dz;
        if (d2 > r2) continue;
        picks.push({ b, d2 });
      }
    }
    if (picks.length > budget) {
      picks.sort((a, b) => a.d2 - b.d2);
      picks.length = budget;
    }
    const out = new Array(picks.length);
    for (let i = 0; i < picks.length; i++) out[i] = picks[i].b;
    return out;
  }

  /**
   * 4-tier LOD-filtered spatial streaming for rebuild().
   * Filters buildings by `(dist, b.tier)` right inside the spatial cell loop so
   * hidden distant sheds/houses never consume budget or sort time.
   */
  _streamBuildingsLOD(s, camX, camZ, rClose, rMid, rFar, budget) {
    if (!(budget > 0)) return [];
    const rClose2 = rClose * rClose;
    const rMid2 = rMid * rMid;
    const rFar2 = rFar * rFar;

    const nearPicks = [];
    const farPicks = [];
    const visit = (b) => {
      const dx = b.x - camX;
      const dz = b.z - camZ;
      const d2 = dx * dx + dz * dz;
      if (d2 > rFar2) return;
      const bTier = b.tier !== undefined ? b.tier
        : (b.kind === 'tower' || b.kind === 'church' || b.h >= 12 || b.w * b.d >= 320
          ? 2 : (b.kind === 'shed' || b.w * b.d < 55 ? 0 : 1));
      if (d2 <= rClose2) {
        nearPicks.push({ b, d2, lodLevel: 0 });
      } else if (d2 <= rMid2) {
        if (bTier < 1) return;
        nearPicks.push({ b, d2, lodLevel: 1 });
      } else {
        if (bTier < 2) return;
        farPicks.push({ b, d2, lodLevel: 2 });
      }
    };

    if (s.cells) {
      const x0 = Math.floor((camX - rFar) / SPATIAL_CELL_SIZE);
      const x1 = Math.floor((camX + rFar) / SPATIAL_CELL_SIZE);
      const z0 = Math.floor((camZ - rFar) / SPATIAL_CELL_SIZE);
      const z1 = Math.floor((camZ + rFar) / SPATIAL_CELL_SIZE);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const bucket = s.cells.get(cellKey(ix, iz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) visit(bucket[i]);
        }
      }
    } else {
      for (let i = 0; i < s.buildings.length; i++) visit(s.buildings[i]);
    }

    // Always reserve a skyline slice (up to 10% of budget) for Tier 2 far
    // prominent buildings so distant towns/churches never vanish when flying
    // over a dense valley city like Nova Gorica / Gorizia.
    const farReserve = farPicks.length > 0
      ? Math.min(farPicks.length, Math.max(200, Math.floor(budget * 0.10)))
      : 0;
    if (farPicks.length > farReserve) {
      farPicks.sort((a, b) => a.d2 - b.d2);
      farPicks.length = farReserve;
    }
    // Account for multi-box close silhouettes (~1.55 boxes/building on average)
    // so the far skyline entries always fit inside the remaining instance slots.
    // Always sort nearPicks nearest-first so close buildings next to the camera
    // are emitted before distant ones and never dropped when approaching limit.
    const nearBudget = Math.max(0, Math.floor((budget - farReserve) * 0.68));
    if (nearPicks.length > 1) nearPicks.sort((a, b) => a.d2 - b.d2);
    if (nearPicks.length > nearBudget) nearPicks.length = nearBudget;
    // Emit far skyline landmarks first so close chimneys never starve them.
    if (farPicks.length === 0) return nearPicks;
    if (nearPicks.length === 0) return farPicks;
    return farPicks.concat(nearPicks);
  }

  _ensureGround(s) {
    if (this.grounds.has(s.id)) return this.grounds.get(s.id);
    const geo = new THREE.CircleGeometry(s.radius * 1.14, 36);
    geo.rotateX(-Math.PI / 2);
    const baseY = terrainHeight(s.x, s.z);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const wx = s.x + pos.getX(i);
      const wz = s.z + pos.getZ(i);
      pos.setY(i, terrainHeight(wx, wz) - baseY + 0.16);
    }
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.groundMaterial);
    mesh.position.set(s.x, baseY, s.z);
    mesh.renderOrder = 1;
    this.scene.add(mesh);
    this.grounds.set(s.id, mesh);
    return mesh;
  }
}
