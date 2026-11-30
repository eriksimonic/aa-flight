// Streamed HD ortho tiles (scripts/bake_ortho_tiles.py): 8 km JPEG tiles over
// Grado -> Ljubljana -> Alps -> Rijeka, kept in ONE DataArrayTexture so the
// HD tier costs a single sampler unit (the terrain shader has none to spare).
//
// Residency is a toroidal N x N window around the camera: world tile (tx, tz)
// always lives in layer (tx mod N) + N * (tz mod N), so no indirection texture
// is needed. The shader checks uOrthoTileId[layer] == tx + tz * cols before
// sampling and fades new tiles in with uOrthoTileFade[layer].
//
// Near tier (scripts/bake_ortho_near.py, docs/features/48-near-ortho-tier.md):
// sparse 3.2 km farmland-only tiles at 3.33 m/px, same tilePx/gutter as the far
// set so both share the same texture. They sit in K x K toroidal layers after
// the far block: layer N*N + (tx mod K) + K * (tz mod K), with K = 3.
//
// Headless-safe: nothing touches the DOM, fetch or WebGL until load() runs in
// a browser; Node tests only see the plain uniform defaults.
import * as THREE from 'three';
import { defineTunable, bindUniform } from '../../core/tunables.js';

export const ORTHO_TILES_META_URL = './media/vipava_ortho_tiles.json';
export const ORTHO_NEAR_META_URL = './media/vipava_ortho_near.json';
// Far window: max side 6 x 6 layers.
export const ORTHO_TILE_MAX_LAYERS = 36;
// Near window side in tiles (fixed; the near tier is a 9.6 km square).
export const ORTHO_NEAR_K = 3;
// Size of the uOrthoTileId / uOrthoTileFade uniform arrays: far max + near K x K.
export const ORTHO_LAYER_SLOTS = ORTHO_TILE_MAX_LAYERS + ORTHO_NEAR_K * ORTHO_NEAR_K;
// Same airShimmer amplitude in metres as the old 40 km HD tier (0.55 x 40 km).
const SHIMMER_M = 0.55 * 40000;
const FADE_PER_S = 2.5;
const MAX_IN_FLIGHT = 3;

// Near tier look knobs (live tuning panel, Ctrl+Shift+K).
defineTunable('ortho.near.enabled', { group: 'ortho', label: 'Near ortho tier', default: 1, min: 0, max: 1, step: 1 });
defineTunable('ortho.near.fpLo', { group: 'ortho', label: 'Near full-detail footprint (m/px)', default: 3.5, min: 0.5, max: 30, step: 0.1 });
defineTunable('ortho.near.fpHi', { group: 'ortho', label: 'Near fade-out footprint (m/px)', default: 9, min: 0.5, max: 40, step: 0.1 });
defineTunable('ortho.near.strength', { group: 'ortho', label: 'Near ortho strength', default: 1, min: 0, max: 1, step: 0.01 });
defineTunable('ortho.near.maskLo', { group: 'ortho', label: 'Near open-land mask low', default: 0.10, min: 0, max: 1, step: 0.01 });
defineTunable('ortho.near.maskHi', { group: 'ortho', label: 'Near open-land mask high', default: 0.16, min: 0, max: 1, step: 0.01 });
// 0 = near imagery everywhere the baked field mask allows (no runtime land-use gate);
// 1 = also gate by the land-use texture (the old blocky open-land mask).
defineTunable('ortho.near.landuseMask', { group: 'ortho', label: 'Near land-use gate (0 off, 1 on)', default: 0, min: 0, max: 1, step: 0.01 });

/** Default uniform values (inert: flag off, every layer empty, near grid disabled). */
export function createOrthoTileUniforms(neutralArrayTex) {
  const u = {
    uOrthoTiles: { value: neutralArrayTex },
    // x0, z0, tileM, N (window side in tiles)
    uOrthoTileGrid: { value: new THREE.Vector4(0, 0, 8000, 1) },
    // x gutter uv, y interior uv scale, z shimmer scale, w grid columns
    uOrthoTileTex: { value: new THREE.Vector4(0, 1, 0, 1) },
    // resident window in world metres: xMin, zMin, xMax, zMax
    uOrthoTileWin: { value: new THREE.Vector4(0, 0, 0, 0) },
    uOrthoTileId: { value: new Float32Array(ORTHO_LAYER_SLOTS).fill(-1) },
    uOrthoTileFade: { value: new Float32Array(ORTHO_LAYER_SLOTS) },
    // Near tier: x0, z0, tileM, K (w = 0 disables the near block in the shader)
    uOrthoNearGrid: { value: new THREE.Vector4(0, 0, 3200, 0) },
    uOrthoNearTex: { value: new THREE.Vector4(0, 1, 0, 1) },
    uOrthoNearWin: { value: new THREE.Vector4(0, 0, 0, 0) },
    uOrthoNearEnabled: { value: 1 },
    uOrthoNearFpLo: { value: 3.5 },
    uOrthoNearFpHi: { value: 9 },
    uOrthoNearStrength: { value: 1 },
    uOrthoNearMaskLo: { value: 0.10 },
    uOrthoNearMaskHi: { value: 0.16 },
    uOrthoNearLanduseMask: { value: 0 },
  };
  bindUniform('ortho.near.enabled', u.uOrthoNearEnabled);
  bindUniform('ortho.near.fpLo', u.uOrthoNearFpLo);
  bindUniform('ortho.near.fpHi', u.uOrthoNearFpHi);
  bindUniform('ortho.near.strength', u.uOrthoNearStrength);
  bindUniform('ortho.near.maskLo', u.uOrthoNearMaskLo);
  bindUniform('ortho.near.maskHi', u.uOrthoNearMaskHi);
  bindUniform('ortho.near.landuseMask', u.uOrthoNearLanduseMask);
  return u;
}

/** 1 x 1 x 1 neutral array texture so the sampler is always bound. */
export function neutralOrthoArrayTexture() {
  const tex = new THREE.DataArrayTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, 1);
  tex.needsUpdate = true;
  return tex;
}

/**
 * True when a near meta can share the far texture: same version, same tile
 * size and gutter (one texel grid), and at least one baked tile.
 */
export function orthoNearCompatible(near, far) {
  if (!near || !far || near.version !== 1) return false;
  if (near.tilePx !== far.tilePx || near.gutterPx !== far.gutterPx) return false;
  if (!(near.tileM > 0) || !(near.cols > 0) || !(near.rows > 0)) return false;
  return Array.isArray(near.tiles) && near.tiles.length > 0;
}

export class OrthoTileStreamer {
  /**
   * @param {object} meta  parsed vipava_ortho_tiles.json
   * @param {object} uniforms  the terrain detail uniforms (createOrthoTileUniforms keys)
   * @param {number} windowTiles  N, side of the resident far window in tiles (<= 6)
   * @param {object|null} nearMeta  parsed vipava_ortho_near.json, or null (near tier off)
   */
  constructor(meta, uniforms, windowTiles = 5, nearMeta = null) {
    this.meta = meta;
    this.u = uniforms;
    this.n = Math.max(2, Math.min(6, windowTiles | 0));
    this.layers = this.n * this.n;          // far layers: [0, N*N)
    const usable = nearMeta && uniforms.uOrthoNearGrid && orthoNearCompatible(nearMeta, meta);
    this.near = usable
      ? { meta: nearMeta, ids: new Set(nearMeta.tiles.map((t) => t.id)) }
      : null;
    this.nearBase = this.layers;            // near layers: [N*N, N*N + K*K)
    this.slots = this.layers + (this.near ? ORTHO_NEAR_K * ORTHO_NEAR_K : 0);
    const px = meta.tilePx;
    this.px = px;
    this.layerBytes = px * px * 4;
    this.data = new Uint8Array(this.layerBytes * this.slots);
    const tex = new THREE.DataArrayTexture(this.data, px, px, this.slots);
    tex.format = THREE.RGBAFormat;
    tex.type = THREE.UnsignedByteType;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    this.tex = tex;

    this.layerTile = new Int32Array(this.slots).fill(-1);
    // Keys: far tile id (>= 0) or near tile id as -2 - id (never collides).
    this.inFlight = new Map();   // key -> true
    this.ready = [];             // [{ id, key, near, layer, rgba }]
    this.missing = new Set();    // keys that 404'd (never retried)
    this._win = null;
    this._nwin = null;
    this._canvas = null;
    this.enabled = true;

    const g = this.u;
    g.uOrthoTiles.value = tex;
    g.uOrthoTileGrid.value.set(meta.x0, meta.z0, meta.tileM, this.n);
    const gutterUv = meta.gutterPx / px;
    const innerUv = (px - 2 * meta.gutterPx) / px;
    g.uOrthoTileTex.value.set(gutterUv, innerUv, SHIMMER_M / meta.tileM, meta.cols);
    g.uOrthoTileId.value.fill(-1);
    g.uOrthoTileFade.value.fill(0);

    if (this.near) {
      const nm = this.near.meta;
      g.uOrthoNearGrid.value.set(nm.x0 ?? meta.x0, nm.z0 ?? meta.z0, nm.tileM, ORTHO_NEAR_K);
      g.uOrthoNearTex.value.set(gutterUv, innerUv, SHIMMER_M / nm.tileM, nm.cols);
    } else {
      g.uOrthoNearGrid.value.set(0, 0, 3200, 0);
    }
    g.uOrthoNearWin.value.set(0, 0, 0, 0);
  }

  /** World bounds of the whole tile grid (for the tier edge blend). */
  bounds() {
    const m = this.meta;
    return {
      xMin: m.x0, xMax: m.x0 + m.cols * m.tileM,
      zMin: m.z0, zMax: m.z0 + m.rows * m.tileM,
      blendM: m.blendM ?? 1500,
    };
  }

  url(c, r) {
    return this.meta.urlPattern.replace('{c}', c).replace('{r}', r);
  }

  update(dt, camX, camZ) {
    if (!this.enabled) return;
    const m = this.meta;
    const n = this.n;
    const cx = Math.floor((camX - m.x0) / m.tileM);
    const cz = Math.floor((camZ - m.z0) / m.tileM);
    const half = Math.floor(n / 2);
    // Odd N: camera tile in the centre. Even N: bias toward the camera's half.
    const fx = (camX - m.x0) / m.tileM - cx;
    const fz = (camZ - m.z0) / m.tileM - cz;
    const tx0 = cx - half + (n % 2 === 0 && fx >= 0.5 ? 1 : 0);
    const tz0 = cz - half + (n % 2 === 0 && fz >= 0.5 ? 1 : 0);
    const win = this.u.uOrthoTileWin.value;
    win.set(m.x0 + tx0 * m.tileM, m.z0 + tz0 * m.tileM,
      m.x0 + (tx0 + n) * m.tileM, m.z0 + (tz0 + n) * m.tileM);
    this._win = { tx0, tz0 };

    if (this.near) this._updateNearWindow(camX, camZ);

    // Upload at most one finished tile per frame (decode already happened off
    // the critical path; this is a memcpy + one texSubImage3D). Far tiles go
    // first; the upload slot is shared with the near tier.
    let k = this.ready.findIndex((j) => !j.near);
    if (k < 0 && this.ready.length) k = 0;
    if (k >= 0) {
      const job = this.ready.splice(k, 1)[0];
      if (this._inWindow(job)) {
        this.data.set(job.rgba, job.layer * this.layerBytes);
        this.tex.addLayerUpdate(job.layer);
        this.tex.needsUpdate = true;
        this.layerTile[job.layer] = job.id;
        this.u.uOrthoTileId.value[job.layer] = job.id;
        this.u.uOrthoTileFade.value[job.layer] = 0;
      }
    }

    // Fade resident tiles in.
    const fade = this.u.uOrthoTileFade.value;
    for (let l = 0; l < this.slots; l++) {
      if (this.layerTile[l] >= 0 && fade[l] < 1) fade[l] = Math.min(1, fade[l] + dt * FADE_PER_S);
    }

    // Queue missing tiles, far first, then near, nearest first within each.
    if (this.inFlight.size >= MAX_IN_FLIGHT) return;
    const want = [];
    for (let dz = 0; dz < n; dz++) {
      for (let dx = 0; dx < n; dx++) {
        const tx = tx0 + dx;
        const tz = tz0 + dz;
        if (tx < 0 || tz < 0 || tx >= m.cols || tz >= m.rows) continue;
        const id = tx + tz * m.cols;
        const layer = this._layer(tx, tz);
        if (this.layerTile[layer] === id || this.inFlight.has(id) || this.missing.has(id)) continue;
        if (this.ready.some((j) => j.key === id)) continue;
        const ddx = (tx + 0.5) * m.tileM + m.x0 - camX;
        const ddz = (tz + 0.5) * m.tileM + m.z0 - camZ;
        want.push({ tx, tz, id, key: id, layer, near: false, d: ddx * ddx + ddz * ddz });
      }
    }
    if (this.near && this._nwin && this.u.uOrthoNearEnabled.value > 0.5) {
      const nm = this.near.meta;
      const { tx0: ntx0, tz0: ntz0 } = this._nwin;
      for (let dz = 0; dz < ORTHO_NEAR_K; dz++) {
        for (let dx = 0; dx < ORTHO_NEAR_K; dx++) {
          const tx = ntx0 + dx;
          const tz = ntz0 + dz;
          if (tx < 0 || tz < 0 || tx >= nm.cols || tz >= nm.rows) continue;
          const id = tx + tz * nm.cols;
          if (!this.near.ids.has(id)) continue;
          const key = -2 - id;
          const layer = this._nearLayer(tx, tz);
          if (this.layerTile[layer] === id || this.inFlight.has(key) || this.missing.has(key)) continue;
          if (this.ready.some((j) => j.key === key)) continue;
          const ddx = (tx + 0.5) * nm.tileM + nm.x0 - camX;
          const ddz = (tz + 0.5) * nm.tileM + nm.z0 - camZ;
          want.push({ tx, tz, id, key, layer, near: true, d: ddx * ddx + ddz * ddz });
        }
      }
    }
    want.sort((a, b) => (a.near - b.near) || (a.d - b.d));
    for (const w of want) {
      if (this.inFlight.size >= MAX_IN_FLIGHT) break;
      this._load(w);
    }
  }

  _updateNearWindow(camX, camZ) {
    const nm = this.near.meta;
    const ncx = Math.floor((camX - nm.x0) / nm.tileM);
    const ncz = Math.floor((camZ - nm.z0) / nm.tileM);
    const tx0 = ncx - Math.floor(ORTHO_NEAR_K / 2);
    const tz0 = ncz - Math.floor(ORTHO_NEAR_K / 2);
    this._nwin = { tx0, tz0 };
    this.u.uOrthoNearWin.value.set(
      nm.x0 + tx0 * nm.tileM, nm.z0 + tz0 * nm.tileM,
      nm.x0 + (tx0 + ORTHO_NEAR_K) * nm.tileM, nm.z0 + (tz0 + ORTHO_NEAR_K) * nm.tileM);
  }

  _layer(tx, tz) {
    const n = this.n;
    return (((tx % n) + n) % n) + n * (((tz % n) + n) % n);
  }

  _nearLayer(tx, tz) {
    const k = ORTHO_NEAR_K;
    return this.nearBase + (((tx % k) + k) % k) + k * (((tz % k) + k) % k);
  }

  _inWindow(job) {
    if (job.near) {
      if (!this._nwin) return false;
      const { tx0, tz0 } = this._nwin;
      const cols = this.near.meta.cols;
      const tx = job.id % cols;
      const tz = Math.floor(job.id / cols);
      return tx >= tx0 && tx < tx0 + ORTHO_NEAR_K && tz >= tz0 && tz < tz0 + ORTHO_NEAR_K;
    }
    if (!this._win) return false;
    const cols = this.meta.cols;
    const tx = job.id % cols;
    const tz = Math.floor(job.id / cols);
    const { tx0, tz0 } = this._win;
    return tx >= tx0 && tx < tx0 + this.n && tz >= tz0 && tz < tz0 + this.n;
  }

  _urlFor(job) {
    if (job.near) return this.near.meta.urlPattern.replace('{c}', job.tx).replace('{r}', job.tz);
    return this.url(job.tx, job.tz);
  }

  async _load(job) {
    this.inFlight.set(job.key, true);
    try {
      const res = await fetch(this._urlFor(job));
      if (!res.ok) {
        if (res.status === 404) this.missing.add(job.key);
        return;
      }
      const blob = await res.blob();
      const rgba = await this._decode(blob);
      if (rgba) this.ready.push({ id: job.id, key: job.key, near: job.near, layer: job.layer, rgba });
    } catch (err) {
      console.warn('VIPAVA · ortho tile failed', job.near ? 'near' : 'far', job.tx, job.tz, err);
    } finally {
      this.inFlight.delete(job.key);
    }
  }

  async _decode(blob) {
    const px = this.px;
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    if (!this._canvas) {
      this._canvas = typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(px, px)
        : Object.assign(document.createElement('canvas'), { width: px, height: px });
      this._ctx = this._canvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = this._ctx;
    if (bmp.width !== px || bmp.height !== px) { bmp.close?.(); return null; }
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    return ctx.getImageData(0, 0, px, px).data;
  }

  /** True while window tiles are still loading or fading in (screenshot idle gate). */
  busy() {
    if (!this.enabled || !this._win) return false;
    if (this.inFlight.size || this.ready.length) return true;
    const fade = this.u.uOrthoTileFade.value;
    const m = this.meta;
    const { tx0, tz0 } = this._win;
    for (let tz = tz0; tz < tz0 + this.n; tz++) {
      for (let tx = tx0; tx < tx0 + this.n; tx++) {
        if (tx < 0 || tz < 0 || tx >= m.cols || tz >= m.rows) continue;
        const id = tx + tz * m.cols;
        if (this.missing.has(id)) continue;
        const l = this._layer(tx, tz);
        if (this.layerTile[l] !== id || fade[l] < 1) return true;
      }
    }
    if (this.near && this._nwin && this.u.uOrthoNearEnabled.value > 0.5) {
      const nm = this.near.meta;
      const { tx0: ntx0, tz0: ntz0 } = this._nwin;
      for (let tz = ntz0; tz < ntz0 + ORTHO_NEAR_K; tz++) {
        for (let tx = ntx0; tx < ntx0 + ORTHO_NEAR_K; tx++) {
          if (tx < 0 || tz < 0 || tx >= nm.cols || tz >= nm.rows) continue;
          const id = tx + tz * nm.cols;
          if (!this.near.ids.has(id) || this.missing.has(-2 - id)) continue;
          const l = this._nearLayer(tx, tz);
          if (this.layerTile[l] !== id || fade[l] < 1) return true;
        }
      }
    }
    return false;
  }

  /** Stop drawing the tiles (theater switch); keeps residency for a re-enable. */
  setEnabled(on) {
    this.enabled = !!on;
  }

  dispose() {
    this.tex.dispose();
    this.ready.length = 0;
  }
}
