// ShaderMaterial for footprint-extruded buildings (walls + roofs in one draw).
// Same aerial haze and night-window scheme as the box buildings, so towns
// blend into the valley air and light up the same way at dusk.
// Uniforms that BuildingSystem.update() drives: uSunDir, uSunColor, uAmbient,
// uSkyColor, uNight (and uTime, ticked there too).

import * as THREE from 'three';
import { AERIAL_HAZE_GLSL } from '../buildings/materials.js';

const VERT = /* glsl */`
  attribute vec2 aUv;
  attribute vec4 aBld;
  attribute vec3 aCol;
  varying vec3 vWorld;
  varying vec3 vN;
  varying vec2 vUv;
  varying vec4 vBld;
  varying vec3 vCol;
  #include <fog_pars_vertex>
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    vUv = aUv;
    vBld = aBld;
    vCol = aCol;
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAG = /* glsl */`
  uniform vec3 uSunDir, uSunColor, uAmbient, uSkyColor;
  uniform float uNight, uTime;
  varying vec3 vWorld;
  varying vec3 vN;
  varying vec2 vUv;
  varying vec4 vBld;
  varying vec3 vCol;
  #include <common>
  #include <fog_pars_fragment>

  float h21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    vec3 n = normalize(vN);
    // vBld.w = kind + 8 * isRoof + 16 * isFlatRoof (see geometry.js)
    float code = vBld.w;
    float isFlat = step(16.0, code);
    float isRoof = step(8.0, mod(code, 16.0));
    float seed = vBld.z;
    vec2 bc = vBld.xy;
    float bseed = h21(vec2(floor(bc.x * 0.5) + seed * 0.173, floor(bc.y * 0.5) + 0.37));
    float ndl = max(dot(n, uSunDir), 0.0);
    float wrap = max(dot(n, uSunDir) * 0.5 + 0.5, 0.0);
    vec3 lightCol = uAmbient * 1.15 + uSunColor * (ndl * 0.72 + wrap * 0.22);
    float day = 1.0 - uNight;
    vec3 col;

    if (isRoof < 0.5) {
      // ---- walls: u = metres along the facade, v = metres above local ground
      float u = vUv.x;
      float v = vUv.y;
      vec2 cuv = vec2(u / 3.6, (v - 0.7) / 3.0);
      vec2 g = fract(cuv);
      vec2 cell = floor(cuv);
      vec2 fw = max(fwidth(cuv), vec2(0.003));
      vec2 aa = clamp(fw * 0.75, vec2(0.004), vec2(0.24));
      float winX = smoothstep(0.22 - aa.x, 0.22 + aa.x, g.x) * (1.0 - smoothstep(0.78 - aa.x, 0.78 + aa.x, g.x));
      float winY = smoothstep(0.28 - aa.y, 0.28 + aa.y, g.y) * (1.0 - smoothstep(0.80 - aa.y, 0.80 + aa.y, g.y));
      float nyq = smoothstep(0.30, 0.85, max(fw.x, fw.y));
      float win = mix(winX * winY, 0.5, nyq);
      float wall = 1.0 - smoothstep(0.55, 0.85, abs(n.y));
      win *= wall;

      // Plaster with per-tile mottling, grime toward the base.
      vec3 plaster = vCol * (0.93 + 0.10 * h21(floor(vec2(u, v) * vec2(0.7, 1.3)) + seed));
      plaster *= mix(0.70, 1.0, smoothstep(0.0, 1.6, v));

      vec3 wallCol = plaster * lightCol;
      // Daytime glazing: dark with a faint sky reflection on the sun side.
      vec3 glassDay = mix(vec3(0.05, 0.065, 0.08), vec3(0.16, 0.20, 0.25), clamp(wrap, 0.0, 1.0));
      col = mix(wallCol, glassDay * lightCol * 1.1, win * day * 0.9);

      // Night: dark glass unless the room is lit. Occupancy follows the box
      // buildings: houses 10-18% of bays, one house in five asleep.
      col *= 1.0 - win * 0.55 * uNight;
      if (uNight > 0.001) {
        float occ = (0.10 + 0.08 * bseed) * step(0.18, h21(vec2(bseed * 13.1, seed + 3.3)));
        float cs = h21(cell * 1.37 + vec2(bseed * 31.0, seed * 0.71));
        float swT = uTime / (60.0 + 90.0 * cs) + cs * 17.0;
        float sw = floor(swT);
        float rollA = step(1.0 - occ, h21(cell * 2.13 + vec2(bseed * 31.0, sw * 7.7 + 31.7)));
        float rollB = step(1.0 - occ, h21(cell * 2.13 + vec2(bseed * 31.0, (sw + 1.0) * 7.7 + 31.7)));
        float lit = mix(rollA, rollB, smoothstep(0.0, 0.015, fract(swT))) * win;
        vec3 winCol = mix(vec3(1.0, 0.78, 0.42), vec3(1.0, 0.62, 0.25), step(0.5, cs));
        float bright = 0.38 + 0.60 * h21(cell * 3.17 + vec2(bseed * 13.0, 7.1));
        col += winCol * lit * uNight * 1.10 * bright;
        col += vec3(1.0, 0.55, 0.18) * lit * uNight * 0.05 * bright;
      }
      // Contact shadow at the skirt so the wall sits on the ground.
      col *= mix(0.60, 1.0, smoothstep(-1.0, 0.4, v));
    } else {
      // ---- roofs: tile courses along the slope, or flat gravel/bitumen
      float courseY = vWorld.y / 0.30;
      float row = fract(courseY);
      float rowFw = fwidth(courseY);
      float rowLine = smoothstep(0.0, 0.12, row) * (1.0 - smoothstep(0.84, 1.0, row));
      float rowFade = 1.0 - smoothstep(0.30, 0.80, rowFw);
      float rowShade = mix(1.0, 0.80 + 0.20 * rowLine, rowFade);
      float off = fract((vUv.x + vUv.y) / 0.42 + floor(courseY) * 0.5);
      float tileEdge = smoothstep(0.0, 0.10, off) * (1.0 - smoothstep(0.90, 1.0, off));
      float mottle = h21(floor(vUv * 2.5) + seed);
      vec3 tiles = vCol * rowShade * (0.90 + 0.10 * tileEdge) * (0.88 + 0.24 * mottle);
      vec3 flatR = vCol * (0.92 + 0.12 * h21(floor(vUv * 0.5) + seed * 0.3));
      vec3 roofAlb = mix(tiles, flatR, isFlat);
      col = roofAlb * lightCol;
      // Night: roofs keep a little of the sky glow, not a hard black lid.
      col = mix(col, uSkyColor * 0.06 + vec3(0.004, 0.006, 0.010), uNight * 0.25);
    }

    ${AERIAL_HAZE_GLSL}

    gl_FragColor = vec4(col, 1.0);
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Shared material for every footprint tile. */
export function makeFootprintMaterial() {
  return new THREE.ShaderMaterial({
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d8) },
        uAmbient: { value: new THREE.Color(0x334455) },
        uSkyColor: { value: new THREE.Color(0x8fb4c8) },
        uNight: { value: 0 },
        uTime: { value: 0 },
      },
    ]),
    vertexShader: VERT,
    fragmentShader: FRAG,
  });
}
