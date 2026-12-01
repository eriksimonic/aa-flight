// Shared exterior materials for the F-16C (one instance per finish).
import * as THREE from 'three';
import { defineTunable, bindUniform } from '../../core/tunables.js';
import { createAirframeTexture, createWingTexture } from './textures.js';

export function createF16Materials() {
  const bodyTex = createAirframeTexture();
  const wingTexR = createWingTexture(false);
  const wingTexL = createWingTexture(true);

  const bodyMat = new THREE.MeshStandardMaterial({
    map: bodyTex, color: 0xffffff, roughness: 0.56, metalness: 0.18,
  });
  const wingMatR = new THREE.MeshStandardMaterial({
    map: wingTexR, color: 0xffffff, roughness: 0.58, metalness: 0.18,
  });
  const wingMatL = new THREE.MeshStandardMaterial({
    map: wingTexL, color: 0xffffff, roughness: 0.58, metalness: 0.18,
  });
  const spineMat = new THREE.MeshStandardMaterial({
    color: 0x646e77, roughness: 0.55, metalness: 0.2,
  });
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
