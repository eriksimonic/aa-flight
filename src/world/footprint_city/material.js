// ShaderMaterial for footprint-extruded buildings (walls + roofs in one draw).
// Same aerial haze and night-window scheme as the box buildings, so towns
// blend into the valley air and light up the same way at dusk.
//
// Lighting matches the terrain (MeshLambert under the same sun and hemisphere):
// albedo / pi * (sun * NdotL * shadow + sky hemisphere). The sun term samples
// the directional shadow map via getShadowMask(), so houses shade each other,
// the eaves and the terrain. Only the hemisphere term is occluded by the
// ambient terms (ground AO, eave shade).
//
// Uniforms that BuildingSystem.update() drives: uSunDir, uSunColor, uAmbient,
// uSkyColor, uNight (and uTime, ticked there too).

import * as THREE from 'three';
import { AERIAL_HAZE_GLSL } from '../buildings/materials.js';
import { NIGHT_MASTER } from '../night_master.js';

const VERT = /* glsl */`
  attribute vec2 aUv;
  attribute vec4 aBld;
  attribute vec3 aCol;
  attribute vec2 aAux;
  varying vec3 vWorld;
  varying vec3 vN;
  varying vec2 vUv;
  // flat: per-building seed/code/centroid must arrive bit-exact. Interpolated,
  // 137.0 can arrive as 136.99998 and the chaotic hashes (window presence, lit
  // rooms) then decorrelate per pixel: facade speckle that shimmers at night.
  flat varying vec4 vBld;
  varying vec3 vCol;
  varying vec2 vAux;
  #include <fog_pars_vertex>
  #include <shadowmap_pars_vertex>
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec3 wn = normalize(mat3(modelMatrix) * normal);
    vWorld = wp.xyz;
    vN = wn;
    vUv = aUv;
    vBld = aBld;
    vCol = aCol;
    vAux = aAux;
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
      vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * vec4( wp.xyz + wn * directionalLightShadows[ i ].shadowNormalBias, 1.0 );
    }
    #endif
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAG = /* glsl */`
  uniform vec3 uSunDir, uSunColor, uAmbient, uSkyColor;
  uniform float uNight, uLightOn, uTime;
  uniform float uNightMaster; // all-lights master brightness (emission only)
  // Far-LOD dissolve (FAR_FADE define only): distance band in metres.
  uniform vec2 uFarFade;
  float farBayer4(vec2 p) {
    vec2 f = floor(mod(p, 4.0));
    float m0 = mod(f.x, 2.0);
    float m1 = mod(f.y, 2.0);
    float m2 = floor(f.x * 0.5);
    float m3 = floor(f.y * 0.5);
    float v = mod(m0 + m1, 2.0) * 8.0 + m1 * 4.0 + mod(m2 + m3, 2.0) * 2.0 + m3;
    return (v + 0.5) / 16.0;
  }
  varying vec3 vWorld;
  varying vec3 vN;
  varying vec2 vUv;
  // flat: per-building seed/code/centroid must arrive bit-exact. Interpolated,
  // 137.0 can arrive as 136.99998 and the chaotic hashes (window presence, lit
  // rooms) then decorrelate per pixel: facade speckle that shimmers at night.
  flat varying vec4 vBld;
  varying vec3 vCol;
  varying vec2 vAux;
  #include <common>
  #include <fog_pars_fragment>
  #include <bsdfs>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>

  float h21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // Stable per-building hash channel k in 0..1 (bc = centroid, metres).
  float hk(vec2 bc, float seed, float k) {
    return h21(vec2(floor(bc.x) * 0.731 + k * 3.7, floor(bc.y) * 0.377 + seed * 1.13 + k * 0.91));
  }

  void main() {
    vec3 n = normalize(vN);
    // vBld.w = kind + 8 * isRoof + 16 * isFlat + 32 * isRidge + 64 * isChimney (geometry.js)
    float code = vBld.w;
    // bit 128: glazed tall building (shared appearance, isGlass). Only glazed
    // buildings get blue-grey glass; everything else gets warm dark window frames.
    float isGlassB = step(128.0, code);
    code = mod(code, 128.0);
    float isChimney = step(64.0, code);
    float isRidge = step(32.0, mod(code, 64.0)) * (1.0 - isChimney);
    float isFlat = step(16.0, mod(code, 32.0));
    float isRoof = step(8.0, mod(code, 16.0));
    float kind = mod(code, 8.0);
    // Block kinds (post-war apartments, commercial) get concrete and shop fronts.
    float isBlock = (1.0 - step(0.5, abs(kind - 1.0))) + (1.0 - step(0.5, abs(kind - 3.0)));
    float seed = vBld.z;
    vec2 bc = vBld.xy;
    float hA = hk(bc, seed, 1.0), hB = hk(bc, seed, 2.0), hC = hk(bc, seed, 3.0), hD = hk(bc, seed, 4.0);
    float hE = hk(bc, seed, 5.0), hF = hk(bc, seed, 6.0), hG = hk(bc, seed, 7.0), hH = hk(bc, seed, 8.0);
    float day = 1.0 - uNight;

    // Sun: sample the shadow map (own casters, eaves, terrain) while the sun is up.
    float sunUp = day * smoothstep(0.0, 0.2, uSunDir.y);
    float sh = mix(1.0, getShadowMask(), sunUp);
    float ndl = max(dot(n, uSunDir), 0.0);
    // 2.4 = the sky's DirectionalLight intensity, as the terrain uses.
    vec3 sunIrr = uSunColor * (2.4 * ndl * sh);
    vec3 gnd = vec3(0.13, 0.115, 0.09); // ground bounce, terrain-like
    vec3 skyIrr = 1.3 * mix(gnd, uAmbient, 0.5 + 0.5 * n.y);

    vec3 alb;
    float ao = 1.0;
    vec3 emis = vec3(0.0);

    if (isChimney > 0.5) {
      // Brick chimney: courses, mottling, soot on the cap.
      float row = fract(vWorld.y / 0.075);
      float bl = smoothstep(0.0, 0.08, row) * (1.0 - smoothstep(0.90, 1.0, row));
      float mott = h21(floor(vec2(vWorld.x + vWorld.z, vWorld.y) * vec2(4.0, 13.3)) + seed);
      alb = vCol * (0.84 + 0.12 * bl + 0.16 * mott);
      alb *= mix(1.0, 0.45, step(0.6, n.y));
    } else if (isRoof < 0.5) {
      // ---- walls: u = metres along the facade, v = metres above local ground.
      // u comes from world position, not the per-segment run: a footprint with a
      // repeated edge then gets identical window grids on both copies (no z-fight).
      // Measured from the building centroid, not the world origin: the tangent
      // comes from the interpolated normal, and its last-bit jitter times a
      // 30 km world coordinate moved u by metres per pixel (window cells picked
      // per pixel = facade speckle that shimmered with every camera move).
      // Copies of a repeated edge share the centroid, so their grids still match.
      float u = dot(vWorld.xz - bc, vec2(-n.z, n.x));
      float v = vUv.y;
      // Facade grammar: floor height 2.8-3.2 m, bay 2.9-4.1 m, per building.
      float fh = mix(2.8, 3.2, hA);
      float bay = mix(2.9, 4.1, hB);
      vec2 cuv = vec2(u / bay, (v - 0.8) / fh);
      vec2 cell = floor(cuv);
      vec2 g = fract(cuv);
      vec2 fw = max(fwidth(cuv), vec2(0.003));
      vec2 aa = clamp(fw * 0.75, vec2(0.004), vec2(0.24));
      float ww = mix(0.44, 0.56, hC);
      float wh = mix(0.52, 0.62, hD);
      float x0 = 0.5 - 0.5 * ww, x1 = 0.5 + 0.5 * ww;
      float y0 = 0.5 - 0.5 * wh + 0.04, y1 = y0 + wh;
      float winX = smoothstep(x0 - aa.x, x0 + aa.x, g.x) * (1.0 - smoothstep(x1 - aa.x, x1 + aa.x, g.x));
      float winY = smoothstep(y0 - aa.y, y0 + aa.y, g.y) * (1.0 - smoothstep(y1 - aa.y, y1 + aa.y, g.y));
      // About 9 % of bays are blind wall.
      float present = step(0.09, h21(cell * 1.73 + vec2(seed * 3.1, hE * 17.0)));
      float nyq = smoothstep(0.30, 0.85, max(fw.x, fw.y));
      float win = mix(winX * winY * present, 0.30 * present, nyq);

      // Shop glazing on the ground floor of block kinds: one glass pane per bay.
      float fwv = max(fwidth(v), 0.004);
      float fwu = max(fwidth(u / bay), 0.004);
      float shopY = smoothstep(0.35 - fwv, 0.35 + fwv, v) * (1.0 - smoothstep(2.9 - fwv, 2.9 + fwv, v));
      float bx = fract(u / bay);
      float shopX = smoothstep(0.07 - fwu, 0.07 + fwu, bx) * (1.0 - smoothstep(0.93 - fwu, 0.93 + fwu, bx));
      float shopM = isBlock * shopY * shopX * (1.0 - nyq);
      win = mix(win, 1.0, shopM);
      win *= 1.0 - smoothstep(0.55, 0.85, abs(n.y));

      // Shutters on about 45 % of houses (not blocks): either side of each window.
      float shutOn = step(0.55, hF) * (1.0 - isBlock) * (1.0 - nyq);
      float sw = 0.13;
      float sL = smoothstep(x0 - sw - aa.x, x0 - sw + aa.x, g.x) * (1.0 - smoothstep(x0 - 0.01 - aa.x, x0 - 0.01 + aa.x, g.x));
      float sR = smoothstep(x1 + 0.01 - aa.x, x1 + 0.01 + aa.x, g.x) * (1.0 - smoothstep(x1 + sw - aa.x, x1 + sw + aa.x, g.x));
      float shutter = max(sL, sR) * winY * present * shutOn;
      vec3 shutCol = hG < 0.34 ? vec3(0.05, 0.08, 0.055)
        : (hG < 0.67 ? vec3(0.085, 0.05, 0.03) : vec3(0.11, 0.11, 0.105));

      // Plaster: per-tile mottling and fine speckle (Nyquist-faded).
      // Low-frequency render mottling (about 3 m cells, weak), so no visible tiling.
      float mott = h21(floor(vec2(u, v) * vec2(0.35, 0.6)) + seed);
      vec3 plaster = vCol * (0.96 + 0.06 * mott);
      float sp = h21(floor(vec2(u, v) * 9.0) + seed * 0.37);
      float spFade = 1.0 - smoothstep(0.25, 0.7, max(fwidth(u), fwidth(v)) * 9.0);
      plaster *= mix(1.0, 0.97 + 0.06 * sp, spFade);
      // Rain streaks falling from the window sills, faded at distance.
      float stCol = h21(vec2(floor(u * 6.0), seed * 5.3 + 0.7));
      float stFade = 1.0 - smoothstep(0.25, 0.7, fwidth(u) * 6.0);
      float dBelow = max(0.0, y0 - g.y) * fh;
      float streak = smoothstep(0.6, 0.95, stCol) * stFade * (0.35 + 0.65 * winX) * exp(-dBelow * 0.5);
      plaster *= 1.0 - 0.22 * streak;
      // Darker plinth band, 0 to 0.6 m.
      float plinth = 1.0 - smoothstep(0.45, 0.65, v);
      plaster *= mix(1.0, 0.78, plinth);

      // Glass: dark, with a per-building tone; shop glass a little lighter.
      vec3 glassTone = mix(vec3(0.045, 0.058, 0.07), vec3(0.11, 0.135, 0.16), hH);
      vec3 frameTone = mix(vec3(0.085, 0.080, 0.072), vec3(0.12, 0.112, 0.10), hH);
      vec3 glass = mix(frameTone, glassTone, isGlassB);
      glass = mix(glass, vec3(0.16, 0.19, 0.22), shopM * 0.85);
      alb = mix(plaster, glass, win);
      alb = mix(alb, shutCol, shutter);

      // Ambient occlusion: soft gradient up from the ground, and a shadow band under the eave.
      float aoG = mix(0.55, 1.0, smoothstep(-0.8, 2.4, v));
      float dEave = max(vAux.x - vWorld.y, 0.0);
      float eaveAO = mix(0.55, 1.0, smoothstep(0.0, 1.1, dEave));
      ao = aoG * eaveAO;

      // Night: dark glass unless the room is lit. Occupancy follows the box
      // buildings: houses 10-18% of bays, one house in five asleep.
      alb *= 1.0 - win * 0.55 * uNight;
      if (uNight > 0.001) {
        float occ = (0.10 + 0.08 * hH) * step(0.18, h21(vec2(hH * 13.1, seed + 3.3)));
        float cs = h21(cell * 1.37 + vec2(hH * 31.0, seed * 0.71));
        float swT = uTime / (60.0 + 90.0 * cs) + cs * 17.0;
        float sws = floor(swT);
        float rollA = step(1.0 - occ, h21(cell * 2.13 + vec2(hH * 31.0, sws * 7.7 + 31.7)));
        float rollB = step(1.0 - occ, h21(cell * 2.13 + vec2(hH * 31.0, (sws + 1.0) * 7.7 + 31.7)));
        // Anti-sparkle: once a window cell nears pixel size the per-cell on/off
        // pick jumps from pixel to pixel as the camera moves (night flicker), so
        // it fades into its expectation (occupancy, mean brightness).
        float nyqLit = smoothstep(0.12, 0.45, max(fw.x, fw.y));
        float lit = mix(mix(rollA, rollB, smoothstep(0.0, 0.015, fract(swT))), occ, nyqLit) * win;
        vec3 winCol = mix(mix(vec3(1.0, 0.78, 0.42), vec3(1.0, 0.62, 0.25), step(0.5, cs)), vec3(1.0, 0.70, 0.33), nyqLit);
        float bright = mix(0.38 + 0.60 * h21(cell * 3.17 + vec2(hH * 13.0, 7.1)), 0.68, nyqLit);
        lit *= mix(1.0, 0.28, nyqLit); // far average reads as tan walls (see box shader)
        emis += winCol * lit * uLightOn * uNightMaster * 1.10 * bright;
        emis += vec3(1.0, 0.55, 0.18) * lit * uLightOn * uNightMaster * 0.05 * bright;
      }
    } else {
      // ---- roofs: tile courses along the slope, or flat gravel/bitumen
      float y = vWorld.y;
      float rise = max(vAux.y, 0.2);
      float f = clamp((y - vAux.x) / rise, 0.0, 1.0); // 0 at the eave, 1 at the ridge
      // Tile courses (horizontal, 0.30 m), Nyquist-faded.
      float courseY = y / 0.30;
      float row = fract(courseY);
      float rowFw = fwidth(courseY);
      float rowLine = smoothstep(0.0, 0.12, row) * (1.0 - smoothstep(0.84, 1.0, row));
      float rowFade = 1.0 - smoothstep(0.30, 0.80, rowFw);
      float rowShade = mix(1.0, 0.88 + 0.12 * rowLine, rowFade);
      float off = fract((vUv.x + vUv.y) / 0.42 + floor(courseY) * 0.5);
      float tileEdge = smoothstep(0.0, 0.10, off) * (1.0 - smoothstep(0.90, 1.0, off));
      float mott = h21(floor(vUv * 2.5) + seed);
      float mFade = 1.0 - smoothstep(0.25, 0.7, max(fwidth(vUv.x), fwidth(vUv.y)) * 2.5);
      vec3 tiles = vCol * rowShade * (0.94 + 0.06 * tileEdge) * mix(1.0, 0.86 + 0.28 * mott, mFade);
      // Grime: darker toward the eave, streaks running down the slope, moss near the eave on some roofs.
      vec2 nh = n.xz;
      float nl = length(nh);
      vec2 dd = nl > 1e-3 ? nh / nl : vec2(1.0, 0.0);
      float across = dot(vWorld.xz - bc, vec2(-dd.y, dd.x)); // centroid-relative: see walls
      float sc = across * 3.2;
      float sN = h21(vec2(floor(sc), seed * 2.7 + 0.5));
      float sFade = 1.0 - smoothstep(0.35, 0.8, fwidth(sc));
      float streak = smoothstep(0.55, 0.95, sN) * sFade * (0.35 + 0.65 * (1.0 - f));
      float eaveGrime = pow(1.0 - f, 2.0);
      float grime = 1.0 - (0.22 + 0.12 * hC) * eaveGrime - 0.12 * streak;
      float moss = step(0.66, hG) * pow(1.0 - f, 3.0) * 0.45;
      tiles = mix(tiles, tiles * vec3(0.66, 0.80, 0.56), moss);
      tiles *= grime;
      // Ridge cap: darker tile with a lighter line.
      tiles = mix(tiles, tiles * (0.85 + 0.3 * rowLine), isRidge);
      // Flat roofs: bitumen and gravel with lighter patches; speckle Nyquist-faded.
      float gFade = 1.0 - smoothstep(0.25, 0.7, fwidth(vWorld.x) * 6.0);
      float gr = h21(floor((vWorld.xz - bc) * 6.0) + seed * 0.3);
      vec3 flatR = vCol * (0.85 + 0.25 * h21(floor(vUv * 0.5) + seed * 0.3)) * mix(1.0, 0.85 + 0.3 * gr, gFade);
      alb = mix(tiles, flatR, isFlat);
    }

    // Lighting: Lambert under the terrain's sun and sky hemisphere.
    vec3 irr = sunIrr + skyIrr * ao;
    vec3 col = alb * irr * RECIPROCAL_PI + emis;
    // Night: roofs keep a little of the sky glow, not a hard black lid.
    col = mix(col, uSkyColor * 0.06 + vec3(0.004, 0.006, 0.010), uNight * 0.25 * isRoof);

    ${AERIAL_HAZE_GLSL}

    #ifdef FAR_FADE
    float farFade = smoothstep(uFarFade.x, uFarFade.y, length(vWorld.xz - cameraPosition.xz));
    if (farFade > 0.001 && farFade >= farBayer4(gl_FragCoord.xy)) discard;
    #endif

    gl_FragColor = vec4(col, 1.0);
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Shared material for every footprint tile.
 * @param {{farFade?: [number, number]}} [opts] far-LOD variant: dithers out
 *   between the given camera distances (metres, start < end).
 */
export function makeFootprintMaterial(opts = {}) {
  const far = opts.farFade || null;
  const mat = new THREE.ShaderMaterial({
    fog: true,
    lights: true,
    defines: far ? { FAR_FADE: '' } : {},
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      THREE.UniformsLib.lights,
      {
        uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d8) },
        uAmbient: { value: new THREE.Color(0x334455) },
        uSkyColor: { value: new THREE.Color(0x8fb4c8) },
        uNight: { value: 0 },
        uLightOn: { value: 0 },
        uTime: { value: 0 },
        uFarFade: { value: new THREE.Vector2(far ? far[0] : 0, far ? far[1] : 0) },
      },
    ]),
    vertexShader: VERT,
    fragmentShader: FRAG,
    // The walls are one-sided, so the default FrontSide shadow pass (back faces
    // only) leaves the sun-facing walls without depth: shadow acne on the facades.
    shadowSide: THREE.DoubleSide,
  });
  mat.uniforms.uNightMaster = NIGHT_MASTER; // after merge: UniformsUtils clones objects
  return mat;
}
