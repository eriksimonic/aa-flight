// Volumetric town glow: the air over a lit town scatters its combined street
// and window light into a warm low haze shaped like the town itself.
//
// One instanced box per town (single draw call, additive). Each fragment
// marches the camera ray through its box (16 jittered steps) and integrates a
// density = town light (baked city/night map: fabric G x light energy B, the
// same product the terrain's lit-street term uses) x exp(-height / scale
// height). Weather (sky.nightUniforms.uHaze) thickens and deepens the layer:
// faint in clear air, a clear glowing dome over the town in haze/overcast.
// Front faces + depth test, so mountains in front occlude the glow; the
// volume fades out as the camera enters it (seen from inside, the lit streets
// and terrain glow carry the scene). Node-safe: no WebGL at import time.
import * as THREE from 'three';
import { terrainHeight } from '../terrain.js';
import { NIGHT_MASTER } from '../night_master.js';

const MAX_TOWNS = 32;
const TOP_M = 650;       // box height above the town ground
const BELOW_M = 80;      // box skirt below the town ground (hills inside)

const VERT = /* glsl */`
  attribute vec4 aTown;          // groundY, strength, 0, 0
  varying vec3 vWorld;
  varying vec3 vBoxC;
  varying vec3 vBoxH;
  varying vec2 vTown;
  #include <common>
  #include <fog_pars_vertex>
  void main() {
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vBoxC = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vBoxH = 0.5 * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz),
                       length(instanceMatrix[2].xyz));
    vTown = aTown.xy;
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAG = /* glsl */`
  uniform sampler2D uCity;
  uniform vec4 uCityBounds;
  uniform float uNight, uHaze, uTime;
  uniform float uNightMaster; // all-lights master brightness (emission only)
  varying vec3 vWorld;
  varying vec3 vBoxC;
  varying vec3 vBoxH;
  varying vec2 vTown;
  #include <common>
  #include <fog_pars_fragment>

  float townLight(vec2 p) {
    vec2 uv = (p - uCityBounds.xy) * uCityBounds.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
    vec4 c = texture2D(uCity, uv);
    return smoothstep(0.03, 0.30, c.g * c.b);
  }

  void main() {
    if (uNight < 0.01) discard;
    vec3 ro = cameraPosition;
    vec3 rd = normalize(vWorld - ro);
    // Slab intersection with this town's box.
    vec3 bmin = vBoxC - vBoxH;
    vec3 bmax = vBoxC + vBoxH;
    vec3 inv = 1.0 / rd;
    vec3 t0 = (bmin - ro) * inv;
    vec3 t1 = (bmax - ro) * inv;
    vec3 tn = min(t0, t1);
    vec3 tf = max(t0, t1);
    float tEnter = max(max(max(tn.x, tn.y), tn.z), 0.0);
    float tExit = min(min(tf.x, tf.y), tf.z);
    if (tExit <= tEnter) discard;
    // Seen from inside (or right at) the volume it fades away; see header.
    vec3 q = max(abs(ro - vBoxC) - vBoxH, 0.0);
    float camOut = smoothstep(0.0, 900.0, length(q));
    if (camOut < 0.002) discard;

    float ground = vTown.x;
    float scaleH = mix(110.0, 260.0, uHaze);
    const int N = 16;
    float dt = (tExit - tEnter) / float(N);
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float acc = 0.0;
    for (int i = 0; i < N; i++) {
      float t = tEnter + (float(i) + jit) * dt;
      vec3 p = ro + rd * t;
      float h = p.y - ground;
      if (h < 0.0) break;            // the ray reached the town ground
      acc += townLight(p.xz) * exp(-h / scaleH) * dt;
    }
    // Optical depth -> in-scattered light, softly saturating so long grazing
    // paths become a dome instead of a flat white slab.
    float k = 1.2e-4 * mix(0.55, 2.4, uHaze) * vTown.y;
    float glow = 1.0 - exp(-acc * k * 3.0);
    vec3 col = vec3(1.0, 0.56, 0.24) * glow * 0.55 * uNight * uNightMaster * camOut;
    gl_FragColor = vec4(col, 1.0);
    // Fog stays off on this additive material (fog: false), so the chunk compiles
    // empty; kept for the src/world ShaderMaterial contract.
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Bright towns only: peaks of building density (records [x, z, ...]) over a
 * 1.2 km window that hold at least `minBuildings` buildings, >= 2.5 km apart.
 * Villages never reach the threshold, so they get no glow volume (their light
 * pollution is negligible); strength grows with town size.
 * @returns {Array<{x:number, z:number, r:number, strength:number, count:number}>}
 */
export function findBrightTowns(buildings, { minBuildings = 300, maxTowns = MAX_TOWNS } = {}) {
  if (!Array.isArray(buildings) || !buildings.length) return [];
  const C = 400;
  const cells = new Map();
  const key = (i, j) => i * 100003 + j;
  for (const b of buildings) {
    const x = Number(Array.isArray(b) ? b[0] : b?.x);
    const z = Number(Array.isArray(b) ? b[1] : b?.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const k = key(Math.floor(x / C), Math.floor(z / C));
    const c = cells.get(k);
    if (c) { c.n++; c.sx += x; c.sz += z; } else cells.set(k, { i: Math.floor(x / C), j: Math.floor(z / C), n: 1, sx: x, sz: z });
  }
  const win = [];
  for (const c of cells.values()) {
    let n = 0, sx = 0, sz = 0;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const o = cells.get(key(c.i + di, c.j + dj));
        if (o) { n += o.n; sx += o.sx; sz += o.sz; }
      }
    }
    if (n >= minBuildings) win.push({ x: sx / n, z: sz / n, count: n });
  }
  win.sort((a, b) => b.count - a.count);
  const out = [];
  for (const w of win) {
    if (out.length >= maxTowns) break;
    if (out.some((o) => Math.hypot(o.x - w.x, o.z - w.z) < 2500)) continue;
    out.push(w);
  }
  const top = out.length ? out[0].count : 1;
  return out.map((w) => ({
    x: w.x, z: w.z, count: w.count,
    r: Math.min(3200, Math.max(700, Math.sqrt(w.count) * 26)),
    // Steep with size: the big towns dominate, small dense settlements whisper.
    strength: Math.pow(w.count / top, 1.5),
  }));
}

export class TownGlowVolume {
  constructor(group) {
    this.group = group;
    this.mesh = null;
    this.uniforms = {
      uCity: { value: null },
      uCityBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
      uNight: { value: 0 },
      uHaze: { value: 0 },
      uTime: { value: 0 },
      uNightMaster: NIGHT_MASTER,
    };
  }

  /** City/night texture (G fabric, B light energy) and its xz bounds (Vector4 like uCityBounds). */
  setCityTexture(tex, bounds) {
    this.uniforms.uCity.value = tex || null;
    if (bounds) this.uniforms.uCityBounds.value.copy(bounds);
    this._sync();
  }

  /** Town sources [{x, z, r, strength}] (night_lights.js buildTownGlowSources). */
  setTowns(towns) {
    this.dispose();
    const list = (Array.isArray(towns) ? towns : []).slice(0, MAX_TOWNS);
    if (!list.length) return;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      fog: false,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    const town = new Float32Array(list.length * 4);
    const m = new THREE.Matrix4();
    let n = 0;
    for (const t of list) {
      const g = terrainHeight(t.x, t.z);
      if (!Number.isFinite(g)) continue;
      const half = t.r + 600;
      const h = TOP_M + BELOW_M;
      m.compose(new THREE.Vector3(t.x, g - BELOW_M + h * 0.5, t.z), new THREE.Quaternion(),
        new THREE.Vector3(half * 2, h, half * 2));
      mesh.setMatrixAt(n, m);
      town[n * 4] = g;
      town[n * 4 + 1] = Math.max(0.05, Math.min(1, t.strength ?? 1));
      n++;
    }
    mesh.count = n;
    geo.setAttribute('aTown', new THREE.InstancedBufferAttribute(town, 4));
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    mesh.name = 'town-glow-volume';
    mesh.visible = false;
    this.mesh = mesh;
    this.group.add(mesh);
    this._sync();
  }

  /** Share the sky's weather haze uniform (sky.nightUniforms.uHaze). */
  bindHaze(hazeUniform) {
    if (hazeUniform) this.uniforms.uHaze = hazeUniform;
    if (this.mesh) this.mesh.material.uniforms.uHaze = this.uniforms.uHaze;
  }

  setNight(night) {
    this.uniforms.uNight.value = night;
    this._sync();
  }

  _sync() {
    if (this.mesh) this.mesh.visible = this.uniforms.uNight.value > 0.01 && !!this.uniforms.uCity.value;
  }

  dispose() {
    if (!this.mesh) return;
    this.group.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh = null;
  }
}
