// Night house lights (I-A44): one warm porch / window light per lit OSM house.
//
// Each light is anchored to a real baked building and has two parts:
//   - bulb: a small camera-facing point just outside a wall, ~2.2 m above the
//     floor. Its core never shrinks below ~1.5 px, so a village 1-2 km away
//     still reads as a cluster of distinct sharp points.
//   - pool: a 5-15 m radius warm disc draped on the ground in front of that
//     wall. The ground between houses stays dark (no area fill).
// Dense town fabric gets a much lower lit chance, so towns that already carry
// the terrain street / window lights barely change.
import * as THREE from 'three';
import { hash2 } from '../noise.js';
import { terrainHeight } from '../terrain.js';
import { buildingKey } from './constants.js';

export const HOUSE_LIGHT_RANGE = 4500;   // metres around the camera
const HOUSE_LIGHT_CAP = 7000;
const DENSITY_CELL = 40;                 // metres: neighbour-count grid pitch

const LIT_KINDS = new Set(['house', 'apartment']);

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _n = new THREE.Vector3();
const _up = new THREE.Vector3(0, 0, 1);
const _c = new THREE.Color();
const _v2 = new THREE.Vector2();

const WARM = [
  new THREE.Color(1.0, 0.60, 0.26),  // incandescent porch
  new THREE.Color(1.0, 0.70, 0.40),  // warm LED
  new THREE.Color(1.0, 0.54, 0.20),  // sodium-ish yard lamp
];

function makeHouseLightMaterial(bulb) {
  return new THREE.ShaderMaterial({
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
      uniform float uViewH;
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
        ${bulb ? /* glsl */`
        // Camera-facing point. Core radius = max(0.45 m, 1.5 px); the quad
        // spans 3 core radii for the short halo.
        vec3 centre = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        vec4 mvC = viewMatrix * vec4(centre, 1.0);
        float dist = max(-mvC.z, 1.0);
        float pxM = dist * 2.0 / (projectionMatrix[1][1] * uViewH);
        float coreR = max(0.45, 1.5 * pxM);
        // Fade out before the rebuild range edge (no pop, no lone cluster
        // seen from high altitude).
        vFade = 1.0 - smoothstep(3500.0, 4500.0, dist);
        // Pull towards the camera so the bulb is never buried in its own wall.
        mvC.xyz *= 1.0 - min(1.5 + 0.002 * dist, 0.5 * dist) / dist;
        vec4 mvPosition = mvC + vec4(position.xy * coreR * 3.0, 0.0, 0.0);
        ` : /* glsl */`
        // Ground pool: the instance matrix lays the unit quad on the slope.
        // Slide every vertex along its view ray towards the camera (screen
        // position unchanged) so terrain LOD error cannot bury the pool.
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vec3 toCam = cameraPosition - wp.xyz;
        float dist = length(toCam);
        vFade = 1.0 - smoothstep(3500.0, 4500.0, dist);
        wp.xyz += toCam * (min(0.6 + 0.004 * dist, 0.5 * dist) / max(dist, 1e-3));
        vec4 mvPosition = viewMatrix * wp;
        `}
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uLevel;
      varying vec2 vUv;
      varying vec3 vTint;
      varying float vFade;
      #include <common>
      #include <fog_pars_fragment>
      void main() {
        float r = length(vUv);
        if (r >= 1.0) discard;
        ${bulb ? /* glsl */`
        float rc = r * 3.0;                        // in core radii
        float core = exp(-rc * rc * 1.6);
        float halo = 0.10 * exp(-rc * 1.4);
        float I = (3.2 * core + halo) * smoothstep(1.0, 0.8, r);
        ` : /* glsl */`
        float t = 1.0 - r * r;
        float I = 0.30 * t * t;
        `}
        I *= uLevel * vFade;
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
}

export class HouseLights {
  constructor(scene) {
    this.scene = scene;
    this.count = 0;
    const geo = new THREE.PlaneGeometry(2, 2);
    this.geometry = geo;
    this.poolMaterial = makeHouseLightMaterial(false);
    this.bulbMaterial = makeHouseLightMaterial(true);
    this.poolMesh = new THREE.InstancedMesh(geo, this.poolMaterial, HOUSE_LIGHT_CAP);
    this.bulbMesh = new THREE.InstancedMesh(geo, this.bulbMaterial, HOUSE_LIGHT_CAP);
    const setViewH = (renderer) => {
      renderer.getDrawingBufferSize(_v2);
      this.bulbMaterial.uniforms.uViewH.value = Math.max(1, _v2.y);
    };
    this.bulbMesh.onBeforeRender = setViewH;
    for (const [mesh, name, order] of [[this.poolMesh, 'house-light-pools', 1], [this.bulbMesh, 'house-light-bulbs', 2]]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(HOUSE_LIGHT_CAP * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.visible = false;
      mesh.renderOrder = order;
      mesh.name = name;
      scene.add(mesh);
    }
    this._level = 0;
    this._pending = null;
    this._grid = null;
    this._gridFor = null;
    this._cache = new WeakMap();
  }

  /**
   * Re-place the lights around the camera. `sys` is the BuildingSystem (for
   * the baked settlement, destroyed set and grounding cache).
   */
  rebuild(sys, camX, camZ, range = HOUSE_LIGHT_RANGE) {
    // Invisible by day: remember the request and place lazily at dusk.
    this._pending = [sys, camX, camZ, range];
    if (this._level <= 0.02) return;
    this._pending = null;
    const s = sys.customSettlement;
    let n = 0;
    if (s && Array.isArray(s.buildings)) {
      const cand = sys._buildingsInBox(s, camX, camZ, range);
      const r2 = range * range;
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
      const pool = this.poolMesh.instanceMatrix.array;
      const bulb = this.bulbMesh.instanceMatrix.array;
      const pc = this.poolMesh.instanceColor.array;
      const bc = this.bulbMesh.instanceColor.array;
      for (let i = 0; i < near.length && n < HOUSE_LIGHT_CAP; i++) {
        const b = near[i];
        const L = this._place(sys, s, b);
        if (!L) continue;
        const key = buildingKey(s, b);
        if (sys.destroyed?.has(key) || sys.collapsing?.has(key)) continue;
        pool.set(L.m, n * 16);
        // Bulb: identity rotation / scale, translation only.
        const o = n * 16;
        bulb.fill(0, o, o + 16);
        bulb[o] = 1; bulb[o + 5] = 1; bulb[o + 10] = 1; bulb[o + 15] = 1;
        bulb[o + 12] = L.bx; bulb[o + 13] = L.by; bulb[o + 14] = L.bz;
        pc[n * 3] = bc[n * 3] = L.r;
        pc[n * 3 + 1] = bc[n * 3 + 1] = L.g;
        pc[n * 3 + 2] = bc[n * 3 + 2] = L.b;
        n++;
      }
    }
    this.count = n;
    for (const mesh of [this.poolMesh, this.bulbMesh]) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.setLevel(this._level);
  }

  /** Settlement-wide neighbour-count grid (camera independent, built once). */
  _densityGrid(s) {
    if (this._gridFor === s && this._grid) return this._grid;
    const grid = new Map();
    for (const b of s.buildings) {
      const k = Math.floor(b.x / DENSITY_CELL) * 100003 + Math.floor(b.z / DENSITY_CELL);
      grid.set(k, (grid.get(k) || 0) + 1);
    }
    this._grid = grid;
    this._gridFor = s;
    this._cache = new WeakMap();
    return grid;
  }

  /**
   * Deterministic per-building light placement, cached per building object.
   * Returns null when the house stays dark.
   */
  _place(sys, s, b) {
    const grid = this._densityGrid(s);
    const hit = this._cache.get(b);
    if (hit !== undefined) return hit;
    let L = null;
    // Neighbours in the surrounding 3x3 block (120 m square).
    const gx = Math.floor(b.x / DENSITY_CELL);
    const gz = Math.floor(b.z / DENSITY_CELL);
    let nb = 0;
    for (let ix = -1; ix <= 1; ix++) {
      for (let iz = -1; iz <= 1; iz++) nb += grid.get((gx + ix) * 100003 + gz + iz) || 0;
    }
    const qx = Math.round(b.x * 4);
    const qz = Math.round(b.z * 4);
    const pLit = 0.78 * Math.min(1, Math.max(0.10, 1 - (nb - 14) / 18));
    if (hash2(qx, qz, 9101) < pLit) L = this._placeLit(sys, b, qx, qz);
    this._cache.set(b, L);
    return L;
  }

  _placeLit(sys, b, qx, qz) {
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
    const tint = WARM[Math.floor(hash2(qx, qz, 9109) * WARM.length) % WARM.length];
    const bright = 0.75 + 0.5 * hash2(qx, qz, 9113);
    _c.copy(tint).multiplyScalar(bright);
    return {
      m: Float32Array.from(_m.elements),
      bx: b.x + ox * (half + 0.5),
      by: sys._ground(b).floorY + 2.2,
      bz: b.z + oz * (half + 0.5),
      r: _c.r, g: _c.g, b: _c.b,
    };
  }

  /** Emissive level (sky lightLevel, 0 by day). */
  setLevel(level) {
    this._level = level;
    this.poolMaterial.uniforms.uLevel.value = level;
    this.bulbMaterial.uniforms.uLevel.value = level;
    if (level > 0.02 && this._pending) {
      this.rebuild(...this._pending);   // calls back into setLevel
      return;
    }
    const on = level > 0.02 && this.count > 0;
    this.poolMesh.visible = on;
    this.bulbMesh.visible = on;
  }

  dispose() {
    this.poolMesh.removeFromParent();
    this.bulbMesh.removeFromParent();
    this.geometry.dispose();
    this.poolMaterial.dispose();
    this.bulbMaterial.dispose();
  }
}
