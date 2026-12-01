// Heightmap (baked 16-bit RG DEM) sampler: HeightmapDEM, its bicubic/bilinear helpers, and shared PNG pixel decode/fetch.
// Split from src/world/dem.js (pure move).
export const DEFAULT_SIZE_M = 100000;
export const DEFAULT_OFFSET = -200;
export const DEFAULT_SCALE = 16;
export const DEFAULT_BLEND_M = 6000;

export class HeightmapDEM {
  /**
   * @param {object} opts
   * @param {number} opts.width   grid columns
   * @param {number} opts.height  grid rows
   * @param {number} [opts.sizeM] world extent (metres); defaults to the larger
   *        of the rectangular spans, and is only used for `half`.
   * @param {number} [opts.offset] metres added after decoding
   * @param {number} [opts.scale] quantisation scale (metres per step)
   * @param {Uint8Array|Uint8ClampedArray|Float32Array} opts.pixels
   *        RGBA bytes (length width*height*4) or float elevations
   *        (length width*height, metres).
   * @param {number} [opts.xMin] western edge in world metres
   * @param {number} [opts.xMax] eastern edge in world metres
   * @param {number} [opts.zMin] northern edge in world metres
   * @param {number} [opts.zMax] southern edge in world metres
   * @param {number} [opts.blendM] width of the edge fade ramp, metres
   */
  constructor({
    width,
    height,
    sizeM,
    offset = DEFAULT_OFFSET,
    scale = DEFAULT_SCALE,
    pixels,
    xMin,
    xMax,
    zMin,
    zMax,
    blendM = DEFAULT_BLEND_M,
  } = {}) {
    if (!Number.isInteger(width) || width < 2) {
      throw new TypeError('HeightmapDEM: width must be an integer >= 2');
    }
    if (!Number.isInteger(height) || height < 2) {
      throw new TypeError('HeightmapDEM: height must be an integer >= 2');
    }
    if (!Number.isFinite(offset)) {
      throw new TypeError('HeightmapDEM: offset must be a finite number');
    }
    if (!Number.isFinite(scale) || scale === 0) {
      throw new TypeError('HeightmapDEM: scale must be a non-zero number');
    }
    if (!pixels) throw new TypeError('HeightmapDEM: pixels are required');

    const hasBounds = xMin !== undefined || xMax !== undefined
      || zMin !== undefined || zMax !== undefined;
    if (sizeM === undefined && hasBounds) {
      const sx = Number.isFinite(xMax) && Number.isFinite(xMin) ? xMax - xMin : 0;
      const sz = Number.isFinite(zMax) && Number.isFinite(zMin) ? zMax - zMin : 0;
      sizeM = Math.max(sx, sz);
    }
    if (!Number.isFinite(sizeM) || sizeM <= 0) {
      throw new TypeError('HeightmapDEM: sizeM must be a positive number');
    }

    this.width = width;
    this.height = height;
    this.sizeM = sizeM;
    this.offset = offset;
    this.scale = scale;
    this.half = sizeM * 0.5;
    this._w1 = width - 1;
    this._h1 = height - 1;

    // Rectangular world footprint. Omitting the bounds keeps the historical
    // centred-square behaviour, so every existing caller/test is unchanged.
    const h = this.half;
    this.xMin = Number.isFinite(xMin) ? xMin : -h;
    this.xMax = Number.isFinite(xMax) ? xMax : h;
    this.zMin = Number.isFinite(zMin) ? zMin : -h;
    this.zMax = Number.isFinite(zMax) ? zMax : h;
    if (!(this.xMin < this.xMax) || !(this.zMin < this.zMax)) {
      throw new TypeError('HeightmapDEM: bounds must be finite with min < max');
    }
    this.spanX = this.xMax - this.xMin;
    this.spanZ = this.zMax - this.zMin;

    // Edge fade: 1.0 inside the box inset by blendM, smoothstep to 0 at the
    // footprint edge along both axes. Never allowed to eat more than half a
    // span, so a narrow inset still has a flat core.
    const maxBlend = Math.min(this.spanX, this.spanZ) * 0.5;
    this.blendM = Number.isFinite(blendM) && blendM > 0
      ? Math.min(blendM, maxBlend)
      : 0;
    this._innerXMin = this.xMin + this.blendM;
    this._innerXMax = this.xMax - this.blendM;
    this._innerZMin = this.zMin + this.blendM;
    this._innerZMax = this.zMax - this.blendM;

    const count = width * height;
    this.data = new Float32Array(count);

    if (pixels instanceof Float32Array) {
      if (pixels.length !== count) {
        throw new TypeError(
          `HeightmapDEM: Float32Array length ${pixels.length} != ${count}`,
        );
      }
      this.data.set(pixels);
    } else if (pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) {
      if (pixels.length !== count * 4) {
        throw new TypeError(
          `HeightmapDEM: RGBA length ${pixels.length} != ${count * 4}`,
        );
      }
      const invScale = 1 / scale;
      for (let i = 0, p = 0; i < count; i++, p += 4) {
        const val = (pixels[p] << 8) | pixels[p + 1];
        this.data[i] = val * invScale + offset;
      }
    } else {
      throw new TypeError(
        'HeightmapDEM: pixels must be Uint8Array, Uint8ClampedArray or Float32Array',
      );
    }

    /** Optional dataset metadata (filled by loadVipavaDEM). */
    this.meta = null;
    /** Optional nested high-resolution inset (see setDetailDEM). */
    this.detailDEM = null;
    /** Optional coarser parent DEM covering well beyond this footprint. */
    this.outerDEM = null;
    /** Optional live AWS Terrarium streamer for reads past every baked tier. */
    this.streamingDEM = null;
    /** Throttle stamp for background tile requests (see sampleWithFallback). */
    this._streamRequestMs = -Infinity;
  }

  /**
   * Bilinear-bounded bicubic elevation at world (x, z), or null outside the
   * DEM footprint.
   * @returns {number|null} metres
   */
  sample(x, z) {
    if (!(x >= this.xMin && x <= this.xMax && z >= this.zMin && z <= this.zMax)) {
      return null;
    }
    const detail = this.detailDEM;
    if (detail) {
      const hdH = detail.sample(x, z);
      if (hdH !== null) {
        const w = detail.blendWeight(x, z);
        if (w >= 0.9999) return hdH;
        if (w > 0) return hdH * w + this._sampleSelf(x, z) * (1 - w);
      }
    }
    return this._sampleSelf(x, z);
  }

  /**
   * Sample this DEM's own grid (no nesting), Catmull-Rom bicubic when the grid
   * is at least 4x4 and bilinear otherwise. Allocation-free.
   * @returns {number} metres
   */
  _sampleSelf(x, z) {
    const w1 = this._w1;
    const h1 = this._h1;
    let u = ((x - this.xMin) / this.spanX) * w1;
    let v = ((z - this.zMin) / this.spanZ) * h1;
    // Guard against tiny floating-point overshoot at the exact border.
    if (u < 0) u = 0;
    else if (u > w1) u = w1;
    if (v < 0) v = 0;
    else if (v > h1) v = h1;

    const x0 = Math.floor(u);
    const z0 = Math.floor(v);
    const fx = u - x0;
    const fz = v - z0;

    const w = this.width;
    const d = this.data;
    const row0 = z0 * w;
    const row1 = (z0 < h1 ? z0 + 1 : h1) * w;
    const x1 = x0 < w1 ? x0 + 1 : w1;

    if (w < 4 || this.height < 4) {
      // Bilinear fallback: bit-identical to the pre-Feature-37 sampler.
      const h00 = d[row0 + x0];
      const h10 = d[row0 + x1];
      const h01 = d[row1 + x0];
      const h11 = d[row1 + x1];
      const top = h00 + (h10 - h00) * fx;
      const bottom = h01 + (h11 - h01) * fx;
      return top + (bottom - top) * fz;
    }

    // Catmull-Rom bicubic. Neighbours that fall outside the grid are linearly
    // extrapolated from the edge pair (not clamped), so linear ramps stay
    // exact all the way to the footprint border and terrain never flattens
    // against the data edge.
    const xm1 = x0 > 0 ? x0 - 1 : 0;
    const x2 = x0 + 2 < w1 ? x0 + 2 : w1;
    const zm1 = z0 > 0 ? z0 - 1 : 0;
    const zNext = z0 < h1 ? z0 + 1 : h1;
    const z2 = z0 + 2 < h1 ? z0 + 2 : h1;

    const r1 = this._rowCubic(row0, xm1, x0, x1, x2, fx);
    const r2 = this._rowCubic(zNext * w, xm1, x0, x1, x2, fx);
    const r0 = zm1 === z0 ? 2 * r1 - r2
      : this._rowCubic(zm1 * w, xm1, x0, x1, x2, fx);
    const r3 = z2 === zNext ? 2 * r2 - r1
      : this._rowCubic(z2 * w, xm1, x0, x1, x2, fx);

    let val = cubicWeights(fz, r0, r1, r2, r3);

    // Mild clamp to the 2x2 cell so a steep ridge never overshoots into a
    // spike above the surrounding terrain (or a hole below flat sea/runways).
    const h00 = d[row0 + x0];
    const h10 = d[row0 + x1];
    const h01 = d[zNext * w + x0];
    const h11 = d[zNext * w + x1];
    const lo = Math.min(h00, h10, h01, h11);
    const hi = Math.max(h00, h10, h01, h11);
    if (val < lo) val = lo;
    else if (val > hi) val = hi;
    return val;
  }

  /** Cubic interpolation of one grid row across four horizontal neighbours. */
  _rowCubic(base, xm1, x0, x1, x2, fx) {
    const d = this.data;
    const p1 = d[base + x0];
    const p2 = d[base + x1];
    const p0 = xm1 === x0 ? 2 * p1 - p2 : d[base + xm1];
    const p3 = x2 === x1 ? 2 * p2 - p1 : d[base + x2];
    return cubicWeights(fx, p0, p1, p2, p3);
  }

  /**
   * Blend weight for this DEM against its parent/procedural world: 1.0 inside
   * the footprint inset by `blendM`, cubic-smoothstep ramp to 0.0 at the data
   * edge along both axes, so there is never a cliff seam.
   * @returns {number} 0..1
   */
  blendWeight(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
    if (x < this.xMin || x > this.xMax || z < this.zMin || z > this.zMax) return 0;

    let dx = 0;
    if (x < this._innerXMin) dx = this._innerXMin - x;
    else if (x > this._innerXMax) dx = x - this._innerXMax;
    let dz = 0;
    if (z < this._innerZMin) dz = this._innerZMin - z;
    else if (z > this._innerZMax) dz = z - this._innerZMax;

    const d = dx > dz ? dx : dz;
    if (d <= 0) return 1;
    const t = this.blendM > 0 ? d / this.blendM : 1;
    if (t >= 1) return 0;
    return 1 - t * t * (3 - 2 * t);
  }

  /**
   * Attach a nested high-resolution inset DEM. Its own footprint must fall
   * inside this DEM; reads inside it are blended by `hdDem.blendWeight`.
   * @param {HeightmapDEM|null} hdDem
   */
  setDetailDEM(hdDem) {
    if (hdDem !== null && !(hdDem instanceof HeightmapDEM)) {
      throw new TypeError('HeightmapDEM: detail DEM must be a HeightmapDEM or null');
    }
    this.detailDEM = hdDem;
    return this;
  }

  /**
   * Attach a coarser parent DEM whose footprint contains this one (the baked
   * 500 x 500 km macro ring). Reads past `blendWeight` 1 use it instead of
   * procedural terrain.
   * @param {HeightmapDEM|null} macroDem
   */
  setOuterDEM(macroDem) {
    if (macroDem !== null && !isSampleableDEM(macroDem)) {
      throw new TypeError('HeightmapDEM: outer DEM must sampleable or null');
    }
    this.outerDEM = macroDem;
    return this;
  }

  /**
   * Attach a live terrarium tile streamer covering the whole planet. Only
   * consulted where no baked tier has data (beyond the macro ring, or inside
   * the macro ring's own edge ramp once a z=9 tile happens to be cached).
   * @param {StreamingTerrariumDEM|null} streamDem
   */
  setStreamingDEM(streamDem) {
    this.streamingDEM = streamDem;
    return this;
  }

  /**
   * Full real-world elevation stack: HD inset -> regional bake -> macro bake
   * -> live streaming tiles, fading into procedural terrain only where no
   * real data exists.
   *
   * @returns {{height: number|null, weight: number}} `weight` is how much of
   *   `height` is real DEM data (0..1); terrain.js mixes in the procedural
   *   landform with `1 - weight`.
   */
  sampleWithFallback(x, z) {
    const w = this.blendWeight(x, z);

    // Fast path: every read inside this DEM's flat core is pure HD/regional.
    if (w >= 0.9999) {
      const h = this.sample(x, z);
      return { height: h, weight: h === null ? 0 : 1 };
    }

    const outer = this.outerDEM;
    const stream = this.streamingDEM;
    let outerH = null;
    let outerW = 0;

    if (outer) {
      const wOuter = outer.blendWeight(x, z);
      if (wOuter >= 0.9999) {
        const oh = outer.sample(x, z);
        if (oh !== null && oh !== undefined) {
          outerH = oh;
          outerW = 1;
        }
      } else if (wOuter > 0) {
        const oh = outer.sample(x, z);
        const sh = stream ? stream.sample(x, z) : null;
        if (oh !== null && oh !== undefined && sh !== null && sh !== undefined) {
          // Both real datasets available: keep the macro data and sharpen its
          // edge ramp with live tiles where they are already cached.
          outerH = oh * wOuter + sh * (1 - wOuter);
          outerW = 1;
        } else if (oh !== null && oh !== undefined) {
          // Offline: hand back the macro height and let its own ramp fade to
          // procedural terrain instead of hard-cutting at the ring border.
          outerH = oh;
          outerW = wOuter;
        }
      }
    }

    if (outerH === null && stream) {
      const sh = stream.sample(x, z);
      if (sh !== null && sh !== undefined && Number.isFinite(sh)) {
        outerH = sh;
        outerW = 1;
      }
    }

    if (outerH === null && stream && typeof stream.requestAround === 'function') {
      this._requestStreamTiles(x, z);
    }

    const selfH = w > 0 ? this.sample(x, z) : null;
    let height = null;
    if (selfH !== null && selfH !== undefined) {
      height = outerH === null ? selfH : selfH * w + outerH * (1 - w);
    } else if (outerH !== null) {
      height = outerH;
    }

    if (height === null) return { height: null, weight: 0 };
    const weight = w + (1 - w) * outerW;
    return { height, weight };
  }

  /**
   * Kick off background z=9 tile fetches near (x, z). Throttled hard: terrain
   * meshing calls this for every vertex, so only a few reads per second may
   * schedule network work. `requestAround` itself dedupes cached/in-flight/
   * failed tiles and caps concurrency.
   */
  _requestStreamTiles(x, z) {
    if (typeof performance === 'undefined' || typeof performance.now !== 'function') return;
    const now = performance.now();
    if (now - this._streamRequestMs < 250) return;
    this._streamRequestMs = now;
    this.streamingDEM.requestAround(x, z, 1);
  }
}

/** Catmull-Rom weights evaluated at t across p0..p3. */
function cubicWeights(t, p0, p1, p2, p3) {
  const t2 = t * t;
  const t3 = t2 * t;
  const w0 = -0.5 * t + t2 - 0.5 * t3;
  const w1 = 1 - 2.5 * t2 + 1.5 * t3;
  const w2 = 0.5 * t + 2 * t2 - 1.5 * t3;
  const w3 = -0.5 * t2 + 0.5 * t3;
  return p0 * w0 + p1 * w1 + p2 * w2 + p3 * w3;
}

/** Structural check for a DEM-like reader (HeightmapDEM or a test mock). */
function isSampleableDEM(dem) {
  return !!dem
    && typeof dem.sample === 'function'
    && typeof dem.blendWeight === 'function';
}

// Browser-only; 0 (off) in Node and on desktop. Mobile tier: ?quality=mobile or touch UA.
const DEM_MAX_SIDE = (() => {
  if (typeof location === 'undefined' || typeof navigator === 'undefined') return 0;
  const q = new URLSearchParams(location.search);
  if (q.has('demmax')) return Number(q.get('demmax')) | 0;
  const f = q.get('quality');
  const touch = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '')
    || (navigator.maxTouchPoints > 1 && /Mac/i.test(navigator.userAgent || ''));
  return f === 'mobile' || (f == null && touch) ? 2048 : 0;
})();

export async function decodeImagePixels(blob) {
  let source = null;
  if (typeof createImageBitmap === 'function') {
    try {
      source = await createImageBitmap(blob);
    } catch {
      source = null;
    }
  }
  if (!source) {
    source = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('DEM: failed to decode PNG'));
      };
      img.src = url;
    });
  }

  const srcW = source.width || source.naturalWidth;
  const srcH = source.height || source.naturalHeight;
  // I-C72 mobile tier: nearest-neighbour decimate (height is RGB-encoded, so
  // no filtering) to <= DEM_MAX_SIDE; a 4096² read-back is 64 MB + canvas.
  const dsc = DEM_MAX_SIDE ? Math.min(1, DEM_MAX_SIDE / Math.max(srcW, srcH)) : 1;
  const width = Math.max(1, Math.round(srcW * dsc));
  const height = Math.max(1, Math.round(srcH * dsc));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('DEM: 2d canvas context unavailable');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, 0, 0, width, height);
  if (source.close) source.close();
  const image = ctx.getImageData(0, 0, width, height);
  return { width, height, pixels: image.data };
}

export async function fetchImagePixels(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`DEM: image HTTP ${resp.status} (${url})`);
  const blob = await resp.blob();
  return decodeImagePixels(blob);
}
