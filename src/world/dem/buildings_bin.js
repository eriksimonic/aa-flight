// Compact FBLD v1 binary building parser and loader with its cache and reset hook.
// Split from src/world/dem.js (pure move).
// ---------------------------------------------------------------------------
// Compact binary buildings (FBLD v1)
// ---------------------------------------------------------------------------

const FBLD_MAGIC = 0x46424c44; // 'FBLD'
const FBLD_VERSION = 1;
const FBLD_HEADER_BYTES = 16;
const FBLD_STRIDE = 20;

let _buildingsPromise = null;
let _buildingsData = null;

function asDataView(buffer) {
  if (buffer instanceof ArrayBuffer) return new DataView(buffer);
  if (ArrayBuffer.isView(buffer)) {
    return new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  return null;
}

/**
 * Parse the compact `FBLD` v1 building buffer (little-endian).
 *
 * Header (16 bytes): magic 'FBLD', uint32 version, uint32 count, uint32 stride.
 * Record (20 bytes): float32 x, float32 z, uint16 w10, uint16 d10, uint16 h10,
 * int16 rotQ, uint8 kindCode, uint8 roofCode, uint8 tier, uint8 colorSeed.
 *
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @returns {{count: number, records: Array<number[]>}|null} null when invalid
 */
export function parseBuildingsBinary(buffer) {
  const view = asDataView(buffer);
  if (!view || view.byteLength < FBLD_HEADER_BYTES) return null;
  if (view.getUint32(0, false) !== FBLD_MAGIC) return null;
  if (view.getUint32(4, true) !== FBLD_VERSION) return null;
  const count = view.getUint32(8, true);
  const stride = view.getUint32(12, true);
  if (stride !== FBLD_STRIDE) return null;
  if (view.byteLength < FBLD_HEADER_BYTES + count * stride) return null;

  const records = new Array(count);
  let o = FBLD_HEADER_BYTES;
  for (let i = 0; i < count; i++, o += stride) {
    records[i] = [
      view.getFloat32(o, true),
      view.getFloat32(o + 4, true),
      view.getUint16(o + 8, true) * 0.1,
      view.getUint16(o + 10, true) * 0.1,
      view.getUint16(o + 12, true) * 0.1,
      view.getInt16(o + 14, true) * 0.0001,
      view.getUint8(o + 16),
      view.getUint8(o + 17),
      view.getUint8(o + 18),
      view.getUint8(o + 19),
    ];
  }
  return { count, records };
}

/**
 * Load the compact binary building set for the Vipava theater. The payload is
 * fetched once and cached; any failure (missing file, offline, bad magic)
 * resolves to `null` and is not cached, so a later switch retries.
 *
 * @param {string} url
 * @returns {Promise<{count: number, records: Array<number[]>}|null>}
 */
export async function loadVipavaBuildings(url = './media/vipava_buildings.bin') {
  if (_buildingsData) return _buildingsData;
  if (_buildingsPromise) return _buildingsPromise;

  _buildingsPromise = (async () => {
    try {
      if (typeof fetch !== 'function') throw new Error('fetch is unavailable');
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`buildings HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const parsed = parseBuildingsBinary(buf);
      if (!parsed) throw new Error('buildings payload is not valid FBLD v1');
      _buildingsData = parsed;
      return parsed;
    } catch {
      return null;
    } finally {
      _buildingsPromise = null;
    }
  })();

  return _buildingsPromise;
}

/** Test / tooling hook: forget the cached building payload. */
export function _resetVipavaBuildingsCache() {
  _buildingsPromise = null;
  _buildingsData = null;
}
