// Box <-> footprint matching for the box LOD (pure JS, Node-safe).
//
// Each instanced box (buildings.js) takes the shared appearance of the OSM
// footprint that belongs to it, so the box and the footprint drawn in its place
// read as the same building: wall and roof colour, roof shape, height and the
// glazing flag. The box keeps its own centre (x, z) so damage keys, streaming
// cells and the grounding stay put; its w / d / rot come from the footprint's
// oriented bounding box so the silhouette does not jump at the hand-off.

import { analyseFootprint, footprintAppearance, linearToSrgbHex } from './appearance.js';

/** A footprint centroid this close to the box OBB (metres) counts as its match. */
export const BOX_MATCH_RADIUS_M = 15;
/** Sanity bound on footprint area / box area, so a neighbour cannot steal a box. */
export const BOX_MATCH_AREA_RATIO = [0.2, 5];
const CELL_M = 40;

const cellKey = (i, j) => (i + 32768) * 65536 + (j + 32768);

/**
 * Spatial index of footprint centroids.
 * @param {{tiles: Array, buildingsInTile: (i:number)=>Array}} data FPRT payload
 */
export function buildFootprintIndex(data) {
  const entries = [];
  const cells = new Map();
  if (!data) return { entries, cells };
  for (let t = 0; t < data.tiles.length; t++) {
    for (const rec of data.buildingsInTile(t)) {
      if (!rec.pts || rec.pts.length < 6 || !Number.isFinite(rec.cx) || !Number.isFinite(rec.cz)) continue;
      let area = 0;
      const p = rec.pts;
      const n = p.length >> 1;
      for (let k = 0; k < n; k++) {
        const k2 = (k + 1) % n;
        area += p[2 * k] * p[2 * k2 + 1] - p[2 * k2] * p[2 * k + 1];
      }
      const idx = entries.length;
      entries.push({ cx: rec.cx, cz: rec.cz, rec, area: Math.abs(area) * 0.5, an: null });
      const ci = Math.floor(rec.cx / CELL_M), cj = Math.floor(rec.cz / CELL_M);
      const key = cellKey(ci, cj);
      const list = cells.get(key);
      if (list) list.push(idx); else cells.set(key, [idx]);
    }
  }
  return { entries, cells };
}

/**
 * The footprint entry whose centroid lies in (or within BOX_MATCH_RADIUS_M of)
 * the box's OBB; the nearest one wins, ties go to the closer centroid.
 * @returns {object|null} index entry
 */
export function matchBox(index, b) {
  if (!index || index.entries.length === 0) return null;
  const hw = b.w * 0.5, hd = b.d * 0.5;
  const c = Math.cos(b.rot), s = Math.sin(b.rot);
  const R = Math.max(hw, hd) + BOX_MATCH_RADIUS_M;
  const i0 = Math.floor((b.x - R) / CELL_M), i1 = Math.floor((b.x + R) / CELL_M);
  const j0 = Math.floor((b.z - R) / CELL_M), j1 = Math.floor((b.z + R) / CELL_M);
  const boxA = b.w * b.d;
  let best = null, bestD = Infinity, bestC = Infinity;
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const list = index.cells.get(cellKey(i, j));
      if (!list) continue;
      for (const idx of list) {
        const e = index.entries[idx];
        const dx = e.cx - b.x, dz = e.cz - b.z;
        const su = dx * c - dz * s;
        const sv = dx * s + dz * c;
        const ex = Math.max(Math.abs(su) - hw, 0);
        const ez = Math.max(Math.abs(sv) - hd, 0);
        const d = Math.hypot(ex, ez);
        if (d > BOX_MATCH_RADIUS_M) continue;
        const ratio = e.area / boxA;
        if (!(ratio >= BOX_MATCH_AREA_RATIO[0] && ratio <= BOX_MATCH_AREA_RATIO[1])) continue;
        const cd = Math.hypot(dx, dz);
        if (d < bestD || (d === bestD && cd < bestC)) {
          best = e; bestD = d; bestC = cd;
        }
      }
    }
  }
  return best;
}

/**
 * Snapshot the fields a footprint match overwrites, once per box, so the match
 * can be undone (footprints removed or the city swapped).
 */
function snapshot(b) {
  if (!b.orig) {
    b.orig = { w: b.w, d: b.d, rot: b.rot, h: b.h, color: b.color, roofCode: b.roofCode, roofColor: b.roofColor, glass: b.glass };
  }
}

/** Undo applyFootprintMatch() on one box. */
export function resetFootprintMatch(b) {
  if (!b.orig) return;
  Object.assign(b, b.orig);
  b.orig = undefined;
  b.fpMatched = false;
}

/**
 * Give one box the shared appearance of its footprint. Returns true when a
 * footprint was found; boxes without one keep their own palette and get no glass.
 */
export function applyFootprintMatch(b, index) {
  snapshot(b);
  const e = matchBox(index, b);
  if (!e) {
    b.glass = 0;
    b.fpMatched = false;
    return false;
  }
  if (!e.an) e.an = analyseFootprint(e.rec.pts);
  const an = e.an;
  const app = footprintAppearance(e.rec, an);
  b.w = 2 * an.rect.halfL;
  b.d = 2 * an.rect.halfW;
  // Euler(0, rot, 0) maps local +x to (cos rot, 0, -sin rot): align it with the long axis.
  b.rot = Math.atan2(-an.rect.rz, an.rect.rx);
  b.h = app.heightM;
  b.color = linearToSrgbHex(app.wallLinear);
  b.roofColor = linearToSrgbHex(app.roofLinear);
  b.roofCode = app.roofType === 'gable' ? 0 : app.roofType === 'hip' ? 1 : 2;
  b.glass = app.isGlass ? 1 : 0;
  b.fpMatched = true;
  return true;
}
