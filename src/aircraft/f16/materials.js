// Shared exterior materials for the F-16C (one instance per finish).
import * as THREE from 'three';
import { defineTunable, bindUniform } from '../../core/tunables.js';
import { HAS_DOM, SKIN_BOUNDS, createSkinPlanTexture, createSkinSideTexture } from './textures.js';

// ---------------------------------------------------------------------------
// Projected airframe skin (I-C60)
// ---------------------------------------------------------------------------
// The painted skin materials (body, wings, spine) do not use the meshes' UVs.
// Each fragment looks up three code-drawn layout sheets by its REST position
// in jet space (plan view for up-facing skin, plan view for the underside,
// side elevation for the flanks and the fin), then a tileable gen-AI detail
// tile adds plate tonal variation (R), airflow grime streaks (G) and
// bare-aluminium chips (B). The rest position / normal are baked once per
// geometry into `afRestP` / `afRestN`, so the paint stays glued to control
// surfaces when they deflect.

/** Live skin-look knobs (shared uniforms; change `.value` to tune). */
export const F16_SKIN = {
  /** x plate tone, y streaks, z bare-metal chips, w fine speckle. */
  amount: { value: new THREE.Vector4(0.25, 0.24, 0.5, 0.3) },
  /** Tile size in metres: x tone, y streak width, z streak length, w chips. */
  tile: { value: new THREE.Vector4(3.1, 1.9, 5.2, 1.25) },
};

// Live tunables (group "skin"): one slider per vector component.
const G_SKIN = 'skin';
for (const [id, vec, comp, spec] of [
  ['skin.tone', F16_SKIN.amount, 'x', { label: 'Plate tone variation', default: 0.25, min: 0, max: 1, step: 0.01 }],
  ['skin.streaks', F16_SKIN.amount, 'y', { label: 'Grime streaks', default: 0.24, min: 0, max: 1, step: 0.01 }],
  ['skin.chips', F16_SKIN.amount, 'z', { label: 'Bare-metal chips', default: 0.5, min: 0, max: 1, step: 0.01 }],
  ['skin.speckle', F16_SKIN.amount, 'w', { label: 'Fine speckle', default: 0.3, min: 0, max: 1, step: 0.01 }],
  ['skin.toneTile', F16_SKIN.tile, 'x', { label: 'Tone tile (m)', default: 3.1, min: 0.5, max: 10, step: 0.05 }],
  ['skin.streakWidth', F16_SKIN.tile, 'y', { label: 'Streak tile width (m)', default: 1.9, min: 0.3, max: 8, step: 0.05 }],
  ['skin.streakLength', F16_SKIN.tile, 'z', { label: 'Streak tile length (m)', default: 5.2, min: 0.5, max: 15, step: 0.05 }],
  ['skin.chipTile', F16_SKIN.tile, 'w', { label: 'Chip / speckle tile (m)', default: 1.25, min: 0.2, max: 6, step: 0.05 }],
]) {
  defineTunable(id, { group: G_SKIN, ...spec });
  // bindUniform writes `.value`; route it into the vector component.
  bindUniform(id, { set value(v) { vec.value[comp] = v; } });
}

const DETAIL_URL ='./media/f16_skin_detail.jpg';
let skinShared = null;

function neutralDetail() {
  // Mid-grey tone / streaks, no chips: the look before the tile has loaded.
  const t = new THREE.DataTexture(new Uint8Array([128, 128, 0, 255]), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

/** Layout sheets + detail tile, built once and shared by every jet. */
function skinUniforms() {
  if (skinShared) return skinShared;
  const afDetail = { value: neutralDetail() };
  skinShared = {
    afTop: { value: createSkinPlanTexture(false) },
    afBot: { value: createSkinPlanTexture(true) },
    afSide: { value: createSkinSideTexture() },
    afDetail,
    afAmt: F16_SKIN.amount,
    afTile: F16_SKIN.tile,
  };
  new THREE.TextureLoader().load(DETAIL_URL, (tex) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.NoColorSpace; // data channels, not colour
    tex.anisotropy = 8;
    const old = afDetail.value;
    afDetail.value = tex;
    old.dispose();
  }, undefined, () => { /* keep the neutral tile */ });
  return skinShared;
}

const _rel = new THREE.Matrix4();
const _nrm = new THREE.Matrix3();
const _v = new THREE.Vector3();

/** Bake jet-space rest position / normal into the geometry (once). */
function bakeRest(geometry, object) {
  const pos = geometry.attributes.position;
  if (!pos || geometry.attributes.afRestP) return;
  let root = object;
  while (root && root.name !== 'F-16C') root = root.parent;
  if (root) _rel.copy(root.matrixWorld).invert().multiply(object.matrixWorld);
  else _rel.identity();
  _nrm.getNormalMatrix(_rel);
  const n = pos.count;
  const P = new Float32Array(n * 3);
  const N = new Float32Array(n * 3);
  const nor = geometry.attributes.normal;
  for (let i = 0; i < n; i++) {
    _v.fromBufferAttribute(pos, i).applyMatrix4(_rel);
    P[i * 3] = _v.x; P[i * 3 + 1] = _v.y; P[i * 3 + 2] = _v.z;
    if (nor) _v.fromBufferAttribute(nor, i).applyMatrix3(_nrm).normalize();
    else _v.set(0, 1, 0);
    N[i * 3] = _v.x; N[i * 3 + 1] = _v.y; N[i * 3 + 2] = _v.z;
  }
  geometry.setAttribute('afRestP', new THREE.BufferAttribute(P, 3));
  geometry.setAttribute('afRestN', new THREE.BufferAttribute(N, 3));
  // This runs inside the draw of a geometry whose GL buffers and vertex-array
  // state were already set up for the frame, and three caches that state by
  // attribute identity, so the new attributes would never be bound. Dropping
  // the geometry's GL state after the frame makes the next frame rebuild it
  // with them (the CPU data is untouched; one frame draws with zeros).
  setTimeout(() => geometry.dispose(), 0);
}

const B = SKIN_BOUNDS;
const f = (v) => v.toFixed(4);
const SKIN_VERT_PARS = /* glsl */`
attribute vec3 afRestP;
attribute vec3 afRestN;
varying vec3 vAfP;
varying vec3 vAfN;
`;
const SKIN_FRAG_PARS = /* glsl */`
uniform sampler2D afTop;
uniform sampler2D afBot;
uniform sampler2D afSide;
uniform sampler2D afDetail;
uniform vec4 afAmt;
uniform vec4 afTile;
varying vec3 vAfP;
varying vec3 vAfN;
float afWear = 0.0;
float afTone = 0.5;
vec3 afSkin() {
  vec3 p = vAfP;
  vec3 n = normalize(vAfN + vec3(0.0, 1e-4, 0.0));
  // Plan sheets for up/down-facing skin, side sheet for everything else.
  float wy = pow(abs(n.y), 5.0);
  float ws = pow(max(abs(n.x), abs(n.z)), 5.0);
  float ky = wy / (wy + ws + 1e-5);
  vec2 uvT = vec2((p.x - ${f(B.x0)}) / ${f(B.x1 - B.x0)}, (p.z - ${f(B.z0)}) / ${f(B.z1 - B.z0)});
  vec2 uvS = vec2((p.z - ${f(B.z0)}) / ${f(B.z1 - B.z0)}, (${f(B.y1)} - p.y) / ${f(B.y1 - B.y0)});
  uvS.y = clamp(uvS.y, 0.004, 0.996);
  // Explicit gradients: the top/bottom and port/starboard switches are not
  // continuous, so implicit derivatives would pick a blurry mip on the switch.
  vec2 gTx = dFdx(uvT), gTy = dFdy(uvT);
  vec2 gSx = dFdx(uvS) * vec2(1.0, 0.5), gSy = dFdy(uvS) * vec2(1.0, 0.5);
  vec3 cTop = textureGrad(afTop, uvT, gTx, gTy).rgb;
  vec3 cBot = textureGrad(afBot, uvT, gTx, gTy).rgb;
  vec3 cPlan = mix(cBot, cTop, smoothstep(-0.08, 0.08, n.y));
  vec2 uvSide = vec2(uvS.x, (uvS.y + step(n.x, 0.0)) * 0.5);
  vec3 cSide = textureGrad(afSide, uvSide, gSx, gSy).rgb;
  vec3 col = mix(cSide, cPlan, ky);
#ifdef AF_STORES_PLAIN
  // Drop tanks share the wing material: plain light grey below the wing plane.
  col = mix(col, vec3(0.352, 0.392, 0.429), smoothstep(-0.44, -0.52, p.y));
#endif
  // Gen-AI detail tile, sampled in the same two planes (z = airflow axis).
  vec2 qa = vec2(p.x, p.z);
  vec2 qb = vec2(p.y + 0.37, p.z);
  vec2 sT = vec2(1.0 / afTile.x);
  vec2 sS = vec2(1.0 / afTile.y, 1.0 / afTile.z);
  vec2 sW = vec2(1.0 / afTile.w);
  vec3 dTone = mix(texture2D(afDetail, qb * sT).rgb, texture2D(afDetail, qa * sT).rgb, ky);
  float streak = mix(texture2D(afDetail, qb * sS + 0.31).g, texture2D(afDetail, qa * sS + 0.31).g, ky);
  vec3 dFine = mix(texture2D(afDetail, qb * sW + 0.63).rgb, texture2D(afDetail, qa * sW + 0.63).rgb, ky);
  afTone = dTone.r;
  col *= 1.0 + afAmt.x * (dTone.r - 0.5) * 2.0;
  col *= 1.0 + afAmt.w * (dFine.r - 0.5) * 0.6;
  col *= 1.0 + afAmt.y * (streak - 0.5) * 2.0;
  // Bare-metal chips, clustered where the large-scale tone is "worn".
  float chips = smoothstep(0.50, 0.80, dFine.b) * smoothstep(0.62, 0.38, dTone.r);
  afWear = clamp(chips * afAmt.z, 0.0, 1.0);
  col = mix(col, vec3(0.42, 0.44, 0.46), afWear);
  return max(col, vec3(0.0));
}
`;

function applySkin(mat, storesPlain = false) {
  const U = skinUniforms();
  mat.color.set(0xffffff);
  if (storesPlain) mat.defines = { ...(mat.defines || {}), AF_STORES_PLAIN: '' };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SKIN_VERT_PARS}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vAfP = afRestP;\n  vAfN = afRestN;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${SKIN_FRAG_PARS}`)
      .replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.rgb *= afSkin();')
      .replace('#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\n  roughnessFactor = clamp(roughnessFactor + (0.5 - afTone) * 0.30 - afWear * 0.22, 0.2, 1.0);')
      .replace('#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\n  metalnessFactor = mix(metalnessFactor, 0.85, afWear);');
  };
  mat.customProgramCacheKey = () => `f16skin${storesPlain ? 1 : 0}`;
  mat.onBeforeRender = (_r, _s, _c, geometry, object) => bakeRest(geometry, object);
  return mat;
}

export function createF16Materials() {
  // Headless (tests): plain FS 36270 / FS 36118 base colours, no shader work.
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x7f878e, roughness: 0.56, metalness: 0.18,
  });
  const wingMatR = new THREE.MeshStandardMaterial({
    color: 0x525962, roughness: 0.58, metalness: 0.18,
  });
  const wingMatL = new THREE.MeshStandardMaterial({
    color: 0x525962, roughness: 0.58, metalness: 0.18,
  });
  const spineMat = new THREE.MeshStandardMaterial({
    color: 0x525962, roughness: 0.55, metalness: 0.2,
  });
  if (HAS_DOM) {
    applySkin(bodyMat);
    applySkin(spineMat);
    applySkin(wingMatL);
    applySkin(wingMatR, true); // also on the drop tanks (stores.js)
  }
  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x3b4147, roughness: 0.52, metalness: 0.42,
  });
  const radomeMat = new THREE.MeshStandardMaterial({
    color: 0x565d63, roughness: 0.74, metalness: 0.08,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x9aa2a8, roughness: 0.32, metalness: 0.82,
  });
  const titaniumMat = new THREE.MeshStandardMaterial({
    color: 0x7d848c, roughness: 0.38, metalness: 0.78,
  });
  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x2a2d33, roughness: 0.64, metalness: 0.35,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x1b1d1f, roughness: 0.92, metalness: 0.05,
  });
  // Dark S-duct interior: rendered from the inside of the throat.
  const intakeInnerMat = new THREE.MeshBasicMaterial({
    color: 0x090b0d, side: THREE.BackSide,
  });
  const intakeThroatMat = new THREE.MeshBasicMaterial({ color: 0x090b0d });

  // Gold-tinted ITO polycarbonate canopy (adjusted for cockpit vs external).
  // The shader patch makes it read as glass from outside (I-C49): the tint is
  // light face-on and builds up toward grazing angles (Fresnel), reflections
  // and sun glints keep their strength instead of fading with the opacity,
  // and fine used-plastic scratches catch the light.
  const scratchTex = getCanopyScratchTexture();
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xc29e58,
    emissive: 0x1b1508,
    emissiveIntensity: 0.35,
    roughness: 0.08,
    metalness: 0.35,
    transparent: true,
    opacity: 0.52,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  glassMat.onBeforeCompile = (shader) => {
    shader.uniforms.uScratch = { value: scratchTex };
    shader.uniforms.uOutFace = canopyGlassEnv.uOutFace;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCanopyPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCanopyPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vCanopyPos;\nuniform sampler2D uScratch;\nuniform float uOutFace;\n${CANOPY_UV_GLSL}`)
      .replace('#include <opaque_fragment>', /* glsl */`
        {
          float cNdv = abs(dot(normalize(normal), normalize(vViewPosition)));
          float cFres = pow(1.0 - cNdv, 3.0);
          float cScr = texture2D(uScratch, canopyUv(vCanopyPos)).r;
          vec3 cSpec = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
          float cSpecL = dot(cSpec, vec3(0.2126, 0.7152, 0.0722));
          outgoingLight *= 1.0 + cScr * 0.3;
          diffuseColor.a = clamp(diffuseColor.a * mix(uOutFace, 1.75, cFres) + cScr * 0.045 + cSpecL * 0.8, 0.0, 1.0);
        }
        #include <opaque_fragment>`);
  };
  glassMat.customProgramCacheKey = () => 'f16-canopy-glass-v2';

  const canopyInnerMat = createCanopyInnerMaterial(scratchTex);
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x2f3539, roughness: 0.48, metalness: 0.45,
  });
  return { bodyMat, wingMatR, wingMatL, spineMat, darkTrimMat, radomeMat, metalMat, titaniumMat, carbonMat, tireMat, intakeInnerMat, intakeThroatMat, glassMat, canopyInnerMat, frameMat };
}

// ---------------------------------------------------------------------------
// Canopy glass (I-C49)
// ---------------------------------------------------------------------------

/**
 * Live lighting for the cockpit-side canopy glass. Shared uniform objects:
 * cockpit.js writes them every frame (day/night level, sun direction), the
 * interior glass shader reads them. uLight scales everything the glass ADDS
 * (sheen, reflections, scratches), so at night the canopy does not glow.
 */
export const canopyGlassEnv = {
  uLight: { value: 1 },
  uSun: { value: 1 },
  uSunDir: { value: new THREE.Vector3(0.45, 0.78, 0.42).normalize() },
  uOutFace: { value: 1.0 },
  uTintAmt: { value: 2.0 },
  uBase: { value: 0.10 },
  uFresnel: { value: 0.6 },
  uScratchAmt: { value: 0.12 },
  uHaze: { value: 0.06 },
};

// Live tunables (group "canopy"); defaults = the restored glass look.
const G_CANOPY = 'canopy';
for (const [id, u, spec] of [
  ['canopy.base', 'uBase', { label: 'Cockpit glass base dimming', default: 0.10, min: 0, max: 0.5, step: 0.005 }],
  ['canopy.tint', 'uTintAmt', { label: 'Cockpit glass tint colour strength', default: 2, min: 0, max: 4, step: 0.05 }],
  ['canopy.fresnel', 'uFresnel', { label: 'Cockpit glass fresnel', default: 0.6, min: 0, max: 1, step: 0.01 }],
  ['canopy.scratches', 'uScratchAmt', { label: 'Cockpit glass scratches', default: 0.12, min: 0, max: 0.6, step: 0.005 }],
  ['canopy.haze', 'uHaze', { label: 'Cockpit glass haze', default: 0.06, min: 0, max: 0.3, step: 0.005 }],
  ['canopy.outFace', 'uOutFace', { label: 'Outside glass face-on opacity factor', default: 1, min: 0, max: 3, step: 0.05 }],
]) {
  defineTunable(id, { group: G_CANOPY, ...spec });
  bindUniform(id, canopyGlassEnv[u]);
}

/** Object-space position -> scratch UV (wraps around the bubble, runs along Z). */
const CANOPY_UV_GLSL = /* glsl */`
  vec2 canopyUv(vec3 p) { return vec2(p.z * 1.7, atan(p.x, p.y - 0.45) * 1.1); }
`;

let _scratchTex = null;
/**
 * Procedural used-polycarbonate texture (512², tileable, built once, no DOM):
 * R = hairline scratches (mostly along one wipe direction, slightly curved),
 * G = soft low-frequency haze.
 */
export function getCanopyScratchTexture(size = 512) {
  if (_scratchTex) return _scratchTex;
  const d = new Uint8Array(size * size * 4);
  const m = size - 1;
  let s = 0x2f6e2b1;
  const rnd = () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  const put = (x, y, v) => {
    const i = ((y & m) * size + (x & m)) * 4;
    d[i] = Math.min(255, d[i] + v);
  };
  for (let k = 0; k < 900; k++) {
    let x = rnd() * size;
    let y = rnd() * size;
    let a = k % 4 ? 0.55 + (rnd() - 0.5) * 1.1 : rnd() * Math.PI * 2;
    const curl = (rnd() - 0.5) * 0.03;
    const len = 16 + rnd() * rnd() * 240;
    const v = 30 + rnd() * rnd() * 200;
    for (let t = 0; t < len; t++) {
      const w = v * Math.sin((Math.PI * t) / len);
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const fx = x - xi;
      const fy = y - yi;
      put(xi, yi, w * (1 - fx) * (1 - fy));
      put(xi + 1, yi, w * fx * (1 - fy));
      put(xi, yi + 1, w * (1 - fx) * fy);
      put(xi + 1, yi + 1, w * fx * fy);
      x += Math.cos(a);
      y += Math.sin(a);
      a += curl;
    }
  }
  const k2 = (Math.PI * 2) / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const g = 0.5 + 0.22 * Math.sin(k2 * (x + 2 * y) + 1.3) + 0.16 * Math.sin(k2 * (3 * x - y))
        + 0.10 * Math.sin(k2 * (2 * x + 5 * y) + 0.7);
      const i = (y * size + x) * 4;
      d[i + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      d[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(d, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  _scratchTex = tex;
  return tex;
}

/**
 * Cockpit-side canopy glass: a closed shell around the pilot's eye.
 *
 * - Never near-clipped. The cockpit camera's near plane (0.22 m) is farther
 *   away than the glass over the pilot's head (~0.10 m), and at the 140° lens
 *   FOV the near plane's corners are ~1.1 m from the eye, so a normally
 *   projected shell was cut to a dome around the HUD with untinted sky beyond
 *   (I-C49). The shader clamps the glass depth to the near plane instead
 *   (gl_FragDepth), so the shell covers the whole frame at any look angle,
 *   FOV or head position. Depth still tests against the cockpit interior.
 * - Blending is "transmit + add": dst * alpha + rgb. alpha is the glass
 *   transmission (a faint, slightly Fresnel-weighted dimming), rgb is what the
 *   glass adds: sky/cockpit reflection at grazing angles and scratches + haze
 *   that light up toward the sun, all scaled by the live light level.
 */
export function createCanopyInnerMaterial(scratchTex = getCanopyScratchTexture()) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTint: { value: new THREE.Color(0xb8b090) },
      uSheen: { value: new THREE.Color(0xdde8f0) },
      uBase: canopyGlassEnv.uBase,
      uFresnel: canopyGlassEnv.uFresnel,
      uScratchAmt: canopyGlassEnv.uScratchAmt,
      uHaze: canopyGlassEnv.uHaze,
      uTintAmt: canopyGlassEnv.uTintAmt,
      uScratch: { value: scratchTex },
      uLight: canopyGlassEnv.uLight,
      uSun: canopyGlassEnv.uSun,
      uSunDir: canopyGlassEnv.uSunDir,
    },
    vertexShader: /* glsl */`
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vP;
      varying vec3 vWN;
      varying vec3 vWV;
      varying vec2 vClip;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec4 mv = viewMatrix * wp;
        vN = normalMatrix * normal;
        vV = -mv.xyz;
        vP = position;
        vWN = mat3(modelMatrix) * normal;
        vWV = cameraPosition - wp.xyz;
        gl_Position = projectionMatrix * mv;
        // Depth clamp. The true clip z/w go to the fragment shader, which
        // writes the real depth clamped to the near plane; the rasteriser gets
        // z = 0, so the shell only clips at the eye plane (w = 0), never at
        // the near plane. (A per-vertex clamp is not enough: the triangles
        // around the eye are large and would be cut by the far plane.)
        vClip = gl_Position.zw;
        gl_Position.z = 0.0;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uTint;
      uniform vec3 uSheen;
      uniform float uBase;
      uniform float uFresnel;
      uniform float uScratchAmt;
      uniform float uHaze;
      uniform float uTintAmt;
      uniform float uLight;
      uniform float uSun;
      uniform vec3 uSunDir;
      uniform sampler2D uScratch;
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vP;
      varying vec3 vWN;
      varying vec3 vWV;
      varying vec2 vClip;
      ${CANOPY_UV_GLSL}
      void main() {
        gl_FragDepth = clamp(0.5 * vClip.x / max(vClip.y, 1e-6) + 0.5, 0.0, 1.0);
        float ndv = abs(dot(normalize(vN), normalize(vV)));
        float fres = pow(1.0 - ndv, 4.0);
        vec3 toEye = normalize(vWV);
        // Faint mirror image in the inner face: sky above, dark cockpit below.
        vec3 refl = reflect(-toEye, -normalize(vWN));
        vec3 reflCol = mix(uTint * 0.3, uSheen, smoothstep(-0.3, 0.6, refl.y));
        vec2 uv = canopyUv(vP);
        // Glass close to the eye (overhead, beside the helmet) is out of focus:
        // blur (mip bias) and fade its scratches instead of drawing fat lines.
        float focus = clamp(length(vWV) / 0.7, 0.0, 1.0);
        float blur = (1.0 - focus) * 3.0;
        vec4 s1 = texture2D(uScratch, uv, blur) * mix(0.35, 1.0, focus);
        float s2 = texture2D(uScratch, uv * 0.37 + 0.31, blur).r * focus;
        // Scratches and haze scatter light: strongest looking toward the sun.
        float sunAlign = pow(max(dot(-toEye, uSunDir), 0.0), 6.0);
        float lit = 0.45 + 2.4 * uSun * sunAlign;
        float scratch = (s1.r + s2 * 0.5) * uScratchAmt * lit;
        float haze = (0.5 + 0.5 * s1.g) * uHaze * lit;
        vec3 add = uLight * (uTint * uTintAmt * uBase + reflCol * fres * uFresnel + uSheen * (scratch + haze));
        float transmit = 1.0 - clamp(uBase + fres * uFresnel * 0.8 + scratch * 0.5, 0.0, 0.6);
        gl_FragColor = vec4(add, transmit);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.SrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  // Not used by the shader; < 1 marks it as glass for the hangar's part hiding.
  mat.opacity = 0.5;
  return mat;
}
