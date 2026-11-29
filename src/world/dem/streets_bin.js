// Compact FSTR v1 street centre-line parser and loader with its cache and reset
// hook. Written by scripts/bake_streets.py (layout documented there).
// ---------------------------------------------------------------------------
// Tiled street ways (FSTR v1)
// ---------------------------------------------------------------------------

const FSTR_MAGIC = 0x46535452; // 'FSTR', read big-endian like the other magics
const FSTR_VERSION = 1;
const FSTR_HEADER_BYTES = 32;
const FSTR_TILE_BYTES = 16;
const FSTR_REC_BYTES = 16;
const FSTR_UNPAVED = 1;

let _streetsPromise = null;
let _streetsData = null;

function asDataView(buffer) {
  if (buffer instanceof ArrayBuffer) return new DataView(buffer);
  if (ArrayBuffer.isView(buffer)) {
    return new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  return null;
}

/**
 * Parse the tiled `FSTR` v1 street buffer (little-endian, magic big-endian).
 *
 * Header (32 bytes): magic 'FSTR', uint32 version, uint32 wayCount (records),
 * uint32 tileCount, float32 tileSize, float32 originX, float32 originZ,
 * uint32 reserved.
 * Tile table (16 bytes each): int16 tx, int16 tz, uint32 first, uint32 count,
 * uint32 byteOffset.
 * Record (16 bytes + 4 per point): float32 x0, z0, uint8 width (dm), uint8 class,
 * uint8 flags (bit0 unpaved), uint8 pad, uint16 nPts, int16 pad, then nPts x
 * (int16 dx10, int16 dz10) relative to (x0, z0).
 *
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @returns {{count: number, tileSize: number, originX: number, originZ: number,
 *   tiles: Array<{tx: number, tz: number, ways: Array<{width: number, cls: number,
 *   unpaved: boolean, pts: Float32Array}>}>}|null} null when invalid
 */
export function parseStreetsBinary(buffer) {
  const view = asDataView(buffer);
  if (!view || view.byteLength < FSTR_HEADER_BYTES) return null;
  if (view.getUint32(0, false) !== FSTR_MAGIC) return null;
  if (view.getUint32(4, true) !== FSTR_VERSION) return null;
  const wayCount = view.getUint32(8, true);
  const tileCount = view.getUint32(12, true);
  const tileSize = view.getFloat32(16, true);
  const originX = view.getFloat32(20, true);
  const originZ = view.getFloat32(24, true);
  if (!(tileSize > 0) || !Number.isFinite(originX) || !Number.isFinite(originZ)) return null;
  if (view.byteLength < FSTR_HEADER_BYTES + tileCount * FSTR_TILE_BYTES) return null;

  const tiles = new Array(tileCount);
  let records = 0;
  for (let ti = 0; ti < tileCount; ti++) {
    const o = FSTR_HEADER_BYTES + ti * FSTR_TILE_BYTES;
    const tx = view.getInt16(o, true);
    const tz = view.getInt16(o + 2, true);
    const first = view.getUint32(o + 4, true);
    const count = view.getUint32(o + 8, true);
    const byteOffset = view.getUint32(o + 12, true);
    if (first + count > wayCount) return null;
    if (byteOffset > view.byteLength) return null;

    const ways = new Array(count);
    let p = byteOffset;
    for (let k = 0; k < count; k++) {
      if (p + FSTR_REC_BYTES > view.byteLength) return null;
      const x0 = view.getFloat32(p, true);
      const z0 = view.getFloat32(p + 4, true);
      const width = view.getUint8(p + 8) * 0.1;
      const cls = view.getUint8(p + 9);
      const flags = view.getUint8(p + 10);
      const nPts = view.getUint16(p + 12, true);
      if (nPts < 2) return null;
      const body = p + FSTR_REC_BYTES;
      if (body + nPts * 4 > view.byteLength) return null;
      const pts = new Float32Array(nPts * 2);
      for (let i = 0; i < nPts; i++) {
        const q = body + i * 4;
        pts[i * 2] = x0 + view.getInt16(q, true) * 0.1;
        pts[i * 2 + 1] = z0 + view.getInt16(q + 2, true) * 0.1;
      }
      ways[k] = { width, cls, unpaved: (flags & FSTR_UNPAVED) !== 0, pts };
      p = body + nPts * 4;
    }
    tiles[ti] = { tx, tz, ways };
    records += count;
  }
  return { count: records, tileSize, originX, originZ, tiles };
}

/**
 * Load the baked town street centre lines. Fetched once and cached; any failure
 * (missing file, offline, bad magic) resolves to `null` and is not cached, so a
 * later switch retries.
 *
 * @param {string} url
 * @returns {Promise<ReturnType<typeof parseStreetsBinary>>}
 */
export async function loadVipavaStreets(url = './media/vipava_streets.bin') {
  if (_streetsData) return _streetsData;
  if (_streetsPromise) return _streetsPromise;

  _streetsPromise = (async () => {
    try {
      if (typeof fetch !== 'function') throw new Error('fetch is unavailable');
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`streets HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const parsed = parseStreetsBinary(buf);
      if (!parsed) throw new Error('streets payload is not valid FSTR v1');
      _streetsData = parsed;
      return parsed;
    } catch {
      return null;
    } finally {
      _streetsPromise = null;
    }
  })();

  return _streetsPromise;
}

/** Test / tooling hook: forget the cached street payload. */
export function _resetVipavaStreetsCache() {
  _streetsPromise = null;
  _streetsData = null;
}
