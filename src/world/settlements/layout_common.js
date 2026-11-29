// Shared settlement layout helpers: frames, roads, building heights and pushes.
// Split from src/world/settlements.js (pure move; no behaviour change).
import { AIRPORT_BOX } from './sites.js';
import { AIRPORT_GRID, airportAtCell, baseHeight, terrainHeight } from '../terrain.js';

// ---------------------------------------------------------------------------
// Small geometry helpers
// ---------------------------------------------------------------------------
export function makeFrame(x, z, rot) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return {
    rot,
    c,
    s,
    toWorld(u, v) {
      return { x: x + u * c - v * s, z: z + u * s + v * c };
    },
  };
}
export const r2 = (v) => Math.round(v * 100) / 100;
export const r3 = (v) => Math.round(v * 1000) / 1000;

export function addRoad(roads, frame, u1, v1, u2, v2, width) {
  const a = frame.toWorld(u1, v1);
  const b = frame.toWorld(u2, v2);
  roads.push({ x1: r2(a.x), z1: r2(a.z), x2: r2(b.x), z2: r2(b.z), width: r2(width) });
}

/**
 * Height sampler for building bases. If no airport blending reaches the
 * settlement, terrainHeight is exactly baseHeight, so use the cheaper one;
 * otherwise use the real terrainHeight so buildings sit on flattened pads'
 * blending skirts correctly.
 */
export function heightSampler(x, z, R) {
  // blend is at most 1.7 * padRadius (~3.9 km); include R for the outskirts.
  const cx = Math.floor(x / AIRPORT_GRID);
  const cz = Math.floor(z / AIRPORT_GRID);
  const reach = 5500;
  for (let dx = -1; dx <= 1; dx++) {
    const bx = (cx + dx) * AIRPORT_GRID;
    let ddx = Math.abs(x - bx) - AIRPORT_BOX;
    if (ddx < 0) ddx = 0;
    if (ddx > reach) continue;
    for (let dz = -1; dz <= 1; dz++) {
      const bz = (cz + dz) * AIRPORT_GRID;
      let ddz = Math.abs(z - bz) - AIRPORT_BOX;
      if (ddz < 0) ddz = 0;
      if (ddx * ddx + ddz * ddz > reach * reach) continue;
      const ap = airportAtCell(cx + dx, cz + dz);
      if (!ap) continue;
      const ax = x - ap.x;
      const az = z - ap.z;
      const lim = ap.blend + R;
      if (ax * ax + az * az < lim * lim) return terrainHeight;
    }
  }
  return baseHeight;
}

// Buildings are only kept on dry land. No airport test is needed here: sites
// are already cleared by padRadius + 400 + 0.8*R, and every footprint stays
// inside R of the centre.
//
// `reliefMax` rejects a footprint whose four rotated corners span more than
// that many metres of terrain, so wide blocks never bridge a hillside at a
// silly angle. Buildings that are accepted keep y = ground at their centre:
// the renderer grounds each corner itself.
export function pushBuilding(list, heightAt, x, z, w, d, h, rot, color, kind, reliefMax = Infinity) {
  const y = heightAt(x, z);
  if (y < 1.5) return false;
  if (reliefMax < Infinity) {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const hw = w * 0.5;
    const hd = d * 0.5;
    let lo = y;
    let hi = y;
    for (let i = 0; i < 4; i++) {
      const su = (i & 1) ? hw : -hw;
      const sv = (i & 2) ? hd : -hd;
      const hc = heightAt(x + su * c - sv * s, z + su * s + sv * c);
      if (hc < lo) lo = hc;
      if (hc > hi) hi = hc;
    }
    if (hi - lo > reliefMax) return false;
  }
  list.push({
    x: r2(x),
    z: r2(z),
    w: r2(w),
    d: r2(d),
    h: r2(h),
    rot: r3(rot),
    color,
    kind,
    y: r2(y),
  });
  return true;
}
