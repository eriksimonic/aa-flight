// Binary building footprint parser (FPRT v1) and loader with its cache and reset hook.
// Produced by scripts/bake_footprints.py. Node-safe: no DOM or WebGL access.
// ---------------------------------------------------------------------------
// Compact binary footprints (FPRT v1)
// ---------------------------------------------------------------------------

const FPRT_MAGIC = 0x46505254; // 'FPRT' read big-endian, like FBLD
const FPRT_VERSION = 1;
const FPRT_HEADER_BYTES = 32;
const FPRT_TILE_BYTES = 16;
const FPRT_REC_HEAD_BYTES = 20;

let _footprintsPromise = null;
let _footprintsData = null;

function asDataView(buffer) {
  if (buffer instanceof ArrayBuffer) return new DataView(buffer);
  if (ArrayBuffer.isView(buffer)) {
    return new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  return null;
}

/**
 * Parse one building record at byte offset `o`. Returns the offset of the next
 * record, or -1 when the record would run past the end of the buffer.
 */
function readRecord(view, o, out) {
  if (o + FPRT_REC_HEAD_BYTES > view.byteLength) return -1;
  const nVerts = view.getUint16(o + 16, true);
  const end = o + FPRT_REC_HEAD_BYTES + nVerts * 4;
  if (end > view.byteLength) return -1;
  if (out) {
    out.cx = view.getFloat32(o, true);
    out.cz = view.getFloat32(o + 4, true);
    out.h = view.getUint16(o + 8, true) * 0.1;
    out.minH = view.getUint16(o + 10, true) * 0.1;
    out.kind = view.getUint8(o + 12);
    out.roof = view.getUint8(o + 13);
    out.levels = view.getUint8(o + 14);
    out.colorSeed = view.getUint8(o + 15);
    out.flags = view.getUint16(o + 18, true);
    out.nVerts = nVerts;
    out.byteOffset = o;
  }
  return end;
}

/**
 * Parse the `FPRT` v1 footprint buffer (little-endian except the magic).
 *
 * Header (32 bytes): magic 'FPRT', uint32 version, uint32 buildingCount,
 * uint32 tileCount, float32 tileSizeM, float32 originX, float32 originZ,
 * uint32 reserved.
 * Tile table (16 bytes each): int16 tx, int16 tz, uint32 firstBuilding,
 * uint32 buildingCount, uint32 byteOffset.
 * Record (20 + 4 * nVerts bytes): float32 cx, float32 cz, uint16 h10,
 * uint16 minH10, uint8 kind, uint8 roofShape, uint8 levels, uint8 colorSeed,
 * uint16 nVerts, uint16 flags, then nVerts x (int16 dx10, int16 dz10) offsets
 * from (cx, cz) in decimetres.
 *
 * The whole payload is walked once so truncation or inconsistent tile tables
 * resolve to null here instead of failing later inside `buildingsInTile`.
 *
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @returns {{
 *   count: number,
 *   tileSize: number,
 *   origin: {x: number, z: number},
 *   tiles: Array<{tx: number, tz: number, first: number, count: number, offset: number}>,
 *   buildingsInTile: (i: number) => Array<{
 *     cx: number, cz: number, h: number, minH: number, kind: number,
 *     roof: number, levels: number, colorSeed: number, flags: number,
 *     pts: Float32Array
 *   }>
 * }|null} null when invalid
 */
export function parseFootprintsBinary(buffer) {
  const view = asDataView(buffer);
  if (!view || view.byteLength < FPRT_HEADER_BYTES) return null;
  if (view.getUint32(0, false) !== FPRT_MAGIC) return null;
  if (view.getUint32(4, true) !== FPRT_VERSION) return null;
  const count = view.getUint32(8, true);
  const tileCount = view.getUint32(12, true);
  const tileSize = view.getFloat32(16, true);
  const origin = { x: view.getFloat32(20, true), z: view.getFloat32(24, true) };
  if (!(tileSize > 0) || !Number.isFinite(origin.x) || !Number.isFinite(origin.z)) return null;
  if (view.byteLength < FPRT_HEADER_BYTES + tileCount * FPRT_TILE_BYTES) return null;

  const tiles = new Array(tileCount);
  let seen = 0;
  for (let t = 0; t < tileCount; t++) {
    const o = FPRT_HEADER_BYTES + t * FPRT_TILE_BYTES;
    const tile = {
      tx: view.getInt16(o, true),
      tz: view.getInt16(o + 2, true),
      first: view.getUint32(o + 4, true),
      count: view.getUint32(o + 8, true),
      offset: view.getUint32(o + 12, true),
    };
    if (tile.first !== seen) return null;
    // Walk the tile's records; every record must fit and the tile must end
    // exactly where the next tile begins (or at the end of the buffer).
    let p = tile.offset;
    if (p < FPRT_HEADER_BYTES + tileCount * FPRT_TILE_BYTES) return null;
    for (let i = 0; i < tile.count; i++) {
      p = readRecord(view, p, null);
      if (p < 0) return null;
    }
    tile.end = p;
    tiles[t] = tile;
    seen += tile.count;
  }
  if (seen !== count) return null;
  for (let t = 0; t < tileCount; t++) {
    const next = t + 1 < tileCount ? tiles[t + 1].offset : view.byteLength;
    if (tiles[t].end > next) return null;
  }
  for (const tile of tiles) delete tile.end;

  return {
    count,
    tileSize,
    origin,
    tiles,
    buildingsInTile(i) {
      const tile = tiles[i];
      if (!tile) return [];
      const out = new Array(tile.count);
      let p = tile.offset;
      for (let k = 0; k < tile.count; k++) {
        const rec = {};
        const next = readRecord(view, p, rec);
        const pts = new Float32Array(rec.nVerts * 2);
        const cx = rec.cx;
        const cz = rec.cz;
        const base = p + FPRT_REC_HEAD_BYTES;
        for (let v = 0; v < rec.nVerts; v++) {
          pts[2 * v] = cx + view.getInt16(base + 4 * v, true) * 0.1;
          pts[2 * v + 1] = cz + view.getInt16(base + 4 * v + 2, true) * 0.1;
        }
        out[k] = {
          cx,
          cz,
          h: rec.h,
          minH: rec.minH,
          kind: rec.kind,
          roof: rec.roof,
          levels: rec.levels,
          colorSeed: rec.colorSeed,
          flags: rec.flags,
          pts,
        };
        p = next;
      }
      return out;
    },
  };
}

/**
 * Load the footprint set for the Vipava theater. The payload is fetched once
 * and cached; any failure (missing file, offline, bad magic, truncation)
 * resolves to `null` and is not cached, so a later switch retries.
 *
 * @param {string} url
 * @returns {Promise<ReturnType<typeof parseFootprintsBinary>|null>}
 */
export async function loadVipavaFootprints(url = './media/vipava_footprints.bin') {
  if (_footprintsData) return _footprintsData;
  if (_footprintsPromise) return _footprintsPromise;

  _footprintsPromise = (async () => {
    try {
      if (typeof fetch !== 'function') throw new Error('fetch is unavailable');
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`footprints HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const parsed = parseFootprintsBinary(buf);
      if (!parsed) throw new Error('footprints payload is not valid FPRT v1');
      _footprintsData = parsed;
      return parsed;
    } catch {
      return null;
    } finally {
      _footprintsPromise = null;
    }
  })();

  return _footprintsPromise;
}

/** Test / tooling hook: forget the cached footprint payload. */
export function _resetVipavaFootprintsCache() {
  _footprintsPromise = null;
  _footprintsData = null;
}
