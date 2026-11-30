// Night house lights (I-A44 / I-A45 / I-A51).
//
// Near layer (HOUSE_LIGHT_RANGE around the camera), two parts per light:
//   - bulb: a small camera-facing point (porch / window / lamp head). Its core
//     never shrinks below ~1.5 px, so a village 1-2 km away still reads as a
//     cluster of distinct sharp points.
//   - pool: a 5-15 m radius warm disc draped on the ground under it. The
//     ground between lights stays dark (no area fill).
// Lights come from lit OSM houses (lit chance and brightness by settlement
// tier) plus the NightLightField records: street corners / crossings, main
// road lamp stations (town: every station, village: a few) and street-anchored
// lights for place nodes without baked houses.
//
// Far layer (I-A51): bulb-only points from 3.5 km out to the live range knob
// (night.far3d.range, default 20 km, up to 60 km), from
// the same lit decisions, thinned per light by a fixed hash against a
// distance keep-fraction (no flicker), additive on top of the baked far
// light sprites.
import * as THREE from 'three';
import { defineTunable, getTunable, onTunable } from '../../core/tunables.js';
import { NIGHT_MASTER } from '../night_master.js';
import { hash2 } from '../noise.js';
import { terrainHeight } from '../terrain.js';
import { buildingKey } from './constants.js';
import {
  NightLightField, FIELD_CELL, REC, FAR, WARM_RGB, TIER_BRIGHT, housePLit,
} from './night_light_field.js';

export const HOUSE_LIGHT_RANGE = 4500;   // metres around the camera
const HOUSE_LIGHT_CAP = 12000;
const FAR_CAP = 65536;                   // instance buffer size (60 km, default falloff)
const FAR_INNER = 3500;                  // far points fade in over 3.5-4.5 km (near fades out)
const FIELD_BUDGET_MS = 3;               // per-frame field work at night
const FAR_REWRITE_CELLS = 40;            // re-upload the far buffer every N new cells

const LIT_KINDS = new Set(['house', 'apartment']);

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _n = new THREE.Vector3();
// Live tuning knobs (I-C34): bulb profile, halo, handover and far layer.
// Defaults equal the former constants. [id, uniform, component, spec]
const G_BULB = 'Night · 3D bulbs';
const G_FAR3 = 'Night · 3D far points';
const BULB_KNOBS = [
  ['night.bulb.coreMinM', 'uBulbCore', 'x', { group: G_BULB, label: 'Bulb min radius (m)', default: 0.45, min: 0.05, max: 4, step: 0.05 }],
  ['night.bulb.corePx', 'uBulbCore', 'y', { group: G_BULB, label: 'Bulb min size (px)', default: 1.5, min: 0.3, max: 6, step: 0.1 }],
  ['night.bulb.corePeak', 'uBulbCore', 'z', { group: G_BULB, label: 'Bulb core brightness', default: 2.8, min: 0, max: 10, step: 0.05 }],
  ['night.bulb.coreSharp', 'uBulbCore', 'w', { group: G_BULB, label: 'Bulb core sharpness', default: 2.2, min: 0.2, max: 10, step: 0.1 }],
  ['night.bulb.halo', 'uBulbHalo', 'x', { group: G_BULB, label: 'Bulb halo (diffusion) strength', default: 0.22, min: 0, max: 2, step: 0.01 }],
  ['night.bulb.haloFalloff', 'uBulbHalo', 'y', { group: G_BULB, label: 'Bulb halo falloff (low = wide)', default: 0.9, min: 0.1, max: 4, step: 0.05 }],
  ['night.bulb.span', 'uBulbHalo', 'z', { group: G_BULB, label: 'Halo extent (core radii)', default: 3, min: 1.5, max: 12, step: 0.25 }],
  ['night.bulb.gain', 'uBulbHalo', 'w', { group: G_BULB, label: 'Near bulbs overall gain', default: 1, min: 0, max: 4, step: 0.05 }],
  ['night.bulb.poolGain', 'uBulbHand', 'z', { group: G_BULB, label: 'Ground light pools', default: 0.3, min: 0, max: 2, step: 0.01 }],
  ['night.bulb.handoverStart', 'uBulbHand', 'x', { group: G_FAR3, label: 'Near->far handover start (m)', default: 3500, min: 3500, max: 4400, step: 50 }],
  ['night.bulb.handoverEnd', 'uBulbHand', 'y', { group: G_FAR3, label: 'Near->far handover end (m)', default: 4500, min: 3600, max: 4500, step: 50 }],
  ['night.far3d.falloff', 'uBulbFar', 'x', { group: G_FAR3, label: 'Density falloff exponent', default: 2.2, min: 0, max: 5, step: 0.05 }],
  ['night.far3d.fadeStart', 'uBulbFar', 'y', { group: G_FAR3, label: 'Fade-out start (m)', default: 17000, min: 5000, max: 60000, step: 500 }],
  ['night.far3d.fadeEnd', 'uBulbFar', 'z', { group: G_FAR3, label: 'Fade-out end (m)', default: 20000, min: 5500, max: 60000, step: 500 }],
  ['night.far3d.gain', 'uBulbFar', 'w', { group: G_FAR3, label: 'Far points brightness', default: 0.65, min: 0, max: 4, step: 0.05 }],
];
for (const [id, , , spec] of BULB_KNOBS) defineTunable(id, spec);
// Horizon radius of the far field (CPU-side only: cells beyond it are never built or uploaded).
defineTunable('night.far3d.range', { group: G_FAR3, label: 'Far points range (m)', default: 20000, min: 5000, max: 60000, step: 1000 });
// One shared set of uniform objects for all three materials.
const BULB_UNIFORMS = {
  uBulbCore: { value: new THREE.Vector4() },
  uBulbHalo: { value: new THREE.Vector4() },
  uBulbHand: { value: new THREE.Vector4() },
  uBulbFar: { value: new THREE.Vector4() },
  uNightMaster: NIGHT_MASTER, // shared "All night lights" master (night_master.js)
};
for (const [id, name, comp] of BULB_KNOBS) {
  BULB_UNIFORMS[name].value[comp] = getTunable(id);
  onTunable(id, (v) => { BULB_UNIFORMS[name].value[comp] = v; });
}
const BULB_PARS = /* glsl */`
      uniform vec4 uBulbCore;  // core min m, core min px, core peak, core sharpness
      uniform vec4 uBulbHalo;  // halo strength, halo falloff, quad span (core radii), near gain
      uniform vec4 uBulbHand;  // handover start m, handover end m, pool gain, -
      uniform vec4 uBulbFar;   // far density exponent, fade-out start m, fade-out end m, far gain
      uniform float uNightMaster; // all-lights master brightness (emission only)
`;

const _up = new THREE.Vector3(0, 0, 1);
const _v2 = new THREE.Vector2();

/** mode: 'pool' | 'bulb' | 'far'. */
function makeHouseLightMaterial(mode) {
  const pool = mode === 'pool';
  const far = mode === 'far';
  const mat = new THREE.ShaderMaterial({
    fog: true,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uLevel: { value: 0 },
        uViewH: { value: 1080 },
      },
    ]),
    vertexShader: /* glsl */`
      uniform float uViewH;${BULB_PARS}
      varying vec2 vUv;
      varying vec3 vTint;
      varying float vFade;
      #include <fog_pars_vertex>
      void main() {
        vUv = position.xy;
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0, 0.6, 0.3);
        #endif
        ${pool ? /* glsl */`
        // Ground pool: the instance matrix lays the unit quad on the slope.
        // Slide every vertex along its view ray towards the camera (screen
        // position unchanged) so terrain LOD error cannot bury the pool.
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vec3 toCam = cameraPosition - wp.xyz;
        float dist = length(toCam);
        vFade = 1.0 - smoothstep(uBulbHand.x, uBulbHand.y, dist);
        wp.xyz += toCam * (min(0.6 + 0.004 * dist, 0.5 * dist) / max(dist, 1e-3));
        vec4 mvPosition = viewMatrix * wp;
        ` : /* glsl */`
        // Camera-facing point. Core radius = max(0.45 m, 1.5 px); the quad
        // spans 3 core radii for the short halo.
        vec3 centre = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        vec4 mvC = viewMatrix * vec4(centre, 1.0);
        float dist = max(-mvC.z, 1.0);
        float pxM = dist * 2.0 / (projectionMatrix[1][1] * uViewH);
        float coreR = max(uBulbCore.x, uBulbCore.y * pxM);
        ${far ? /* glsl */`
        // Horizon layer: fades in where the near layer fades out, out by
        // 17-20 km. Each light keeps a fixed hash h (matrix [0][0] - 1) and
        // shows while the keep fraction (3.5 km / d)^2.2 exceeds it, so the
        // density falls off smoothly and no light ever flickers.
        float h = instanceMatrix[0][0] - 1.0;
        float keep = min(1.0, pow(3500.0 / dist, uBulbFar.x));
        vFade = smoothstep(uBulbHand.x, uBulbHand.y, dist)
          * (1.0 - smoothstep(uBulbFar.y, max(uBulbFar.z, uBulbFar.y + 1.0), dist))
          * smoothstep(h, h + 0.08, keep) * uBulbFar.w;
        mvC.xyz *= 1.0 - min(1.5 + 0.003 * dist, 0.5 * dist) / dist;
        ` : /* glsl */`
        // Fade out before the rebuild range edge (the far layer takes over).
        // Kind 2 (matrix [1][1]) = lamp station on a lit street: the real
        // lamp heads and road pools cover the first 1.1 km, so fade in after.
        float kind = instanceMatrix[1][1];
        vFade = (1.0 - smoothstep(uBulbHand.x, uBulbHand.y, dist)) * uBulbHalo.w
          * (kind > 1.5 ? smoothstep(900.0, 1100.0, dist) : 1.0);
        // Pull towards the camera so the bulb is never buried in its own wall.
        mvC.xyz *= 1.0 - min(1.5 + 0.002 * dist, 0.5 * dist) / dist;
        `}
        vec4 mvPosition = mvC + vec4(position.xy * coreR * uBulbHalo.z, 0.0, 0.0);
        `}
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uLevel;${BULB_PARS}
      varying vec2 vUv;
      varying vec3 vTint;
      varying float vFade;
      #include <common>
      #include <fog_pars_fragment>
      void main() {
        float r = length(vUv);
        if (r >= 1.0) discard;
        ${pool ? /* glsl */`
        float t = 1.0 - r * r;
        float I = uBulbHand.z * t * t;
        ` : /* glsl */`
        float rc = r * uBulbHalo.z;                // in core radii
        // Smaller hard core, wider diffuse halo (haze), similar peak.
        float core = uBulbCore.z * exp(-rc * rc * uBulbCore.w);
        float halo = uBulbHalo.x * exp(-rc * uBulbHalo.y);
        float I = (core + halo) * smoothstep(1.0, 0.8, r);
        `}
        I *= uLevel * vFade * uNightMaster;
        if (I < 0.002) discard;
        gl_FragColor = vec4(vTint * I, 1.0);
        #include <fog_fragment>
        #ifdef USE_FOG
          // Additive: fog may only extinguish the light, never add fogColor
          // (that would paint fog-tinted discs over every pool at dusk).
          gl_FragColor.rgb -= fogColor * fogFactor;
        #endif
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  Object.assign(mat.uniforms, BULB_UNIFORMS);
  return mat;
}

function makeMesh(scene, geo, mat, cap, name, order) {
  const mesh = new THREE.InstancedMesh(geo, mat, cap);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.visible = false;
  mesh.renderOrder = order;
  mesh.name = name;
  scene.add(mesh);
  return mesh;
}

export class HouseLights {
  constructor(scene) {
    this.scene = scene;
    this.count = 0;
    this.farCount = 0;
    const geo = new THREE.PlaneGeometry(2, 2);
    this.geometry = geo;
    this.poolMaterial = makeHouseLightMaterial('pool');
    this.bulbMaterial = makeHouseLightMaterial('bulb');
    this.farMaterial = makeHouseLightMaterial('far');
    this.poolMesh = makeMesh(scene, geo, this.poolMaterial, HOUSE_LIGHT_CAP, 'house-light-pools', 1);
    this.bulbMesh = makeMesh(scene, geo, this.bulbMaterial, HOUSE_LIGHT_CAP, 'house-light-bulbs', 2);
    this.farMesh = makeMesh(scene, geo, this.farMaterial, FAR_CAP, 'house-light-far', 2);
    const setViewH = (renderer) => {
      renderer.getDrawingBufferSize(_v2);
      const h = Math.max(1, _v2.y);
      this.bulbMaterial.uniforms.uViewH.value = h;
      this.farMaterial.uniforms.uViewH.value = h;
    };
    this.bulbMesh.onBeforeRender = setViewH;
    this.farMesh.onBeforeRender = setViewH;
    this.field = new NightLightField();
    this._level = 0;
    this._pending = null;
    this._last = null;
    this._nearMissing = false;
    this._farNew = 0;
    this._farDirty = false;
    onTunable('night.far3d.falloff', () => { this._farDirty = true; });
    onTunable('night.far3d.fadeEnd', () => { this._farDirty = true; });   // _writeFar skips cells past fadeEnd
    this.field.setFarRange(getTunable('night.far3d.range'));
    onTunable('night.far3d.range', (v) => {
      if (this.field.setFarRange(v)) this._farDirty = true;
    });
    this._cache = new WeakMap();
    this._cacheVer = -1;
    this._places = null;
    this.stats = { near: 0, nearRecords: 0, far: 0, rebuildMs: 0, farMs: 0 };
  }

  /** Place nodes ({x, z, kind, name}) for the village fallback; null disables it. */
  setPlaces(places) {
    this._places = Array.isArray(places) ? places : null;
  }

  /**
   * Re-place the near lights around the camera. `sys` is the BuildingSystem
   * (baked settlement + streets, destroyed set and grounding cache).
   */
  rebuild(sys, camX, camZ, range = HOUSE_LIGHT_RANGE) {
    this._pending = [sys, camX, camZ, range];
    this._last = this._pending;
    const s = sys.customSettlement;
    const f = this.field;
    f.setSources(s?.buildings, sys.customStreets, this._places);
    if (f.setCentre(camX, camZ)) this._farDirty = true;
    // Invisible by day: remember the request and place lazily at dusk, once
    // the field grids exist (built in small steps from setLevel).
    if (this._level <= 0.02 || !f.basicsReady) return;
    this._pending = null;
    const t0 = performance.now();
    if (this._cacheVer !== f.version) {
      this._cache = new WeakMap();
      this._cacheVer = f.version;
    }
    let n = 0;
    this._pool = this.poolMesh.instanceMatrix.array;
    this._bulb = this.bulbMesh.instanceMatrix.array;
    this._pc = this.poolMesh.instanceColor.array;
    this._bc = this.bulbMesh.instanceColor.array;
    const r2 = range * range;
    if (s && Array.isArray(s.buildings)) {
      const cand = sys._buildingsInBox(s, camX, camZ, range);
      let near = [];
      let d2s = [];
      for (let i = 0; i < cand.length; i++) {
        const b = cand[i];
        if (!LIT_KINDS.has(b.kind)) continue;
        const dx = b.x - camX;
        const dz = b.z - camZ;
        const d2 = dx * dx + dz * dz;
        if (d2 > r2) continue;
        near.push(b);
        d2s.push(d2);
      }
      // Only order by distance when the cap could actually bind.
      if (near.length > HOUSE_LIGHT_CAP) {
        const idx = near.map((_, i) => i).sort((a, b) => d2s[a] - d2s[b]);
        near = idx.map((i) => near[i]);
      }
      for (let i = 0; i < near.length && n < HOUSE_LIGHT_CAP; i++) {
        const b = near[i];
        const L = this._place(sys, b);
        if (!L) continue;
        const key = buildingKey(s, b);
        if (sys.destroyed?.has(key) || sys.collapsing?.has(key)) continue;
        n = this._write(n, L);
      }
    }
    const nHouses = n;
    // Field records: corners, main-road stations, village fallback.
    this._nearMissing = false;
    const C = FIELD_CELL;
    const ix0 = Math.floor((camX - range) / C), ix1 = Math.floor((camX + range) / C);
    const iz0 = Math.floor((camZ - range) / C), iz1 = Math.floor((camZ + range) / C);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const rec = f.cellRecords(ix, iz);
        if (!rec) { this._nearMissing = true; continue; }
        for (let o = 0; o < rec.length && n < HOUSE_LIGHT_CAP; o += REC) {
          const dx = rec[o + 16] - camX;
          const dz = rec[o + 18] - camZ;
          if (dx * dx + dz * dz > r2) continue;
          n = this._writeRec(n, rec, o);
        }
      }
    }
    this.count = n;
    for (const mesh of [this.poolMesh, this.bulbMesh]) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.stats.near = n;
    this.stats.nearRecords = n - nHouses;
    this.stats.rebuildMs = performance.now() - t0;
    if (this._farDirty) this._writeFar();
    this._applyVisibility();
  }

  /** Store light `L` at slot `n` of the pool and bulb buffers; returns n + 1. */
  _write(n, L) {
    const pool = this._pool;
    const bulb = this._bulb;
    pool.set(L.m, n * 16);
    // Bulb: identity rotation / scale, translation only ([1][1] = kind 1).
    const o = n * 16;
    bulb.fill(0, o, o + 16);
    bulb[o] = 1; bulb[o + 5] = 1; bulb[o + 10] = 1; bulb[o + 15] = 1;
    bulb[o + 12] = L.bx; bulb[o + 13] = L.by; bulb[o + 14] = L.bz;
    this._pc[n * 3] = this._bc[n * 3] = L.r;
    this._pc[n * 3 + 1] = this._bc[n * 3 + 1] = L.g;
    this._pc[n * 3 + 2] = this._bc[n * 3 + 2] = L.b;
    return n + 1;
  }

  /** Store field record `rec[o..]` at slot `n`; returns n + 1. */
  _writeRec(n, rec, o) {
    const pool = this._pool;
    const bulb = this._bulb;
    const p = n * 16;
    for (let i = 0; i < 16; i++) pool[p + i] = rec[o + i];
    bulb.fill(0, p, p + 16);
    bulb[p] = 1; bulb[p + 5] = rec[o + 22]; bulb[p + 10] = 1; bulb[p + 15] = 1;
    bulb[p + 12] = rec[o + 16]; bulb[p + 13] = rec[o + 17]; bulb[p + 14] = rec[o + 18];
    this._pc[n * 3] = this._bc[n * 3] = rec[o + 19];
    this._pc[n * 3 + 1] = this._bc[n * 3 + 1] = rec[o + 20];
    this._pc[n * 3 + 2] = this._bc[n * 3 + 2] = rec[o + 21];
    return n + 1;
  }

  /**
   * Rewrite the far buffer from the ready field cells, nearest first. A point
   * is uploaded only if it can pass the shader keep test somewhere in its
   * cell (distance under-estimated by the 1 km centre slack).
   */
  _writeFar() {
    const t0 = performance.now();
    this._farDirty = false;
    this._farNew = 0;
    const f = this.field;
    const q = f.queue();
    // Beyond fadeEnd the shader fade is exactly zero, so those cells are skipped.
    const fadeEnd = getTunable('night.far3d.fadeEnd');
    const arr = this.farMesh.instanceMatrix.array;
    const col = this.farMesh.instanceColor.array;
    let n = 0;
    if (q) {
      for (let i = 0; i < q.length && n < FAR_CAP; i++) {
        const c = q[i];
        if (c.dmax < FAR_INNER - FIELD_CELL) continue;
        if (c.dmin - FIELD_CELL > fadeEnd) continue;
        const cell = f.cell(c.ix, c.iz);
        if (!cell) continue;
        const fa = cell.far;
        const dEff = Math.max(c.dmin - FIELD_CELL, 1);
        const keep = Math.min(1, Math.pow(FAR_INNER / dEff, getTunable('night.far3d.falloff')));
        for (let o = 0; o < fa.length && n < FAR_CAP; o += FAR) {
          const h = fa[o + 6];
          if (h >= keep) continue;
          const p = n * 16;
          arr.fill(0, p, p + 16);
          arr[p] = 1 + h; arr[p + 5] = 1; arr[p + 10] = 1; arr[p + 15] = 1;
          arr[p + 12] = fa[o]; arr[p + 13] = fa[o + 1]; arr[p + 14] = fa[o + 2];
          col[n * 3] = fa[o + 3];
          col[n * 3 + 1] = fa[o + 4];
          col[n * 3 + 2] = fa[o + 5];
          n++;
        }
      }
    }
    this.farCount = n;
    this.farMesh.count = n;
    this.farMesh.instanceMatrix.needsUpdate = true;
    this.farMesh.instanceColor.needsUpdate = true;
    this.stats.far = n;
    this.stats.farMs = performance.now() - t0;
  }

  /** True when every field cell the last near rebuild needs is ready. */
  _nearReady() {
    const [, camX, camZ, range] = this._last;
    const C = FIELD_CELL;
    for (let ix = Math.floor((camX - range) / C); ix <= Math.floor((camX + range) / C); ix++) {
      for (let iz = Math.floor((camZ - range) / C); iz <= Math.floor((camZ + range) / C); iz++) {
        if (!this.field.cell(ix, iz)) return false;
      }
    }
    return true;
  }

  /**
   * Deterministic per-building light placement, cached per building object.
   * Returns null when the house stays dark.
   */
  _place(sys, b) {
    const hit = this._cache.get(b);
    if (hit !== undefined) return hit;
    let L = null;
    const f = this.field;
    const qx = Math.round(b.x * 4);
    const qz = Math.round(b.z * 4);
    const tier = f.tierAt(b.x, b.z);
    if (hash2(qx, qz, 9101) < housePLit(tier, f.nb40(b.x, b.z))) L = this._placeLit(sys, b, qx, qz, tier);
    this._cache.set(b, L);
    return L;
  }

  _placeLit(sys, b, qx, qz, tier) {
    const h = hash2(qx, qz, 9103);
    const hr = hash2(qx, qz, 9107);
    // Pick a wall (door / yard side) and step just outside it.
    const side = Math.floor(h * 4);
    const cr = Math.cos(b.rot || 0);
    const sr = Math.sin(b.rot || 0);
    const alongU = side < 2;
    const sign = (side & 1) ? 1 : -1;
    const half = alongU ? b.w * 0.5 : b.d * 0.5;
    const su = alongU ? sign : 0;
    const sv = alongU ? 0 : sign;
    // Outward unit vector in world XZ (Euler(0, rot, 0) convention).
    const ox = su * cr + sv * sr;
    const oz = -su * sr + sv * cr;
    const R = 5 + 10 * hr;
    const px = b.x + ox * (half + R * 0.45);
    const pz = b.z + oz * (half + R * 0.45);
    const py = terrainHeight(px, pz);
    if (!Number.isFinite(py) || py < 0.25) return null;
    // Terrain slope under the pool (forward differences).
    const e = Math.max(2, R * 0.6);
    const gxS = (terrainHeight(px + e, pz) - py) / e;
    const gzS = (terrainHeight(px, pz + e) - py) / e;
    _n.set(-gxS, 1, -gzS).normalize();
    _q.setFromUnitVectors(_up, _n);
    _p.set(px, py + 0.25, pz);
    _s.set(R, R, 1);
    _m.compose(_p, _q, _s);
    const w = WARM_RGB[Math.floor(hash2(qx, qz, 9109) * WARM_RGB.length) % WARM_RGB.length];
    const bright = (0.75 + 0.5 * hash2(qx, qz, 9113)) * TIER_BRIGHT[tier];
    return {
      m: Float32Array.from(_m.elements),
      bx: b.x + ox * (half + 0.5),
      by: sys._ground(b).floorY + 2.2,
      bz: b.z + oz * (half + 0.5),
      r: w[0] * bright, g: w[1] * bright, b: w[2] * bright,
    };
  }

  /** Emissive level (sky lightLevel, 0 by day). Called every frame. */
  setLevel(level) {
    this._level = level;
    this.poolMaterial.uniforms.uLevel.value = level;
    this.bulbMaterial.uniforms.uLevel.value = level;
    this.farMaterial.uniforms.uLevel.value = level;
    if (level > 0.02 && this._last) {
      const f = this.field;
      // Field work runs only at night, a few ms per frame.
      if (!f.done) this._farNew += f.step(FIELD_BUDGET_MS);
      if (this._pending && f.basicsReady) {
        this.rebuild(...this._pending);
      } else if (this._nearMissing && this._farNew > 0 && this._nearReady()) {
        this.rebuild(...this._last);
      }
      if (this._farDirty || this._farNew >= FAR_REWRITE_CELLS || (this._farNew > 0 && f.done)) {
        this._writeFar();
      }
    }
    this._applyVisibility();
  }

  _applyVisibility() {
    const on = this._level > 0.02;
    this.poolMesh.visible = on && this.count > 0;
    this.bulbMesh.visible = on && this.count > 0;
    this.farMesh.visible = on && this.farCount > 0;
  }

  dispose() {
    this.poolMesh.removeFromParent();
    this.bulbMesh.removeFromParent();
    this.farMesh.removeFromParent();
    this.geometry.dispose();
    this.poolMaterial.dispose();
    this.bulbMaterial.dispose();
    this.farMaterial.dispose();
  }
}
