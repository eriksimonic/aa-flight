import { CUSTOM_SETTLEMENT_ID, LARGE_SETTLEMENT_RADIUS, LOD_THRESHOLDS, PLINTH_STONE, ROOF_INDUSTRIAL, ROOF_SLATE, ROOF_TAUPE, ROOF_TERRACOTTA, SHADOW_NEAR_R, STREET_MESH_MARGIN, STREET_MESH_RANGE, STREET_MESH_REBUILD_M, STREET_LAMP_RANGE, STREET_LAMP_SPACING, STREET_LIT_MIN_BUILDINGS, STREET_RANGE, STREET_REBUILD_DIST, _c, _e, _m, _p, _q, _s, buildingKey } from './constants.js';
import { buildStreetRibbonData } from './street_ribbons.js';
import { HOUSE_LIGHT_RANGE } from './house_lights.js';
import { shade } from './util.js';
import { clamp, hash2 } from '../noise.js';
import { terrainHeight } from '../terrain.js';
import * as THREE from 'three';

const srgbByteToLinear = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

// Instanced rebuild, silhouette and street-ribbon methods for BuildingSystem.
export class BuildingRebuildMethods {
  // -------------------------------------------------------------------------
  // Rebuild the visible set around the camera
  // -------------------------------------------------------------------------
  rebuild(camera) {
    if (!this.scene || !camera) return;
    const camX = camera.position.x;
    const camZ = camera.position.z;
    const alt = Math.max(0, camera.position.y);

    const lodCfg = LOD_THRESHOLDS[this.preset.name] || LOD_THRESHOLDS.medium;
    const altBoost = Math.min(alt * 0.3, 600);
    const rClose = lodCfg.close + altBoost * 0.5;
    const rMid = lodCfg.mid + altBoost;
    const rFar = clamp(lodCfg.far + alt * 2.5, lodCfg.far, Math.max(lodCfg.far + 4000, 28000));

    // Synchronize smooth shader dissolve radius across walls, plinths and roofs.
    for (const mat of [this.material, this.plinthMaterial, this.roofMaterial]) {
      if (mat && mat.uniforms && mat.uniforms.uCullDist) {
        mat.uniforms.uCullDist.value = rFar;
      }
    }

    const baseRadius = this.preset.buildingRadius || 8000;
    const queryRadius = this.customSettlement
      ? rFar
      : clamp(baseRadius + alt * 5, baseRadius, LARGE_SETTLEMENT_RADIUS);
    const settlements = this._settlementsNear(camX, camZ, queryRadius);
    this._groundUse.clear();
    for (const s of settlements) {
      if (s.id === CUSTOM_SETTLEMENT_ID) {
        // Real OSM towns: drape subtle urban ground patches for the nearest
        // clustered urban zones so mid/far towns stay legible from cruise alt.
        const uzList = s.urbanZones;
        if (Array.isArray(uzList) && uzList.length > 0) {
          const uzRange2 = (rFar + 1200) * (rFar + 1200);
          const nearZones = [];
          for (let i = 0; i < uzList.length; i++) {
            const uz = uzList[i];
            const dx = uz.x - camX;
            const dz = uz.z - camZ;
            const d2 = dx * dx + dz * dz;
            if (d2 <= uzRange2) nearZones.push({ uz, d2 });
          }
          if (nearZones.length > 42) {
            nearZones.sort((a, b) => a.d2 - b.d2);
            nearZones.length = 42;
          }
          for (let i = 0; i < nearZones.length; i++) {
            const uz = nearZones[i].uz;
            this._ensureGround(uz);
            this._groundUse.add(uz.id);
          }
        }
        continue;
      }
      if (s.type === 'metro' || s.type === 'town') {
        this._ensureGround(s);
        this._groundUse.add(s.id);
      }
    }
    for (const [id, mesh] of this.grounds) {
      if (this._groundUse.has(id)) continue;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      this.grounds.delete(id);
    }

    let n = 0;
    let pn = 0;
    let gn = 0;
    let hn = 0;
    let rn = 0;
    let ln = 0;
    let lodClose = 0;
    let lodMid = 0;
    let lodFar = 0;
    let colorDirty = false;
    let plinthColorDirty = false;
    let gableColorDirty = false;
    let hipColorDirty = false;
    let ruinColorDirty = false;

    const meshCap = this.mesh ? this.mesh.instanceMatrix.count : 0;
    const limit = Math.min(this.preset.buildingLimit || 16000, meshCap);
    const plinthLimit = this.plinthMesh ? this.plinthMesh.instanceMatrix.count : 0;
    const gableLimit = this.gableRoofMesh ? this.gableRoofMesh.instanceMatrix.count : 0;
    const hipLimit = this.hipRoofMesh ? this.hipRoofMesh.instanceMatrix.count : 0;
    const ruinLimit = this.ruinMesh ? this.ruinMesh.instanceMatrix.count : 0;
    const lightLimit = this.lightMesh.instanceMatrix.count;

    // Glazing flag of the building being written (1 only for glazed footprints).
    let curGlass = 0;
    // Linear roof albedo of the building being written (r < 0: none matched).
    let curRoofR = -1, curRoofG = -1, curRoofB = -1;
    const addBox = (x, baseY, z, w, h, d, rot, color, tiltX = 0, tiltZ = 0) => {
      if (n >= limit || !(h > 0) || !(w > 0) || !(d > 0)) return false;
      _p.set(x, baseY, z);
      _e.set(tiltX, rot || 0, tiltZ);
      _q.setFromEuler(_e);
      _s.set(w, h, d);
      _m.compose(_p, _q, _s);
      this.mesh.setMatrixAt(n, _m);
      _c.setHex(color).convertSRGBToLinear();
      this.mesh.setColorAt(n, _c);
      if (this._glassAttr) this._glassAttr.setX(n, curGlass);
      if (this._roofAttr) this._roofAttr.setXYZ(n, curRoofR, curRoofG, curRoofB);
      n++;
      colorDirty = true;
      return true;
    };

    const addPlinth = (x, baseY, z, w, h, d, rot, color) => {
      if (pn >= plinthLimit || !(h > 0) || !(w > 0) || !(d > 0)) return false;
      _p.set(x, baseY, z);
      _e.set(0, rot || 0, 0);
      _q.setFromEuler(_e);
      _s.set(w, h, d);
      _m.compose(_p, _q, _s);
      this.plinthMesh.setMatrixAt(pn, _m);
      _c.setHex(color).convertSRGBToLinear();
      this.plinthMesh.setColorAt(pn, _c);
      pn++;
      plinthColorDirty = true;
      return true;
    };

    const addGableRoof = (x, baseY, z, w, rise, d, rot, color) => {
      if (gn >= gableLimit || !(rise > 0) || !(w > 0) || !(d > 0)) return false;
      // Orient ridge along the longer horizontal footprint axis.
      const wide = w > d;
      const rw = (wide ? d : w) * 1.06;
      const rd = (wide ? w : d) * 1.06;
      const rRot = (rot || 0) + (wide ? Math.PI * 0.5 : 0);
      _p.set(x, baseY, z);
      _e.set(0, rRot, 0);
      _q.setFromEuler(_e);
      _s.set(rw, rise, rd);
      _m.compose(_p, _q, _s);
      this.gableRoofMesh.setMatrixAt(gn, _m);
      _c.setHex(color).convertSRGBToLinear();
      this.gableRoofMesh.setColorAt(gn, _c);
      gn++;
      gableColorDirty = true;
      return true;
    };

    const addHipRoof = (x, baseY, z, w, rise, d, rot, color, overhang = 1.06) => {
      if (hn >= hipLimit || !(rise > 0) || !(w > 0) || !(d > 0)) return false;
      _p.set(x, baseY, z);
      _e.set(0, rot || 0, 0);
      _q.setFromEuler(_e);
      _s.set(w * overhang, rise, d * overhang);
      _m.compose(_p, _q, _s);
      this.hipRoofMesh.setMatrixAt(hn, _m);
      _c.setHex(color).convertSRGBToLinear();
      this.hipRoofMesh.setColorAt(hn, _c);
      hn++;
      hipColorDirty = true;
      return true;
    };

    // Ruin pieces go to their own instanced mesh (matrix + colour buffers are
    // independent, so they never disturb the standing-building instancing).
    const addRuinBox = (x, baseY, z, w, h, d, rot, color, tiltX = 0, tiltZ = 0) => {
      if (rn >= ruinLimit || !(h > 0) || !(w > 0) || !(d > 0)) return false;
      _p.set(x, baseY, z);
      _e.set(tiltX, rot || 0, tiltZ);
      _q.setFromEuler(_e);
      _s.set(w, h, d);
      _m.compose(_p, _q, _s);
      this.ruinMesh.setMatrixAt(rn, _m);
      _c.setHex(color).convertSRGBToLinear();
      this.ruinMesh.setColorAt(rn, _c);
      rn++;
      ruinColorDirty = true;
      return true;
    };

    const builders = { addBox, addPlinth, addGableRoof, addHipRoof };

    // Stream every candidate once, keeping the per-settlement chunk so the
    // buildings can be written in two passes: the near ring first, then the
    // rest (PERF-11). The near ring is exactly the set the layer-1 shadow
    // proxies draw, and they read it as a prefix of the shared buffer.
    const chunks = [];
    let streamed = 0;
    for (const s of settlements) {
      if (streamed >= limit) break;
      const stream = this._streamBuildingsLOD(s, camX, camZ, rClose, rMid, rFar, limit - streamed);
      if (stream.length === 0) continue;
      chunks.push({ s, stream });
      streamed += stream.length;
    }

    const writeBuilding = (s, b, lodLevel) => {
      if (n >= limit) return;
      // Real OSM footprints replace the box while they are streamed in around
      // the camera. A destroyed or collapsing box keeps its ruin / collapse
      // piece, and the footprints under it are hidden instead.
      const fp = this.footprintCity;
      if (fp) {
        const bKey = buildingKey(s, b);
        if (this.destroyed.has(bKey) || this.collapsing.has(bKey)) fp.suppressBox(b);
        else if (fp.isCovered(b.x, b.z)) return;
      }
      const g = this._ground(b);
      // g.ground is the minimum elevation across the center and all four
      // rotated footprint corners. Anything truly stranded in deep open water
      // is rejected outright (no warehouse standing in the middle of the bay).
      if (!Number.isFinite(g.ground) || g.ground < -2.2) return;

      // Shallow waterfront (Monfalcone shipyard/port piers, Trieste docks,
      // Marina Julia boathouses right on the coast): keep the real OSM
      // building instead of deleting it, and raise it onto an explicit stone/
      // concrete harbour quay that rises out of the sea to a dry deck.
      // `g` itself is never mutated: `_groundCache` stays canonical for the
      // grounding audit, so all placement overrides live in a local copy.
      let placeG = g;
      if (g.ground < 0.35) {
        const quayY = Math.max(g.floorY, 0.85);
        addPlinth(b.x, -5.5, b.z, b.w + 4.0, quayY - (-5.5), b.d + 4.0, b.rot, 0x8a877d);
        placeG = { ...g, floorY: quayY, top: quayY + b.h, base: -5.5 };
      }

      const key = buildingKey(s, b);
      if (this.destroyed.has(key)) {
        // Permanent multi-piece ruin: jagged wall stubs, tilted slabs and a
        // scorched debris core where the tower used to be. Rubble rests on the
        // quay deck, not on the seabed, so waterfront ruins stay visible.
        this._addRuin(addRuinBox, b, { ...placeG, base: placeG.floorY });
        return;
      }
      // Mid-collapse blocks are drawn by the dedicated collapse pool, so the
      // city rebuild neither re-instances them nor touches their animation.
      if (this.collapsing.has(key)) return;
      if (lodLevel === 0) lodClose++;
      else if (lodLevel === 1) lodMid++;
      else lodFar++;

      // Partially strafed blocks darken toward char as their HP drains.
      let tint = 1;
      const hp = this.buildingHp.get(key);
      if (hp !== undefined) {
        const ratio = clamp(hp / this._hpFor(b), 0, 1);
        tint = 0.58 + 0.42 * ratio;
      }
      curGlass = b.glass ? 1 : 0;
      if (b.fpMatched && b.roofColor !== undefined) {
        // True linear albedo (one sRGB decode), the same value the footprint LOD
        // renders; the box wall path's setHex().convertSRGBToLinear() decodes
        // twice and would crush a 0.12 roof to ~0.013 (near black).
        const rh = tint >= 0.999 ? b.roofColor : shade(b.roofColor, tint);
        curRoofR = srgbByteToLinear((rh >> 16) & 255);
        curRoofG = srgbByteToLinear((rh >> 8) & 255);
        curRoofB = srgbByteToLinear(rh & 255);
      } else {
        curRoofR = curRoofG = curRoofB = -1;
      }
      this._addSilhouette(builders, b, placeG, lodLevel, tint);
    };

    const shadowR2 = SHADOW_NEAR_R * SHADOW_NEAR_R;

    // Pass 1: buildings close enough to land inside the sun shadow box.
    for (let ci = 0; ci < chunks.length; ci++) {
      const { s, stream } = chunks[ci];
      for (let i = 0; i < stream.length; i++) {
        const item = stream[i];
        const b = item.b;
        const dx = b.x - camX;
        const dz = b.z - camZ;
        if (dx * dx + dz * dz > shadowR2) continue;
        writeBuilding(s, b, item.lodLevel);
      }
    }
    const nearN = n;
    const nearPN = pn;
    const nearGN = gn;
    const nearHN = hn;

    // Pass 2: everything beyond the shadow ring (drawn, but casting nothing).
    for (let ci = 0; ci < chunks.length; ci++) {
      const { s, stream } = chunks[ci];
      for (let i = 0; i < stream.length; i++) {
        const item = stream[i];
        const b = item.b;
        const dx = b.x - camX;
        const dz = b.z - camZ;
        if (dx * dx + dz * dz <= shadowR2) continue;
        writeBuilding(s, b, item.lodLevel);
      }
    }

    // The proxies share the main instance buffers, so the shadow-pass geometry
    // is just this prefix. Nothing else needs uploading for them.
    if (this.shadowMesh) this.shadowMesh.count = nearN;
    if (this.plinthShadowMesh) this.plinthShadowMesh.count = nearPN;
    if (this.gableRoofShadowMesh) this.gableRoofShadowMesh.count = nearGN;
    if (this.hipRoofShadowMesh) this.hipRoofShadowMesh.count = nearHN;

    this.mesh.count = n;
    this._uploadInstances('mesh', this.mesh, n, colorDirty);
    if (this._glassAttr) {
      this._glassAttr.clearUpdateRanges();
      this._glassAttr.addUpdateRange(0, n);
      this._glassAttr.needsUpdate = true;
    }
    if (this._roofAttr) {
      this._roofAttr.clearUpdateRanges();
      this._roofAttr.addUpdateRange(0, n * 3);
      this._roofAttr.needsUpdate = true;
    }

    this.plinthMesh.count = pn;
    this._uploadInstances('plinth', this.plinthMesh, pn, plinthColorDirty);

    this.gableRoofMesh.count = gn;
    this._uploadInstances('gable', this.gableRoofMesh, gn, gableColorDirty);

    this.hipRoofMesh.count = hn;
    this._uploadInstances('hip', this.hipRoofMesh, hn, hipColorDirty);

    this.ruinMesh.count = rn;
    this._uploadInstances('ruin', this.ruinMesh, rn, ruinColorDirty);

    // Streets: one ribbon mesh for every settlement road in range. Distant
    // roads are sub-pixel, so they are culled, and the ribbon is only rebuilt
    // when the camera has moved far enough to matter (it is expensive).
    let roadCount = 0;
    if (this.preset.roadDetail) {
      const streets = [];
      for (const s of settlements) {
        const sdx = s.x - camX;
        const sdz = s.z - camZ;
        const reach = STREET_RANGE + s.radius;
        if (sdx * sdx + sdz * sdz > reach * reach) continue;
        for (const r of s.roads) streets.push(r);
      }
      roadCount = streets.length;
      const hasRibbon = !!this.roadMesh.geometry.attributes.position;
      const mdx = camX - (this._streetX ?? Infinity);
      const mdz = camZ - (this._streetZ ?? Infinity);
      if (!hasRibbon || mdx * mdx + mdz * mdz > STREET_REBUILD_DIST * STREET_REBUILD_DIST) {
        this._rebuildStreetRibbons(streets);
        this._streetX = camX;
        this._streetZ = camZ;
      }
      for (const r of streets) {
        const dx = r.x2 - r.x1;
        const dz = r.z2 - r.z1;
        const len = Math.hypot(dx, dz);
        if (len < 40) continue;
        const count = Math.floor(len / 170);
        for (let k = 0; k < count && ln < lightLimit; k++) {
          const t = (k + 0.5) / count;
          const mx = r.x1 + dx * t;
          const mz = r.z1 + dz * t;
          const side = (k % 2 === 0) ? 1 : -1;
          const nx = -dz / len;
          const nz = dx / len;
          const lx = mx + nx * (r.width * 0.5 + 4.5) * side;
          const lz = mz + nz * (r.width * 0.5 + 4.5) * side;
          // Never float a lamp post out over open water.
          const ly = terrainHeight(lx, lz);
          if (!Number.isFinite(ly) || ly < 0.25) continue;
          _p.set(lx, ly + 6.2, lz);
          _e.set(0, 0, 0);
          _q.setFromEuler(_e);
          _s.set(1.4, 1.4, 1.4);
          _m.compose(_p, _q, _s);
          this.lightMesh.setMatrixAt(ln++, _m);
        }
      }
    } else {
      this.roadMesh.visible = false;
    }
    this._updateCustomStreets(camX, camZ);

    this.lightMesh.count = ln;
    this._uploadInstances('light', this.lightMesh, ln);
    this.houseLights?.rebuild(this, camX, camZ, Math.min(rMid, HOUSE_LIGHT_RANGE));

    if (this._cratersDirty) this._rebuildCraters();

    this._lastX = camX;
    this._lastZ = camZ;
    this._lastAlt = camera.position.y;
    this._needsRebuild = false;
    this.stats.buildings = n;
    this.stats.roads = roadCount;
    this.stats.settlements = settlements.length;
    this.stats.lights = ln;
    this.stats.destroyed = this.destroyed.size + this.collapsing.size;
    this.stats.craters = this.craters.length;
    this.stats.ruins = rn;
    this.stats.lod = {
      close: lodClose,
      mid: lodMid,
      far: lodFar,
      roofs: gn + hn,
      plinths: pn,
    };
  }

  // Authentic Primorska / Karst architecture per kind & LOD tier:
  //   - windowless Karst stone foundation plinth from g.base to g.floorY + 0.35
  //   - habitable walls from g.floorY to g.top
  //   - 3D pitched terracotta/slate gable & hip roofs + church campaniles
  //   - close-range rooftop details (chimneys, clerestories, penthouses)
  _addSilhouette(builders, b, g, lodLevel = 0, tint = 1) {
    const { addBox, addPlinth, addGableRoof, addHipRoof } = builders;
    const base = g.base;
    const floorY = g.floorY;
    const top = g.top;
    const wallH = Math.max(1.0, top - floorY);
    const seed = b.colorSeed !== undefined
      ? b.colorSeed
      : (Math.floor(hash2(Math.round(b.x), Math.round(b.z), 0x51ed270b) * 256) & 255);

    const body = tint >= 0.999 ? b.color : shade(b.color, tint);
    const plinthRaw = PLINTH_STONE[seed % PLINTH_STONE.length];
    const plinthCol = tint >= 0.999 ? plinthRaw : shade(plinthRaw, tint);
    const plinthH = Math.max(0.5, floorY + 0.35 - base);

    // Every building rests on a windowless stone retaining plinth extending
    // well below the lowest footprint corner (eliminates floating & wall stretch).
    addPlinth(b.x, base, b.z, b.w * 1.03, plinthH, b.d * 1.03, b.rot, plinthCol);

    const roofCode = b.roofCode !== undefined ? b.roofCode
      : (b.kind === 'church' ? 4
        : b.kind === 'industrial' ? 3
          : b.kind === 'tower' ? 2
            : (b.kind === 'apartment' && b.h >= 14 ? 2 : 0));

    const minSpan = Math.min(b.w, b.d);
    const maxSpan = Math.max(b.w, b.d);
    // Natural regional mix: ~58% weathered sun-baked clay/terracotta,
    // ~26% muted taupe/grey-brown tiles, ~16% dark slate.
    const roofRoll = seed % 19;
    // A footprint match sets the shared roof colour; otherwise the seeded palette.
    const roofRaw = b.roofColor !== undefined ? b.roofColor : roofRoll < 11
      ? ROOF_TERRACOTTA[seed % ROOF_TERRACOTTA.length]
      : roofRoll < 16
        ? ROOF_TAUPE[seed % ROOF_TAUPE.length]
        : ROOF_SLATE[seed % ROOF_SLATE.length];
    const roofCol = tint >= 0.999 ? roofRaw : shade(roofRaw, tint);

    switch (b.kind) {
      case 'church': {
        // Karst limestone nave + terracotta gable roof + slender white
        // campanile bell tower with a pointed pyramidal spire.
        const naveH = wallH * 0.72;
        const naveTop = floorY + naveH;
        addBox(b.x, floorY, b.z, b.w, naveH, b.d, b.rot, body);
        const naveRise = Math.min(8.5, Math.max(2.0, minSpan * 0.32));
        addGableRoof(b.x, naveTop - 0.1, b.z, b.w, naveRise, b.d, b.rot, roofCol);

        // Campanile at one end of the nave's long axis (exact +rot world offset).
        const campW = clamp(minSpan * 0.34, 3.2, 6.8);
        const campH = wallH * (1.35 + (seed % 31) * 0.01);
        const wide = b.w >= b.d;
        const lx = wide ? -b.w * 0.42 : 0;
        const lz = wide ? 0 : -b.d * 0.42;
        const c = Math.cos(b.rot);
        const s = Math.sin(b.rot);
        const tx = b.x + lx * c + lz * s;
        const tz = b.z - lx * s + lz * c;

        addPlinth(tx, base, tz, campW * 1.12, plinthH, campW * 1.12, b.rot, plinthCol);
        addBox(tx, floorY, tz, campW, campH, campW, b.rot, body);
        const spireH = clamp(campW * 1.55, 4.5, 11.5);
        addHipRoof(tx, floorY + campH - 0.1, tz, campW, spireH, campW, b.rot, roofCol, 1.08);
        break;
      }
      case 'tower': {
        const podiumH = Math.min(wallH * 0.16, Math.max(2, wallH - 2));
        addBox(b.x, floorY, b.z, b.w * 1.08, podiumH, b.d * 1.08, b.rot, body);
        addBox(b.x, floorY + podiumH, b.z, b.w, wallH - podiumH, b.d, b.rot, body);
        if (lodLevel <= 1) {
          const crownH = Math.min(12, Math.max(2.5, wallH * 0.12));
          const cw = b.w * 0.72;
          const cd = b.d * 0.72;
          addBox(b.x, top, b.z, cw, crownH, cd, b.rot, body);
          addBox(b.x, top + crownH, b.z, cw * 0.34, 2.6, cd * 0.34, b.rot + 0.2, 0x545a5c);
          if (b.h > 75) {
            addBox(b.x, top + crownH + 2.6, b.z, 0.8, Math.min(14, b.h * 0.1), 0.8, b.rot, 0x6b7072);
          }
        }
        break;
      }
      case 'apartment': {
        addBox(b.x, floorY, b.z, b.w, wallH, b.d, b.rot, body);
        if (roofCode === 1) {
          const rise = Math.min(4.8, Math.max(1.4, minSpan * 0.16));
          addHipRoof(b.x, top - 0.1, b.z, b.w, rise, b.d, b.rot, roofCol);
        } else if (roofCode === 0) {
          const rise = Math.min(5.0, Math.max(1.4, minSpan * 0.18));
          addGableRoof(b.x, top - 0.1, b.z, b.w, rise, b.d, b.rot, roofCol);
        } else if (lodLevel <= 1) {
          // Flat parapet & rooftop mechanical penthouse.
          addBox(b.x, top, b.z, b.w * 0.82, Math.min(2.2, Math.max(1, wallH * 0.05)), b.d * 0.82, b.rot, shade(body, 0.85));
        }
        break;
      }
      case 'industrial': {
        addBox(b.x, floorY, b.z, b.w, wallH, b.d, b.rot, body);
        if (b.fpMatched && roofCode === 2) {
          // Footprint says flat: parapet cap like the footprint LOD, no gable.
          addBox(b.x, top, b.z, b.w * 0.92, 0.6, b.d * 0.92, b.rot, roofCol);
          break;
        }
        const indRaw = ROOF_INDUSTRIAL[seed % ROOF_INDUSTRIAL.length];
        const indRoof = tint >= 0.999 ? indRaw : shade(indRaw, tint);
        const rise = Math.min(5.5, Math.max(1.1, minSpan * 0.14));
        addGableRoof(b.x, top - 0.1, b.z, b.w, rise, b.d, b.rot, indRoof);
        if (lodLevel === 0 && maxSpan >= 16) {
          // Clerestory roof monitor along the hall ridge at close range.
          const wide = b.w > b.d;
          addBox(
            b.x, top + rise * 0.72, b.z,
            wide ? b.w * 0.65 : b.w * 0.24,
            1.4,
            wide ? b.d * 0.24 : b.d * 0.65,
            b.rot, 0x6f736e,
          );
        }
        break;
      }
      case 'shed': {
        addBox(b.x, floorY, b.z, b.w, wallH, b.d, b.rot, body);
        const shedRoofRaw = (seed & 3) === 0 ? ROOF_INDUSTRIAL[seed % ROOF_INDUSTRIAL.length] : roofRaw;
        const shedRoof = tint >= 0.999 ? shedRoofRaw : shade(shedRoofRaw, tint);
        const rise = Math.min(2.6, Math.max(0.7, minSpan * 0.24));
        addGableRoof(b.x, top - 0.08, b.z, b.w, rise, b.d, b.rot, shedRoof);
        break;
      }
      default: {
        // Primorska / Vipava house: warm stucco walls + pitched terracotta
        // gable (or hipped) roof + close-range terracotta chimney.
        addBox(b.x, floorY, b.z, b.w, wallH, b.d, b.rot, body);
        const rise = Math.min(5.2, Math.max(1.2, minSpan * (0.28 + (seed % 11) * 0.01)));
        if (roofCode === 1) {
          addHipRoof(b.x, top - 0.1, b.z, b.w, rise, b.d, b.rot, roofCol);
        } else if (roofCode === 2) {
          addBox(b.x, top, b.z, b.w * 0.9, 0.9, b.d * 0.9, b.rot, b.fpMatched ? roofCol : shade(body, 0.78));
        } else {
          addGableRoof(b.x, top - 0.1, b.z, b.w, rise, b.d, b.rot, roofCol);
        }
        if (lodLevel === 0 && roofCode !== 2 && minSpan >= 5.5) {
          // Small rooftop chimney protruding on one side of the ridge.
          const c = Math.cos(b.rot);
          const s = Math.sin(b.rot);
          const ox = ((seed & 1) ? 0.18 : -0.18) * b.w;
          const oz = ((seed & 2) ? 0.18 : -0.18) * b.d;
          addBox(
            b.x + ox * c + oz * s,
            top + rise * 0.55,
            b.z - ox * s + oz * c,
            0.75, Math.max(1.1, rise * 0.55), 0.75,
            b.rot, 0xb8866e,
          );
        }
      }
    }
  }

  // Mark only the live prefix of an instanced pool for upload (PERF-06).
  // `instanceMatrix.needsUpdate = true` on its own streams the entire
  // allocation, so a rebuild that drew 2,500 hip roofs still pushed all 13,000
  // matrices. The used range is `count * itemSize` (16 floats per instance
  // matrix, 3 per instance colour), and a pool that is empty now and was empty
  // on the previous upload is skipped completely.
  _uploadInstances(key, mesh, count, colorDirty = false) {
    if (!mesh) return;
    const prev = this._prevCounts[key] || 0;
    this._prevCounts[key] = count;
    if (count <= 0 && prev <= 0) return;

    const mat = mesh.instanceMatrix;
    if (mat) {
      mat.clearUpdateRanges();
      mat.addUpdateRange(0, Math.max(0, count) * 16);
      mat.needsUpdate = true;
    }
    if (colorDirty && mesh.instanceColor) {
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, Math.max(0, count) * 3);
      mesh.instanceColor.needsUpdate = true;
    }
  }

  _rebuildStreetRibbons(streets, mesh = this.roadMesh, lift = undefined, taper = 0, lane = undefined) {
    const data = buildStreetRibbonData(streets, terrainHeight,
      { ...(lift === undefined ? {} : { lift }), taper, ...(lane === undefined ? {} : { lane }) });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    if (data.lits) geo.setAttribute('aLit', new THREE.BufferAttribute(data.lits, 1));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere();
    mesh.geometry.dispose();
    mesh.geometry = geo;
    mesh.visible = data.segmentCount > 0;
    if (mesh === this.roadMesh) this.stats.streetSegments = data.segmentCount;
    return data.segmentCount;
  }

  /**
   * Real-width 3D ribbons for the baked town streets (FSTR centre lines).
   * Rebuilt when the camera has moved STREET_MESH_REBUILD_M since the last build;
   * the set covers STREET_MESH_RANGE + STREET_MESH_MARGIN around that point.
   * Paved streets go to `customRoadMesh`, unpaved ones to `customGravelMesh`.
   */
  _updateCustomStreets(camX, camZ) {
    if (!this.customRoadMesh || !this.customGravelMesh) return;
    if (!this.customStreets) {
      this.customRoadMesh.visible = false;
      this.customGravelMesh.visible = false;
      if (this.streetLampMesh) this.streetLampMesh.count = 0;
      this._customStreetX = undefined;
      this._customStreetZ = undefined;
      this.stats.customStreets = 0;
      return;
    }
    const mdx = camX - (this._customStreetX ?? Infinity);
    const mdz = camZ - (this._customStreetZ ?? Infinity);
    if (mdx * mdx + mdz * mdz <= STREET_MESH_REBUILD_M * STREET_MESH_REBUILD_M) return;

    const { paved, gravel } = this._gatherCustomStreets(camX, camZ, STREET_MESH_RANGE + STREET_MESH_MARGIN);
    this._rebuildStreetRibbons(paved, this.customRoadMesh, 0.34, 0, STREET_LAMP_SPACING);
    this._placeStreetLamps(paved, camX, camZ);
    this._rebuildStreetRibbons(gravel, this.customGravelMesh, 0.30, 3.0);
    this._customStreetX = camX;
    this._customStreetZ = camZ;
    this.stats.customStreets = paved.length + gravel.length;
  }

  /**
   * Collect `{x1, z1, x2, z2, width}` segments of the baked streets within
   * `range` metres of (camX, camZ). Tiles are culled by their rectangle first.
   */
  _gatherCustomStreets(camX, camZ, range) {
    const paved = [];
    const gravel = [];
    const cs = this.customStreets;
    const r2 = range * range;
    const size = cs.tileSize;
    for (const tile of cs.tiles) {
      const x0 = cs.originX + tile.tx * size;
      const z0 = cs.originZ + tile.tz * size;
      const ddx = Math.max(x0 - camX, 0, camX - (x0 + size));
      const ddz = Math.max(z0 - camZ, 0, camZ - (z0 + size));
      if (ddx * ddx + ddz * ddz > r2) continue;
      for (const way of tile.ways) {
        const pts = way.pts;
        const out = way.unpaved ? gravel : paved;
        let s0 = 0;
        for (let i = 0; i + 3 < pts.length; i += 2) {
          const x1 = pts[i];
          const z1 = pts[i + 1];
          const x2 = pts[i + 2];
          const z2 = pts[i + 3];
          const segS = s0;
          s0 += Math.hypot(x2 - x1, z2 - z1);
          // Segment vs camera: nearest point on the segment, squared distance.
          const sx = x2 - x1;
          const sz = z2 - z1;
          const l2 = sx * sx + sz * sz;
          let t = l2 > 0 ? ((camX - x1) * sx + (camZ - z1) * sz) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const px = x1 + sx * t - camX;
          const pz = z1 + sz * t - camZ;
          if (px * px + pz * pz > r2) continue;
          const lit = !way.unpaved && this._streetIsLit((x1 + x2) * 0.5, (z1 + z2) * 0.5);
          out.push({ x1, z1, x2, z2, width: way.width, s0: segS, lit });
        }
      }
    }
    return { paved, gravel };
  }

  /**
   * Built-up test for street lighting: >= STREET_LIT_MIN_BUILDINGS baked
   * buildings in the 300 m square around the point (100 m density grid, built
   * lazily per building set). Village and town streets are lit; roads across
   * open country stay dark, as in Slovenia / Friuli.
   */
  _streetIsLit(x, z) {
    const list = this.customSettlement?.buildings;
    if (!list) return false;
    if (this._litGridSrc !== list) {
      this._litGridSrc = list;
      const g = new Map();
      for (const b of list) {
        const k = Math.floor(b.x / 100) * 100003 + Math.floor(b.z / 100);
        g.set(k, (g.get(k) || 0) + 1);
      }
      this._litGrid = g;
    }
    const ci = Math.floor(x / 100);
    const cj = Math.floor(z / 100);
    let n = 0;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) n += this._litGrid.get((ci + i) * 100003 + cj + j) || 0;
    }
    return n >= STREET_LIT_MIN_BUILDINGS;
  }

  /**
   * Lamp heads over the lit town streets, at the same stations as the pools the
   * town-street material draws (every STREET_LAMP_SPACING m along the way,
   * alternating kerbs: even stations on the u = 0 side, odd on u = 1).
   */
  _placeStreetLamps(paved, camX, camZ) {
    const mesh = this.streetLampMesh;
    if (!mesh) return;
    const cap = mesh.instanceMatrix.count;
    const sp = STREET_LAMP_SPACING;
    const r2 = STREET_LAMP_RANGE * STREET_LAMP_RANGE;
    let n = 0;
    for (const r of paved) {
      if (!r.lit || n >= cap) continue;
      const dx = r.x2 - r.x1;
      const dz = r.z2 - r.z1;
      const l = Math.hypot(dx, dz);
      if (!(l > 0.5)) continue;
      const tx = dx / l;
      const tz = dz / l;
      const s0 = r.s0 || 0;
      for (let k = Math.ceil(s0 / sp - 0.5); n < cap; k++) {
        const sAlong = (k + 0.5) * sp - s0;
        if (sAlong > l) break;
        if (sAlong < 0) continue;
        const cx = r.x1 + tx * sAlong;
        const cz = r.z1 + tz * sAlong;
        const ddx = cx - camX;
        const ddz = cz - camZ;
        if (ddx * ddx + ddz * ddz > r2) continue;
        // u = 0 edge is at +(-tz, tx) (street_ribbons.js left vertex).
        const side = (k & 1) ? -1 : 1;
        const off = r.width * 0.5 + 0.9;
        const lx = cx - tz * off * side;
        const lz = cz + tx * off * side;
        const ly = terrainHeight(lx, lz);
        if (!Number.isFinite(ly) || ly < 0.25) continue;
        _p.set(lx, ly + 7.5, lz);
        _q.identity();
        _s.set(0.8, 0.45, 0.8);
        _m.compose(_p, _q, _s);
        mesh.setMatrixAt(n++, _m);
      }
    }
    mesh.count = n;
    this._uploadInstances('streetLamp', mesh, n);
    this.stats.streetLamps = n;
  }
}
