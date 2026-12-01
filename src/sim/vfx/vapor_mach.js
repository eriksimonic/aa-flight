// CombatVFX methods: wingtip/LERX vapor ribbons and the transonic Mach cone.
// Split from src/sim/vfx.js; mixed into CombatVFX via applyMixin.

import * as THREE from 'three';
import { smoothstep } from '../../world/noise.js';
import { hasPose } from './common.js';
import { defineTunable, getTunable } from '../../core/tunables.js';

// Live tunables (group "vapor"): overall strength, ribbon/cone size, and how far
// from the eye the vapour fades out so it never paints over the cockpit.
defineTunable('vapor.intensity', { group: 'vapor', label: 'Vapor intensity', default: 1, min: 0, max: 2, step: 0.05 });
defineTunable('vapor.size', { group: 'vapor', label: 'Vapor size', default: 1, min: 0.3, max: 2.5, step: 0.05 });
defineTunable('vapor.cone', { group: 'vapor', label: 'Transonic cone strength', default: 1, min: 0, max: 2, step: 0.05 });
defineTunable('vapor.dryAir', { group: 'vapor', label: 'Cone in dry air (0 = humid only)', default: 0.12, min: 0, max: 1, step: 0.01 });
defineTunable('vapor.cockpitFade',{ group: 'vapor', label: 'Fade near eye (m)', default: 7, min: 0, max: 25, step: 0.5 });

// Render mesh resolution of a vortex ribbon. The trail itself is captured at
// RIBBON_HISTORY nodes (one per simulated frame) and resampled onto these 64
// segments with a Catmull-Rom spline, so a 9G pull-up reads as a smooth curve
// instead of a faceted polyline. Keep the two separate: the trail depth is part
// of the acceptance contract in tests/vfx_test.mjs (r.filled === 36).
const RIBBON_SEGMENTS = 64;

const RIBBON_HISTORY = 36;

const RIBBON_ALPHA = 0.55;

// Condensation core half-width at the emitter (glassy, tight) and at the far
// tail (a billowing turbulent plume), in metres.
const RIBBON_W_TIP = 0.07;

const RIBBON_W_TAIL = 0.55;

// Condensation vortex emitters in airframe-local metres (x right, y up, z aft).
// Wingtip pair: the tips of the F-16C Block 50 LAU-129 missile rails, where the
// strongest tip vortex sheds. LERX pair: the strake shoulder ahead of the wing
// root, which only condenses hard once the jet is genuinely loaded (>10 deg AoA
// or >3.5G) and is otherwise dry.
const WINGTIP_LOCAL = [
  new THREE.Vector3(4.68, 0.02, 3.70),
  new THREE.Vector3(-4.68, 0.02, 3.70),
];

const LERX_LOCAL = [
  new THREE.Vector3(1.08, 0.14, -0.75),
  new THREE.Vector3(-1.08, 0.14, -0.75),
];

// Prandtl-Glauert condensation cone, airframe-local metres (z aft). It starts
// behind the canopy (canopy ends near z = -0.6, pilot eye near z = -3.5) and
// outside the fuselage + strake, and ends at the shock near the wing trailing
// edge. vapor.size scales the flare and length, never the root.
const CONE_Z0 = 0.35;
const CONE_LEN = 3.3;
const CONE_R0 = 1.3;
const CONE_R1 = 4.0;
const CONE_RIN = 0.3;
const CONE_Y0 = 0.15;
const CONE_FLARE = 0.9;
// Radius growth of the inner sheet relative to the outer one.
const CONE_INNER = 0.62;

const _head = new THREE.Vector3();

const _right = new THREE.Vector3();

const _up = new THREE.Vector3();

const _tan = new THREE.Vector3();

const _toCam = new THREE.Vector3();

const _side = new THREE.Vector3();

const _loc = new THREE.Vector3();

const _qInv = new THREE.Quaternion();

// Soft airframe envelope in jet-local metres (x right, y up, z aft): 0 inside the
// fuselage + canopy, 1 clear of it. Vapour is never drawn inside the jet, so a
// ribbon cannot show through the canopy, spine or inlet from any camera.
function airframeClear(x, y, z) {
  if (z < -6.8 || z > 5.8) return 1;
  const dy = (y - 0.25) / 0.95;
  const r = Math.sqrt(x * x / 1.05 + dy * dy);
  return smoothstep(0.82, 1.35, r);
}

export class VaporMachMethods {
  // ------------------------------------------------------------- construction
  _buildRibbons() {
    // Four emitters: the wingtip pair always condenses at high G/AoA, the LERX
    // pair only once the wing is really loaded (see update()).
    const emitters = [
      { local: WINGTIP_LOCAL[0], kind: 'tip', widthScale: 1.0, alphaScale: 1.0 },
      { local: WINGTIP_LOCAL[1], kind: 'tip', widthScale: 1.0, alphaScale: 1.0 },
      { local: LERX_LOCAL[0], kind: 'lerx', widthScale: 0.82, alphaScale: 0.72 },
      { local: LERX_LOCAL[1], kind: 'lerx', widthScale: 0.82, alphaScale: 0.72 },
    ];

    for (let w = 0; w < emitters.length; w++) {
      const em = emitters[w];
      const vertCount = RIBBON_SEGMENTS * 2;
      const positions = new Float32Array(vertCount * 3);
      const alphas = new Float32Array(vertCount);
      // u runs 0..1 along the trail, v is 0 or 1 across the width. The fragment
      // shader turns that into a cylindrical vapour profile instead of a strip.
      const uvs = new Float32Array(vertCount * 2);
      for (let i = 0; i < RIBBON_SEGMENTS; i++) {
        const u = RIBBON_SEGMENTS > 1 ? i / (RIBBON_SEGMENTS - 1) : 0;
        uvs[i * 4] = u;
        uvs[i * 4 + 1] = 0;
        uvs[i * 4 + 2] = u;
        uvs[i * 4 + 3] = 1;
      }
      const indices = new Uint16Array((RIBBON_SEGMENTS - 1) * 6);
      for (let i = 0; i < RIBBON_SEGMENTS - 1; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        const o = i * 6;
        indices[o] = a;
        indices[o + 1] = b;
        indices[o + 2] = c;
        indices[o + 3] = b;
        indices[o + 4] = d;
        indices[o + 5] = c;
      }

      const geo = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(positions, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      const alphaAttr = new THREE.BufferAttribute(alphas, 1);
      alphaAttr.setUsage(THREE.DynamicDrawUsage);
      const uvAttr = new THREE.BufferAttribute(uvs, 2);
      uvAttr.setUsage(THREE.DynamicDrawUsage);
      uvAttr.needsUpdate = true;
      geo.setAttribute('position', posAttr);
      geo.setAttribute('aAlpha', alphaAttr);
      geo.setAttribute('uv', uvAttr);
      geo.setIndex(new THREE.BufferAttribute(indices, 1));
      geo.setDrawRange(0, 0);

      const seed = 1.7 + w * 2.31;
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        // fog: true + the merged fog uniforms make <fog_fragment> legal; without
        // both, USE_FOG is undefined and the chunk compiles to nothing.
        fog: true,
        uniforms: THREE.UniformsUtils.merge([
          THREE.UniformsLib.fog,
          {
            uColor: { value: new THREE.Color(0xf5faff) },
            uTime: { value: 0 },
            uSeed: { value: seed },
            uTurb: { value: 0 },
            uNight: { value: 0 },
          },
        ]),
        vertexShader: /* glsl */`
          attribute float aAlpha;
          varying float vA;
          varying vec2 vUv;
          #include <fog_pars_vertex>
          void main() {
            vA = aAlpha;
            vUv = uv;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            #include <fog_vertex>
          }
        `,
        fragmentShader: /* glsl */`
          precision highp float;
          uniform vec3 uColor;
          uniform float uTime;
          uniform float uSeed;
          uniform float uTurb;
          uniform float uNight;
          varying float vA;
          varying vec2 vUv;
          #include <fog_pars_fragment>

          float hash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }

          // Value noise: smooth, cheap, and enough for a 2-octave vapour fBM.
          float vnoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          void main() {
            float u = clamp(vUv.x, 0.0, 1.0);
            float v = clamp(vUv.y, 0.0, 1.0);

            // Helical twist: the vortex spins faster and wider toward the tail.
            float grow = smoothstep(0.02, 0.45, u);
            float twist = sin(u * 30.0 - uTime * 16.0 + uSeed) * 0.22 * grow;
            float vw = v + twist;

            // Soft cylindrical profile: a dense core plus a wispy outer mist.
            float dv = (vw - 0.5) * 3.8;
            float core = exp(-dv * dv);
            float mist = smoothstep(0.0, 0.35, 1.0 - abs(vw * 2.0 - 1.0));

            // Two octaves of scrolling turbulence carve the vapour apart.
            float nFar = vnoise(vec2(u * 14.0 - uTime * 5.5, vw * 3.2 + uSeed));
            float nNear = vnoise(vec2(u * 34.0 - uTime * 11.0, vw * 7.5 + uSeed * 2.1));
            float turb = nFar * 0.64 + nNear * 0.36;

            // u < 0.08: tight, continuous and silky. From 0.15 -> 1.0 the noise
            // eats growing lace gaps into the plume.
            float breakup = smoothstep(0.15, 1.0, u) * clamp(uTurb, 0.0, 1.0);
            float lacy = smoothstep(0.30, 0.82, turb);
            float carve = mix(1.0, lacy, breakup);

            float density = (core * 0.92 + mist * 0.30) * carve;
            density = mix(core, density, smoothstep(0.05, 0.20, u));

            float a = vA * density * (1.0 - 0.55 * uNight);
            if (a < 0.004) discard;

            // Bright sunlit white-blue core -> cooler misty grey-blue rim.
            vec3 col = mix(vec3(0.76, 0.83, 0.90), uColor, smoothstep(0.12, 0.85, core));
            col *= (0.90 + 0.18 * nFar) * (1.0 - 0.30 * uNight);

            gl_FragColor = vec4(col, a);
            #include <fog_fragment>
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.group.add(mesh);

      this.ribbons.push({
        mesh,
        geo,
        mat,
        posAttr,
        alphaAttr,
        uvAttr,
        positions,
        alphas,
        uvs,
        // Captured trail, one node per simulated frame, oldest last.
        hist: new Float32Array(RIBBON_HISTORY * 3),
        // Age (s) of each captured node. Allocated at the render resolution so
        // no allocation is ever needed at runtime; only RIBBON_HISTORY entries
        // are live.
        ages: new Float32Array(RIBBON_SEGMENTS),
        // Half-width of each render segment, refreshed every frame.
        widths: new Float32Array(RIBBON_SEGMENTS),
        filled: 0,
        local: em.local,
        kind: em.kind,
        // Left tip (x < 0) spins the opposite way to the right tip.
        side: em.local.x < 0 ? -1 : 1,
        seed: seed * 3.17,
        widthScale: em.widthScale,
        alphaScale: em.alphaScale,
      });
    }
  }

  // Prandtl-Glauert condensation cone. In humid transonic air the expansion
  // over the mid fuselage and wing drops the pressure enough to condense; the
  // cloud grows aft as a flaring cone and is cut off flat by the recompression
  // shock near the wing trailing edge. The whole volume starts AFT of the
  // canopy (CONE_Z0) and outside the fuselage radius (CONE_R0), so it can never
  // wrap the cockpit or show through the canopy: the old shell was centred on
  // the jet, 0.85 m around the pilot (I-C71).
  _buildMachCone() {
    const NA = 22; // rings along the cone
    const NR = 8; // rings across the aft shock disc
    const NS = 56; // segments around
    const rows = (NA + 1) * 2 + NR + 1;
    const cols = NS + 1;
    const positions = new Float32Array(rows * cols * 3);
    const params = new Float32Array(rows * cols * 3); // t, angle, kind
    const indices = [];
    let v = 0;
    const pushRow = (t, kind) => {
      for (let s = 0; s <= NS; s++) {
        const ang = (s / NS) * Math.PI * 2;
        // Nominal positions only (bounds / headless); the vertex shader places
        // the vertices so vapor.size can flare the cone without moving its root.
        const r = kind !== 1
          ? CONE_R0 + (CONE_R1 - CONE_R0) * Math.pow(t, CONE_FLARE) * (kind === 2 ? CONE_INNER : 1)
          : CONE_RIN + (CONE_R1 - CONE_RIN) * t;
        const z = kind !== 1 ? CONE_Z0 + CONE_LEN * t : CONE_Z0 + CONE_LEN;
        positions[v * 3] = Math.cos(ang) * r;
        positions[v * 3 + 1] = CONE_Y0 + Math.sin(ang) * r;
        positions[v * 3 + 2] = z;
        params[v * 3] = t;
        params[v * 3 + 1] = ang;
        params[v * 3 + 2] = kind;
        v++;
      }
    };
    for (let a = 0; a <= NA; a++) pushRow(a / NA, 0);
    for (let r = 0; r <= NR; r++) pushRow(r / NR, 1);
    // A second, tighter sheet inside the first gives the cloud some depth.
    for (let a = 0; a <= NA; a++) pushRow(a / NA, 2);
    const quads = (row0, n) => {
      for (let a = 0; a < n; a++) {
        for (let s = 0; s < NS; s++) {
          const i0 = (row0 + a) * cols + s;
          const i1 = i0 + 1;
          const i2 = i0 + cols;
          const i3 = i2 + 1;
          indices.push(i0, i2, i1, i1, i2, i3);
        }
      }
    };
    quads(0, NA);
    quads(NA + 1, NR);
    quads(NA + NR + 2, NA);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aParam', new THREE.BufferAttribute(params, 3));
    geo.setIndex(indices);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uOpacity: { value: 0 },
        uNear: { value: 7 },
        uSize: { value: 1 },
        uTime: { value: 0 },
        uNight: { value: 0 },
        uColor: { value: new THREE.Color(0xf2f7fc) },
      },
      vertexShader: /* glsl */`
        attribute vec3 aParam;
        uniform float uSize;
        uniform float uTime;
        varying vec3 vN;
        varying vec3 vView;
        varying vec3 vLocal;
        varying float vT;
        varying float vKind;
        varying float vDist;
        void main() {
          float t = aParam.x;
          float c = cos(aParam.y);
          float s = sin(aParam.y);
          float r1 = ${CONE_R0.toFixed(3)} + ${(CONE_R1 - CONE_R0).toFixed(3)} * uSize;
          float len = ${CONE_LEN.toFixed(3)} * uSize;
          float r;
          float z;
          vec3 n;
          if (aParam.z < 0.5 || aParam.z > 1.5) {
            float grow = (r1 - ${CONE_R0.toFixed(3)}) * (aParam.z > 1.5 ? ${CONE_INNER.toFixed(3)} : 1.0);
            // Slow lumpy billow so the outline is a cloud edge, not a lathe.
            float ph = aParam.z * 2.3 + uTime * 0.9;
            float lump = 1.0 + t * (0.040 * sin(aParam.y * 3.0 + ph)
              + 0.028 * sin(aParam.y * 7.0 - ph * 1.7 + t * 5.0)
              + 0.016 * sin(aParam.y * 13.0 + ph * 2.3 + t * 9.0));
            r = ${CONE_R0.toFixed(3)} + grow * pow(t, ${CONE_FLARE.toFixed(3)}) * lump;
            z = ${CONE_Z0.toFixed(3)} + len * t;
            n = normalize(vec3(c, s, -grow / len));
          } else {
            r = mix(${CONE_RIN.toFixed(3)}, r1, t);
            z = ${CONE_Z0.toFixed(3)} + len;
            n = vec3(0.0, 0.0, 1.0);
          }
          vec3 p = vec3(c * r, ${CONE_Y0.toFixed(3)} + s * r, z);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vN = normalize(normalMatrix * n);
          vView = -mv.xyz;
          vDist = length(mv.xyz);
          vLocal = p;
          vT = t;
          vKind = aParam.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */`
        precision highp float;
        uniform float uOpacity;
        uniform vec3 uColor;
        uniform float uNear;
        uniform float uTime;
        uniform float uNight;
        varying vec3 vN;
        varying vec3 vView;
        varying vec3 vLocal;
        varying float vT;
        varying float vKind;
        varying float vDist;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        // Seamless around the cone: two planar projections of the local
        // position, stretched along the airflow (z) and streaming aft.
        // Each octave is sheared differently so the value-noise lattice never
        // lines up into straight facets.
        float wisps(float freq, float flow, float skew) {
          float zz = vLocal.z * freq * 0.42 - uTime * flow;
          vec2 pa = vec2(vLocal.x * freq + zz * skew, zz - vLocal.y * freq * skew);
          vec2 pb = vec2(vLocal.y * freq + 7.3 - zz * skew, zz + 3.1 + vLocal.x * freq * skew);
          return 0.5 * (vnoise(pa) + vnoise(pb));
        }

        void main() {
          float rim = 1.0 - abs(dot(normalize(vN), normalize(vView)));
          float nA = wisps(0.9, 2.2, 0.37);
          float nB = wisps(2.3, 4.0, -0.61);
          float nC = wisps(5.3, 7.0, 0.83);
          float fbm = nA * 0.50 + nB * 0.32 + nC * 0.18;
          float a;
          if (vKind < 0.5 || vKind > 1.5) {
            // Torn wisps at the leading edge that close up into a dense cloud
            // just ahead of the shock: the noise threshold drops along the cone.
            float th = mix(0.50, 0.24, smoothstep(0.0, 0.85, vT));
            float cloud = smoothstep(th, th + 0.30, fbm) * smoothstep(0.0, 0.14, vT);
            // vT is 0..1 over the real (size-scaled) length, so the fade-out is
            // normalised to the geometry: noise erodes the aft edge, alpha is
            // exactly zero by vT = 1 (no straight rim, no visible end ring).
            float erode = vT + (fbm - 0.5) * 0.34;
            float tail = 1.0 - smoothstep(0.50, 0.97, erode);
            tail *= 1.0 - smoothstep(0.93, 1.0, vT);
            float body = cloud * (0.35 + 0.65 * vT) * tail;
            float shock = 0.0;
            // Densest face-on, feathered to nothing at the silhouette: the two
            // nested sheets then read as a soft puff, not a glass shell.
            float path = 1.0 - smoothstep(0.42, 0.97, rim);
            a = (body * 1.15 + 0.38 * shock) * path;
            if (vKind > 1.5) a *= 0.7;
          } else {
            // Aft face of the cloud: a torn ring, thin toward the fuselage so
            // the chase camera still sees the jet through it.
            float ring = (0.05 + 0.95 * vT * vT) * (1.0 - smoothstep(0.45, 0.95, vT + (fbm - 0.5) * 0.4));
            a = 0.22 * ring * smoothstep(0.34, 0.66, fbm);
          }
          float near = uNear > 0.0 ? smoothstep(uNear * 0.35, uNear, vDist) : 1.0;
          a *= uOpacity * near * (1.0 - 0.40 * uNight);
          if (a < 0.003) discard;
          vec3 col = mix(vec3(0.74, 0.81, 0.89), uColor, clamp(a * 2.2, 0.0, 1.0));
          col *= (0.92 + 0.14 * nA) * (1.0 - 0.45 * uNight);
          gl_FragColor = vec4(col, min(a, 0.92));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 2;
    this.group.add(mesh);
    return { mesh, mat, geo };
  }

  // ----------------------------------------------------------------- helpers
  _flightSpeed(flight) {
    if (!flight) return 0;
    if (Number.isFinite(flight.speed)) return Math.max(0, flight.speed);
    if (flight.velocity && typeof flight.velocity.length === 'function') {
      return flight.velocity.length();
    }
    return 0;
  }

  // One condensation vortex trail: advect the captured nodes, resample them onto
  // the dense render mesh with a Catmull-Rom spline, then billboard every
  // segment against the camera so the ribbon never turns edge-on.
  _updateRibbon(ribbon, level, flight, camera, dt, windX, windZ) {
    if (level <= 0.004 || !hasPose(flight)) {
      ribbon.mesh.visible = false;
      ribbon.filled = 0;
      return;
    }

    _head.copy(ribbon.local).applyQuaternion(flight.quaternion).add(flight.position);
    _right.set(1, 0, 0).applyQuaternion(flight.quaternion);
    _up.set(0, 1, 0).applyQuaternion(flight.quaternion);

    const hist = ribbon.hist;
    const ages = ribbon.ages;

    // 1. Advect the trail that already exists: ambient wind, the wingtip's own
    //    downwash and a counter-rotating helical swirl plus multi-frequency curl
    //    turbulence, all growing with node age (age^1.3).
    if (dt > 0) {
      const spin = ribbon.side;
      const seed = ribbon.seed;
      const load = 0.35 + 0.65 * level;
      const filledNow = ribbon.filled;
      for (let i = 0; i < filledNow; i++) {
        const age = ages[i] + dt;
        ages[i] = age;
        const grown = Math.pow(age, 1.3);
        const p = i * 3;

        let dx = windX * dt;
        let dy = -0.65 * dt * level; // gentle wingtip downwash
        let dz = windZ * dt;

        // Helical vortex: tangential velocity in the local X/Y plane. The left
        // tip (side -1) turns the opposite way to the right tip (side +1). The
        // angular rate is deliberately low (a little over a quarter turn over
        // the trail's life) so the helix reads as a corkscrew rather than a
        // high-frequency writhing wobble.
        const sw = age * 4.2 * spin + seed;
        const swirl = 8.5 * grown * load;
        const cs = Math.cos(sw);
        const sn = Math.sin(sw);
        dx += (_right.x * cs + _up.x * sn) * swirl * dt;
        dy += (_right.y * cs + _up.y * sn) * swirl * dt;
        dz += (_right.z * cs + _up.z * sn) * swirl * dt;

        // Two octaves of smooth curl: strongest at the tail, where the vortex
        // has had time to break down into wandering turbulent air.
        const curl = (0.35 + 1.80 * (grown < 1 ? grown : 1)) * load;
        const t1 = age * 3.1 + seed;
        const t2 = age * 7.4 + seed * 2.1;
        dx += (Math.sin(t1) + 0.5 * Math.sin(t2 * 1.7)) * curl * dt;
        dy += (Math.cos(t1 * 1.3) + 0.5 * Math.cos(t2)) * curl * dt;
        dz += (Math.sin(t2) + 0.5 * Math.cos(t1 * 0.8)) * curl * dt;

        hist[p] += dx;
        hist[p + 1] += dy;
        hist[p + 2] += dz;
      }
    }

    // 2. Shift one node aft and pin node 0 exactly on the emitter: the vapour is
    //    born at the wingtip, so the head must never jitter.
    if (ribbon.filled < RIBBON_HISTORY) {
      hist.copyWithin(3, 0, ribbon.filled * 3);
      ages.copyWithin(1, 0, ribbon.filled);
      ribbon.filled++;
    } else {
      hist.copyWithin(3, 0, (RIBBON_HISTORY - 1) * 3);
      ages.copyWithin(1, 0, RIBBON_HISTORY - 1);
    }
    hist[0] = _head.x;
    hist[1] = _head.y;
    hist[2] = _head.z;
    ages[0] = 0;

    const filled = ribbon.filled;
    if (filled < 2) {
      ribbon.geo.setDrawRange(0, 0);
      ribbon.mesh.visible = false;
      return;
    }

    // 3. Resample the captured nodes onto RIBBON_SEGMENTS render segments. The
    //    drawn span grows with the trail so a young trail stays short instead of
    //    being stretched across the whole mesh.
    const positions = ribbon.positions;
    const alphas = ribbon.alphas;
    const widths = ribbon.widths;
    const cam = camera && camera.position ? camera.position : null;
    const last = filled - 1;
    const sizeK = getTunable('vapor.size');
    const nearFade = getTunable('vapor.cockpitFade');
    level *= getTunable('vapor.intensity');
    _qInv.copy(flight.quaternion).invert();
    const drawSegs = Math.max(
      1,
      Math.round((RIBBON_SEGMENTS - 1) * (last / (RIBBON_HISTORY - 1))),
    );

    for (let s = 0; s <= drawSegs; s++) {
      const t = (s / drawSegs) * last;
      const i0 = Math.min(last, Math.floor(t));
      const i1 = Math.min(last, i0 + 1);
      const f = t - i0;
      const iA = i0 > 0 ? i0 - 1 : i0;
      const iB = i1 < last ? i1 + 1 : i1;
      const a0 = iA * 3;
      const a1 = i0 * 3;
      const a2 = i1 * 3;
      const a3 = iB * 3;

      const f2 = f * f;
      const f3 = f2 * f;
      // Uniform Catmull-Rom: the captured nodes are one simulated frame apart.
      const k0 = -0.5 * f3 + f2 - 0.5 * f;
      const k1 = 1.5 * f3 - 2.5 * f2 + 1;
      const k2 = -1.5 * f3 + 2 * f2 + 0.5 * f;
      const k3 = 0.5 * f3 - 0.5 * f2;

      const px = hist[a0] * k0 + hist[a1] * k1 + hist[a2] * k2 + hist[a3] * k3;
      const py = hist[a0 + 1] * k0 + hist[a1 + 1] * k1 + hist[a2 + 1] * k2 + hist[a3 + 1] * k3;
      const pz = hist[a0 + 2] * k0 + hist[a1 + 2] * k1 + hist[a2 + 2] * k2 + hist[a3 + 2] * k3;

      // Analytic spline tangent, so the billboard frame follows the curve.
      const d0 = -0.5 + 2 * f - 1.5 * f2;
      const d1 = -5 * f + 4.5 * f2;
      const d2 = 0.5 + 4 * f - 4.5 * f2;
      const d3 = -f + 1.5 * f2;
      _tan.set(
        hist[a0] * d0 + hist[a1] * d1 + hist[a2] * d2 + hist[a3] * d3,
        hist[a0 + 1] * d0 + hist[a1 + 1] * d1 + hist[a2 + 1] * d2 + hist[a3 + 1] * d3,
        hist[a0 + 2] * d0 + hist[a1 + 2] * d1 + hist[a2 + 2] * d2 + hist[a3 + 2] * d3,
      );

      // Segment axis: perpendicular to both the view ray and the trail, so the
      // ribbon presents its face from chase, cockpit, wing, orbit and flyby.
      if (cam) {
        _toCam.set(cam.x - px, cam.y - py, cam.z - pz);
        _side.crossVectors(_tan, _toCam);
      } else {
        _side.copy(_right);
      }
      if (_side.lengthSq() < 1e-9) _side.copy(_right);
      _side.normalize();

      // Tight glassy core at the emitter, billowing plume at the tail.
      const wNorm = s / drawSegs;
      const spread = Math.pow(wNorm, 1.25);
      const half = (RIBBON_W_TIP + (RIBBON_W_TAIL - RIBBON_W_TIP) * spread)
        * (0.78 + 0.22 * level)
        * ribbon.widthScale * sizeK;
      widths[s] = half;

      const p = s * 6;
      positions[p] = px + _side.x * half;
      positions[p + 1] = py + _side.y * half;
      positions[p + 2] = pz + _side.z * half;
      positions[p + 3] = px - _side.x * half;
      positions[p + 4] = py - _side.y * half;
      positions[p + 5] = pz - _side.z * half;

      // Alpha thins toward the tail but never snaps to zero exactly where the
      // plume is widest: the shader's lacy noise finishes the dissipation.
      let a = level * RIBBON_ALPHA * ribbon.alphaScale
        * (0.10 + 0.90 * Math.pow(1 - wNorm, 1.15));
      // Never inside the airframe/canopy, and fade out close to the eye so a
      // cockpit camera is not wrapped in vapour.
      _loc.set(px - flight.position.x, py - flight.position.y, pz - flight.position.z)
        .applyQuaternion(_qInv);
      a *= airframeClear(_loc.x, _loc.y, _loc.z);
      if (cam && nearFade > 0) {
        const dx = cam.x - px;
        const dy = cam.y - py;
        const dz = cam.z - pz;
        a *= smoothstep(nearFade * 0.5, nearFade * 1.5, Math.sqrt(dx * dx + dy * dy + dz * dz));
      }
      alphas[s * 2] = a;
      alphas[s * 2 + 1] = a;
    }

    const drawVerts = (drawSegs + 1) * 2;
    ribbon.geo.setDrawRange(0, drawSegs * 6);
    ribbon.posAttr.clearUpdateRanges();
    ribbon.posAttr.addUpdateRange(0, drawVerts * 3);
    ribbon.posAttr.needsUpdate = true;
    ribbon.alphaAttr.clearUpdateRanges();
    ribbon.alphaAttr.addUpdateRange(0, drawVerts);
    ribbon.alphaAttr.needsUpdate = true;
    ribbon.mesh.visible = true;
  }
}
