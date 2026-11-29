// Near-camera precipitation and wind streaks. They are drawn AFTER the cloud
// composite (VolumetricCloudPass overlay) so a storm's rain stays in front of
// the cloud wall; a manual depth test against the resolved scene depth keeps
// them behind the cockpit, airframe and terrain. With no cloud pass (Low
// quality) uUseDepth is 0 and they render in the main scene as before.
import * as THREE from 'three';
import { mulberry32 } from '../../world/noise.js';

export function depthUniforms() {
  return {
    uSceneDepth: { value: null },
    uDepthSize: { value: new THREE.Vector2(1, 1) },
    uUseDepth: { value: 0 },
  };
}

const DEPTH_TEST_GLSL = /* glsl */`
  uniform sampler2D uSceneDepth;
  uniform vec2 uDepthSize;
  uniform float uUseDepth;
  bool behindScene() {
    if (uUseDepth < 0.5) return false;
    float sd = texelFetch(uSceneDepth, ivec2(gl_FragCoord.xy), 0).r;
    return gl_FragCoord.z > sd;
  }
`;

export function makeWindStreaks(group) {
  const count = 260;
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  const rng = mulberry32(44109);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (rng() - 0.5) * 160;
    pos[i * 3 + 1] = (rng() - 0.5) * 90;
    pos[i * 3 + 2] = (rng() - 0.5) * 160;
    seed[i] = rng();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uCamPos: { value: new THREE.Vector3() },
      uDrift: { value: new THREE.Vector3() },
      uIntensity: { value: 0 },
      uColor: { value: new THREE.Color(0xdce8f0) },
      ...depthUniforms(),
    },
    vertexShader: /* glsl */`
      attribute float aSeed;
      uniform vec3 uCamPos;
      uniform vec3 uDrift;
      varying float vA;
      void main() {
        vec3 box = vec3(160.0, 90.0, 160.0);
        vec3 worldOff = position + uDrift * (0.75 + aSeed * 0.55) - uCamPos;
        vec3 p = mod(worldOff + box * 0.5, box) - box * 0.5;
        float d = length(p);
        vA = smoothstep(5.0, 18.0, d) * (1.0 - smoothstep(42.0, 78.0, d));
        vec4 mv = viewMatrix * vec4(uCamPos + p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((320.0 + aSeed * 240.0) / max(4.0, -mv.z), 1.5, 5.5);
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uIntensity;
      uniform vec3 uColor;
      varying float vA;
      ${DEPTH_TEST_GLSL}
      void main() {
        if (behindScene()) discard;
        vec2 c = gl_PointCoord - 0.5;
        float r = length(c * vec2(1.0, 2.2));
        float soft = smoothstep(0.5, 0.05, r);
        float a = soft * vA * uIntensity * 0.34;
        if (a < 0.008) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  group.add(points);
  return { points, mat, drift: new THREE.Vector3() };
}

export function makeRain(group) {
  const count = 5000;
  const pos = new Float32Array(count * 3);
  const speed = new Float32Array(count);
  const rng = mulberry32(99123);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (rng() - 0.5) * 340;
    pos[i * 3 + 1] = rng() * 320;
    pos[i * 3 + 2] = (rng() - 0.5) * 340;
    speed[i] = 35 + rng() * 30;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uRain: { value: 0 },
      uWind: { value: new THREE.Vector2() },
      uColor: { value: new THREE.Color(0xaec7d8) },
      ...depthUniforms(),
    },
    vertexShader: /* glsl */`
      attribute float aSpeed;
      uniform float uTime;
      uniform vec3 uCamPos;
      uniform vec2 uWind;
      varying float vA;
      void main() {
        vec3 p = position;
        p.y = mod(p.y - uTime * aSpeed, 320.0);
        p.x = mod(p.x + uWind.x * 0.4 * uTime, 340.0) - 170.0;
        p.z = mod(p.z + uWind.y * 0.4 * uTime, 340.0) - 170.0;
        float dist = length(p - vec3(0.0, 160.0, 0.0));
        vA = 1.0 - smoothstep(40.0, 180.0, dist);
        vec4 mv = viewMatrix * vec4(uCamPos + vec3(0.0, -160.0, 0.0) + p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(1400.0 / max(1.0, -mv.z), 1.5, 7.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uRain;
      uniform vec3 uColor;
      varying float vA;
      ${DEPTH_TEST_GLSL}
      void main() {
        if (behindScene()) discard;
        vec2 c = gl_PointCoord - 0.5;
        float streak = smoothstep(0.10, 0.0, abs(c.x)) * smoothstep(0.5, 0.1, abs(c.y));
        float a = streak * vA * uRain * 0.85;
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 6;
  group.add(points);
  return { points, mat };
}
