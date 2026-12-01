// Hangar showroom behind the main menu (I-C44). Shows the selected plane parked on
// the apron inside a hangar shell, on its own WebGL renderer and its own
// <canvas id="hangar-canvas">. The menu DOM sits on top of it (z-index 20 > 12).
//
// Owner: worker hg1. Contract: src/aircraft/registry.js (AIRCRAFT, preview framing).
//
// Headless-safe: nothing touches document / window until the constructor runs in a
// browser. Without a DOM the instance is inert (show() / render() do nothing).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createF16, updateF16Visual } from '../aircraft/f16.js';
import { updateStores } from '../aircraft/f16/stores.js';
import { DEFAULT_AIRCRAFT, aircraftById } from '../aircraft/registry.js';
import { createApron, createSkyDome, createHangarShell, TIME_OF_DAY } from './hangar_scene.js';
import { defineTunable, getTunable, onTunable } from '../core/tunables.js';

defineTunable('hangar.lamps', {
  group: 'Hangar · menu',
  label: 'Hangar ceiling lamps',
  default: 1,
  min: 0,
  max: 3,
  step: 0.05,
});

const PIXEL_RATIO_MAX = 1.5;
const SPIN_DEG_PER_S = 6;
// Plane centre as a fraction of the viewport width (the open region is ~38%..78%).
const CENTRE_X = 0.58;
const FOV = 38;
const LAMP_RGB = 0xfff4dc;
// Wheel bottoms sit at local y = -1.56 (see hangar.js / f16.js), so the jet stands at +1.56.
const GROUND_Y = 1.56;
// Parked pose for updateF16Visual: gear down, canopy closed, engine off, no pilot in the cockpit.
const PARKED = Object.freeze({
  gearPos: 1, aoa: 0, throttle: 0, afterburner: false, speed: 0, kts: 0,
  controls: Object.freeze({ pitch: 0, roll: 0, yaw: 0 }), flapPos: 0, brake: false, onGround: true,
});

/** Time-of-day preset for a clock hour (0..24): day 07–17, dusk 17–20.5, else night. */
export function todForHour(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  if (h >= 7 && h < 17) return 'day';
  if (h >= 17 && h < 20.5) return 'dusk';
  return 'night';
}

function buildF16() {
  const jet = createF16();
  jet.position.y = GROUND_Y;
  updateF16Visual(jet, PARKED, 0, 'chase', false);
  return jet;
}

/** Model builder per aircraft id. Every AIRCRAFT entry needs one (tests/hangar_menu_test.mjs). */
export const PLANE_BUILDERS = Object.freeze({
  f16c: buildF16,
});

function disposeTree(root) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.map) m.map.dispose();
      m.dispose();
    }
  });
}

export class MenuHangarPreview {
  /**
   * @param {{ app?: object }} [opts] app is read for app.loadout (ARMAMENT panel
   *   state, drives the wing stores) and app.time.hour is pushed in via setTimeOfDay().
   */
  constructor(opts = {}) {
    this.app = opts.app || null;
    this.planeId = DEFAULT_AIRCRAFT;
    this.visible = false;
    this.model = null;
    this.renderer = null;
    this.canvas = null;
    this._tod = null;
    this._raf = 0;
    this._last = 0;
    this._w = 1;
    this._h = 1;
    this._frame = this._frame.bind(this);

    const hasDom = typeof document !== 'undefined' && typeof window !== 'undefined' && !!document.body;
    if (!hasDom) return;
    if (document.documentElement && document.documentElement.classList.contains('touch-device')) return;

    const canvas = document.createElement('canvas');
    canvas.id = 'hangar-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:12;pointer-events:none;display:none;';
    document.body.appendChild(canvas);
    this.canvas = canvas;

    // No preserveDrawingBuffer: the F8 capture renders and copies in one task (drawInto).
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 2000);

    this.sky = createSkyDome();
    this.scene.add(this.sky.mesh);
    this.apron = createApron();
    this.scene.add(this.apron);
    const shell = createHangarShell();
    this.scene.add(shell.group);
    this.lampMat = shell.lampMat;

    this.hemi = new THREE.HemisphereLight(0xbfd6ee, 0x5a5348, 0.6);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -16;
    this.sun.shadow.camera.right = 16;
    this.sun.shadow.camera.top = 16;
    this.sun.shadow.camera.bottom = -16;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 120;
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun, this.sun.target);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this._setLamps(getTunable('hangar.lamps'));
    this._unsubLamps = onTunable('hangar.lamps', (v) => this._setLamps(typeof v === 'number' ? v : getTunable('hangar.lamps')));

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
    this.setTimeOfDay(12);
  }

  /** Makes the canvas visible and starts the render loop. No-op when inert or already shown. */
  show() {
    if (!this.renderer || this.visible) return;
    this.visible = true;
    this.canvas.style.display = 'block';
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._frame);
  }

  /** Hides the canvas and stops the render loop (nothing renders while hidden). */
  hide() {
    if (!this.renderer || !this.visible) return;
    this.visible = false;
    this.canvas.style.display = 'none';
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  /** Shows the plane of aircraft `id` (unknown ids fall back to the default). */
  setPlane(id) {
    const aircraft = aircraftById(id);
    this.planeId = aircraft.id;
    if (!this.renderer) return;
    const build = PLANE_BUILDERS[aircraft.id] || PLANE_BUILDERS[DEFAULT_AIRCRAFT];
    if (this.model) {
      this.scene.remove(this.model);
      disposeTree(this.model);
    }
    this.model = build();
    this.scene.add(this.model);
    this._frameCamera(aircraft.preview);
    this._renderNow();
  }

  /** Lighting preset from a clock hour: day / dusk / night (TIME_OF_DAY). */
  setTimeOfDay(hour) {
    const key = todForHour(hour);
    if (!this.renderer || key === this._tod) return;
    this._tod = key;
    const p = TIME_OF_DAY[key];
    this.sky.setColors(p.zenith, p.horizon, p.ground);
    this.sun.color.setHex(p.sun);
    this.sun.intensity = p.sunI;
    this.sun.position.set(...p.sunDir).multiplyScalar(40);
    this.hemi.color.setHex(p.zenith);
    this.hemi.groundColor.setHex(p.ground);
    this.hemi.intensity = p.hemiI;
    this.renderer.toneMappingExposure = p.exposure;
    this.apron.material.color.setHex(p.apron);
    this.scene.environmentIntensity = p.envI;
  }

  /** Sizes the renderer to the window and keeps the plane centred at CENTRE_X. */
  resize() {
    if (!this.renderer) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this._w = w;
    this._h = h;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, PIXEL_RATIO_MAX));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this._applyViewOffset();
  }

  /**
   * F8 capture: renders one frame now and draws it into ctx (w x h). Same task as the
   * render, so the drawing buffer is still valid without preserveDrawingBuffer.
   * Returns false (draws nothing) while hidden.
   */
  drawInto(ctx, w, h) {
    if (!this.visible || !this.renderer) return false;
    this._renderNow();
    ctx.drawImage(this.canvas, 0, 0, w, h);
    return true;
  }

  dispose() {
    if (!this.renderer) return;
    this.hide();
    this._unsubLamps?.();
    window.removeEventListener('resize', this._onResize);
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map) m.map.dispose();
        m.dispose();
      }
    });
    this.pmrem.dispose();
    this.renderer.dispose();
    this.canvas.remove();
    this.renderer = null;
    this.canvas = null;
    this.model = null;
  }

  // ---- internals -------------------------------------------------------

  _frame() {
    if (!this.visible) return;
    this._raf = requestAnimationFrame(this._frame);
    const now = performance.now();
    const dt = now > this._last ? Math.min(0.1, (now - this._last) / 1000) : 1 / 60;
    this._last = now;
    if (this.model) this.model.rotation.y += dt * SPIN_DEG_PER_S * Math.PI / 180;
    this._renderNow();
  }

  _renderNow() {
    if (!this.renderer) return;
    if (this.model) updateStores(this.model.userData, this.app ? this.app.loadout : undefined);
    this.renderer.render(this.scene, this.camera);
  }

  _frameCamera(pv) {
    const p = { distance: 30, height: 5, lookHeight: 2, azimuthDeg: 40, ...(pv || {}) };
    const az = (p.azimuthDeg * Math.PI) / 180;
    // The nose points -Z, so a positive azimuth puts the camera on the front-left.
    this.camera.position.set(-Math.sin(az) * p.distance, p.height, -Math.cos(az) * p.distance);
    this.camera.lookAt(0, p.lookHeight, 0);
    this._applyViewOffset();
  }

  _applyViewOffset() {
    // A negative x offset slides the sub-frustum left, so content moves right.
    const W = this._w;
    const H = this._h;
    this.camera.aspect = W / H;
    this.camera.setViewOffset(W, H, -(CENTRE_X - 0.5) * W, 0, W, H);
  }

  _setLamps(v) {
    if (!this.lampMat) return;
    this.lampMat.color.setHex(LAMP_RGB).multiplyScalar(Math.max(0, Number(v) || 0));
  }
}
