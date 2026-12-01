// Standalone F-16 hangar / showroom preview (hangar.html). Renders the exact
// in-game airframe (createF16 + createCockpit) on an apron with an outdoor
// environment map, bloom for the un-tonemapped emissives (afterburner, nav
// lights, BFFG plasma), and live controls for engine, surfaces and stores.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createF16, updateF16Visual } from '../aircraft/f16.js';
import { createCockpit } from '../aircraft/cockpit.js';
import { createApron, createSkyDome, TIME_OF_DAY, GROUND_MODES, createGroundDebugMaterials } from './hangar_scene.js';
import { CONFIG } from '../config.js';
import { CombatVFX } from '../sim/vfx.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { LENS_GLSL } from '../sim/lens.js';
import { attachAnnotator } from '../ui/annotator.js';
import { screenRay } from '../core/world_probe.js';

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 4000);
camera.near = 0.05;
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 1.2;
controls.maxDistance = 120;

// ---- environment ---------------------------------------------------------
const sky = createSkyDome();
scene.add(sky.mesh);
const apron = createApron();
scene.add(apron);
const pmrem = new THREE.PMREMGenerator(renderer);

const hemi = new THREE.HemisphereLight(0xbfd6ee, 0x5a5348, 0.6);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = new URLSearchParams(location.search).get('shadow') !== '0';
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.camera.left = -11; sun.shadow.camera.right = 11;
sun.shadow.camera.top = 11; sun.shadow.camera.bottom = -11;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 80;
sun.shadow.bias = -0.0002;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);

// ---- aircraft ------------------------------------------------------------
const GROUND_Y = 1.56; // wheel bottoms sit at local y = -1.56
const jet = createF16();
jet.position.y = GROUND_Y;
scene.add(jet);
const cockpit = createCockpit();
jet.add(cockpit.group);

const flight = {
  aoa: 4 * Math.PI / 180,
  lefDeg: undefined,
  gearPos: 1,
  throttle: 0.65,
  afterburner: false,
  controls: { pitch: 0, roll: 0, yaw: 0 },
  flapPos: 0,
  speed: 0,
  kts: 0,
  onGround: false,
  brake: false,
  quaternion: new THREE.Quaternion(),
  loadout: { aim9: 4, mk82: 6, bffg: 2 },
};

// ---- air effects preview (vapor ribbons, LERX condensation, transonic Mach cone) ----
// Same CombatVFX the game runs, same scene graph / depth / render order. URL:
//   hangar.html?vapor=1            585 kts, 12 deg AoA, 6 G  (wingtip + LERX ribbons)
//   hangar.html?mach=M             transonic vapour cone at Mach M (mach=1, 0.95, 1.05 ...)
//   hangar.html?speed=KTS&alt=FT&aoa=DEG&g=G   explicit simulated state (any subset)
//   ...&humid=0..1                 air humidity (0 = clear sky, 1 = overcast), default 0.55
//   ...&cam=COCKPIT&look=YAW,PITCH cockpit head angle in degrees (look=150,0 looks aft)
// speed is INDICATED knots, as on the HUD: with alt it becomes the true airspeed
// and Mach of the ISA atmosphere, like the flight model (585 kts at 6174 ft is
// Mach 0.99). The jet stands still, so the relative wind (true airspeed along
// the jet's tail) is fed as the drift that carries the world-space trail nodes
// aft; in the jet's frame the trails then move exactly as they do in flight.
const vfx = new CombatVFX(scene);
const fx = { kts: 0, aoaDeg: 0, g: 1, altFt: 0, humid: 0.55 };
const fxFlight = { position: jet.position, quaternion: jet.quaternion, speed: 0, mach: 0, gForce: 1, aoa: 0, onGround: false };
const _wind = new THREE.Vector3();
const fxWeather = { state: { windX: 0, windZ: 0, coverage: 0.5, density: 0.3, rain: 0 }, night: 0 };
// ISA troposphere: [density ratio, speed of sound m/s] at an altitude in feet.
function isaAt(altFt) {
  const T = 288.15 - 0.0065 * Math.min(11000, Math.max(0, altFt * 0.3048));
  return [Math.pow(T / 288.15, 4.2559), Math.sqrt(1.4 * 287.053 * T)];
}
function ktsForMach(m, altFt) {
  const [sigma, a] = isaAt(altFt);
  return (m * a * Math.sqrt(sigma)) / 0.514444;
}
function fxUpdate(dt) {
  const on = fx.kts > 0;
  const [sigma, a] = isaAt(fx.altFt);
  fxFlight.speed = (fx.kts * 0.514444) / Math.sqrt(sigma);
  fxFlight.mach = fxFlight.speed / a;
  fxFlight.gForce = fx.g;
  fxFlight.aoa = Math.max(flight.aoa, fx.aoaDeg * Math.PI / 180);
  fxWeather.state.coverage = fx.humid;
  fxWeather.state.density = fx.humid;
  _wind.set(0, 0, fxFlight.speed).applyQuaternion(jet.quaternion);
  fxWeather.state.windX = _wind.x;
  fxWeather.state.windZ = _wind.z;
  fxWeather.night = tod === 'night' ? 1 : tod === 'dusk' ? 0.45 : 0;
  vfx.update(dt, on ? fxFlight : null, fxWeather, camera);
}

// ---- post ----------------------------------------------------------------
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.5, 0.92);
composer.addPass(bloom);
composer.addPass(new OutputPass());
// Same GoPro fisheye as the game's cockpit (sim/lens.js), with rim CA + blur.
const lensPass = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null }, uFisheye: { value: 0 }, uTanHalfV: { value: 1 },
    uAspect: { value: 16 / 9 }, uChroma: { value: 0.0042 }, uBlur: { value: 0.0055 },
  },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uFisheye; uniform float uTanHalfV;
    uniform float uAspect; uniform float uChroma; uniform float uBlur;
    varying vec2 vUv;
    ${LENS_GLSL}
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      if (uFisheye <= 0.0) { gl_FragColor = texture2D(tDiffuse, vUv); return; }
      vec2 ps = lensSource(p, uTanHalfV, uAspect, uFisheye);
      float r2 = dot(p, p);
      float edge = smoothstep(0.24, 1.28, r2);
      vec2 uv = 0.5 + 0.5 * ps / (1.0 + 4.5 * uChroma);
      vec2 ca = ps * (r2 * r2 * 0.5 + r2) * uChroma;
      vec3 c = texture2D(tDiffuse, uv).rgb;
      vec3 b = vec3(0.0);
      for (int i = 0; i < 6; i++) {
        float a = float(i) * 1.0472 + 0.26;
        b += texture2D(tDiffuse, uv + vec2(cos(a) / uAspect, sin(a)) * uBlur * edge).rgb;
      }
      c = mix(c, b / 6.0, edge * 0.65);
      c.r = mix(c.r, texture2D(tDiffuse, uv + ca).r, edge);
      c.b = mix(c.b, texture2D(tDiffuse, uv - ca).b, edge);
      gl_FragColor = vec4(c * (1.0 - smoothstep(0.38, 1.58, r2) * 0.34), 1.0);
    }`,
});
composer.addPass(lensPass);

// ---- ground debug mode (I-C65) ---------------------------------------------
const apronMat = apron.material;
const groundDbg = createGroundDebugMaterials();
let ground = 'default';
function applyGround(mode) {
  ground = GROUND_MODES.includes(mode) ? mode : 'default';
  apron.material = ground === 'default' ? apronMat : groundDbg[ground];
  if (ground !== 'default') sky.setColors(groundDbg.skyColor, groundDbg.skyColor, groundDbg.skyColor);
  else if (typeof tod === 'string') { const p = TIME_OF_DAY[tod]; sky.setColors(p.zenith, p.horizon, p.ground); }
  if (typeof updateButtons === 'function' && document.getElementById('ground')) updateButtons();
}
function setGround(mode) { applyGround(mode); }

// ---- lighting presets ----------------------------------------------------
let tod = 'day';
function applyTimeOfDay(name) {
  tod = name;
  const p = TIME_OF_DAY[name];
  sky.setColors(p.zenith, p.horizon, p.ground);
  sun.color.setHex(p.sun);
  sun.intensity = p.sunI;
  sun.position.set(...p.sunDir).multiplyScalar(40);
  hemi.color.setHex(p.zenith);
  hemi.groundColor.setHex(p.ground);
  hemi.intensity = p.hemiI;
  renderer.toneMappingExposure = p.exposure;
  bloom.strength = p.bloom;
  apron.material.color.setHex(p.apron);
  applyGround(ground);
  // Neutral studio reflections (low intensity) so paint and canopy pick up
  // highlights; the hemisphere + sun do the main lighting, as in the game.
  if (!scene.environment && new URLSearchParams(location.search).get('env') !== '0') {
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  }
  scene.environmentIntensity = p.envI;
  updateButtons();
}

// ---- camera presets ------------------------------------------------------
const CAMS = {
  'FRONT ¾': { pos: [-9.5, 2.4, -11.5], target: [0, 1.3, -0.8] },
  'REAR ¾': { pos: [8.5, 3.2, 12.5], target: [0, 1.4, 2.5] },
  SIDE: { pos: [-17.5, 1.9, 0.2], target: [0, 1.5, 0.2] },
  TOP: { pos: [0.01, 22, 0.5], target: [0, 1.5, 0.5] },
  BELLY: { pos: [-4.5, 0.35, -6.5], target: [0, 0.9, 0.0] },
  NOZZLE: { pos: [2.2, 1.9, 10.6], target: [0, 1.65, 7.0] },
  INTAKE: { pos: [-1.6, 0.6, -6.9], target: [0, 0.9, -3.2] },
  STORES: { pos: [-6.6, 0.55, -3.2], target: [-3.0, 0.75, 1.2] },
  CANOPY: { pos: [-3.0, 3.4, -5.0], target: [0, 2.3, -2.6] },
  COCKPIT: { cockpit: true },
};
let camMode = 'FRONT ¾';
let lookYaw = 0;
let lookPitch = CONFIG.camera.cockpitLookPitch; // same framing pitch as the in-game cockpit rig
function setCam(name) {
  camMode = name;
  const c = CAMS[name];
  controls.enabled = !c.cockpit;
  if (c.cockpit) {
    lookYaw = 0;
    lookPitch = CONFIG.camera.cockpitLookPitch;
    camera.fov = CONFIG.camera.cockpitLensFov;
  } else {
    camera.fov = 38;
    camera.position.set(...c.pos);
    controls.target.set(...c.target);
    controls.update();
  }
  camera.updateProjectionMatrix();
  updateButtons();
}

// Cockpit free-look by dragging.
let dragging = false;
canvas.addEventListener('pointerdown', (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointerup', () => { dragging = false; });
canvas.addEventListener('pointermove', (e) => {
  if (!dragging || !CAMS[camMode].cockpit) return;
  lookYaw = THREE.MathUtils.clamp(lookYaw - e.movementX * 0.004, -2.6, 2.6);
  lookPitch = THREE.MathUtils.clamp(lookPitch - e.movementY * 0.004, -1.2, 1.3);
});

// ---- UI ------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
let spin = false;
function mkButtons(host, names, onClick) {
  for (const n of names) {
    const b = document.createElement('button');
    b.textContent = n;
    b.dataset.v = n;
    b.addEventListener('click', () => onClick(n));
    host.appendChild(b);
  }
}
mkButtons($('cams'), Object.keys(CAMS), setCam);
mkButtons($('tod'), Object.keys(TIME_OF_DAY), applyTimeOfDay);
mkButtons($('ground'), GROUND_MODES, setGround);

function updateButtons() {
  for (const b of $('ground').children) b.classList.toggle('on', b.dataset.v === ground);
  for (const b of $('cams').children) b.classList.toggle('on', b.dataset.v === camMode);
  for (const b of $('tod').children) b.classList.toggle('on', b.dataset.v === tod);
  $('ab').classList.toggle('on', flight.afterburner);
  $('sb').classList.toggle('on', flight.brake);
  $('spin').classList.toggle('on', spin);
}

function bindRange(id, fmt, apply) {
  const el = $(id);
  const out = $(id + 'V');
  const sync = () => { const v = parseFloat(el.value); apply(v); out.textContent = fmt(v); };
  el.addEventListener('input', sync);
  sync();
  return { el, sync };
}
const pct = (v) => `${Math.round(v * 100)}%`;
const num = (v) => `${v}`;
bindRange('thr', pct, (v) => { flight.throttle = v; if (v < 0.95) flight.afterburner = false; updateButtons(); });
bindRange('gear', pct, (v) => { flight.gearPos = v; });
bindRange('aoa', num, (v) => { flight.aoa = v * Math.PI / 180; });
bindRange('pitch', num, (v) => { flight.controls.pitch = v; });
bindRange('roll', num, (v) => { flight.controls.roll = v; });
bindRange('yaw', num, (v) => { flight.controls.yaw = v; });
bindRange('flap', num, (v) => { flight.flapPos = v; });
const stores = {
  aim9: bindRange('aim9', num, (v) => { flight.loadout.aim9 = v; }),
  mk82: bindRange('mk82', num, (v) => { flight.loadout.mk82 = v; }),
  bffg: bindRange('bffg', num, (v) => { flight.loadout.bffg = v; }),
};
function setStores(a, m, b) {
  stores.aim9.el.value = a; stores.mk82.el.value = m; stores.bffg.el.value = b;
  for (const s of Object.values(stores)) s.sync();
}
$('rearm').addEventListener('click', () => setStores(4, 6, 2));
$('clean').addEventListener('click', () => setStores(0, 0, 0));
$('ab').addEventListener('click', () => {
  flight.afterburner = !flight.afterburner;
  if (flight.afterburner) { $('thr').value = 1; flight.throttle = 1; $('thrV').textContent = '100%'; }
  updateButtons();
});
$('sb').addEventListener('click', () => { flight.brake = !flight.brake; updateButtons(); });
$('spin').addEventListener('click', () => { spin = !spin; updateButtons(); });

// URL overrides for scripted screenshots: ?cam=NOZZLE&tod=night&ab=1&gear=0
{
  const q = new URLSearchParams(location.search);
  if (q.get('ui') === '0') { document.getElementById('panel').style.display = 'none'; document.getElementById('hint').style.display = 'none'; }
  if (q.get('ab') === '1') { flight.afterburner = true; flight.throttle = 1; }
  if (q.has('thr')) flight.throttle = parseFloat(q.get('thr'));
  if (q.has('gear')) flight.gearPos = parseFloat(q.get('gear'));
  if (q.has('stores')) {
    const [a, m, b] = q.get('stores').split(',').map(Number);
    setStores(a, m, b);
  }
  if (q.has('alt')) fx.altFt = parseFloat(q.get('alt')) || 0;
  if (q.has('humid')) fx.humid = THREE.MathUtils.clamp(parseFloat(q.get('humid')) || 0, 0, 1);
  if (q.get('vapor') === '1') Object.assign(fx, { kts: 585, aoaDeg: 12, g: 6 });
  if (parseFloat(q.get('mach')) > 0) Object.assign(fx, { kts: ktsForMach(parseFloat(q.get('mach')), fx.altFt), aoaDeg: 2, g: 1 });
  if (q.has('speed')) fx.kts = parseFloat(q.get('speed'));
  if (q.has('aoa')) fx.aoaDeg = parseFloat(q.get('aoa'));
  if (q.has('g')) fx.g = parseFloat(q.get('g'));
  applyTimeOfDay(TIME_OF_DAY[q.get('tod')] ? q.get('tod') : 'day');
  const cam = (q.get('cam') || '').replace('_', ' ');
  setCam(CAMS[cam] ? cam : Object.keys(CAMS).find((k) => k.startsWith(cam.toUpperCase())) || 'FRONT ¾');
  if (q.has('look')) {
    const [yaw, pitch] = q.get('look').split(',').map(Number);
    lookYaw = (yaw || 0) * Math.PI / 180;
    if (Number.isFinite(pitch)) lookPitch = pitch * Math.PI / 180;
  }
  // Headless shots only run a handful of frames: pre-roll the trails so they have full length.
  if (fx.kts > 0) for (let i = 0; i < 90; i++) fxUpdate(1 / 60);
  window.__pre = `${fx.kts}/${vfx.vaporIntensity.toFixed(2)}/${vfx.ribbons[0].filled}`;
  // Free orbit pose (e.g. replaying an F8 annotation): ?pos=x,y,z&target=x,y,z
  if (q.has('pos') && q.has('target')) {
    camera.position.set(...q.get('pos').split(',').map(Number));
    controls.target.set(...q.get('target').split(',').map(Number));
    controls.update();
  }
}

for (const [id, key] of [['fxSpd', 'kts'], ['fxAoa', 'aoaDeg'], ['fxG', 'g']]) {
  const el = $(id), out = $(id + 'V');
  el.value = fx[key];
  out.textContent = el.value;
  el.addEventListener('input', () => { fx[key] = parseFloat(el.value); out.textContent = el.value; });
}
function fxSet(k, a, g) {
  Object.assign(fx, { kts: k, aoaDeg: a, g });
  for (const [id, key] of [['fxSpd', 'kts'], ['fxAoa', 'aoaDeg'], ['fxG', 'g']]) { $(id).value = fx[key]; $(id + 'V').textContent = fx[key]; }
}
$('fxVapor').addEventListener('click', () => fxSet(585, 12, 6));
$('fxMach').addEventListener('click', () => fxSet(Math.round(ktsForMach(1, fx.altFt)), 2, 1));
$('fxOff').addEventListener('click', () => fxSet(0, 0, 1));

// ---- F8 annotator adapter ------------------------------------------------
// attachAnnotator() reads an app-like object (see src/ui/annotator.js). Here it
// is the showroom: no terrain, no HUD, no flight model; the probe ray-casts the
// jet (meshProbe) so every mark names the part of the airframe it sits on.
const _probeRay = new THREE.Raycaster();
const _probeOrigin = new THREE.Vector3();
const _probeDir = new THREE.Vector3();
const _probeLocal = new THREE.Vector3();
function partNameOf(obj) {
  // Walk up to the first named ancestor below the jet root ('F-16C'); merged
  // static airframe batches carry no name and report 'airframe'.
  for (let o = obj; o && o !== jet; o = o.parent) {
    if (o.name) return o.name;
  }
  return 'airframe';
}
// Meshes only (sprites need a camera on the raycaster and throw without one).
const probeMeshes = [];
jet.traverse((o) => { if (o.isMesh) probeMeshes.push(o); });
// ---- hide parts (I-C65) ----------------------------------------------------
// Parts are named like the F8 annotator reports them (partNameOf); 'glass' is a
// pseudo-part covering every transparent, non-additive material (canopy, HUD glass).
const partObjs = new Map(); // name -> Set<Object3D>
const glassMeshes = [];
const hidden = new Set();
function isGlass(m) {
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  return mats.some((x) => x && x.transparent && x.blending !== THREE.AdditiveBlending && x.opacity < 1);
}
for (const m of probeMeshes) {
  const name = partNameOf(m);
  let o = m;
  while (o && o !== jet && o.name !== name) o = o.parent;
  if (!partObjs.has(name)) partObjs.set(name, new Set());
  partObjs.get(name).add(o === jet || !o ? m : o);
  if (isGlass(m)) glassMeshes.push(m);
}
const PART_NAMES = ['glass', ...[...partObjs.keys()].sort()];
function applyHidden() {
  // Runs every frame after updateF16Visual so store/gear visibility logic cannot undo it.
  for (const n of hidden) {
    if (n === 'glass') for (const m of glassMeshes) m.visible = false;
    else if (partObjs.has(n)) for (const o of partObjs.get(n)) o.visible = false;
  }
}
const partBoxes = new Map();
function syncPartBoxes() { for (const [n, cb] of partBoxes) cb.checked = !hidden.has(n); }
function setHidden(names) {
  const prev = new Set(hidden);
  hidden.clear();
  for (const n of names) if (PART_NAMES.includes(n)) hidden.add(n);
  // Unhidden parts: force visible; updateF16Visual re-applies its own rules next frame.
  for (const n of prev) {
    if (hidden.has(n)) continue;
    if (n === 'glass') for (const m of glassMeshes) m.visible = true;
    else for (const o of partObjs.get(n) || []) o.visible = true;
  }
  applyHidden();
  syncPartBoxes();
}
for (const n of PART_NAMES) {
  const lab = document.createElement('label');
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = true;
  cb.addEventListener('change', () => {
    const next = new Set(hidden);
    if (cb.checked) next.delete(n); else next.add(n);
    setHidden(next);
  });
  lab.append(cb, n);
  $('parts').appendChild(lab);
  partBoxes.set(n, cb);
}
$('showAll').addEventListener('click', () => setHidden([]));
{
  const q = new URLSearchParams(location.search);
  if (q.has('ground')) applyGround(q.get('ground'));
  if (q.has('hide')) setHidden(q.get('hide').split(',').map((s) => s.trim()).filter(Boolean));
}

function visibleChain(obj) {
  for (let o = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
}
const app = {
  mode: 'hangar',
  paused: false,
  last: performance.now(),
  canvas,
  renderer,
  scene,
  camera,
  // The composed frame (bloom + lens) so the annotated capture matches the view.
  postfx: { render: () => composer.render() },
  hud: null,
  hangarPreview: null,
  input: null,
  aircraft: null,
  world: null,
  _annotatorFreeze: false,
  /** Ray through a snapshot camera pose hits the jet: { point, part, local } or null. */
  meshProbe(cam, u, v) {
    if (!cam || !cam.position || !cam.quaternion) return null;
    const ray = screenRay(cam, u, v);
    _probeOrigin.set(ray.origin.x, ray.origin.y, ray.origin.z);
    _probeDir.set(ray.dir.x, ray.dir.y, ray.dir.z);
    _probeRay.set(_probeOrigin, _probeDir);
    jet.updateMatrixWorld(true);
    const hits = _probeRay.intersectObjects(probeMeshes, false)
      .filter((h) => visibleChain(h.object));
    if (!hits.length) return null;
    const h = hits[0];
    _probeLocal.copy(h.point);
    jet.worldToLocal(_probeLocal);
    return {
      point: { x: h.point.x, y: h.point.y, z: h.point.z },
      part: partNameOf(h.object),
      local: { x: _probeLocal.x, y: _probeLocal.y, z: _probeLocal.z },
    };
  },
  /** Hangar state for the note: orbit pose, visible stores, lighting preset. */
  annotatorContext() {
    const t = controls.target;
    const d = camera.position.clone().sub(t);
    const dist = d.length() || 1;
    return {
      view: camMode,
      orbit: {
        target: { x: +t.x.toFixed(2), y: +t.y.toFixed(2), z: +t.z.toFixed(2) },
        distM: +dist.toFixed(2),
        azimuthDeg: +((Math.atan2(d.x, d.z) * 180) / Math.PI).toFixed(1),
        elevationDeg: +((Math.asin(THREE.MathUtils.clamp(d.y / dist, -1, 1)) * 180) / Math.PI).toFixed(1),
      },
      stores: { aim9: flight.loadout.aim9, mk82: flight.loadout.mk82, bffg: flight.loadout.bffg },
      timeOfDay: tod,
      ground,
      hide: [...hidden],
      afterburner: flight.afterburner,
      throttle: +flight.throttle.toFixed(2),
    };
  },
};
if (import.meta.env?.DEV || /[?&]annotate=1/.test(location.search)) attachAnnotator(app);

// ---- loop ----------------------------------------------------------------
function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloom.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const _e = new THREE.Euler();
let lastT = performance.now();
const debugTitle = new URLSearchParams(location.search).has('debug');
function frame() {
  const now = performance.now();
  // F8 annotator open: no orbit input, and the turntable/animation holds still
  // so the frozen frame and the marks stay put.
  const annotating = !!(app.__annotator && app.__annotator.isOpen);
  controls.enabled = !CAMS[camMode].cockpit && !annotating;
  if (app._annotatorFreeze) {
    lastT = now;
    requestAnimationFrame(frame);
    return;
  }
  // Headless virtual time can stall performance.now(): fall back to 60 Hz steps.
  const dt = now > lastT ? Math.min(0.05, (now - lastT) / 1000) : 1 / 60;
  lastT = now;
  if (spin) jet.rotation.y += dt * 0.18;
  const inCockpit = !!CAMS[camMode].cockpit;
  flight.quaternion.copy(jet.quaternion);
  // Same night level the game feeds the jet (aircraft.js): drives the dry exhaust glow.
  jet.userData.night = tod === 'night' ? 1 : tod === 'dusk' ? 0.45 : 0;
  updateF16Visual(jet, flight, dt, inCockpit ? 'cockpit' : 'chase', true);
  applyHidden();
  cockpit.update(dt, flight, {
    cockpitView: inCockpit,
    night: tod === 'night' ? 1 : tod === 'dusk' ? 0.45 : 0,
    sunDir: sun.position.clone().normalize(),
    sunColor: sun.color,
  });
  if (inCockpit) {
    jet.updateMatrixWorld(true);
    camera.position.set(0, CONFIG.camera.cockpitEyeY, CONFIG.camera.cockpitEyeZ).applyMatrix4(jet.matrixWorld);
    _e.set(lookPitch, lookYaw, 0, 'YXZ');
    camera.quaternion.copy(jet.quaternion).multiply(new THREE.Quaternion().setFromEuler(_e));
  } else {
    controls.update();
  }
  const lu = lensPass.uniforms;
  lu.uFisheye.value = inCockpit ? CONFIG.camera.cockpitFisheye : 0;
  lu.uTanHalfV.value = Math.tan((camera.fov * Math.PI) / 360);
  lu.uAspect.value = camera.aspect;
  fxUpdate(dt);
  composer.render();
  if (debugTitle) document.title = `pre=${window.__pre} vap=${vfx.vaporIntensity.toFixed(2)} fill=${vfx.ribbons[0].filled} vis=${vfx.ribbons[0].mesh.visible} fps=${(1 / dt).toFixed(0)} ab=${jet.userData._ab.toFixed(3)} sz=${jet.userData.burnerGroup.scale.z.toFixed(3)} gi=${jet.userData.burnerGlow.material.uniforms.uIntensity.value.toFixed(2)} t=${jet.userData._time.toFixed(2)}`;
  requestAnimationFrame(frame);
}
// A WebGL context lost during start-up (seen on headless Vulkan) leaves the
// canvas textures and env map dead after the restore: just reload (max 3x).
canvas.addEventListener('webglcontextlost', () => {
  const n = Number(sessionStorage.getItem('hangarReloads') || 0);
  if (n < 3) {
    sessionStorage.setItem('hangarReloads', String(n + 1));
    location.reload();
  }
});
setTimeout(() => sessionStorage.removeItem('hangarReloads'), 4000);
window.__hangar = { vfx, fx, jet, flight, camera, setCam, applyTimeOfDay, setStores, app };
frame();
