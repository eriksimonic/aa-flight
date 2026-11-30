// Texture Lab live preview (task I-C30): one texgen tile laid over one landuse
// class of the real terrain, live, so tiles can be judged before the T1/T2 bake.
// Writes the shared TEXLAB_UNIFORMS of terrain/detail_material.js and toggles the
// preview shader chunk. Node-safe: no DOM access at import or in the pure paths;
// the image load only runs when a URL is set and TextureLoader exists.
import * as THREE from 'three';
import { TEXLAB_UNIFORMS, setTexLabShaderOn, isTexLabShaderOn } from '../world/terrain/detail_material.js';

// Must match the class branches in shaders/albedo/texlab_preview.glsl.js.
export const TEXLAB_CLASSES = { meadow: 0, farmland: 1, orchard: 2, vineyard: 3, rock: 4, open: 5 };
// 0 overlay (luminance modulation), 1 replace (tile colour), 2 mask debug.
export const TEXLAB_MODES = { overlay: 0, replace: 1, mask: 2 };

const DEFAULTS = { on: false, url: '', cls: 'farmland', scale: 20, strength: 0.8, mode: 'overlay', antiTile: 1, fade: 8000 };
const state = { ...DEFAULTS, loaded: false, error: null };
let loadToken = 0;
let currentTex = null;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function resolveEnum(value, table, label) {
  if (typeof value === 'number' && Number.isInteger(value) && Object.values(table).includes(value)) {
    return Object.keys(table).find((k) => table[k] === value);
  }
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(table, value)) return value;
  throw new TypeError(`${label} must be one of ${Object.keys(table).join(', ')}`);
}

function num(value, label, lo, hi) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
  return clamp(value, lo, hi);
}

// 1x1 mid-grey: overlay of grey is a no-op, so an unloaded tile leaves the
// terrain unchanged in overlay mode.
const neutralTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
neutralTex.needsUpdate = true;

function applyTexture(tex) {
  TEXLAB_UNIFORMS.uTexLabTex.value = tex;
  currentTex = tex;
}

// Listeners notified when an async tile load finishes or fails (the panel's
// status line would otherwise stay at "loading tile…").
const listeners = new Set();
function notify() {
  for (const fn of listeners) {
    try { fn(texLabState()); } catch (err) { console.warn('[texlab] listener failed', err); }
  }
}

/** Subscribe to async state changes (tile loaded / load error). Returns an unsubscribe fn. */
export function onTexLabChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function loadTexture(url) {
  const token = ++loadToken;
  state.loaded = false;
  state.error = null;
  if (!url) {
    applyTexture(neutralTex);
    return;
  }
  if (typeof THREE.TextureLoader !== 'function' || typeof document === 'undefined') {
    state.error = 'no image loader in this environment';
    return;
  }
  const loader = new THREE.TextureLoader();
  loader.load(
    url,
    (tex) => {
      if (token !== loadToken) { tex.dispose(); return; }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      if (currentTex && currentTex !== neutralTex) currentTex.dispose();
      applyTexture(tex);
      state.loaded = true;
      notify();
    },
    undefined,
    () => {
      if (token !== loadToken) return;
      state.error = 'could not load ' + url;
      notify();
    },
  );
}

function pushUniforms() {
  TEXLAB_UNIFORMS.uTexLabScale.value = state.scale;
  TEXLAB_UNIFORMS.uTexLabStrength.value = state.strength;
  TEXLAB_UNIFORMS.uTexLabMode.value = TEXLAB_MODES[state.mode];
  TEXLAB_UNIFORMS.uTexLabClass.value = TEXLAB_CLASSES[state.cls];
  TEXLAB_UNIFORMS.uTexLabAntiTile.value = state.antiTile;
  TEXLAB_UNIFORMS.uTexLabFade.value = state.fade;
}

/**
 * setTexLabPreview({on, url, cls, scale, strength, mode, antiTile, fade}).
 * Every key is optional; omitted keys keep their current value. Numbers are
 * clamped (scale 2..80 m, strength 0..1.5, antiTile 0..1, fade 50..20000 m).
 * cls and mode take a name or the numeric code. Returns the applied state.
 */
export function setTexLabPreview(opts = {}) {
  if (opts === null || typeof opts !== 'object') throw new TypeError('texlab options must be an object');
  const next = { ...state };
  if (opts.cls !== undefined) next.cls = resolveEnum(opts.cls, TEXLAB_CLASSES, 'cls');
  if (opts.mode !== undefined) next.mode = resolveEnum(opts.mode, TEXLAB_MODES, 'mode');
  if (opts.scale !== undefined) next.scale = num(opts.scale, 'scale', 2, 80);
  if (opts.strength !== undefined) next.strength = num(opts.strength, 'strength', 0, 1.5);
  if (opts.antiTile !== undefined) next.antiTile = num(opts.antiTile, 'antiTile', 0, 1);
  if (opts.fade !== undefined) next.fade = num(opts.fade, 'fade', 50, 20000);
  if (opts.on !== undefined) {
    if (typeof opts.on !== 'boolean') throw new TypeError('on must be a boolean');
    next.on = opts.on;
  }
  if (opts.url !== undefined) {
    if (typeof opts.url !== 'string') throw new TypeError('url must be a string');
    next.url = opts.url;
  }
  Object.assign(state, next);
  pushUniforms();
  if (opts.url !== undefined) loadTexture(state.url);
  setTexLabShaderOn(state.on);
  return texLabState();
}

/** Current preview state; `shaderOn` is what the terrain shader is compiled with. */
export function texLabState() {
  return {
    on: state.on,
    shaderOn: isTexLabShaderOn(),
    url: state.url,
    loaded: state.loaded,
    error: state.error,
    cls: state.cls,
    scale: state.scale,
    strength: state.strength,
    mode: state.mode,
    antiTile: state.antiTile,
    fade: state.fade,
  };
}

export const TEXLAB_DEFAULTS = DEFAULTS;
