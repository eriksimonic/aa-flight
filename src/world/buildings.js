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

import { RUIN_FIRE_LIFE, STREET_LAMP_SPACING, STREET_MESH_REBUILD_M, _moonCol, _nightAmb } from './buildings/constants.js';
import { makeBuildingMaterial, makePlinthMaterial, makeRoofMaterial } from './buildings/materials.js';
import { makeGableRoofGeometry, makeHipRoofGeometry } from './buildings/roof_geometry.js';
import { makeCraterTexture, makeStreetTexture, makeUrbanTexture } from './buildings/textures.js';
import { clamp } from './noise.js';
import * as THREE from 'three';
import { BuildingDamageMethods } from './buildings/damage.js';
import { BuildingStreamingMethods } from './buildings/streaming.js';
import { BuildingRebuildMethods } from './buildings/rebuild.js';
import { FootprintCity } from './footprint_city/system.js';
import { applyFootprintMatch, buildFootprintIndex, resetFootprintMatch } from './footprint_city/box_match.js';
import { applyMixin } from '../core/mixin.js';
import { HouseLights } from './buildings/house_lights.js';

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
    // Baked town streets (parsed FSTR tiles) and their ribbon build centre.
    this.customStreets = null;
    this._customStreetX = undefined;
    this._customStreetZ = undefined;
    this.customRoadMesh = null;
    this.customGravelMesh = null;
    this.stats = {
      buildings: 0, roads: 0, settlements: 0, lights: 0,
      destroyed: 0, craters: 0, ruins: 0, ruinFires: 0,
      lod: { close: 0, mid: 0, far: 0, roofs: 0, plinths: 0 },
    };

    // Everything below needs a scene; in Node we stop here (headless-safe).
    this.footprintCity = null;
    this._fpDirty = false;
    this._fpWait = 0;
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
    // Per-instance glazing flag (materials.js aGlass): 1 only where the shared
    // footprint appearance is a glazed tall block.
    this._glassAttr = new THREE.InstancedBufferAttribute(new Float32Array(poolCap), 1);
    this._glassAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aGlass', this._glassAttr);
    // Per-instance roof albedo (linear) from the matched footprint appearance;
    // r < 0 = no footprint, the shader keeps its own seeded roof palette. Flat
    // box tops would otherwise ignore the shared roof colour and read as pale
    // concrete from afar while the footprint LOD draws terracotta or bitumen.
    this._roofAttr = new THREE.InstancedBufferAttribute(new Float32Array(poolCap * 3).fill(-1), 3);
    this._roofAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aRoof', this._roofAttr);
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
    // Shares the wall geometry (perf rule, buildings_perf_test). Its pieces read
    // aGlass at their own index, so a collapsing glazed block may briefly carry
    // glass for its ~2-4 s fall; standing buildings are unaffected.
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

    // Baked town streets: real-width ribbons (asphalt, and gravel for unpaved
    // ways). Polygon offset keeps paved ribbons on top where they overlap gravel.
    // Albedo matches what the terrain's SDF road paint actually renders, not
    // just its 0.07 procedural base: roads.glsl.js mixes ~55% of the ortho
    // photo in, which lands near (0.13, 0.12, 0.09) linear. The emissive floor
    // is the terrain material's own (detail_material.js), so the ribbon is lit
    // like the ground it replaces and does not go near-black under a low sun.
    this.customRoadMaterial = new THREE.MeshLambertMaterial({
      color: 0x636155, // weathered warm-grey asphalt as rendered by the SDF paint
      emissive: 0x1e2620,
      emissiveIntensity: 0.42,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    // Night: sodium lamp pools on built-up streets (aLit), one pool per
    // STREET_LAMP_SPACING m on alternating kerbs, phase-locked to the lamp heads
    // (uv.y = metres along the way / spacing, uv.x = 0..1 across).
    this._streetNight = { value: 0 };
    this.customRoadMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uStreetNight = this._streetNight;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aLit;\nvarying vec2 vStreetUv;\nvarying float vStreetLit;\nvarying vec2 vStreetW;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStreetUv = uv;\nvStreetLit = aLit;\nvStreetW = (modelMatrix * vec4(transformed, 1.0)).xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform float uStreetNight;
varying vec2 vStreetUv;
varying float vStreetLit;
varying vec2 vStreetW;
float stHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float stNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(stHash(i), stHash(i + vec2(1.0, 0.0)), f.x),
             mix(stHash(i + vec2(0.0, 1.0)), stHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`)
        // Asphalt surface detail in the spirit of the SDF road paint
        // (roads.glsl.js): aggregate grain, patchy wear, darker wheel tracks
        // and a darker strip at the kerbs. Every term fades to its mean once
        // it is smaller than a pixel, so distant streets stay calm.
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float pxM = max(length(fwidth(vStreetW)), 1e-4);
          float fadeAgg = 1.0 - smoothstep(0.15, 0.45, pxM);
          float fadeMid = 1.0 - smoothstep(1.5, 5.0, pxM);
          float agg = (stNoise(vStreetW / 0.45) - 0.5) * fadeAgg;
          float patchN = (stNoise(vStreetW / 7.0) * 0.65 + stNoise(vStreetW / 2.3) * 0.35 - 0.5) * fadeMid;
          float acrossU = abs(vStreetUv.x - 0.5);
          float fwU = max(fwidth(vStreetUv.x), 1e-4);
          float track = 1.0 - smoothstep(0.035, 0.075, abs(acrossU - 0.245));
          track = mix(track, 0.25, smoothstep(0.03, 0.12, fwU));
          float edge = smoothstep(0.40, 0.49, acrossU);
          edge = mix(edge, 0.1, smoothstep(0.05, 0.2, fwU));
          diffuseColor.rgb *= (1.0 + 0.42 * agg) * (1.0 + 0.24 * patchN)
            * (1.0 - 0.14 * track) * (1.0 - 0.20 * edge);
        }`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (uStreetNight > 0.001 && vStreetLit > 0.5) {
          float k = floor(vStreetUv.y);
          float dl = (fract(vStreetUv.y) - 0.5) * ${STREET_LAMP_SPACING.toFixed(1)};
          float sideU = mod(k, 2.0);
          float across = abs(vStreetUv.x - sideU);
          float pool = exp(-dl * dl / (2.0 * 6.0 * 6.0)) * (1.0 - 0.6 * across);
          // Sub-pixel pools fade to their mean so far streets read as an even
          // warm line instead of crawling dashes.
          float fw = fwidth(vStreetUv.y);
          pool = mix(pool, 0.24, smoothstep(0.15, 0.6, fw));
          totalEmissiveRadiance += vec3(1.0, 0.56, 0.20) * (0.11 * pool + 0.004) * uStreetNight;
        }`);
    };
    this.customRoadMaterial.customProgramCacheKey = () => 'town-streets-asphalt-v2';
    this.customRoadMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.customRoadMaterial);
    this.customRoadMesh.frustumCulled = false;
    this.customRoadMesh.receiveShadow = true;
    this.customRoadMesh.name = 'town-streets';
    this.customRoadMesh.visible = false;
    this.scene.add(this.customRoadMesh);
    this.customGravelMaterial = new THREE.MeshLambertMaterial({
      color: 0x6f6a61, // dusty grey-brown gravel, ~0.16 linear: matches the SDF dirt beside it (roads.glsl.js)
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.customGravelMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.customGravelMaterial);
    this.customGravelMesh.frustumCulled = false;
    this.customGravelMesh.receiveShadow = true;
    this.customGravelMesh.name = 'town-gravel';
    this.customGravelMesh.visible = false;
    this.scene.add(this.customGravelMesh);

    const bulbGeo = new THREE.SphereGeometry(0.9, 5, 4);
    this.lightMaterial = new THREE.MeshBasicMaterial({
      color: 0xffc46b, toneMapped: false, transparent: true, opacity: 0,
      depthWrite: false,
    });
    this._bulbBaseColor = this.lightMaterial.color.clone();
    this.lightMesh = new THREE.InstancedMesh(bulbGeo, this.lightMaterial, 5000);
    // Lamp heads over the lit baked town streets (rebuild.js _placeStreetLamps).
    this.streetLampMesh = new THREE.InstancedMesh(bulbGeo, this.lightMaterial, 6000);
    this.streetLampMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.streetLampMesh.frustumCulled = false;
    this.streetLampMesh.count = 0;
    this.streetLampMesh.visible = false;
    this.streetLampMesh.name = 'town-street-lamps';
    this.scene.add(this.streetLampMesh);
    this.lightMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lightMesh.frustumCulled = false;
    this.lightMesh.count = 0;
    this.lightMesh.name = 'streetlights';
    this.lightMesh.visible = false;
    this.scene.add(this.lightMesh);
    // Per-house porch bulbs + small ground pools (I-A44), anchored to OSM houses.
    this.houseLights = new HouseLights(this.scene);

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

    // Real OSM footprints (3D walls + roofs) near the camera; boxes take over
    // beyond the ring. Empty until setFootprints() installs the baked payload.
    this.footprintCity = new FootprintCity(this.scene);

    this._lastX = Infinity;
    this._lastZ = Infinity;
    this._lastAlt = Infinity;
    this._colorInit = false;
  }

  /** Install the baked footprint payload (or null for procedural / tests). */
  setFootprints(parsed) {
    if (!this.footprintCity) return;
    this.footprintCity.setData(parsed || null);
    this._fpIndex = null;
    this._matchFootprintLooks();
    this._needsRebuild = true;
  }

  /**
   * Give every baked box the shared appearance of its OSM footprint (colour,
   * roof shape and colour, height, OBB, glazing), or undo it when footprints
   * are removed. Boxes keep their centre, so damage keys and streaming hold.
   */
  _matchFootprintLooks() {
    const buildings = this.customSettlement?.buildings;
    if (!buildings) return;
    const data = this.footprintCity?.data || null;
    if (!data) {
      for (const b of buildings) resetFootprintMatch(b);
    } else {
      if (!this._fpIndex) this._fpIndex = buildFootprintIndex(data);
      for (const b of buildings) applyFootprintMatch(b, this._fpIndex);
    }
    this._groundCache = new WeakMap();
  }

  update(dt, camera, sky) {
    const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;

    // Night windows switch rooms on and off over real time, so the shader needs
    // a clock that advances even headlessly (no camera, no sky, no scene).
    if (this.material && this.material.uniforms.uTime) {
      this.material.uniforms.uTime.value += step;
    }
    if (this.footprintCity?.material) {
      this.footprintCity.material.uniforms.uTime.value += step;
    }
    if (this.footprintCity?.farMaterial) {
      this.footprintCity.farMaterial.uniforms.uTime.value += step;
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
    // Footprint tiles stream every frame. Coverage changes coalesce into one
    // box rebuild per 0.35 s, so a burst of tile builds costs one rebuild.
    if (this.footprintCity && this.footprintCity.update(camera)) this._fpDirty = true;
    if (this._fpDirty) {
      this._fpWait += step;
      if (this._fpWait >= 0.35) {
        this._fpDirty = false;
        this._fpWait = 0;
        this._needsRebuild = true;
      }
    }
    if (this.footprintCity) this.stats.footprints = this.footprintCity.stats.buildings;
    if (sky) {
      // The sunlight colour in sky.js stays saturated orange-red even after the
      // sun drops below the horizon (only the DirectionalLight intensity dies),
      // so attenuate it ourselves — otherwise the underground sun lights every
      // wall, plinth and roof bright red in pitch darkness.
      const night = clamp(sky.night || 0, 0, 1);
      // Emissive lights (windows, bulbs, street lamps) follow the shared
      // lightLevel curve so they are gone by dawn; `night` still drives ambient.
      const lightLevel = clamp(sky.lightLevel ?? night, 0, 1);
      const sunElev = Number.isFinite(sky.sunElevation) ? sky.sunElevation : (sky.sunDir?.y ?? 0.5);
      const tSun = clamp((sunElev + 0.02) / 0.22, 0, 1);
      const sunVis = tSun * tSun * (3 - 2 * tSun);
      const moonElev = sky.moonDir ? sky.moonDir.y : 0.4;
      const tMoon = clamp((moonElev + 0.05) / 0.30, 0, 1);
      const moonVis = night * (1 - sunVis) * (tMoon * tMoon * (3 - 2 * tMoon));
      for (const mat of [this.material, this.plinthMaterial, this.roofMaterial,
        this.footprintCity?.material, this.footprintCity?.farMaterial]) {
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
        if (mat.uniforms.uLightOn) mat.uniforms.uLightOn.value = lightLevel;
        if (mat.uniforms.uSkyColor && sky.skyColor) mat.uniforms.uSkyColor.value.copy(sky.skyColor);
      }
      // Night opacity curve unchanged; scaled down while lightLevel < night (dawn).
      this.lightMaterial.opacity = clamp(sky.night * 1.08, 0, 0.80)
        * Math.min(1, lightLevel / Math.max(night, 1e-3));
      // Bulbs dim slightly as they fade out, so the last glow reads as a sunrise
      // fade rather than a hard pop.
      if (this._bulbBaseColor) {
        this.lightMaterial.color.copy(this._bulbBaseColor).multiplyScalar(0.6 + 0.4 * lightLevel);
      }
      this.lightMesh.visible = lightLevel > 0.02 && this.lightMesh.count > 0;
      this.houseLights?.setLevel(lightLevel);
      // Road pool follows the same curve (beyond the explicit list: keeps the
      // street glow consistent with the lamp heads).
      if (this._streetNight) this._streetNight.value = lightLevel;
      if (this.streetLampMesh) {
        this.streetLampMesh.visible = lightLevel > 0.02 && this.streetLampMesh.count > 0
          && !!this.customRoadMesh?.visible;
      }
    }

    const dx = camera.position.x - this._lastX;
    const dz = camera.position.z - this._lastZ;
    const dAlt = Math.abs(camera.position.y - this._lastAlt);
    // Baked town streets carry their own 300 m rebuild distance, so the
    // ribbons never drift past their build margin between 250 m rebuilds.
    const sdx = camera.position.x - (this._customStreetX ?? Infinity);
    const sdz = camera.position.z - (this._customStreetZ ?? Infinity);
    const streetMoved = this.customStreets && sdx * sdx + sdz * sdz > STREET_MESH_REBUILD_M * STREET_MESH_REBUILD_M;
    if (dx * dx + dz * dz > 250 * 250 || dAlt > 650 || this._needsRebuild || streetMoved) {
      this.rebuild(camera);
    }
  }

  dispose() {
    this.footprintCity?.dispose();
    this.footprintCity = null;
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
    this.customRoadMesh?.geometry.dispose();
    this.customGravelMesh?.geometry.dispose();
    this.customRoadMaterial?.dispose();
    this.customGravelMaterial?.dispose();
    this.streetTexture?.dispose();
    this.lightMesh.geometry.dispose();
    this.lightMaterial.dispose();
    this.houseLights?.dispose();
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
    this.streetLampMesh?.removeFromParent();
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
    this.customRoadMesh?.removeFromParent();
    this.customGravelMesh?.removeFromParent();
    this.lightMesh.removeFromParent();
    this.craterMesh.removeFromParent();
  }
}

applyMixin(BuildingSystem, BuildingDamageMethods);
applyMixin(BuildingSystem, BuildingStreamingMethods);
applyMixin(BuildingSystem, BuildingRebuildMethods);
