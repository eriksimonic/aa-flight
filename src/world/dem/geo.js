// Lat/lon, tile and Terrarium-decode helpers plus the Terrarium tile constants and sampleTile.
// Split from src/world/dem.js (pure move).
export const TILE_SIZE = 256;
export const TERRAIN_M_PER_DEG_LAT = 111132.92;
export const TERRAIN_M_PER_DEG_LON_AT = (lat0) => 111412.84 * Math.cos((lat0 * Math.PI) / 180);
export const TERRARIUM_URL = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png';
export const TERRARIUM_MAX_CONCURRENT = 4;

/**
 * World metres -> WGS84. Same projection as scripts/bake_vipava.py: +X = east,
 * +Z = south.
 * @returns {{lat: number, lon: number}}
 */
export function worldToLatLon(x, z, lat0 = 45.8878, lon0 = 13.8869) {
  return {
    lat: lat0 - z / TERRAIN_M_PER_DEG_LAT,
    lon: lon0 + x / TERRAIN_M_PER_DEG_LON_AT(lat0),
  };
}

/**
 * WGS84 -> fractional Web Mercator tile coordinates at `zoom`
 * (integer part = tile index, fraction = position inside the tile).
 * @returns {{fx: number, fy: number}}
 */
export function latLonToTileXY(lat, lon, zoom) {
  const n = 2 ** zoom;
  const latRad = (lat * Math.PI) / 180;
  return {
    fx: ((lon + 180) / 360) * n,
    fy: ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n,
  };
}

/**
 * Fractional Web Mercator tile coordinates -> WGS84. Inverse of
 * `latLonToTileXY`; used for the world bounds of a freshly streamed tile.
 * @returns {{lat: number, lon: number}}
 */
export function tileXYToLatLon(fx, fy, zoom) {
  const n = 2 ** zoom;
  return {
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / n))) * 180) / Math.PI,
    lon: (fx / n) * 360 - 180,
  };
}

/** Terrarium RGB -> metres: (r * 256 + g + b / 256) - 32768. */
export function decodeTerrariumRGB(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

/** Bilinear read inside one cached 256x256 tile (local pixel coords). */
export function sampleTile(tile, px, py) {
  const { data, width, height } = tile;
  const w1 = width - 1;
  const h1 = height - 1;
  let u = px;
  let v = py;
  if (!(u >= 0)) u = 0;
  else if (u > w1) u = w1;
  if (!(v >= 0)) v = 0;
  else if (v > h1) v = h1;

  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const x1 = x0 < w1 ? x0 + 1 : w1;
  const y1 = y0 < h1 ? y0 + 1 : h1;
  const fx = u - x0;
  const fy = v - y0;

  const row0 = y0 * width;
  const row1 = y1 * width;
  const h00 = data[row0 + x0];
  const h10 = data[row0 + x1];
  const h01 = data[row1 + x0];
  const h11 = data[row1 + x1];
  const top = h00 + (h10 - h00) * fx;
  const bottom = h01 + (h11 - h01) * fx;
  return top + (bottom - top) * fy;
}
