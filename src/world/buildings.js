// Instanced buildings, terrain-hugging street ribbons, street lamps, urban
// ground patches and destructible-building state for every nearby settlement.
//
// Two things matter for the look:
//   - every building is grounded on its four footprint corners (no floating
//     downhill corners on hills),
//   - every street is one continuous ribbon mesh that follows terrainHeight
//     every ~20 m instead of a chain of flat planes.
//
// The class is headless-safe: `new BuildingSystem(null, preset)` skips every
// DOM/WebGL call, so `tests/cities_destruction_test.mjs` can drive applyBlast,
// craters and rubble collapse directly under Node.

import { COLLAPSE_MIN, COLLAPSE_SPAN, CUSTOM_KINDS, CUSTOM_PALETTE, CUSTOM_SETTLEMENT_ID, CUSTOM_SETTLEMENT_RADIUS, LARGE_SETTLEMENT_MIN_SIZE, LARGE_SETTLEMENT_RADIUS, LJAJ_RUNWAY_HALF_LENGTH_M, LJAJ_RUNWAY_HALF_WIDTH_M, LOD_THRESHOLDS, MAX_CRATERS, PLINTH_STONE, ROOF_INDUSTRIAL, ROOF_SLATE, ROOF_TAUPE, ROOF_TERRACOTTA, RUIN_FIRE_CAP, RUIN_FIRE_LIFE, SHADOW_NEAR_R, SPATIAL_CELL_SIZE, STREET_RANGE, STREET_REBUILD_DIST, _c, _e, _m, _moonCol, _nightAmb, _p, _q, _s, buildingKey, cellKey } from './buildings/constants.js';
import { makeBuildingMaterial, makePlinthMaterial, makeRoofMaterial } from './buildings/materials.js';
import { makeGableRoofGeometry, makeHipRoofGeometry } from './buildings/roof_geometry.js';
import { buildStreetRibbonData } from './buildings/street_ribbons.js';
import { makeCraterTexture, makeStreetTexture, makeUrbanTexture } from './buildings/textures.js';
import { craterRadiusFor, shade } from './buildings/util.js';
import { clamp, hash2 } from './noise.js';
import { settlementsNear } from './settlements.js';
import { getCustomAirports, terrainHeight } from './terrain.js';
import * as THREE from 'three';

export { SHADOW_NEAR_R } from './buildings/constants.js';
export { buildStreetRibbonData } from './buildings/street_ribbons.js';

// ---------------------------------------------------------------------------
// Building system
// ---------------------------------------------------------------------------
export class BuildingSystem {
  constructor(scene, preset) {
    this.scene = scene || null;
    this.preset = preset || {};

    // Destruction state is pure data, so it exists headlessly too.
    this.destroyed = new Set();
    // Cumulative structural HP per building key: light ordnance (20 mm GUN)
    // chips it down instead of levelling the block in one hit.
    this.buildingHp = new Map();
    // Buildings that have finished collapsing and are still smouldering:
    // [{ key, x, y, z, t, life, seed }], oldest first, capped at RUIN_FIRE_CAP.
    this.ruinFires = [];
    // Buildings that are burning and falling right now: key -> collapse entry
    // ({ key, b, s, minY, topY, height, t, duration, tiltX, tiltZ, seed }).
    // They only join `destroyed` once the animation has played out, which is
    // what makes the collapse smooth instead of an instant snap to rubble.
    this.collapsing = new Map();
    this.craters = [];
    this._cratersDirty = true;
    this._groundCache = new WeakMap();
    this._needsRebuild = true;
    // Baked real-world settlement (OSM). null = pure procedural cities.
    this.customSettlement = null;
    this.stats = {
      buildings: 0, roads: 0, settlements: 0, lights: 0,
      destroyed: 0, craters: 0, ruins: 0, ruinFires: 0,
      lod: { close: 0, mid: 0, far: 0, roofs: 0, plinths: 0 },
    };

    // Everything below needs a scene; in Node we stop here (headless-safe).
    this.mesh = null;
    this.plinthMesh = null;
    this.gableRoofMesh = null;
    this.hipRoofMesh = null;
    // Layer-1 shadow proxies (PERF-11): identical draws of the four pools that
    // only the sun's shadow camera sees, capped to the near ring.
    this.shadowMesh = null;
    this.plinthShadowMesh = null;
    this.gableRoofShadowMesh = null;
    this.hipRoofShadowMesh = null;
    this.plinthMaterial = null;
    this.roofMaterial = null;
    this.roadMesh = null;
    this.craterMesh = null;
    this.lightMesh = null;
    this.ruinMesh = null;
    this.collapseMesh = null;
    this.craterTexture = null;
    this.groundMaterial = null;
    this.grounds = new Map();
    this._groundUse = new Set();
    // Upload bookkeeping: how many instances each pool drew on its last
    // upload, so an empty pool does not re-upload its whole allocation.
    this._prevCounts = { mesh: 0, plinth: 0, gable: 0, hip: 0, ruin: 0, light: 0, collapse: 0 };
    if (!this.scene) {
      this._lastX = Infinity;
      this._lastZ = Infinity;
      this._lastAlt = Infinity;
      this._colorInit = false;
      return;
    }

    // Allocate the instanced pools to hold at least High quality (26k) so
    // runtime quality switches never exceed the allocated WebGL buffers.
    const poolCap = Math.max(26000, this.preset.buildingLimit || 16000);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    this.material = makeBuildingMaterial();
    this.mesh = new THREE.InstancedMesh(geo, this.material, poolCap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.name = 'buildings';
    // Instanced depth material means every block casts a real-time shadow onto
    // the satellite-draped terrain; the custom shader never samples the shadow
    // map itself, so receiving is explicitly off. The mesh itself no longer
    // casts (PERF-11): the layer-1 `shadowMesh` proxy below does, capped to the
    // buildings near enough to land inside the sun shadow box.
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.scene.add(this.mesh);

    // Batched weathered Karst stone foundation plinths (windowless, grounding
    // hillside buildings naturally without stretching window facades).
    const plinthGeo = new THREE.BoxGeometry(1, 1, 1);
    plinthGeo.translate(0, 0.5, 0);
    this.plinthMaterial = makePlinthMaterial();
    this.plinthMesh = new THREE.InstancedMesh(plinthGeo, this.plinthMaterial, poolCap);
    this.plinthMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.plinthMesh.frustumCulled = false;
    this.plinthMesh.count = 0;
    this.plinthMesh.name = 'building-plinths';
    this.plinthMesh.castShadow = false;
    this.plinthMesh.receiveShadow = false;
    this.scene.add(this.plinthMesh);

    // Batched 3D pitched gable roofs & hipped roofs / church spires.
    this.roofMaterial = makeRoofMaterial();
    this.gableRoofMesh = new THREE.InstancedMesh(makeGableRoofGeometry(), this.roofMaterial, poolCap);
    this.gableRoofMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.gableRoofMesh.frustumCulled = false;
    this.gableRoofMesh.count = 0;
    this.gableRoofMesh.name = 'building-gable-roofs';
    this.gableRoofMesh.castShadow = false;
    this.gableRoofMesh.receiveShadow = false;
    this.scene.add(this.gableRoofMesh);

    this.hipRoofMesh = new THREE.InstancedMesh(makeHipRoofGeometry(), this.roofMaterial, Math.max(8000, Math.floor(poolCap * 0.5)));
    this.hipRoofMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.hipRoofMesh.frustumCulled = false;
    this.hipRoofMesh.count = 0;
    this.hipRoofMesh.name = 'building-hip-roofs';
    this.hipRoofMesh.castShadow = false;
    this.hipRoofMesh.receiveShadow = false;
    this.scene.add(this.hipRoofMesh);

    // Layer-1 shadow proxies (PERF-11 / PKT-09). Each proxy is the same
    // geometry, material and capacity as its main pool, and it *shares* the
    // main `instanceMatrix` buffer instead of owning one, so the shadow pass
    // costs no extra upload. `layers.set(1)` puts a proxy on layer 1 only: the
    // main camera (layer 0) never draws it, while the sun's shadow camera
    // enables layer 1 (PKT-04 in sky.js) and does. `count` covers only the near
    // ring written first in rebuild(), which is all that can land inside the
    // +-1,400 m shadow box; the remaining ~90 % of building triangles leave the
    // shadow pass entirely.
    const makeShadowProxy = (main, name) => {
      const proxy = new THREE.InstancedMesh(main.geometry, main.material, main.instanceMatrix.count);
      proxy.instanceMatrix = main.instanceMatrix;
      proxy.layers.set(1);
      proxy.castShadow = true;
      proxy.receiveShadow = false;
      proxy.frustumCulled = false;
      proxy.count = 0;
      proxy.name = name;
      this.scene.add(proxy);
      return proxy;
    };
    this.shadowMesh = makeShadowProxy(this.mesh, 'buildings-shadow');
    this.plinthShadowMesh = makeShadowProxy(this.plinthMesh, 'building-plinths-shadow');
    this.gableRoofShadowMesh = makeShadowProxy(this.gableRoofMesh, 'building-gable-roofs-shadow');
    this.hipRoofShadowMesh = makeShadowProxy(this.hipRoofMesh, 'building-hip-roofs-shadow');

    // Ruined footprints live in their own instanced mesh: a bombed block is
    // drawn as a multi-piece debris field (wall stubs, slabs, core) without
    // inflating the standing-building instance budget.
    const ruinGeo = new THREE.BoxGeometry(1, 1, 1);
    ruinGeo.translate(0, 0.5, 0);
    this.ruinMesh = new THREE.InstancedMesh(
      ruinGeo,
      this.material,
      Math.max(2000, this.preset.ruinLimit || poolCap),
    );
    this.ruinMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.ruinMesh.frustumCulled = false;
    this.ruinMesh.count = 0;
    this.ruinMesh.name = 'ruin-pieces';
    // Rubble keeps casting (PERF-11 leaves collapseMesh and ruinMesh on the
    // main layer 0, both small pools).
    this.ruinMesh.castShadow = true;
    this.scene.add(this.ruinMesh);

    // Dedicated pool for the handful of buildings that are mid-collapse. They
    // used to be re-instanced into the main city mesh, which forced a full city
    // rebuild on every frame of a 2.4-3.8 s collapse (PERF-03): the city mesh is
    // now rebuilt once when the collapse starts and once when it ends, while the
    // burning block animates inside this small pool.
    const collapseCap = 512;
    this.collapseMesh = new THREE.InstancedMesh(geo, this.material, collapseCap);
    this.collapseMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.collapseMesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(collapseCap * 3).fill(1), 3,
    );
    this.collapseMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.collapseMesh.frustumCulled = false;
    this.collapseMesh.count = 0;
    this.collapseMesh.name = 'building-collapse';
    this.collapseMesh.castShadow = true;
    this.collapseMesh.receiveShadow = false;
    this.scene.add(this.collapseMesh);

    this.streetTexture = makeStreetTexture();
    this.roadMaterial = new THREE.MeshLambertMaterial({
      color: this.streetTexture ? 0xffffff : 0x30322f,
      map: this.streetTexture || null,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.roadMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.roadMaterial);
    this.roadMesh.frustumCulled = false;
    this.roadMesh.name = 'roads';
    this.roadMesh.visible = false;
    this.scene.add(this.roadMesh);

    const bulbGeo = new THREE.SphereGeometry(0.9, 5, 4);
    this.lightMaterial = new THREE.MeshBasicMaterial({
      color: 0xffc46b, toneMapped: false, transparent: true, opacity: 0,
      depthWrite: false,
    });
    this.lightMesh = new THREE.InstancedMesh(bulbGeo, this.lightMaterial, 5000);
    this.lightMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lightMesh.frustumCulled = false;
    this.lightMesh.count = 0;
    this.lightMesh.name = 'streetlights';
    this.lightMesh.visible = false;
    this.scene.add(this.lightMesh);

    this.groundMaterial = new THREE.MeshLambertMaterial({
      map: makeUrbanTexture(),
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.craterTexture = makeCraterTexture();
    this.craterMaterial = new THREE.MeshLambertMaterial({
      color: this.craterTexture ? 0xffffff : 0x26211e,
      map: this.craterTexture || null,
      transparent: true,
      depthWrite: false,
      emissive: this.craterTexture ? 0xff4a12 : 0x000000,
      emissiveMap: this.craterTexture || null,
      emissiveIntensity: 0.45,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.craterMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.craterMaterial);
    this.craterMesh.frustumCulled = false;
    this.craterMesh.name = 'craters';
    this.craterMesh.renderOrder = 2;
    this.craterMesh.visible = false;
    this.scene.add(this.craterMesh);

    this._lastX = Infinity;
    this._lastZ = Infinity;
    this._lastAlt = Infinity;
    this._colorInit = false;
  }

  update(dt, camera, sky) {
    const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;

    // Night windows switch rooms on and off over real time, so the shader needs
    // a clock that advances even headlessly (no camera, no sky, no scene).
    if (this.material && this.material.uniforms.uTime) {
      this.material.uniforms.uTime.value += step;
    }

    // Smouldering ruins age first, so a building that finishes collapsing in
    // this very step starts its 75 s burn at t = 0 instead of being aged away.
    if (this.ruinFires.length > 0) {
      for (const f of this.ruinFires) f.t += step;
      while (this.ruinFires.length > 0 && this.ruinFires[0].t >= RUIN_FIRE_LIFE) {
        this.ruinFires.shift();
      }
    }

    // Collapse timers are pure data, so they advance headlessly too and a
    // finished building only then becomes permanent rubble (and a new ember).
    if (this.collapsing.size > 0) {
      let finished = false;
      for (const [key, c] of this.collapsing) {
        c.t += step;
        if (c.t >= c.duration) {
          this.collapsing.delete(key);
          this.destroyed.add(key);
          this._registerRuinFire(c);
          finished = true;
        }
      }
      // The burn/fall animation lives in its own small pool, so it can advance
      // without re-streaming the city. Only a finished collapse changes the
      // standing set (intact block out, permanent ruin in) and needs a rebuild.
      this._updateCollapseMesh();
      if (finished) this._needsRebuild = true;
      this.stats.destroyed = this.destroyed.size + this.collapsing.size;
    }
    this.stats.ruinFires = this.ruinFires.length;

    if (!this.scene) return;
    // Fresh scorch marks arrive every few frames while strafing: rebuild the
    // (cheap) crater mesh on its own instead of re-instancing every building.
    if (this._cratersDirty && !this._needsRebuild) this._rebuildCraters();
    if (!camera) return;
    if (sky) {
      // The sunlight colour in sky.js stays saturated orange-red even after the
      // sun drops below the horizon (only the DirectionalLight intensity dies),
      // so attenuate it ourselves — otherwise the underground sun lights every
      // wall, plinth and roof bright red in pitch darkness.
      const night = clamp(sky.night || 0, 0, 1);
      const sunElev = Number.isFinite(sky.sunElevation) ? sky.sunElevation : (sky.sunDir?.y ?? 0.5);
      const tSun = clamp((sunElev + 0.02) / 0.22, 0, 1);
      const sunVis = tSun * tSun * (3 - 2 * tSun);
      const moonElev = sky.moonDir ? sky.moonDir.y : 0.4;
      const tMoon = clamp((moonElev + 0.05) / 0.30, 0, 1);
      const moonVis = night * (1 - sunVis) * (tMoon * tMoon * (3 - 2 * tMoon));
      for (const mat of [this.material, this.plinthMaterial, this.roofMaterial]) {
        if (!mat) continue;
        if (sunVis > 0.005) {
          mat.uniforms.uSunDir.value.copy(sky.sunDir);
          mat.uniforms.uSunColor.value.copy(sky.sunColor).multiplyScalar(sunVis);
        } else {
          if (sky.moonDir) mat.uniforms.uSunDir.value.copy(sky.moonDir);
          mat.uniforms.uSunColor.value.copy(_moonCol).multiplyScalar(moonVis);
        }
        // Daytime ambient is untouched; at night it fades to dark cool slate
        // blue instead of warm bright neutral grey.
        mat.uniforms.uAmbient.value
          .copy(sky.skyColor)
          .multiplyScalar(0.65)
          .addScalar(0.18)
          .lerp(_nightAmb, night);
        mat.uniforms.uNight.value = night;
        if (mat.uniforms.uSkyColor && sky.skyColor) mat.uniforms.uSkyColor.value.copy(sky.skyColor);
      }
      this.lightMaterial.opacity = clamp(sky.night * 1.08, 0, 0.80);
      this.lightMesh.visible = sky.night > 0.12 && this.lightMesh.count > 0;
    }

    const dx = camera.position.x - this._lastX;
    const dz = camera.position.z - this._lastZ;
    const dAlt = Math.abs(camera.position.y - this._lastAlt);
    if (dx * dx + dz * dz > 250 * 250 || dAlt > 650 || this._needsRebuild) {
      this.rebuild(camera);
    }
  }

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
      radius: CUSTOM_SETTLEMENT_RADIUS,
      population: buildings.length * 3,
      buildings,
      cells,
      urbanZones: zones,
      roads: [],
    };
    this._needsRebuild = true;
    return this.customSettlement;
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

  // -------------------------------------------------------------------------
  // Damage
  // -------------------------------------------------------------------------
  /** Effective structural HP of one building: tall blocks soak more punishment. */
  _hpFor(b) {
    const h = Number.isFinite(b.h) ? b.h : 0;
    return Math.max(40, Math.min(180, h * 2.2));
  }

  /**
   * Apply a blast at a world position.
   *
   * `splashRadius` is the lethal radius in metres; buildings whose centre is
   * within `splashRadius + max(w, d) * 0.4` take distance-falloff damage.
   * Heavy ordnance (`damage >= 40`: AIM-9, Mk-82, BFFG) levels everything in
   * that radius outright; light ordnance (20 mm GUN, 18) chips each building's
   * cumulative `buildingHp` until the block ignites and collapses. A permanent
   * scorch crater is added for `damage >= 15`, scaled by weapon class.
   *
   * Returns `{ destroyedCount, damagedCount, positions }` so callers can spawn
   * fires, smoke and toasts; the positions are the burning centre of each
   * building that started collapsing.
   */
  applyBlast(position, splashRadius = 30, damage = 100) {
    const px = Number.isFinite(position?.x) ? position.x : 0;
    const pz = Number.isFinite(position?.z) ? position.z : 0;
    const splash = Math.max(1, Number.isFinite(splashRadius) ? splashRadius : 30);
    const power = Number.isFinite(damage) ? Math.max(0, damage) : 100;
    const heavy = power >= 40; // AIM-9 / Mk-82 / BFFG level structures outright
    const result = { destroyedCount: 0, damagedCount: 0, positions: [] };

    // Weapon-scaled permanent craters: 20 mm scorch -> 160 m BFFG wasteland.
    if (power >= 15) {
      const r = craterRadiusFor(power, splash);
      this.craters.push({ x: px, y: terrainHeight(px, pz), z: pz, r, damage: power });
      while (this.craters.length > MAX_CRATERS) this.craters.shift();
      this._cratersDirty = true;
    }

    const near = this._settlementsNear(px, pz, splash + 1600);
    for (const s of near) {
      const candidates = s.cells ? this._buildingsInBox(s, px, pz, splash + 140) : s.buildings;
      for (const b of candidates) {
        const key = buildingKey(s, b);
        if (this.destroyed.has(key) || this.collapsing.has(key)) continue;
        const reach = splash + Math.max(b.w, b.d) * 0.4;
        const dx = b.x - px;
        const dz = b.z - pz;
        const dist2 = dx * dx + dz * dz;
        if (dist2 > reach * reach) continue;

        // Distance falloff, floored so the blast edge still hurts.
        const dist = Math.sqrt(dist2);
        const falloff = clamp(1 - dist / (reach + 1), 0.25, 1);
        const dmg = power * falloff;

        const hpMax = this._hpFor(b);
        const prevHp = this.buildingHp.has(key) ? this.buildingHp.get(key) : hpMax;
        if (!heavy && prevHp - dmg > 0) {
          // Small arms: accumulate structural damage and char the block a bit.
          const hp = prevHp - dmg;
          this.buildingHp.set(key, hp);
          result.damagedCount++;
          // Only re-instance when the scorch tier visibly changes.
          if (Math.ceil((hp / hpMax) * 3) !== Math.ceil((prevHp / hpMax) * 3)) {
            this._needsRebuild = true;
          }
          continue;
        }
        this.buildingHp.delete(key);

        const g = this._ground(b);
        const minY = g.base;
        const topY = g.top;
        const seed = hash2(Math.round(b.x), Math.round(b.z), 0x2c1b3c6d);
        const h2 = hash2(Math.round(b.z), Math.round(b.x), 0x7f4a7c15);
        const lean = 0.14 + h2 * 0.18; // 0.14..0.32 rad
        // Burning and falling: the building stays standing (and shootable)
        // until the collapse timer runs out in update().
        this.collapsing.set(key, {
          key,
          b,
          s,
          minY,
          topY,
          height: Math.max(1, topY - minY),
          t: 0,
          duration: COLLAPSE_MIN + seed * COLLAPSE_SPAN,
          tiltX: lean * (seed < 0.5 ? -1 : 1),
          tiltZ: lean * (h2 < 0.5 ? -1 : 1),
          seed,
        });

        const baseY = Number.isFinite(b.y) ? b.y : terrainHeight(b.x, b.z);
        result.positions.push({ x: b.x, y: baseY + b.h * 0.45, z: b.z });
      }
    }

    result.destroyedCount = result.positions.length;
    this.stats.destroyed = this.destroyed.size + this.collapsing.size;
    this.stats.craters = this.craters.length;
    if (result.destroyedCount > 0 || heavy) this._needsRebuild = true;
    return result;
  }

  /** Register a finished collapse as a smouldering ruin emitter (capped). */
  _registerRuinFire(c) {
    this.ruinFires.push({
      key: c.key,
      x: c.b.x,
      y: c.minY + 1.4 + Math.min(6, c.height * 0.08),
      z: c.b.z,
      t: 0,
      life: RUIN_FIRE_LIFE,
      seed: c.seed,
    });
    while (this.ruinFires.length > RUIN_FIRE_CAP) this.ruinFires.shift();
  }

  /**
   * World-space ember/smoke emitters for collapsed buildings that are still
   * smouldering. Each entry lives RUIN_FIRE_LIFE seconds (75 s) after its
   * collapse finished; the rubble itself is permanent.
   */
  getRuinFirePoints() {
    const out = [];
    for (const f of this.ruinFires) {
      const life = f.life || RUIN_FIRE_LIFE;
      const progress = clamp(life > 0 ? f.t / life : 1, 0, 1);
      out.push({
        x: f.x,
        y: f.y,
        z: f.z,
        age: f.t,
        life,
        progress,
        intensity: 1 - progress,
      });
    }
    return out;
  }

  /**
   * First standing building hit by the world-space segment `p0 -> p1`.
   *
   * Exact slab ray/AABB test against each building's rotated footprint and its
   * full height, so ordnance aimed at a tower facade detonates on the wall
   * instead of falling through to the street. Buildings that are already flat
   * rubble are ignored; buildings mid-collapse use their current height.
   * Headless-safe: it only reads deterministic settlement data.
   *
   * Returns `{ x, y, z, t, key, building, settlement }` or `null`.
   */
  hitBuilding(p0, p1) {
    if (!p0 || !p1) return null;
    const ax = p0.x;
    const ay = p0.y;
    const az = p0.z;
    const ex = p1.x - ax;
    const ey = p1.y - ay;
    const ez = p1.z - az;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
        !Number.isFinite(ex) || !Number.isFinite(ey) || !Number.isFinite(ez)) {
      return null;
    }
    const len2 = ex * ex + ey * ey + ez * ez;
    if (len2 < 1e-9) return null;

    const mx = ax + ex * 0.5;
    const mz = az + ez * 0.5;
    const halfLen = 0.5 * Math.hypot(ex, ez);
    const near = this._settlementsNear(mx, mz, halfLen + 1600);

    let bestT = 1;
    let best = null;

    for (const s of near) {
      const sdx = s.x - mx;
      const sdz = s.z - mz;
      const sReach = s.radius + halfLen + 60;
      if (sdx * sdx + sdz * sdz > sReach * sReach) continue;

      const candidates = s.cells ? this._buildingsInBox(s, mx, mz, halfLen + 140) : s.buildings;
      for (const b of candidates) {
        const key = buildingKey(s, b);
        if (this.destroyed.has(key)) continue;

        const g = this._ground(b);
        const minY = g.base;
        let topY = g.top;
        const c = this.collapsing.get(key);
        if (c) {
          const remain = 1 - clamp(c.t / c.duration, 0, 1);
          topY = minY + Math.max(0.5, g.top - minY) * remain;
        }

        // Bounding circle around the segment midpoint rejects most buildings
        // with two multiplies, before the exact slab test.
        const br = Math.hypot(b.w, b.d) * 0.5;
        const bdx = b.x - mx;
        const bdz = b.z - mz;
        const bReach = br + halfLen;
        if (bdx * bdx + bdz * bdz > bReach * bReach) continue;

        // World -> building-local (inverse of rotation.y = rot as addBox uses).
        const cos = Math.cos(b.rot);
        const sin = Math.sin(b.rot);
        const dx0 = ax - b.x;
        const dz0 = az - b.z;
        const oX = dx0 * cos - dz0 * sin;
        const oZ = dx0 * sin + dz0 * cos;
        const dX = ex * cos - ez * sin;
        const dZ = ex * sin + ez * cos;

        const hw = b.w * 0.5;
        const hd = b.d * 0.5;
        let tMin = 0;
        let tMax = 1;

        // X slab
        if (Math.abs(dX) < 1e-9) {
          if (oX < -hw || oX > hw) continue;
        } else {
          let t1 = (-hw - oX) / dX;
          let t2 = (hw - oX) / dX;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        // Y slab
        if (Math.abs(ey) < 1e-9) {
          if (ay < minY || ay > topY) continue;
        } else {
          const inv = 1 / ey;
          let t1 = (minY - ay) * inv;
          let t2 = (topY - ay) * inv;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        // Z slab
        if (Math.abs(dZ) < 1e-9) {
          if (oZ < -hd || oZ > hd) continue;
        } else {
          let t1 = (-hd - oZ) / dZ;
          let t2 = (hd - oZ) / dZ;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }

        if (tMin < bestT) {
          bestT = tMin;
          best = { key, building: b, settlement: s };
        }
      }
    }

    if (!best) return null;
    return {
      x: ax + ex * bestT,
      y: ay + ey * bestT,
      z: az + ez * bestT,
      t: bestT,
      key: best.key,
      building: best.building,
      settlement: best.settlement,
    };
  }

  /**
   * World-space fire/smoke emitters for every burning, still-falling building.
   * `progress` runs 0 -> 1 across the collapse so VFX can scale the plume.
   */
  getCollapsingFirePoints() {
    const out = [];
    for (const c of this.collapsing.values()) {
      const progress = clamp(c.duration > 0 ? c.t / c.duration : 1, 0, 1);
      out.push({
        x: c.b.x,
        y: c.minY + c.height * 0.45 * (1 - progress),
        z: c.b.z,
        progress,
      });
    }
    return out;
  }

  /** Clear every destroyed building, in-flight collapse, partial damage and crater (mission reset / respawn). */
  resetDamage() {
    this.destroyed.clear();
    this.collapsing.clear();
    this._updateCollapseMesh(); // drops the collapse pool back to 0 instances
    this.buildingHp.clear();
    this.ruinFires.length = 0;
    this.craters.length = 0;
    this._cratersDirty = true;
    this._needsRebuild = true;
    this.stats.destroyed = 0;
    this.stats.craters = 0;
    this.stats.ruinFires = 0;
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

    this.lightMesh.count = ln;
    this._uploadInstances('light', this.lightMesh, ln);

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
    const roofRaw = roofRoll < 11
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
          addBox(b.x, top, b.z, b.w * 0.9, 0.9, b.d * 0.9, b.rot, shade(body, 0.78));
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

  // Re-instance every building that is currently mid-collapse into the small
  // dedicated pool. Called once per frame while `collapsing` is non-empty (and
  // on the frame it empties, so `count` drops back to 0) instead of rebuilding
  // the whole city.
  _updateCollapseMesh() {
    const mesh = this.collapseMesh;
    if (!mesh) return;
    const cap = mesh.instanceMatrix.count;
    let n = 0;

    const addBox = (x, baseY, z, w, h, d, rot, color, tiltX = 0, tiltZ = 0) => {
      if (n >= cap || !(h > 0) || !(w > 0) || !(d > 0)) return false;
      _p.set(x, baseY, z);
      _e.set(tiltX, rot || 0, tiltZ);
      _q.setFromEuler(_e);
      _s.set(w, h, d);
      _m.compose(_p, _q, _s);
      mesh.setMatrixAt(n, _m);
      _c.setHex(color).convertSRGBToLinear();
      mesh.setColorAt(n, _c);
      n++;
      return true;
    };

    for (const c of this.collapsing.values()) {
      if (n >= cap) break;
      // Same grounding record the city rebuild uses, so the leaning block keeps
      // standing exactly where its intact counterpart stood.
      this._addCollapse(addBox, c.b, this._ground(c.b), c);
    }

    mesh.count = n;
    this._uploadInstances('collapse', mesh, n, n > 0);
  }

  // Live burn & collapse: the same footprint leans, shakes, shrinks and turns
  // from fire orange through ember red into charred black as `c.t` advances.
  _addCollapse(addBox, b, g, c) {
    const p = clamp(c.duration > 0 ? c.t / c.duration : 1, 0, 1);
    const eased = p * p * (3 - 2 * p);
    const h = (g.top - g.base) * (1 - eased);
    if (h < 0.6) return;
    const wobble = Math.sin(p * Math.PI) * (1 - p * 0.55);
    const shakeX = Math.sin(c.t * 9.5 + c.seed * 31.4) * 0.9 * wobble;
    const shakeZ = Math.cos(c.t * 11.7 + c.seed * 17.9) * 0.9 * wobble;
    const lean = Math.min(1, p * 1.5);
    const color = p < 0.35 ? 0xff6a1a : p < 0.75 ? 0xb8350c : 0x22201e;

    addBox(
      b.x + shakeX, g.base, b.z + shakeZ,
      b.w, h, b.d, b.rot, color,
      c.tiltX * lean, c.tiltZ * lean,
    );

    // Once it is properly coming down, a second broken slab shears off and
    // slides outwards so the silhouette is not just a shrinking prism.
    if (p > 0.35) {
      const fall = (p - 0.35) / 0.65;
      addBox(
        b.x + shakeX - c.tiltX * b.w * 1.6 * fall,
        g.base,
        b.z + shakeZ + c.tiltZ * b.d * 1.6 * fall,
        b.w * 0.55, h * 0.5, b.d * 0.55,
        b.rot + 0.45 * fall,
        p < 0.75 ? 0x6d2a10 : 0x2c2724,
        c.tiltX * lean * 1.5, c.tiltZ * lean * 1.5,
      );
    }
  }

  // Permanent ruin of one levelled building: a scorched debris core, 3-4
  // jagged broken wall stubs along the old footprint edge and two tilted
  // concrete slabs. Fully deterministic from the building position.
  _addRuin(addBox, b, g) {
    const base = g.base;
    const rx = Math.round(b.x);
    const rz = Math.round(b.z);
    const h1 = hash2(rx, rz, 0x9e3779b1);
    const h2 = hash2(rz, rx, 0x85ebca6b);
    const h3 = hash2(rx + 17, rz - 31, 0xc2b2ae35);
    const h4 = hash2(rx - 53, rz + 11, 0x27d4eb2f);
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    const cos = Math.cos(b.rot);
    const sin = Math.sin(b.rot);

    // Dark scorched debris core: low, wide and slightly skewed off-axis.
    addBox(
      b.x, base, b.z,
      b.w * (0.84 + h1 * 0.14),
      0.8 + h2 * 1.3,
      b.d * (0.84 + h3 * 0.14),
      b.rot + (h4 - 0.5) * 0.22,
      0x1a1817,
    );

    // Broken perimeter walls: 3-4 chars of the old facade, each a tall stub
    // plus a smaller jagged chunk sheared off its top.
    const pieces = 3 + (h1 > 0.5 ? 1 : 0);
    for (let i = 0; i < pieces; i++) {
      const a = hash2(rx + i * 131, rz - i * 71, 0x5bd1e995);
      const c = hash2(rx - i * 37, rz + i * 113, 0x1b56c4e9);
      const alongX = (i & 1) === 0; // stub runs along a ±Z wall
      const sign = (i & 2) ? 1 : -1;
      let lx;
      let lz;
      if (alongX) {
        lx = (a - 0.5) * b.w * 0.84;
        lz = sign * hd;
      } else {
        lx = sign * hw;
        lz = (c - 0.5) * b.d * 0.84;
      }
      const wx = b.x + lx * cos + lz * sin;
      const wz = b.z - lx * sin + lz * cos;

      const span = alongX ? b.w : b.d;
      const len = span * (0.2 + a * 0.24);
      const thick = 0.9 + c * 0.9;
      const stubH = 2.2 + c * 4.6;
      const wallRot = b.rot + (a - 0.5) * 0.16;

      addBox(
        wx, base, wz,
        alongX ? len : thick,
        stubH,
        alongX ? thick : len,
        wallRot,
        i & 1 ? 0x33302b : 0x2a2724,
        (a - 0.5) * 0.16, (c - 0.5) * 0.16,
      );
      // Jagged break: a narrower, lower chunk hanging off the top.
      addBox(
        wx + (c - 0.5) * 1.4, base, wz + (a - 0.5) * 1.4,
        alongX ? len * (0.32 + c * 0.22) : thick * 0.85,
        stubH * (0.32 + a * 0.3),
        alongX ? thick * 0.85 : len * (0.32 + c * 0.22),
        wallRot + (c - 0.5) * 0.5,
        0x3b342d,
        (c - 0.5) * 0.42, (a - 0.5) * 0.42,
      );
    }

    // Two tilted concrete slabs lying in the debris field.
    for (let i = 0; i < 2; i++) {
      const t = hash2(rx + 300 + i * 91, rz - 200 + i * 53, 0x2545f491);
      const s = hash2(rz + 400 - i * 61, rx - 100 + i * 79, 0x7f4a7c15);
      addBox(
        b.x + (t - 0.5) * b.w * 0.55,
        base + 0.2,
        b.z + (s - 0.5) * b.d * 0.55,
        b.w * (0.22 + t * 0.18),
        0.5 + s * 0.4,
        b.d * (0.16 + s * 0.16),
        b.rot + (t - 0.5) * 1.6,
        i === 0 ? 0x4a443d : 0x3c3732,
        0.22 + t * 0.26, (s - 0.5) * 0.34,
      );
    }
  }

  _rebuildStreetRibbons(streets) {
    const data = buildStreetRibbonData(streets, terrainHeight);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere();
    this.roadMesh.geometry.dispose();
    this.roadMesh.geometry = geo;
    this.roadMesh.visible = data.segmentCount > 0;
    this.stats.streetSegments = data.segmentCount;
  }

  // Charred crater discs, draped on the terrain in one merged mesh.
  _rebuildCraters() {
    this._cratersDirty = false;
    if (!this.craterMesh) return;
    const RINGS = 18;
    const INNER = 12;
    const pos = [];
    const uv = [];
    const idx = [];
    for (const c of this.craters) {
      const base = pos.length / 3;
      const ground = Number.isFinite(c.y) ? c.y : terrainHeight(c.x, c.z);
      pos.push(c.x, ground - 0.55, c.z); // 0: bowl centre
      uv.push(0.5, 0.5);
      for (let i = 0; i < INNER; i++) {
        const a = (i / INNER) * Math.PI * 2;
        const rr = c.r * 0.55;
        const x = c.x + Math.cos(a) * rr;
        const z = c.z + Math.sin(a) * rr;
        pos.push(x, terrainHeight(x, z) - 0.25, z);
        uv.push(0.5 + Math.cos(a) * 0.275, 0.5 + Math.sin(a) * 0.275);
      }
      for (let i = 0; i < RINGS; i++) {
        const a = (i / RINGS) * Math.PI * 2;
        const x = c.x + Math.cos(a) * c.r;
        const z = c.z + Math.sin(a) * c.r;
        pos.push(x, terrainHeight(x, z) + 0.06, z);
        uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
      }
      const inner0 = base + 1;
      const outer0 = base + 1 + INNER;
      for (let i = 0; i < INNER; i++) {
        const i0 = inner0 + i;
        const i1 = inner0 + ((i + 1) % INNER);
        idx.push(base, i0, i1);
      }
      for (let i = 0; i < RINGS; i++) {
        const o0 = outer0 + i;
        const o1 = outer0 + ((i + 1) % RINGS);
        const i0 = inner0 + (i % INNER);
        const i1 = inner0 + ((i + 1) % INNER);
        idx.push(i0, o0, o1);
        idx.push(i0, o1, i1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    this.craterMesh.geometry.dispose();
    this.craterMesh.geometry = geo;
    this.craterMesh.visible = this.craters.length > 0;
    this.stats.craters = this.craters.length;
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

  dispose() {
    for (const g of this.grounds.values()) {
      this.scene.remove(g);
      g.geometry.dispose();
    }
    this.grounds.clear();
    if (!this.scene) return;
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.plinthMesh?.geometry.dispose();
    this.plinthMaterial?.dispose();
    this.gableRoofMesh?.geometry.dispose();
    this.hipRoofMesh?.geometry.dispose();
    this.roofMaterial?.dispose();
    this.ruinMesh.geometry.dispose();
    this.roadMesh.geometry.dispose();
    this.roadMaterial.dispose();
    this.streetTexture?.dispose();
    this.lightMesh.geometry.dispose();
    this.lightMaterial.dispose();
    this.craterMesh.geometry.dispose();
    this.craterMaterial.dispose();
    this.craterTexture?.dispose();
    this.groundMaterial.map?.dispose();
    this.groundMaterial.dispose();
    this.mesh.removeFromParent();
    this.plinthMesh?.removeFromParent();
    this.gableRoofMesh?.removeFromParent();
    this.hipRoofMesh?.removeFromParent();
    this.ruinMesh.removeFromParent();
    // collapseMesh shares this.mesh's geometry and this.material, so those are
    // disposed above; only the scene reference is dropped here.
    this.collapseMesh?.removeFromParent();
    this.collapseMesh = null;
    // Shadow proxies share the main geometry, materials and instance buffers,
    // so they must not dispose any of them — just leave the scene.
    this.shadowMesh?.removeFromParent();
    this.shadowMesh = null;
    this.plinthShadowMesh?.removeFromParent();
    this.plinthShadowMesh = null;
    this.gableRoofShadowMesh?.removeFromParent();
    this.gableRoofShadowMesh = null;
    this.hipRoofShadowMesh?.removeFromParent();
    this.hipRoofShadowMesh = null;
    this.roadMesh.removeFromParent();
    this.lightMesh.removeFromParent();
    this.craterMesh.removeFromParent();
  }
}
