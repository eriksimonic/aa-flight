// Browser loaders for the baked Vipava DEM, OSM and inland-water payloads (lazy caches + reset hooks).
// Split from src/world/dem.js (pure move).
import { DEFAULT_OFFSET, DEFAULT_SCALE, DEFAULT_SIZE_M, HeightmapDEM, fetchImagePixels } from './heightmap.js';
import { StreamingTerrariumDEM } from './streaming.js';

// ---------------------------------------------------------------------------
// Browser loading (lazy — nothing here runs at import time)
// ---------------------------------------------------------------------------

let _vipavaPromise = null;

/**
 * Load the baked Vipava Valley DEM (16-bit RG PNG + metadata JSON), including
 * the nested HD inset when `meta.hd` is present. The promise is cached, so
 * switching back to the theater is instant. A failed/absent HD inset simply
 * falls back to the outer DEM.
 *
 * @param {string} pngUrl
 * @param {string} metaUrl
 * @returns {Promise<HeightmapDEM>}
 */
export async function loadVipavaDEM(
  pngUrl = './media/vipava_dem.png',
  metaUrl = './media/vipava_meta.json',
) {
  if (_vipavaPromise) return _vipavaPromise;

  _vipavaPromise = (async () => {
    if (typeof fetch !== 'function') {
      throw new Error('loadVipavaDEM: fetch is unavailable');
    }
    const metaResp = await fetch(metaUrl);
    if (!metaResp.ok) {
      throw new Error(`loadVipavaDEM: metadata HTTP ${metaResp.status}`);
    }
    const meta = await metaResp.json();

    // Outer DEM, HD inset and the 500 km macro ring stream in parallel; the
    // HD inset and the macro ring are optional (a missing bake degrades to the
    // tier below instead of breaking boot).
    const hdMeta = meta && meta.hd;
    const hdUrl = hdMeta && typeof hdMeta.url === 'string' ? hdMeta.url : null;
    const macroMeta = meta && meta.macro;
    const macroUrl = macroMeta && typeof macroMeta.url === 'string' ? macroMeta.url : null;
    const [basePixels, hdPixels, macroPixels] = await Promise.all([
      fetchImagePixels(pngUrl),
      hdUrl
        ? fetchImagePixels(hdUrl).catch(() => null)
        : Promise.resolve(null),
      macroUrl
        ? fetchImagePixels(macroUrl).catch(() => null)
        : Promise.resolve(null),
    ]);

    const dem = new HeightmapDEM({
      width: basePixels.width,
      height: basePixels.height,
      sizeM: meta.sizeM ?? DEFAULT_SIZE_M,
      offset: meta.offset ?? DEFAULT_OFFSET,
      scale: meta.scale ?? DEFAULT_SCALE,
      xMin: meta.xMin,
      xMax: meta.xMax,
      zMin: meta.zMin,
      zMax: meta.zMax,
      pixels: basePixels.pixels,
    });
    dem.meta = meta;

    if (hdPixels) {
      try {
        const hdDem = new HeightmapDEM({
          width: hdPixels.width,
          height: hdPixels.height,
          offset: hdMeta.offset ?? dem.offset,
          scale: hdMeta.scale ?? dem.scale,
          xMin: hdMeta.xMin,
          xMax: hdMeta.xMax,
          zMin: hdMeta.zMin,
          zMax: hdMeta.zMax,
          blendM: hdMeta.blendM ?? 1500,
          pixels: hdPixels.pixels,
        });
        hdDem.meta = hdMeta;
        dem.setDetailDEM(hdDem);
      } catch {
        // A malformed inset must never take down the theater; the outer DEM
        // already covers the whole footprint.
        dem.setDetailDEM(null);
      }
    }

    if (macroPixels) {
      try {
        const macroDem = new HeightmapDEM({
          width: macroPixels.width,
          height: macroPixels.height,
          offset: macroMeta.offset ?? dem.offset,
          scale: macroMeta.scale ?? dem.scale,
          xMin: macroMeta.xMin,
          xMax: macroMeta.xMax,
          zMin: macroMeta.zMin,
          zMax: macroMeta.zMax,
          blendM: macroMeta.blendM ?? 20000,
          pixels: macroPixels.pixels,
        });
        macroDem.meta = macroMeta;
        dem.setOuterDEM(macroDem);
      } catch {
        // Missing/corrupt macro bake: fall straight through to streaming.
        dem.setOuterDEM(null);
      }
    }

    // Live AWS Terrarium tiles fill in everything past the macro ring (and
    // sharpen its edge ramp) without blocking boot.
    try {
      dem.setStreamingDEM(new StreamingTerrariumDEM({
        lat0: meta.lat0 ?? 45.8878,
        lon0: meta.lon0 ?? 13.8869,
        zoom: 9,
      }));
    } catch {
      dem.setStreamingDEM(null);
    }

    return dem;
  })();

  // Do not cache a failed load — a later theater switch may retry.
  _vipavaPromise.catch(() => {
    _vipavaPromise = null;
  });

  return _vipavaPromise;
}

/** Test / tooling hook: forget the cached DEM promise. */
export function _resetVipavaDEMCache() {
  _vipavaPromise = null;
}

// ---------------------------------------------------------------------------
// Baked OpenStreetMap extract (real Vipava Valley buildings & roads)
// ---------------------------------------------------------------------------

let _osmPromise = null;
let _osmData = null;

/**
 * Load the baked OSM extract for the Vipava theater:
 * `{ roads: [{ w, pts: [[x, z], ...] }], buildings: [[x, z, w, d, h, rot, kindCode], ...],
 *    landmarks: [{ id, name, kind, x, z, rot, scale?, length?, height? }, ...],
 *    urbanZones: [{ x, z, r, kind? }, ...] }`.
 *
 * The payload is fetched once and cached in memory; any failure (missing file,
 * offline, malformed JSON) resolves to `null` so a theater switch can fall back
 * to the procedural world instead of breaking boot. Failed loads are not
 * cached, so a later switch retries.
 *
 * @param {string} url
 * @returns {Promise<{roads: Array, buildings: Array, landmarks: Array, urbanZones: Array}|null>}
 */
export async function loadVipavaOSM(url = './media/vipava_osm.json') {
  if (_osmData) return _osmData;
  if (_osmPromise) return _osmPromise;

  _osmPromise = (async () => {
    try {
      if (typeof fetch !== 'function') throw new Error('fetch is unavailable');
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`OSM HTTP ${resp.status}`);
      const json = await resp.json();
      if (!json || typeof json !== 'object') throw new Error('OSM payload is not an object');
      _osmData = {
        roads: Array.isArray(json.roads) ? json.roads : [],
        buildings: Array.isArray(json.buildings) ? json.buildings : [],
        landmarks: Array.isArray(json.landmarks) ? json.landmarks : [],
        urbanZones: Array.isArray(json.urbanZones) ? json.urbanZones : [],
      };
      return _osmData;
    } catch {
      return null;
    } finally {
      // Only successful payloads stay cached (assigned above); clear the
      // in-flight promise either way so a failed load can be retried.
      _osmPromise = null;
    }
  })();

  return _osmPromise;
}

/** Test / tooling hook: forget the cached OSM payload. */
export function _resetVipavaOSMCache() {
  _osmPromise = null;
  _osmData = null;
}

// ---------------------------------------------------------------------------
// Baked OpenStreetMap inland water (rivers & lakes)
// ---------------------------------------------------------------------------

let _waterPromise = null;
let _waterData = null;

/**
 * Load the baked OSM inland water extract for the Vipava theater:
 * `{ rivers: [{ w, pts: [[x, z], ...] }], lakes: [[[x, z], ...], ...] }`.
 *
 * The payload is fetched once and cached in memory; any failure (missing file,
 * offline, malformed JSON) resolves to `null` so a theater switch simply shows
 * no inland water instead of breaking boot. Failed loads are not cached.
 *
 * @param {string} url
 * @returns {Promise<{rivers: Array, lakes: Array}|null>}
 */
export async function loadVipavaWater(url = './media/vipava_water.json') {
  if (_waterData) return _waterData;
  if (_waterPromise) return _waterPromise;

  _waterPromise = (async () => {
    try {
      if (typeof fetch !== 'function') throw new Error('fetch is unavailable');
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`water HTTP ${resp.status}`);
      const json = await resp.json();
      if (!json || typeof json !== 'object') throw new Error('water payload is not an object');
      _waterData = {
        rivers: Array.isArray(json.rivers) ? json.rivers : [],
        lakes: Array.isArray(json.lakes) ? json.lakes : [],
      };
      return _waterData;
    } catch {
      return null;
    } finally {
      // Only successful payloads stay cached; clear the in-flight promise so a
      // failed load can be retried after a later theater switch.
      _waterPromise = null;
    }
  })();

  return _waterPromise;
}

/** Test / tooling hook: forget the cached inland water payload. */
export function _resetVipavaWaterCache() {
  _waterPromise = null;
  _waterData = null;
}
