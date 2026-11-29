// Baked surface-mask loader (SDF/mask PNG packing) with its cache and reset hook.
// Split from src/world/dem.js (pure move).
import { fetchImagePixels } from './heightmap.js';
import { decodePngRgba } from './png_rgba.js';

// ---------------------------------------------------------------------------
// Baked surface masks (CPU copies for 3D vegetation exclusion)
// ---------------------------------------------------------------------------

const HD_BOX = { xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 };
const REG_BOX = { xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 };

/** Pack the R (distance) and A (width) channels of an SDF PNG. */
function packSdf(pixels, meta, fallbackBox, widthMaxM) {
  if (!pixels || !pixels.pixels) return null;
  const { width, height, pixels: src } = pixels;
  const out = new Uint8Array(width * height * 2);
  let alphaMin = 255;
  let alphaMax = 0;
  for (let i = 0, p = 0, q = 0; i < width * height; i++, p += 4, q += 2) {
    out[q] = src[p];
    const a = src[p + 3];
    out[q + 1] = a;
    if (a < alphaMin) alphaMin = a;
    if (a > alphaMax) alphaMax = a;
  }
  // A fully saturated alpha channel means the PNG carried no alpha (decoded as
  // opaque RGB): the width channel is meaningless, so fall back to the vector
  // extract instead of excluding every tree in the box.
  if (alphaMin === 255 && alphaMax === 255) return null;
  const m = meta || {};
  const box = {
    xMin: Number.isFinite(m.xMin) ? m.xMin : fallbackBox.xMin,
    xMax: Number.isFinite(m.xMax) ? m.xMax : fallbackBox.xMax,
    zMin: Number.isFinite(m.zMin) ? m.zMin : fallbackBox.zMin,
    zMax: Number.isFinite(m.zMax) ? m.zMax : fallbackBox.zMax,
  };
  return {
    width,
    height,
    ...box,
    sdfRangeM: Number.isFinite(m.sdfRangeM) ? m.sdfRangeM : 120,
    // Roads bake the signed distance to the asphalt edge (`sdfMode: 'signedEdge'`,
    // 0.5 == edge); rivers stay signed too (0.5 == bank, negative inside the
    // channel). Legacy road bakes report 'unsigned'.
    sdfMode: typeof m.sdfMode === 'string' ? m.sdfMode : 'signedCrossTrack',
    widthMaxM: Number.isFinite(m.maxWidthM) ? m.maxWidthM : widthMaxM,
    stride: 2,
    rOff: 0,
    aOff: 1,
    data: out,
  };
}

/** Pack the alpha (sea-mask) channel of `vipava_sea.png`. */
function packMask(pixels, meta) {
  if (!pixels || !pixels.pixels) return null;
  const { width, height, pixels: src } = pixels;
  const out = new Uint8Array(width * height);
  let alphaMin = 255;
  for (let i = 0, p = 3; i < out.length; i++, p += 4) {
    const a = src[p];
    out[i] = a;
    if (a < alphaMin) alphaMin = a;
  }
  // No alpha variation at all => the PNG decoded as opaque RGB (no mask).
  if (alphaMin === 255) return null;
  const m = meta || {};
  return {
    width,
    height,
    xMin: Number.isFinite(m.xMin) ? m.xMin : REG_BOX.xMin,
    xMax: Number.isFinite(m.xMax) ? m.xMax : REG_BOX.xMax,
    zMin: Number.isFinite(m.zMin) ? m.zMin : REG_BOX.zMin,
    zMax: Number.isFinite(m.zMax) ? m.zMax : REG_BOX.zMax,
    stride: 1,
    rOff: 0,
    aOff: 0,
    data: out,
  };
}

let _surfaceMasksPromise = null;
let _surfaceMasksData = null;

/**
 * Load browser-side CPU copies of the baked road / river SDFs and the
 * EMODnet sea mask (same PNGs the terrain shader samples) for strict 3D
 * vegetation exclusion. Returns plain typed arrays:
 *
 *   { roads: [sdfSpec], rivers: [sdfSpec], sea: maskSpec | null }
 *
 * HD tiers are loaded first; the regional tier is a fallback when the HD bake
 * is missing (and is skipped entirely when HD loads, since the vector road /
 * water extract covers the far field). The payload is cached in memory, so a
 * theater switch back to Vipava reuses the rasters instead of re-decoding
 * ~50 MB of PNG. Headless Node (no `document` / `fetch`) resolves to `null`,
 * so tests and procedural theaters never touch an Image.
 *
 * @returns {Promise<{roads: Array, rivers: Array, sea: object|null}|null>}
 */
export async function loadVipavaSurfaceMasks({
  landscapeMetaUrl = './media/vipava_landscape_meta.json',
  waterMetaUrl = './media/vipava_water_meta.json',
} = {}) {
  if (typeof fetch !== 'function' || typeof document === 'undefined'
      || typeof document.createElement !== 'function') return null;
  if (_surfaceMasksData) return _surfaceMasksData;
  if (_surfaceMasksPromise) return _surfaceMasksPromise;

  _surfaceMasksPromise = (async () => {
    const readJson = (url) => fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    const [land, water] = await Promise.all([
      readJson(landscapeMetaUrl),
      readJson(waterMetaUrl),
    ]);
    const lm = (land && land.roadsHd) || {};
    const rm = (water && water.riversHd) || {};
    const sm = (water && water.sea) || {};

    const load = (url) => fetchImagePixels(url).catch(() => null);
    const [roadsHdPx, riversHdPx, seaPx] = await Promise.all([
      load(lm.url || './media/vipava_roads_sdf_hd.png'),
      load(rm.url || './media/vipava_rivers_sdf_hd.png'),
      load(sm.url || './media/vipava_sea.png'),
    ]);

    let roadsSpec = packSdf(roadsHdPx, lm, HD_BOX, 32);
    let riversSpec = packSdf(riversHdPx, rm, HD_BOX, 80);
    if (!roadsSpec) {
      const reg = (land && land.roadsReg) || {};
      const px = await load(reg.url || './media/vipava_roads_sdf.png');
      roadsSpec = packSdf(px, reg, REG_BOX, 32);
    }
    if (!riversSpec) {
      const reg = (water && water.riversReg) || {};
      const px = await load(reg.url || './media/vipava_rivers_sdf.png');
      riversSpec = packSdf(px, reg, REG_BOX, 80);
    }

    const out = {
      roads: roadsSpec ? [roadsSpec] : [],
      rivers: riversSpec ? [riversSpec] : [],
      sea: packMask(seaPx, sm),
    };
    // Cache only a payload that produced at least one raster; a failed decode
    // retries on the next theater entry.
    if (out.roads.length || out.rivers.length || out.sea) _surfaceMasksData = out;
    return out;
  })();

  try {
    return await _surfaceMasksPromise;
  } finally {
    _surfaceMasksPromise = null;
  }
}

// ---------------------------------------------------------------------------
// Baked OSM land-use map (CPU copy for 3D tree placement)
// ---------------------------------------------------------------------------

/**
 * Keep the RGBA land-use PNG as a plain 4-byte-per-texel array. The channels
 * are the same as the terrain shader's: R cultivation ramp (64 meadow, 128
 * farmland, 192 orchard, 255 vineyard), G forest (255) / scrub (160), B
 * sand (160) / rock (255), A urban (255). Texel row 0 == zMin, like the SDFs.
 */
function packLanduse(pixels, meta, fallbackBox) {
  if (!pixels || !pixels.pixels) return null;
  const { width, height, pixels: src } = pixels;
  if (!(width > 1) || !(height > 1) || src.length < width * height * 4) return null;
  const m = meta || {};
  return {
    width,
    height,
    xMin: Number.isFinite(m.xMin) ? m.xMin : fallbackBox.xMin,
    xMax: Number.isFinite(m.xMax) ? m.xMax : fallbackBox.xMax,
    zMin: Number.isFinite(m.zMin) ? m.zMin : fallbackBox.zMin,
    zMax: Number.isFinite(m.zMax) ? m.zMax : fallbackBox.zMax,
    stride: 4,
    data: src,
  };
}

let _landusePromise = null;
let _landuseData = null;

/**
 * Load browser-side CPU copies of the baked land-use maps (HD inset plus the
 * regional 100 km tier) for density-from-data tree placement. Returns
 *
 *   { tiers: [landuseSpec, ...] }   (HD first, regional second)
 *
 * Both tiers are loaded so the far field keeps real land use outside the HD
 * box. The payload is cached in memory; a failed decode retries on the next
 * theater entry. Headless Node (no `document` / `fetch`) resolves to `null`.
 *
 * @returns {Promise<{tiers: Array}|null>}
 */
export async function loadVipavaLanduse({
  landuseMetaUrl = './media/vipava_landuse_meta.json',
} = {}) {
  if (typeof fetch !== 'function' || typeof document === 'undefined'
      || typeof document.createElement !== 'function') return null;
  if (_landuseData) return _landuseData;
  if (_landusePromise) return _landusePromise;

  _landusePromise = (async () => {
    const meta = await fetch(landuseMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    const hdM = (meta && meta.landuseHd) || {};
    const regM = (meta && meta.landuseReg) || {};
    // Raw PNG bytes, not the canvas path: the land-use alpha channel is data and
    // a premultiplied canvas would zero every texel's R/G/B where A == 0.
    const load = (url) => fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => (buf ? decodePngRgba(buf) : null))
      .catch(() => null);
    const [hdPx, regPx] = await Promise.all([
      load(hdM.url || './media/vipava_landuse_hd.png'),
      load(regM.url || './media/vipava_landuse.png'),
    ]);
    const tiers = [
      packLanduse(hdPx, hdM, HD_BOX),
      packLanduse(regPx, regM, REG_BOX),
    ].filter(Boolean);
    const out = { tiers };
    if (tiers.length) _landuseData = out;
    return out;
  })();

  try {
    return await _landusePromise;
  } finally {
    _landusePromise = null;
  }
}

/** Test / tooling hook: forget the cached surface-mask payload. */
export function _resetVipavaSurfaceMasksCache() {
  _surfaceMasksPromise = null;
  _surfaceMasksData = null;
  _landusePromise = null;
  _landuseData = null;
}
