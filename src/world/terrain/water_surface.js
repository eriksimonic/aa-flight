// Ocean surface mesh (WaterSurface) used by the terrain renderer.
// Split out of terrainview.js (pure move, no behaviour change).

import * as THREE from 'three';
import { CONFIG } from '../../config.js';
import { SEA_LEVEL } from '../terrain.js';

// ---------------------------------------------------------------------------
// Ocean
// ---------------------------------------------------------------------------
export class WaterSurface {
  constructor(scene) {
    this.scene = scene;
    // Half the plane must outlive the 160 km far plane, otherwise the sea shows
    // a hard edge (and the sky dome's underside behind it) at the horizon.
    const waterSize = Math.max(160000, CONFIG.world.waterSize);
    const geo = new THREE.PlaneGeometry(waterSize, waterSize, 80, 80);
    geo.rotateX(-Math.PI / 2);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d0) },
        uSkyColor: { value: new THREE.Color(0x8fb4c8) },
        uDeep: { value: new THREE.Color(0x143c48).convertSRGBToLinear() },
        uShallow: { value: new THREE.Color(0x26595b).convertSRGBToLinear() },
        fogColor: { value: new THREE.Color(0x9fb9c9) },
        fogDensity: { value: 0.00002 },
      },
      vertexShader: /* glsl */`
        varying vec3 vWorld;
        #include <fog_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vec4 mvPosition = viewMatrix * wp;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */`
        uniform float uTime;
        uniform vec3 uSunDir, uSunColor, uSkyColor, uDeep, uShallow;
        varying vec3 vWorld;
        #include <common>
        #include <fog_pars_fragment>

        // Cheap stable hash (Dave Hoskins style), same family as the terrain pass.
        float wHash(vec2 p) {
          vec3 p3 = fract(p.xyx * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        // Quintic-interpolated 2D value noise with analytic derivatives:
        //   x = value in [0,1], yz = d(value)/d(p) in noise space.
        // Two-dimensional by construction, so it can never form 1D plane stripes.
        vec3 wNoise(vec2 p, float seed) {
          vec2 i = floor(p);
          vec2 f = p - i;
          vec2 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          vec2 dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
          vec2 s = i + seed;
          float a = wHash(s);
          float b = wHash(s + vec2(1.0, 0.0));
          float c = wHash(s + vec2(0.0, 1.0));
          float d = wHash(s + vec2(1.0, 1.0));
          float ab = a + (b - a) * w.x;
          float cd = c + (d - c) * w.x;
          return vec3(
            ab + (cd - ab) * w.y,
            ((b - a) + (d - c - b + a) * w.y) * dw.x,
            (cd - ab) * dw.y
          );
        }

        // One rotated, independently drifting 2D noise layer.
        // cs = (cos, sin) of a non-orthogonal rotation, freq = 1/wavelength (1/m),
        // drift = world-space scroll velocity (m/s). Returns the value plus the
        // gradient rotated back into world space (height per metre of ground).
        vec3 wLayer(vec2 p, vec2 cs, float freq, float seed, vec2 drift, float t) {
          vec2 pw = p - drift * t;
          vec2 q = vec2(cs.x * pw.x - cs.y * pw.y, cs.y * pw.x + cs.x * pw.y) * freq;
          vec3 v = wNoise(q, seed);
          return vec3(v.x, vec2(cs.x * v.y + cs.y * v.z, -cs.y * v.y + cs.x * v.z) * freq);
        }

        // Screen-space Nyquist rolloff (strictly ordered edges per GLSL ES spec).
        float wNyquist(float L, float px) {
          return 1.0 - smoothstep(L * 0.10, L * 0.45, px);
        }

        void main() {
          vec3 viewDir = normalize(cameraPosition - vWorld);
          float t = uTime;
          vec2 p = vWorld.xz;
          float distXZ = length(vWorld.xz - cameraPosition.xz);

          // World metres covered by one pixel: the hard anti-aliasing budget.
          float pixSize = max(length(fwidth(p)), 0.05);

          // Four 2D wave octaves (8 m, 22 m, 65 m, 180 m). Each is a pair of
          // counter-drifting noise layers at slightly different scales and
          // rotations, so crests shimmer organically instead of sliding rigidly.
          vec3 L8a   = wLayer(p, vec2(0.80, 0.60),  1.0 / 8.0,   11.0, vec2(0.30, -0.42),  t);
          vec3 L8b   = wLayer(p, vec2(0.28, -0.96), 1.0 / 8.7,   17.0, vec2(-0.36, -0.31), t);
          vec3 L22a  = wLayer(p, vec2(-0.42, 0.91), 1.0 / 22.0,  23.0, vec2(-0.46, 0.33),  t);
          vec3 L22b  = wLayer(p, vec2(0.94, 0.34),  1.0 / 24.5,  29.0, vec2(0.38, 0.52),   t);
          vec3 L65a  = wLayer(p, vec2(0.62, -0.78), 1.0 / 65.0,  37.0, vec2(0.30, 0.44),   t);
          vec3 L65b  = wLayer(p, vec2(-0.87, -0.49), 1.0 / 71.0,  43.0, vec2(-0.40, 0.36),  t);
          vec3 L180a = wLayer(p, vec2(-0.19, 0.98), 1.0 / 180.0, 53.0, vec2(0.42, -0.30),  t);
          vec3 L180b = wLayer(p, vec2(0.76, 0.65),  1.0 / 195.0, 59.0, vec2(-0.35, -0.46), t);

          float f8   = wNyquist(8.0,   pixSize);
          float f22  = wNyquist(22.0,  pixSize);
          float f65  = wNyquist(65.0,  pixSize);
          float f180 = wNyquist(180.0, pixSize);

          // Non-repeating isotropic surface slope. Amplitudes are matched to each
          // wavelength so the summed tilt peaks ~0.08 (crisp, never noisy).
          vec2 tilt = (L8a.yz   + L8b.yz)   * (0.5 * 0.26) * f8
                    + (L22a.yz  + L22b.yz)  * (0.5 * 0.70) * f22
                    + (L65a.yz  + L65b.yz)  * (0.5 * 1.86) * f65
                    + (L180a.yz + L180b.yz) * (0.5 * 4.02) * f180;
          tilt *= min(1.0, 0.085 / max(length(tilt), 1e-5));
          vec3 n = normalize(vec3(-tilt.x, 1.0, -tilt.y));

          // Domain-warped low-frequency fBM (~700 m / ~2100 m) for subtle
          // current / wind patches: pure 2D noise, zero stripes at any altitude.
          vec2 wq = vec2(
            wNoise(p * (1.0 / 1300.0), 61.0).x,
            wNoise(p * (1.0 / 1700.0) + 19.0, 67.0).x
          ) - 0.5;
          vec2 mp = p + wq * 820.0;
          float m700  = wNoise(mp * (1.0 / 700.0), 83.0).x;
          float m2100 = wNoise(mp * (1.0 / 2100.0) + 23.0, 97.0).x;
          float macroPatch = clamp(m700 * 0.62 + m2100 * 0.38, 0.0, 1.0);
          // Flatten the macro pattern once a pixel starts averaging it away.
          macroPatch = mix(0.5, macroPatch, 1.0 - smoothstep(55.0, 190.0, pixSize));

          // Time-of-day body lighting: the unlit sea must darken with the sun.
          float dayLum = mix(0.16, 1.0, smoothstep(-0.08, 0.35, uSunDir.y));
          // Gentle crest break-up with neutral mean so luminance stays steady as
          // each octave fades out near its Nyquist limit.
          float crest = mix(0.5, L22a.x, f22) * 0.42
                      + mix(0.5, L65a.x, f65) * 0.33
                      + mix(0.5, L180a.x, f180) * 0.25;

          vec3 col = mix(uDeep, uShallow, 0.22 + 0.22 * macroPatch);
          col *= dayLum * (0.93 + 0.14 * crest);

          // Smooth Schlick Fresnel (F0 = 0.02) sky reflection over a muted Gulf
          // of Trieste: desaturate the reflected sky toward horizon mist and cap
          // the Fresnel share so coastal water never flashes electric blue.
          vec3 reflDir = reflect(-viewDir, n);
          float skyGrad = smoothstep(0.0, 0.55, max(reflDir.y, 0.0));
          vec3 skyRefl = mix(mix(uSkyColor, fogColor, 0.55), uSkyColor, skyGrad);
          float reflLum = dot(skyRefl, vec3(0.2126, 0.7152, 0.0722));
          skyRefl = mix(skyRefl, vec3(reflLum), 0.20);
          skyRefl = mix(skyRefl, fogColor, 0.14 + 0.18 * smoothstep(4000.0, 32000.0, distXZ));
          float cosV = clamp(dot(n, viewDir), 0.0, 1.0);
          float fres = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
          col = mix(col, skyRefl, clamp(fres * 0.78, 0.0, 0.74));

          // Soft sun glitter: sharp core + broad sheen, masked by sunVis and
          // smoothed at grazing angles / far distances.
          vec3 halfVec = normalize(uSunDir + viewDir);
          float sunVis = smoothstep(-0.02, 0.12, uSunDir.y);
          float ndh = max(dot(n, halfVec), 0.0);
          float specCore = pow(ndh, 220.0) * 1.10;
          float specSheen = pow(ndh, 24.0) * 0.045;
          float graze = smoothstep(0.02, 0.16, cosV);
          float farSmooth = mix(1.0, 0.45, smoothstep(7000.0, 30000.0, distXZ));
          col += uSunColor * (specCore * graze + specSheen) * sunVis * farSmooth;

          // Rayleigh + Mie aerial perspective (VIPER-ATMOS): the exact constants
          // the terrain pass uses, so the Adriatic melts into the same misty
          // horizon band the Karst ridges and the Julian Alps fade into.
          vec3 wViewDir = -viewDir;
          float waterDist = length(cameraPosition - vWorld);
          float wDayVis = smoothstep(-0.05, 0.25, uSunDir.y);
          float wLowAir = 1.0 - smoothstep(100.0, 2600.0, 0.5 * (cameraPosition.y + vWorld.y));
          float wAerialT = 1.0 - exp(-waterDist * (0.000024 + wLowAir * 0.000020));
          wAerialT = clamp(wAerialT * smoothstep(2500.0, 9000.0, waterDist), 0.0, 0.72);
          vec3 wRayleigh = mix(vec3(0.42, 0.58, 0.80), vec3(0.54, 0.68, 0.86),
            smoothstep(0.0, 0.5, uSunDir.y));
          wRayleigh = mix(wRayleigh, uSkyColor, 0.16 * wDayVis);
          float wSunAlign = max(dot(wViewDir, uSunDir), 0.0);
          float wMiePhase = pow(wSunAlign, 4.0) * 0.65 + pow(wSunAlign, 18.0) * 0.35;
          vec3 wDustGlow = mix(vec3(0.92, 0.76, 0.56), uSunColor, 0.55);
          vec3 wAtmosCol = mix(wRayleigh, wDustGlow,
            clamp(wMiePhase * (0.45 + wLowAir * 0.40), 0.0, 0.72));
          float wOutLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(col, vec3(wOutLum), wAerialT * 0.35 * wDayVis);
          col = mix(col, wAtmosCol, wAerialT * 0.62 * wDayVis);

          gl_FragColor = vec4(col, 1.0);
          #include <fog_fragment>
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      fog: true,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    // The terrain shader now owns the entire sea surface (EMODnet bathymetry,
    // waves, foam, wet sand) as a single sheet at SEA_LEVEL, so this overlapping
    // plane must never draw: keeping the class exported/intact preserves every
    // import while removing the duplicate surface and all of its overdraw.
    this.mesh.visible = false;
    // Sit slightly BELOW sea datum (SEA_LEVEL - 0.18) so the sheet hides the
    // sunk seabed (<= -16 m) while dry coastal land (>= 0.05 m) stands proud of
    // it: no flooded farmland puddles, no plane slicing through the fields.
    this.mesh.position.y = SEA_LEVEL - 0.18;
    this.mesh.renderOrder = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  setAtmosphere(sunDir, sunColor, skyColor) {
    this.material.uniforms.uSunDir.value.copy(sunDir);
    this.material.uniforms.uSunColor.value.copy(sunColor);
    this.material.uniforms.uSkyColor.value.copy(skyColor);
  }

  /** Theater water tint; falls back to the temperate defaults. */
  setPalette(pal = null) {
    const u = this.material.uniforms;
    u.uDeep.value.copy(new THREE.Color(pal?.waterDeep ?? 0x143c48).convertSRGBToLinear());
    u.uShallow.value.copy(new THREE.Color(pal?.waterShallow ?? 0x26595b).convertSRGBToLinear());
  }

  update(dt, camera) {
    this.material.uniforms.uTime.value += dt;
    this.mesh.position.y = SEA_LEVEL - 0.18;
    if (camera && camera.position) {
      const snap = 2000;
      this.mesh.position.x = Math.round(camera.position.x / snap) * snap;
      this.mesh.position.z = Math.round(camera.position.z / snap) * snap;
    }
    const fog = this.mesh.material.uniforms;
    if (this.scene?.fog) {
      fog.fogColor.value.copy(this.scene.fog.color);
      fog.fogDensity.value = this.scene.fog.density;
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
