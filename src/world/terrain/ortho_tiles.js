// Streamed HD ortho tiles (scripts/bake_ortho_tiles.py): 8 km JPEG tiles over
// Grado -> Ljubljana -> Alps -> Rijeka, kept in ONE DataArrayTexture so the
// HD tier costs a single sampler unit (the terrain shader has none to spare).
//
// Residency is a toroidal N x N window around the camera: world tile (tx, tz)
// always lives in layer (tx mod N) + N * (tz mod N), so no indirection texture
// is needed. The shader checks uOrthoTileId[layer] == tx + tz * cols before
// sampling and fades new tiles in with uOrthoTileFade[layer].
//
// Headless-safe: nothing touches the DOM, fetch or WebGL until load() runs in
// a browser; Node tests only see the plain uniform defaults.
import * as THREE from 'three';

export const ORTHO_TILES_META_URL = './media/vipava_ortho_tiles.json';
// Size of the uOrthoTileId / uOrthoTileFade uniform arrays (max window 6 x 6).
export const ORTHO_TILE_MAX_LAYERS = 36;
// Same airShimmer amplitude in metres as the old 40 km HD tier (0.55 x 40 km).
const SHIMMER_M = 0.55 * 40000;
const FADE_PER_S = 2.5;
const MAX_IN_FLIGHT = 3;

/** Default uniform values (inert: flag off, every layer empty). */
export function createOrthoTileUniforms(neutralArrayTex) {
  return {
    uOrthoTiles: { value: neutralArrayTex },
    // x0, z0, tileM, N (window side in tiles)
    uOrthoTileGrid: { value: new THREE.Vector4(0, 0, 8000, 1) },
    // x gutter uv, y interior uv scale, z shimmer scale, w grid columns
    uOrthoTileTex: { value: new THREE.Vector4(0, 1, 0, 1) },
    // resident window in world metres: xMin, zMin, xMax, zMax
    uOrthoTileWin: { value: new THREE.Vector4(0, 0, 0, 0) },
    uOrthoTileId: { value: new Float32Array(ORTHO_TILE_MAX_LAYERS).fill(-1) },
    uOrthoTileFade: { value: new Float32Array(ORTHO_TILE_MAX_LAYERS) },
  };
}

/** 1 x 1 x 1 neutral array texture so the sampler is always bound. */
export function neutralOrthoArrayTexture() {
  const tex = new THREE.DataArrayTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, 1);
  tex.needsUpdate = true;
  return tex;
}

export class OrthoTileStreamer {
  /**
   * @param {object} meta  parsed vipava_ortho_tiles.json
   * @param {object} uniforms  the terrain detail uniforms (createOrthoTileUniforms keys)
   * @param {number} windowTiles  N, side of the resident window in tiles (<= 6)
   */
  constructor(meta, uniforms, windowTiles = 5) {
    this.meta = meta;
    this.u = uniforms;
    this.n = Math.max(2, Math.min(6, windowTiles | 0));
    this.layers = this.n * this.n;
    const px = meta.tilePx;
    this.px = px;
    this.layerBytes = px * px * 4;
    this.data = new Uint8Array(this.layerBytes * this.layers);
    const tex = new THREE.DataArrayTexture(this.data, px, px, this.layers);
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

    this.layerTile = new Int32Array(this.layers).fill(-1);
    this.inFlight = new Map();   // tileId -> true
    this.ready = [];             // [{ id, layer, rgba }]
    this.missing = new Set();    // tiles that 404'd (never retried)
    this._win = null;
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

    // Upload at most one finished tile per frame (decode already happened off
    // the critical path; this is a memcpy + one texSubImage3D).
    const job = this.ready.shift();
    if (job && this._inWindow(job.id)) {
      this.data.set(job.rgba, job.layer * this.layerBytes);
      this.tex.addLayerUpdate(job.layer);
      this.tex.needsUpdate = true;
      this.layerTile[job.layer] = job.id;
      this.u.uOrthoTileId.value[job.layer] = job.id;
      this.u.uOrthoTileFade.value[job.layer] = 0;
    }

    // Fade resident tiles in.
    const fade = this.u.uOrthoTileFade.value;
    for (let l = 0; l < this.layers; l++) {
      if (this.layerTile[l] >= 0 && fade[l] < 1) fade[l] = Math.min(1, fade[l] + dt * FADE_PER_S);
    }

    // Queue missing tiles, nearest first.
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
        if (this.ready.some((j) => j.id === id)) continue;
        const ddx = (tx + 0.5) * m.tileM + m.x0 - camX;
        const ddz = (tz + 0.5) * m.tileM + m.z0 - camZ;
        want.push({ tx, tz, id, layer, d: ddx * ddx + ddz * ddz });
      }
    }
    want.sort((a, b) => a.d - b.d);
    for (const w of want) {
      if (this.inFlight.size >= MAX_IN_FLIGHT) break;
      this._load(w);
    }
  }

  _layer(tx, tz) {
    const n = this.n;
    return (((tx % n) + n) % n) + n * (((tz % n) + n) % n);
  }

  _inWindow(id) {
    if (!this._win) return false;
    const cols = this.meta.cols;
    const tx = id % cols;
    const tz = Math.floor(id / cols);
    const { tx0, tz0 } = this._win;
    return tx >= tx0 && tx < tx0 + this.n && tz >= tz0 && tz < tz0 + this.n;
  }

  async _load({ tx, tz, id, layer }) {
    this.inFlight.set(id, true);
    try {
      const res = await fetch(this.url(tx, tz));
      if (!res.ok) {
        if (res.status === 404) this.missing.add(id);
        return;
      }
      const blob = await res.blob();
      const rgba = await this._decode(blob);
      if (rgba) this.ready.push({ id, layer, rgba });
    } catch (err) {
      console.warn('VIPAVA · ortho tile failed', tx, tz, err);
    } finally {
      this.inFlight.delete(id);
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
