// GE F110-GE-129 engine bay, convergent-divergent nozzle and afterburner.
//
// Exit plane z = +7.20. Inside the nozzle you can see the afterburner liner,
// two concentric V-gutter flameholder rings on radial spray bars and the
// turbine-rear-frame tail cone; all of them share one emissive "hot metal"
// material that warms from dull grey at idle to a deep red/orange glow at MIL
// and white-orange in afterburner. The petals carry a heat-tint gradient
// (straw -> bronze -> blue) toward the exit.
//
// The pipe glows at every throttle setting, like a real F110: dull cherry at
// idle, orange at MIL, white-orange in burner, and it cools dark on flameout.
//
// Exhaust FX root (burnerGroup, pinned to the exit, drawn after the clouds):
//  • dryGroup — always-on dry exhaust core, faint by day, amber at night;
//  • abGroup  — the afterburner plume, collapsed to zero length while unlit:
//    two nested additive shader shells (translucent orange/violet outer flame,
//    hot yellow-white core), a train of Mach-diamond discs and an exit flare.
// The spec test measures the airframe with this FX subtree excluded.
import * as THREE from 'three';
import { nozzleRingGeometry, loftRings, mergeParts, part } from './geometry.js';
import { createCanvas, glowTexture } from './textures.js';
import { clamp } from './constants.js';

const NOZZLE_Y = 0.120;

/** Heat-tint gradient along v (0 = upstream, 1 = exit). */
function heatTintTexture() {
  const c = createCanvas(16, 256);
  if (!c) return null;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.00, '#8a8f94');
  g.addColorStop(0.30, '#8f8a7c');
  g.addColorStop(0.50, '#9a8460');
  g.addColorStop(0.66, '#7c6a5c');
  g.addColorStop(0.80, '#5d6378');
  g.addColorStop(1.00, '#4a5060');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 16, 256);
  // Soot streaks.
  for (let x = 0; x < 16; x += 2) {
    ctx.fillStyle = `rgba(20,18,16,${0.06 + ((x * 37) % 11) / 90})`;
    ctx.fillRect(x, 120, 1, 136);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Add uv (u around, v along stations) to a nozzleRingGeometry. */
function withStationUV(geo, nStations) {
  const n = geo.attributes.position.count;
  const uv = new Float32Array(n * 2);
  // nozzleRingGeometry emits 4 verts per (petal, station-segment).
  for (let q = 0; q < n / 4; q++) {
    const s = q % (nStations - 1);
    const v0 = s / (nStations - 1);
    const v1 = (s + 1) / (nStations - 1);
    const o = q * 8;
    uv.set([0, v0, 1, v0, 1, v1, 0, v1], o);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

const PLUME_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

// v runs 0 at the nozzle exit -> 1 at the plume tail.
const PLUME_FRAG = /* glsl */`
uniform float uTime;
uniform float uIntensity;
uniform float uDiamonds;
uniform vec3 uHot;
uniform vec3 uMid;
uniform vec3 uCool;
uniform float uTailFade;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0)), f.x), f.y);
}
void main() {
  float v = vUv.y;
  // Soft volumetric edge: bright where we look through the thickest part.
  float facing = abs(dot(normalize(vN), normalize(vV)));
  float body = pow(facing, 1.6);
  // Turbulent flicker scrolling downstream.
  float n = noise(vec2(vUv.x * 7.0, v * 9.0 - uTime * 14.0)) * 0.6
          + noise(vec2(vUv.x * 17.0, v * 23.0 - uTime * 31.0)) * 0.4;
  // Mach diamonds: periodic bright knots near the exit.
  float knots = pow(0.5 + 0.5 * cos(v * 6.2831 * 4.6), 5.0) * smoothstep(0.75, 0.05, v);
  float axial = smoothstep(0.0, 0.04, v) * pow(1.0 - v, uTailFade);
  vec3 col = mix(uHot, uMid, smoothstep(0.0, 0.45, v));
  col = mix(col, uCool, smoothstep(0.35, 1.0, v));
  float a = body * axial * (0.55 + 0.45 * n) * (1.0 + knots * uDiamonds);
  gl_FragColor = vec4(col * a * uIntensity, 1.0);
}`;

// Dry-thrust core: the faint turbulent glow of 700 °C+ gas right behind the
// nozzle, brightest through the silhouette centre, fading fast downstream.
const DRY_FRAG = /* glsl */`
uniform float uTime;
uniform float uIntensity;
uniform float uFade;
uniform vec3 uHot;
uniform vec3 uCool;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0)), f.x), f.y);
}
void main() {
  float v = vUv.y;
  float facing = abs(dot(normalize(vN), normalize(vV)));
  float along = exp(-v * uFade) * smoothstep(0.0, 0.03, v)
              * (1.0 - smoothstep(0.45, 1.0, v));
  float n = noise(vec2(vUv.x * 10.0, v * 7.0 - uTime * 11.0)) * 0.6
          + noise(vec2(vUv.x * 23.0, v * 16.0 - uTime * 23.0)) * 0.4;
  float a = uIntensity * facing * facing * along * (0.55 + 0.9 * n);
  gl_FragColor = vec4(mix(uHot, uCool, clamp(v * 1.6, 0.0, 1.0)) * a, 1.0);
}`;

function dryCoreMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uFade: { value: 3.0 },
      uHot: { value: new THREE.Color(1.0, 0.46, 0.16) },
      uCool: { value: new THREE.Color(0.55, 0.10, 0.03) },
    },
    vertexShader: PLUME_VERT,
    fragmentShader: DRY_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    toneMapped: false,
  });
}

function plumeMaterial(hot, mid, cool, tailFade, diamonds) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uDiamonds: { value: diamonds },
      uHot: { value: new THREE.Color(hot) },
      uMid: { value: new THREE.Color(mid) },
      uCool: { value: new THREE.Color(cool) },
      uTailFade: { value: tailFade },
    },
    vertexShader: PLUME_VERT,
    fragmentShader: PLUME_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/** Open cone shell from the exit (z = 0, radius r0) to z = len (radius r1); v = 0 at exit. */
function plumeShell(r0, r1, len, radial = 28, rows = 24) {
  const g = new THREE.CylinderGeometry(r1, r0, len, radial, rows, true);
  // Cylinder: +Y top, uv.v = 0 at the bottom. Map the bottom (exit) to z = 0.
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, len / 2);
  return g;
}

export function buildEngine(group, M) {
  const { metalMat, titaniumMat, carbonMat, intakeThroatMat } = M;

  const heatTex = heatTintTexture();
  const petalOuterMat = new THREE.MeshStandardMaterial({
    color: heatTex ? 0x9a9a9a : 0x4a4640, map: heatTex, roughness: 0.55, metalness: 0.65,
    side: THREE.DoubleSide,
  });
  const petalInnerMat = new THREE.MeshStandardMaterial({
    color: heatTex ? 0xd0d0d0 : 0x6d6a66, map: heatTex, roughness: 0.42, metalness: 0.8,
    side: THREE.DoubleSide,
  });
  // One emissive material for everything visible inside the jet pipe.
  const hotMat = new THREE.MeshStandardMaterial({
    color: 0x0e0d0c, roughness: 0.95, metalness: 0.2,
    emissive: 0xff4a12, emissiveIntensity: 0,
    side: THREE.DoubleSide,
  });

  const nozzleGroup = new THREE.Group();
  nozzleGroup.name = 'nozzle';
  nozzleGroup.position.set(0, NOZZLE_Y, 6.55);
  group.add(nozzleGroup);

  // Engine-bay aft ring (bare titanium with fastener band) seating the nozzle.
  // Collar sized to the aft-fuselage skin (forebody.js fuselageRings, z 6.55: r 0.47),
  // so its front edge sits flush with the boat-tail and the petals nest inside it.
  // The collar is a CLOSED shell (I-C56): outer skin from just ahead of the
  // fuselage end (r 0.470, concentric with it) to its aft lip, then an inward
  // end face down to the jet-pipe liner (r 0.40). The petals hinge inside it,
  // so no view angle sees between the boat-tail skin, the collar and the flaps.
  // The fastener band is a raised step on the skin, not a separate ring.
  const cr = (z, r) => ({ z, rx: r, ry: r, y: 0, flatBottom: 1 });
  const collar = mergeParts([
    part(loftRings([cr(-0.04, 0.470), cr(0.07, 0.468), cr(0.25, 0.462), cr(0.30, 0.459), cr(0.30, 0.40)], 40), metalMat),
    part(loftRings([cr(-0.006, 0.469), cr(0.0, 0.4745), cr(0.05, 0.4745), cr(0.056, 0.467)], 40), titaniumMat),
  ], 'nozzleCollar');
  nozzleGroup.add(collar);

  // 15 outer flaps + seals. Every flap is hinged at a FIXED root circle just
  // inside the collar lip; the iris morphs between a shut (MIL) and an open
  // (afterburner) profile, so the root never leaves the collar and the flap
  // length (exit plane z 0.66) is the same as before.
  const outerShut = [[0.26, 0.450], [0.36, 0.428], [0.46, 0.388], [0.54, 0.354], [0.62, 0.336], [0.66, 0.340]];
  const outerOpen = [[0.26, 0.450], [0.36, 0.450], [0.46, 0.448], [0.54, 0.445], [0.62, 0.441], [0.66, 0.441]];
  const irisMesh = (shut, open, opts, mat, uv) => {
    const g0 = nozzleRingGeometry({ stations: shut, ...opts });
    const g1 = nozzleRingGeometry({ stations: open, ...opts });
    const mesh = new THREE.Mesh(uv ? withStationUV(g0, shut.length) : g0, mat);
    mesh.userData.iris = {
      shut: new Float32Array(g0.attributes.position.array),
      open: new Float32Array(g1.attributes.position.array),
      t: 0,
    };
    return mesh;
  };
  const outerPetals = irisMesh(outerShut, outerOpen, { count: 15, feather: 0.014, overlap: 1.12 }, petalOuterMat, true);
  outerPetals.name = 'nozzlePetalsOuter';
  nozzleGroup.add(outerPetals);
  // Seal flaps sit between the outer flaps, slightly recessed and darker.
  const sealR = (st) => st.map(([z, r]) => [z, r * 0.985]);
  const seals = irisMesh(sealR(outerShut), sealR(outerOpen), { count: 15, feather: 0, overlap: 0.55 }, carbonMat, false);
  seals.rotation.z = Math.PI / 15;
  nozzleGroup.add(seals);

  // Inner divergent flaps (lighter, heat-tinted), visible from astern. Their
  // root sits on the collar end face, so the annulus is sealed from inside too.
  const innerShut = [[0.30, 0.436], [0.44, 0.376], [0.54, 0.326], [0.66, 0.334]];
  const innerOpen = [[0.30, 0.436], [0.44, 0.432], [0.54, 0.428], [0.66, 0.436]];
  const innerPetals = irisMesh(innerShut, innerOpen, { count: 15, feather: 0.008, overlap: 1.14 }, petalInnerMat, true);
  innerPetals.name = 'nozzlePetalsInner';
  nozzleGroup.add(innerPetals);
  const nozzlePetals = [outerPetals, innerPetals];
  const nozzleIris = [outerPetals, innerPetals, seals];

  // ---- the hot section inside the jet pipe --------------------------------
  // Liner (perforated look via segment shading), flameholders, spray bars and
  // the turbine-rear-frame tail cone, set back from the exit.
  const hotParts = [];
  hotParts.push(part(new THREE.CylinderGeometry(0.40, 0.40, 0.92, 30, 6, true), hotMat, 0, 0, -0.14, Math.PI / 2));
  hotParts.push(part(new THREE.TorusGeometry(0.27, 0.022, 6, 32), hotMat, 0, 0, 0.05));
  hotParts.push(part(new THREE.TorusGeometry(0.15, 0.020, 6, 24), hotMat, 0, 0, 0.05));
  const bar = new THREE.BoxGeometry(0.018, 0.34, 0.03);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    hotParts.push(part(bar, hotMat, Math.cos(a) * 0.22, Math.sin(a) * 0.22, 0.03, 0, 0, a - Math.PI / 2));
  }
  hotParts.push(part(new THREE.ConeGeometry(0.12, 0.42, 20, 1), hotMat, 0, 0, -0.15, Math.PI / 2));
  // Back wall of the pipe (turbine face) closes the view.
  hotParts.push(part(new THREE.CircleGeometry(0.40, 30), hotMat, 0, 0, -0.55));
  const flameHolder = mergeParts(hotParts, 'flameHolder');
  nozzleGroup.add(flameHolder);
  void intakeThroatMat;

  // ---- exhaust FX root (late-drawn over clouds by main.js) ---------------
  const burnerGroup = new THREE.Group();
  burnerGroup.name = 'exhaustFx';
  burnerGroup.position.set(0, NOZZLE_Y, 7.20);
  group.add(burnerGroup);
  const dryGroup = new THREE.Group();
  dryGroup.name = 'dryExhaust';
  burnerGroup.add(dryGroup);
  const abGroup = new THREE.Group();
  abGroup.name = 'afterburner';
  abGroup.scale.set(1, 1, 0.001);
  burnerGroup.add(abGroup);

  // Dry core, widening slightly downstream.
  const dryCore = new THREE.Mesh(plumeShell(0.33, 0.62, 4.2, 24, 1), dryCoreMaterial());
  dryCore.name = 'dryCore';
  dryCore.frustumCulled = false;
  dryGroup.add(dryCore);

  // Outer flame: translucent orange fading to violet-blue.
  const burnerGlow = new THREE.Mesh(
    plumeShell(0.37, 0.10, 5.2),
    plumeMaterial(0xffb066, 0xff6a2a, 0x3a3aa8, 1.6, 0.6),
  );
  burnerGlow.name = 'burnerGlow';
  abGroup.add(burnerGlow);

  // Hot core: yellow-white with strong Mach knots.
  const burnerCore = new THREE.Mesh(
    plumeShell(0.30, 0.05, 3.2),
    plumeMaterial(0xfff2d0, 0xffb050, 0xff5020, 1.8, 2.2),
  );
  burnerCore.name = 'burnerCore';
  abGroup.add(burnerCore);

  // Mach diamonds: bright soft discs on the axis (face the camera via sprites).
  const tex = glowTexture();
  const shockDiamonds = [];
  for (let i = 0; i < 5; i++) {
    const d = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, color: 0xffe2b0, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    d.scale.set(0.42 - i * 0.05, 0.42 - i * 0.05, 1);
    d.position.z = 0.42 + i * 0.58;
    abGroup.add(d);
    shockDiamonds.push(d);
  }

  // Exit flare: the bright disc of flame filling the nozzle exit.
  const exitFlare = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, color: 0xffa860, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending, toneMapped: false,
  }));
  exitFlare.scale.set(1.5, 1.5, 1);
  exitFlare.position.z = 0.05;
  abGroup.add(exitFlare);

  return {
    burnerGroup, abGroup, dryGroup, dryCore,
    burnerGlow, burnerCore, shockDiamonds, flameHolder, nozzlePetals,
    exitFlare, hotMat, nozzleIris, nozzleScale: 0.98, _ab: 0, _heat: 0, _lit: 1, night: 0,
  };
}

// Jet-pipe temperature tint: dull cherry at idle, orange at MIL, then the
// yellow-white of a lit augmentor.
const _heatIdle = new THREE.Color(0.30, 0.035, 0.0);
const _heatMid = new THREE.Color(0.90, 0.16, 0.02);
const _heatMil = new THREE.Color(1.0, 0.38, 0.08);
const _heatAb = new THREE.Color(1.0, 0.86, 0.62);
function heatColor(out, heat, ab) {
  if (heat < 0.55) out.copy(_heatIdle).lerp(_heatMid, heat / 0.55);
  else out.copy(_heatMid).lerp(_heatMil, (heat - 0.55) / 0.45);
  return out.lerp(_heatAb, ab);
}

/** Nozzle iris, jet-pipe heat glow, dry exhaust core and afterburner plume. */
export function updateEngine(ud, flight, dt, time) {
  const thr = Number.isFinite(flight.throttle) ? clamp(flight.throttle, 0, 1) : 0;
  const engineOut = !!flight.engineOut;
  const abTarget = flight.afterburner && !engineOut ? 1 : 0;
  // Afterburner light-off ramps through the zones (~0.3 s), blows out faster.
  const k = abTarget > ud._ab ? 3.5 : 6;
  ud._ab += (abTarget - ud._ab) * Math.min(1, dt * k);
  if (ud._ab < 0.002) ud._ab = 0;
  if (ud._ab > 0.998) ud._ab = 1;
  const ab = ud._ab;
  // Jet-pipe temperature follows the spooled throttle (0 idle .. 1 MIL) with
  // thermal lag. Flameout (fuel exhausted): the flame dies at once and the
  // metal cools to dark over ~10 s; a relight warms it back quickly.
  ud._heat += (clamp(thr / 0.89, 0, 1) - ud._heat) * Math.min(1, dt * 1.8);
  const litTarget = engineOut ? 0 : 1;
  ud._lit += (litTarget - ud._lit) * Math.min(1, dt * (litTarget > ud._lit ? 1.5 : 0.3));
  const lit = ud._lit;
  const heat = ud._heat * lit;
  const dry = heat * heat * (3 - 2 * heat);
  const night = clamp(Number.isFinite(ud.night) ? ud.night : 0, 0, 1);

  const flicker = 0.93 + 0.04 * Math.sin(time * 61) + 0.03 * Math.sin(time * 23.7);
  const shimmer = 0.95 + 0.05 * Math.sin(time * 23.0 + Math.sin(time * 7.3) * 2.0);

  // Jet pipe: glows at every power setting, dull cherry at idle, orange at
  // MIL, white-orange in burner.
  // At idle (dry = 0) the liner reads as dark grey metal: almost no emissive, so
  // the rings and spokes are barely visible. The orange comes up with thrust and
  // the afterburner term below.
  if (ud.hotMat) {
    heatColor(ud.hotMat.emissive, 0.10 + 0.90 * dry, ab);
    ud.hotMat.emissiveIntensity = (0.015 * lit + 0.85 * dry + 0.43 * lit * dry) * shimmer + ab * 2.4 * flicker;
  }

  // Dry core: hard to see in daylight, a clear amber glow at night.
  if (ud.dryCore) {
    const dc = ud.dryCore.material.uniforms;
    dc.uTime.value = time;
    dc.uIntensity.value = engineOut ? 0
      : (dry * dry * (0.07 + 0.38 * night) + 0.012 * night * lit) * (1 - ab * 0.6);
    dc.uFade.value = 3.4 - dry * 1.0;
    ud.dryGroup.scale.set(0.9 + dry * 0.1, 0.9 + dry * 0.1, 0.45 + dry * 0.55);
    ud.dryGroup.visible = dc.uIntensity.value > 0.002;
  }

  // Afterburner plume.
  ud.abGroup.scale.z = 0.001 + ab * 0.999 * (0.94 + 0.06 * flicker);
  ud.abGroup.visible = ab > 0;
  const gu = ud.burnerGlow.material.uniforms;
  const cu = ud.burnerCore.material.uniforms;
  if (gu && cu) {
    gu.uTime.value = time;
    cu.uTime.value = time;
    gu.uIntensity.value = ab * 0.95;
    cu.uIntensity.value = ab * 2.2;
  }
  const w = 0.9 + ab * 0.1;
  ud.burnerGlow.scale.set(w, w, 1);
  for (let i = 0; i < ud.shockDiamonds.length; i++) {
    const d = ud.shockDiamonds[i];
    d.material.opacity = ab * (0.85 - i * 0.16) * flicker;
    d.position.z = 0.40 + i * (0.56 + 0.03 * flicker);
  }
  if (ud.exitFlare) ud.exitFlare.material.opacity = ab * 0.85 * flicker;

  // GE F110 nozzle schedule: wide open at idle (dumps idle thrust), closes
  // to its tightest throat at MIL, then flares wide in afterburner.
  // nozzleScale is the exit-area factor (0.88 MIL .. 1.10 afterburner); the
  // flaps morph between their shut and open profiles about a fixed root hinge.
  const nozzleScale = 0.98 - 0.10 * dry + ab * 0.22;
  ud.nozzleScale = nozzleScale;
  const t = clamp((nozzleScale - 0.88) / 0.22, 0, 1);
  for (const petal of ud.nozzleIris || ud.nozzlePetals) {
    const iris = petal.userData.iris;
    if (!iris || Math.abs(iris.t - t) < 0.002) continue;
    iris.t = t;
    const pos = petal.geometry.attributes.position;
    const a = pos.array;
    for (let i = 0; i < a.length; i++) a[i] = iris.shut[i] + (iris.open[i] - iris.shut[i]) * t;
    pos.needsUpdate = true;
    petal.geometry.computeVertexNormals();
    petal.geometry.computeBoundingBox();
    petal.geometry.computeBoundingSphere();
  }
}
