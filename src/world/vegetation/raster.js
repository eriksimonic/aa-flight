// Spatial hash keys, point-in-ring tests and baked road/river/sea raster sampling helpers.
// Split from vegetation.js (pure move, no behaviour change).

import { clamp } from '../noise.js';
import { CELL_KEY_BIAS, CELL_KEY_SPAN, WATER_SHORE_MARGIN } from './constants.js';

export function cellKey(cx, cz) {
  return (cx + CELL_KEY_BIAS) * CELL_KEY_SPAN + (cz + CELL_KEY_BIAS);
}

export function cellKeyX(key) {
  return Math.floor(key / CELL_KEY_SPAN) - CELL_KEY_BIAS;
}

export function cellKeyZ(key) {
  const cx = Math.floor(key / CELL_KEY_SPAN);
  return key - cx * CELL_KEY_SPAN - CELL_KEY_BIAS;
}

/** Even-odd ray cast against an open [x, z] ring (same rule as water.js). */
export function pointInRing(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** True when (x, z) is within the 6 m shore margin of a polygon boundary. */
export function _nearRing(x, z, pts) {
  const m = WATER_SHORE_MARGIN;
  const m2 = m * m;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j][0];
    const az = pts[j][1];
    const bx = pts[i][0];
    const bz = pts[i][1];
    if (x < Math.min(ax, bx) - m || x > Math.max(ax, bx) + m) continue;
    if (z < Math.min(az, bz) - m || z > Math.max(az, bz) + m) continue;
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 1e-9 ? clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1) : 0;
    const ex = x - (ax + t * dx);
    const ez = z - (az + t * dz);
    if (ex * ex + ez * ez <= m2) return true;
  }
  return false;
}

/** Squared distance from (x, z) to the segment a-b. */
export function _segDist2(x, z, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 1e-9 ? clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1) : 0;
  const ex = x - (ax + t * dx);
  const ez = z - (az + t * dz);
  return ex * ex + ez * ez;
}

/**
 * Baked CPU-side raster (road / river SDF or sea mask) packed as raw bytes.
 * `stride` is bytes per texel; `rOff` / `aOff` select the distance and
 * width/mask channels. `sdfMode` names the R encoding:
 *   'signedEdge'       roads: R = 0.5 at the asphalt EDGE, < 0.5 on it,
 *                      > 0.5 off it (the current bake, river convention);
 *   'unsigned'         legacy roads: R = 0 at the centreline, 1 at range;
 *   'signedCrossTrack' rivers: R = 0.5 at the bank, negative inside.
 * Sampling is bilinear with the same uv mapping the terrain shader uses
 * (`texture2D`, texel centres at `(i + 0.5) / n`), so the CPU exclusion
 * boundary coincides with the painted one. Returns null for a malformed
 * descriptor so the caller degrades to the next tier.
 */
export function makeRaster(spec, { sdfRangeM = 0, widthMaxM = 0, sdfMode = 'signedCrossTrack' } = {}) {
  if (!spec || typeof spec !== 'object') return null;
  const w = spec.width | 0;
  const h = spec.height | 0;
  const data = spec.data;
  const stride = Math.max(1, spec.stride | 0);
  if (!(w > 1) || !(h > 1) || !data || data.length < w * h * stride) return null;
  const xMin = Number(spec.xMin);
  const xMax = Number(spec.xMax);
  const zMin = Number(spec.zMin);
  const zMax = Number(spec.zMax);
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax)
      || !Number.isFinite(zMin) || !Number.isFinite(zMax)) return null;
  if (!(xMax > xMin) || !(zMax > zMin)) return null;
  return {
    w,
    h,
    data,
    stride,
    rOff: spec.rOff | 0,
    aOff: spec.aOff | 0,
    xMin,
    xMax,
    zMin,
    zMax,
    // uv = (p - min) * inv * w - 0.5, i.e. world metres -> texel index.
    invX: w / (xMax - xMin),
    invZ: h / (zMax - zMin),
    rangeM: sdfRangeM,
    rangeM2: sdfRangeM > 0 ? sdfRangeM * 2 : 0,
    widthMaxM,
    sdfMode,
  };
}

export const _rasterOut = { r: 0, a: 0 };

/** Bilinear texel fetch. `out.r` / `out.a` are the raw 0..255 channels. */
export function sampleRaster(ras, x, z, out) {
  const u = (x - ras.xMin) * ras.invX - 0.5;
  const v = (z - ras.zMin) * ras.invZ - 0.5;
  const maxU = ras.w - 1;
  const maxV = ras.h - 1;
  if (u < -0.5 || v < -0.5 || u > maxU + 0.5 || v > maxV + 0.5) return false;
  const cx = u < 0 ? 0 : (u > maxU ? maxU : u);
  const cz = v < 0 ? 0 : (v > maxV ? maxV : v);
  const x0 = cx | 0;
  const z0 = cz | 0;
  const fx = cx - x0;
  const fz = cz - z0;
  const x1 = x0 < maxU ? x0 + 1 : x0;
  const z1 = z0 < maxV ? z0 + 1 : z0;
  const d = ras.data;
  const s = ras.stride;
  const ro = ras.rOff;
  const ao = ras.aOff;
  const i00 = z0 * ras.w + x0;
  const i10 = z0 * ras.w + x1;
  const i01 = z1 * ras.w + x0;
  const i11 = z1 * ras.w + x1;
  const rTop = d[i00 * s + ro] + (d[i10 * s + ro] - d[i00 * s + ro]) * fx;
  const rBot = d[i01 * s + ro] + (d[i11 * s + ro] - d[i01 * s + ro]) * fx;
  const aTop = d[i00 * s + ao] + (d[i10 * s + ao] - d[i00 * s + ao]) * fx;
  const aBot = d[i01 * s + ao] + (d[i11 * s + ao] - d[i01 * s + ao]) * fx;
  out.r = rTop + (rBot - rTop) * fz;
  out.a = aTop + (aBot - aTop) * fz;
  return true;
}

/** Normalise a Baked-OSM / roadnet polyline into `[[x, z], ...]`. */
export function _roadPolyline(raw) {
  const pts = Array.isArray(raw.pts) ? raw.pts : (Array.isArray(raw.points) ? raw.points : null);
  if (!pts || pts.length < 2) return null;
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = Array.isArray(p) ? Number(p[0]) : (p && Number(p.x));
    const z = Array.isArray(p) ? Number(p[1]) : (p && Number(p.z));
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    out.push([x, z]);
  }
  return out.length >= 2 ? out : null;
}

// ---------------------------------------------------------------------------
// Geometry helpers (pure, headless)
// ---------------------------------------------------------------------------
