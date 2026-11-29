// Live AWS Terrarium streaming DEM (StreamingTerrariumDEM).
// Split from src/world/dem.js (pure move).
import { TERRAIN_M_PER_DEG_LAT, TERRAIN_M_PER_DEG_LON_AT, TERRARIUM_MAX_CONCURRENT, TERRARIUM_URL, TILE_SIZE, decodeTerrariumRGB, latLonToTileXY, sampleTile, tileXYToLatLon, worldToLatLon } from './geo.js';
import { decodeImagePixels } from './heightmap.js';

// ---------------------------------------------------------------------------
// Live AWS Terrarium streaming (the tier beyond every baked footprint)
//
// Beyond the baked 500 x 500 km macro ring the world keeps real elevation by
// pulling individual z=9 Terrarium tiles on demand and caching the decoded
// elevations in an LRU. Everything here is headless-safe: nothing touches
// `document` / `Image` / `fetch` at import time, and requestAround() simply
// does nothing in Node.
// ---------------------------------------------------------------------------


/**
 * On-demand AWS Terrarium DEM streamer. Samples are synchronous and return
 * `null` until the tile holding that position has been fetched (or injected),
 * so callers can always fall back to coarser baked data offline.
 */
export class StreamingTerrariumDEM {
  /**
   * @param {object} [opts]
   * @param {number} [opts.lat0] projection origin latitude
   * @param {number} [opts.lon0] projection origin longitude
   * @param {number} [opts.zoom] tile zoom (9 -> ~213 m/px at 45.9 deg N)
   * @param {number} [opts.maxTiles] LRU capacity
   * @param {string} [opts.urlTemplate] `{z}/{x}/{y}` placeholders
   * @param {Function|null} [opts.onTileLoaded] tile-ready hook
   */
  constructor({
    lat0 = 45.8878,
    lon0 = 13.8869,
    zoom = 9,
    maxTiles = 64,
    urlTemplate = TERRARIUM_URL,
    onTileLoaded = null,
  } = {}) {
    this.lat0 = lat0;
    this.lon0 = lon0;
    this.zoom = zoom;
    this.maxTiles = Math.max(1, Math.floor(maxTiles));
    this.urlTemplate = urlTemplate;
    this.onTileLoaded = onTileLoaded;
    this.mPerDegLon = TERRAIN_M_PER_DEG_LON_AT(lat0);

    /** `${zoom}/${tx}/${ty}` -> { data, width, height } ; Map order is the LRU. */
    this.cache = new Map();
    this.inFlight = new Set();
    this.failed = new Set();
    this.active = 0;
    this.maxConcurrent = TERRARIUM_MAX_CONCURRENT;
    this.stats = { requested: 0, loaded: 0, evicted: 0, failed: 0 };
  }

  tileKey(tx, ty, zoom = this.zoom) {
    return `${zoom}/${tx}/${ty}`;
  }

  /** Fractional tile coords of a world position: { lat, lon, fx, fy }. */
  tileAt(x, z) {
    const { lat, lon } = worldToLatLon(x, z, this.lat0, this.lon0);
    const { fx, fy } = latLonToTileXY(lat, lon, this.zoom);
    return { lat, lon, fx, fy };
  }

  /**
   * Elevation (metres) at world (x, z), or null when the covering tile is not
   * cached yet.
   * @returns {number|null}
   */
  sample(x, z) {
    const { fx, fy } = this.tileAt(x, z);
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const key = this.tileKey(tx, ty);
    const tile = this.cache.get(key);
    if (!tile) return null;
    // LRU touch: re-insert so the oldest untouched tile is evicted first.
    this.cache.delete(key);
    this.cache.set(key, tile);
    return sampleTile(tile, (fx - tx) * tile.width, (fy - ty) * tile.height);
  }

  /**
   * Store a decoded tile (tests and tooling use this to inject synthetic
   * data; the fetch path calls it too). Evicts the oldest tile over capacity.
   * @param {number} tx
   * @param {number} ty
   * @param {Float32Array|number[]} elevations 256*256 metres
   * @param {number} [zoom]
   */
  injectTile(tx, ty, elevations, zoom = this.zoom) {
    const size = TILE_SIZE * TILE_SIZE;
    let data;
    if (elevations instanceof Float32Array) {
      if (elevations.length !== size) {
        throw new TypeError(`StreamingTerrariumDEM: expected ${size} elevations, got ${elevations.length}`);
      }
      data = elevations;
    } else if (Array.isArray(elevations)) {
      if (elevations.length !== size) {
        throw new TypeError(`StreamingTerrariumDEM: expected ${size} elevations, got ${elevations.length}`);
      }
      data = Float32Array.from(elevations);
    } else {
      throw new TypeError('StreamingTerrariumDEM: elevations must be Float32Array or number[]');
    }
    this._store(tx, ty, zoom, data, TILE_SIZE, TILE_SIZE);
    return this;
  }

  _store(tx, ty, zoom, data, width, height) {
    const key = this.tileKey(tx, ty, zoom);
    // Delete first: Map.set on an existing key keeps its old insertion order,
    // which would let a just-refreshed tile be evicted as the "oldest".
    this.cache.delete(key);
    this.cache.set(key, { data, width, height });
    while (this.cache.size > this.maxTiles) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
      this.stats.evicted++;
    }
    return key;
  }

  /** World-metre bounds of one tile (used by the onTileLoaded hook). */
  tileBounds(tx, ty, zoom = this.zoom) {
    const nw = tileXYToLatLon(tx, ty, zoom);
    const se = tileXYToLatLon(tx + 1, ty + 1, zoom);
    return {
      xMin: (nw.lon - this.lon0) * this.mPerDegLon,
      xMax: (se.lon - this.lon0) * this.mPerDegLon,
      zMin: -(nw.lat - this.lat0) * TERRAIN_M_PER_DEG_LAT,
      zMax: -(se.lat - this.lat0) * TERRAIN_M_PER_DEG_LAT,
    };
  }

  /**
   * Fetch the tiles around world (x, z). Never throws — offline, headless and
   * CORS-blocked runs simply record nothing. Cached, in-flight and previously
   * failed tiles are skipped, and at most `maxConcurrent` requests run at once.
   *
   * @returns {string[]} keys of the tiles scheduled by this call
   */
  requestAround(x, z, radiusTiles = 1) {
    const started = [];
    if (typeof fetch !== 'function' || typeof document === 'undefined') return started;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return started;

    const { fx, fy } = this.tileAt(x, z);
    const cx = Math.floor(fx);
    const cy = Math.floor(fy);
    const r = Math.max(0, Math.min(TERRARIUM_MAX_CONCURRENT, Math.floor(radiusTiles) || 0));
    const n = 2 ** this.zoom;

    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (this.active >= this.maxConcurrent) return started;
        const tx = cx + dx;
        const ty = cy + dy;
        if (tx < 0 || ty < 0 || tx >= n || ty >= n) continue;
        const key = this.tileKey(tx, ty);
        if (this.cache.has(key) || this.inFlight.has(key) || this.failed.has(key)) continue;
        if (this._startFetch(tx, ty, key)) started.push(key);
      }
    }
    return started;
  }

  _startFetch(tx, ty, key) {
    try {
      const url = this.urlTemplate
        .replace('{z}', String(this.zoom))
        .replace('{x}', String(tx))
        .replace('{y}', String(ty));
      this.inFlight.add(key);
      this.active++;
      this.stats.requested++;
      fetch(url, { mode: 'cors' })
        .then((resp) => {
          if (!resp || !resp.ok) {
            throw new Error(`terrarium HTTP ${resp ? resp.status : 'no response'}`);
          }
          return resp.blob();
        })
        .then((blob) => decodeImagePixels(blob))
        .then((img) => {
          const { width, height, pixels } = img;
          const data = new Float32Array(width * height);
          for (let i = 0, p = 0; i < data.length; i++, p += 4) {
            data[i] = decodeTerrariumRGB(pixels[p], pixels[p + 1], pixels[p + 2]);
          }
          this._store(tx, ty, this.zoom, data, width, height);
          this.stats.loaded++;
          this._emitTileLoaded(tx, ty);
        })
        .catch(() => {
          this.failed.add(key);
          this.stats.failed++;
        })
        .finally(() => {
          this.inFlight.delete(key);
          this.active = Math.max(0, this.active - 1);
        });
      return true;
    } catch {
      this.inFlight.delete(key);
      this.active = Math.max(0, this.active - 1);
      this.failed.add(key);
      return false;
    }
  }

  _emitTileLoaded(tx, ty) {
    if (typeof this.onTileLoaded !== 'function') return;
    try {
      this.onTileLoaded({ tx, ty, zoom: this.zoom, ...this.tileBounds(tx, ty) });
    } catch {
      // A bad listener must never break streaming.
    }
  }
}
