// Footprint -> wall + roof triangles (pure JS, no THREE, Node-safe).
//
// Vertex layout written into GeomBuf (15 floats per vertex, non-indexed):
//   pos(3) nrm(3) uv(2: facade metres u along wall, v above local ground;
//   roofs: metres from centroid) bld(4: cx, cz, colorSeed, code) col(3, linear)
// code = kind + 8 * isRoof + 16 * isFlatRoof.
//
// Walls: one quad per segment of every footprint edge (4 m on gables, 7 m
// otherwise), from ground-1 m (skirt, so nothing floats on slopes) up to the
// wall top. The wall top follows the roof height field, so gable ends fill
// themselves. Each building's eave sits 0.12-0.47 m higher by a stable hash
// (eaveLift), which separates roofs of overlapping footprints.
// Roofs: rectangles (r >= 0.95) get an exact analytic gable or hip over the
// OBB. Other pitched outlines use earcut of the footprint offset outward by
// 0.3 m, subdivided to about 3 m edges (at most 160 triangles), sampled with the
// height field of planRoof(). Flat roofs use the footprint at eave height plus
// a 0.6 m parapet ring (the wall top).

import {
  distanceToBoundary, earcut, minAreaRect, offsetPolygon, outlinesOverlap, pointInPolygon,
  polygonArea, subdivideTriangles,
} from './poly.js';
import { hash01, planRoof } from './roof_rules.js';

// Wall samples: gables need fine samples for the triangular ends; other walls
// have a constant top, so only terrain-following needs sampling.
export const WALL_SEG_GABLE_M = 4.0;
export const WALL_SEG_M = 7.0;
export const ROOF_SEG_M = 3.0;
// Footprints at least this rectangular get the analytic OBB roof.
export const RECT_ANALYTIC_MIN = 0.95;
export const SKIRT_M = 1.0;
export const OVERHANG_M = 0.3;
export const MIN_AREA_M2 = 12;
export const MIN_GROUND_M = -2.2; // same deep-water rule as the box buildings
const ROOF_MAX_PASSES = 2;
const ROOF_MAX_TRIS = 160;
export const FLOATS_PER_VERT = 15;

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const hexLin = (hex) => [
  srgbToLinear(((hex >> 16) & 255) / 255),
  srgbToLinear(((hex >> 8) & 255) / 255),
  srgbToLinear((hex & 255) / 255),
];
export const WALL_PALETTE = [
  0xe9e2d0, 0xd9cdb4, 0xefe8da, 0xd8c39c, 0xc9c4b8, 0xe5d3b0,
  0xcfc3ad, 0xb9a88b, 0xe0ddd3, 0xd9b99a, 0xf1ebdd, 0xc8b89e,
].map(hexLin);
export const TILE_PALETTE = [
  0xa0553a, 0x8f4a31, 0xb2643e, 0x7d4333, 0x9a5a3c, 0x6e3d2c, 0xa66a46, 0x8a5a48,
].map(hexLin);
export const FLAT_PALETTE = [0x5b5a55, 0x6d6a62, 0x4e4d4a, 0x75706a].map(hexLin);
export const INDUSTRIAL_PALETTE = [0x9b9b95, 0xa3a29c, 0x8e8f8a].map(hexLin);

/** Growable, non-indexed vertex buffer (Float32 per attribute group). */
export class GeomBuf {
  constructor(cap = 4096) {
    this.count = 0;
    this.cap = cap;
    this.data = new Float32Array(cap * FLOATS_PER_VERT);
  }

  reserve(extra) {
    const need = this.count + extra;
    if (need <= this.cap) return;
    let cap = this.cap * 2;
    while (cap < need) cap *= 2;
    const next = new Float32Array(cap * FLOATS_PER_VERT);
    next.set(this.data.subarray(0, this.count * FLOATS_PER_VERT));
    this.data = next;
    this.cap = cap;
  }

  push(x, y, z, nx, ny, nz, u, v, cx, cz, seed, code, r, g, b) {
    if (this.count >= this.cap) this.reserve(1);
    const o = this.count * FLOATS_PER_VERT;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = nx; d[o + 4] = ny; d[o + 5] = nz;
    d[o + 6] = u; d[o + 7] = v;
    d[o + 8] = cx; d[o + 9] = cz; d[o + 10] = seed; d[o + 11] = code;
    d[o + 12] = r; d[o + 13] = g; d[o + 14] = b;
    this.count++;
  }
}

/**
 * Per-building eave lift in metres (0.12..0.47). OSM footprints overlap in
 * about a quarter of cases (building parts, stacked relations), and two roofs
 * at exactly the same height z-fight. A stable hash-based lift separates them
 * without a visible step.
 */
export function eaveLift(rec) {
  return 0.12 + 0.35 * hash01(rec.colorSeed & 255, Math.round(rec.cx * 10), Math.round(rec.cz * 10) + 3);
}

/** Footprint analysis shared by roof planning and emission. */
export function analyseFootprint(pts) {
  const area = Math.abs(polygonArea(pts));
  const rect = minAreaRect(pts);
  const rectangularity = rect.rectArea > 0 ? Math.min(1, area / rect.rectArea) : 0;
  return { area, rect, rectangularity };
}

// Triangle emission with winding forced to agree with `want` (a wanted normal),
// or pointing up when want is null (roofs). `a,b,c` are [x,y,z,u,v].
function emitTri(out, a, b, c, want, cx, cz, seed, code, col) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  let p = b, q = c;
  if (want) {
    if (nx * want[0] + ny * want[1] + nz * want[2] < 0) { p = c; q = b; nx = -nx; ny = -ny; nz = -nz; }
  } else if (ny < 0) {
    p = c; q = b; nx = -nx; ny = -ny; nz = -nz;
  }
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-12)) return;
  let fx = nx / len, fy = ny / len, fz = nz / len;
  if (want) { fx = want[0]; fy = want[1]; fz = want[2]; }
  out.reserve(3);
  for (const v of [a, p, q]) {
    out.push(v[0], v[1], v[2], fx, fy, fz, v[3], v[4], cx, cz, seed, code, col[0], col[1], col[2]);
  }
}

/** Height field above the eave for the planned pitched roof. */
function makeRise(plan, an) {
  const tanP = Math.tan(plan.pitch);
  if (plan.shape === 'gable') {
    const r = an.rect;
    return (x, z) => {
      const t = (x - r.cx) * r.ax + (z - r.cz) * r.az;
      return tanP * Math.max(0, r.halfW - Math.abs(t));
    };
  }
  // hip: exact for equal-pitch hips, approximated elsewhere
  return (x, z, inside, pts) => (inside ? tanP * distanceToBoundary(x, z, pts) : 0);
}

/**
 * Emit walls and roof of one footprint into `out`.
 * @param {(x:number,z:number)=>number} ground terrain height in metres
 * @returns {boolean} false when the building was skipped (deep water)
 */
export function emitBuilding(out, rec, an, plan, ground) {
  const pts = rec.pts;
  const n = pts.length >> 1;
  const seedCol = rec.colorSeed & 255;
  const cx = rec.cx, cz = rec.cz;
  const kind = rec.kind & 7;
  const isFlat = plan.shape === 'flat';
  const isIndustrialLarge = kind === 2 && an.area >= 400;

  const g = new Float64Array(n);
  let gMin = Infinity, gMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const y = ground(pts[2 * i], pts[2 * i + 1]);
    g[i] = y;
    if (y < gMin) gMin = y;
    if (y > gMax) gMax = y;
  }
  if (!(gMin >= MIN_GROUND_M) || !Number.isFinite(gMax)) return false;

  const eaveBase = gMax;
  const topY = eaveBase + Math.max(rec.h, 2.5) + eaveLift(rec);
  const lowY = rec.minH > 0 ? eaveBase + rec.minH : null;
  const rise = isFlat ? null : makeRise(plan, an);
  const hipShape = plan.shape === 'hip';
  const wallCol = WALL_PALETTE[seedCol % WALL_PALETTE.length];
  let roofCol;
  if (isFlat) {
    roofCol = isIndustrialLarge
      ? INDUSTRIAL_PALETTE[seedCol % INDUSTRIAL_PALETTE.length]
      : FLAT_PALETTE[seedCol % FLAT_PALETTE.length];
  } else {
    roofCol = TILE_PALETTE[seedCol % TILE_PALETTE.length];
  }

  // Walls. Top height per sample = eave + roof rise on the boundary (0 for hips).
  const wallTop = (x, z) => topY + (isFlat ? plan.parapet : hipShape ? 0 : rise(x, z, true, pts));
  let runU = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = pts[2 * i], az = pts[2 * i + 1];
    const bx = pts[2 * j], bz = pts[2 * j + 1];
    const L = Math.hypot(bx - ax, bz - az);
    if (!(L > 0.05)) continue;
    const segSize = plan.shape === 'gable' ? WALL_SEG_GABLE_M : WALL_SEG_M;
    const segs = Math.max(1, Math.ceil(L / segSize));
    const nx = (bz - az) / L;
    const nz = -(bx - ax) / L;
    const want = [nx, 0, nz];
    let prev = null;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const gy = s === 0 ? g[i] : s === segs ? g[j] : ground(x, z);
      const yb = lowY !== null ? lowY : gy - SKIRT_M;
      const yt = wallTop(x, z);
      const u = runU + t * L;
      const cur = { b: [x, yb, z, u, yb - gy], t: [x, yt, z, u, yt - gy] };
      if (prev) {
        emitTri(out, prev.b, prev.t, cur.t, want, cx, cz, seedCol, kind, wallCol);
        emitTri(out, prev.b, cur.t, cur.b, want, cx, cz, seedCol, kind, wallCol);
      }
      prev = cur;
    }
    runU += L;
  }

  // Roof cap.
  const roofCode = kind + 8 + (isFlat ? 16 : 0);
  if (isFlat) {
    const tris = earcut(pts);
    for (let k = 0; k < tris.length; k += 3) {
      const v = [0, 1, 2].map((e) => {
        const idx = tris[k + e];
        const x = pts[2 * idx], z = pts[2 * idx + 1];
        return [x, topY, z, x - cx, z - cz];
      });
      emitTri(out, v[0], v[1], v[2], [0, 1, 0], cx, cz, seedCol, roofCode, roofCol);
    }
    return true;
  }

  // True rectangles get an exact analytic gable or hip (a handful of faces).
  if (an.rectangularity >= RECT_ANALYTIC_MIN && plan.shape !== 'flat') {
    emitRectRoof(out, an.rect, plan, topY, cx, cz, seedCol, roofCode, roofCol);
    return true;
  }

  // Other pitched outlines: offset the footprint outward (overhang),
  // triangulate, subdivide and sample the height field.
  let poly = offsetPolygon(pts, OVERHANG_M);
  let tris = earcut(poly);
  if (!validTriangulation(poly, tris)) {
    poly = Float64Array.from(pts);
    tris = earcut(poly);
  }
  const verts = Array.from(poly);
  tris = subdivideTriangles(verts, tris, ROOF_SEG_M, ROOF_MAX_PASSES, ROOF_MAX_TRIS);
  const vcount = verts.length >> 1;
  const H = new Float64Array(vcount);
  for (let v = 0; v < vcount; v++) {
    const x = verts[2 * v], z = verts[2 * v + 1];
    const inside = pointInPolygon(x, z, pts);
    H[v] = topY + rise(x, z, inside, pts);
  }
  for (let k = 0; k < tris.length; k += 3) {
    const v = [tris[k], tris[k + 1], tris[k + 2]].map((idx) => {
      const x = verts[2 * idx], z = verts[2 * idx + 1];
      return [x, H[idx], z, x - cx, z - cz];
    });
    emitTri(out, v[0], v[1], v[2], null, cx, cz, seedCol, roofCode, roofCol);
  }
  return true;
}

/**
 * Exact gable or hip over an oriented rectangle (OBB), with the 0.3 m overhang.
 * Gable: two slope quads meeting at a ridge along the long axis; the gable
 * ends are the walls (their top follows the same rise). Hip: two long-side
 * trapezoids plus two end triangles (a pyramid when the box is square).
 */
function emitRectRoof(out, rect, plan, topY, cx, cz, seedCol, roofCode, roofCol) {
  const tanP = Math.tan(plan.pitch);
  const L0 = rect.halfL, W0 = rect.halfW;
  const L = L0 + OVERHANG_M, W = W0 + OVERHANG_M;
  const hR = topY + W0 * tanP;
  const P = (s, t, y) => {
    const x = rect.cx + rect.rx * s + rect.ax * t;
    const z = rect.cz + rect.rz * s + rect.az * t;
    return [x, y, z, x - cx, z - cz];
  };
  const quad = (a, b, c, d) => {
    emitTri(out, a, b, c, null, cx, cz, seedCol, roofCode, roofCol);
    emitTri(out, a, c, d, null, cx, cz, seedCol, roofCode, roofCol);
  };
  const tri = (a, b, c) => emitTri(out, a, b, c, null, cx, cz, seedCol, roofCode, roofCol);
  if (plan.shape === 'gable') {
    quad(P(-L, -W, topY), P(L, -W, topY), P(L, 0, hR), P(-L, 0, hR));
    quad(P(L, W, topY), P(-L, W, topY), P(-L, 0, hR), P(L, 0, hR));
    return;
  }
  // hip
  if (L0 - W0 < 0.05) {
    const apex = P(0, 0, hR);
    tri(P(-L, -W, topY), P(L, -W, topY), apex);
    tri(P(L, -W, topY), P(L, W, topY), apex);
    tri(P(L, W, topY), P(-L, W, topY), apex);
    tri(P(-L, W, topY), P(-L, -W, topY), apex);
    return;
  }
  const r1 = P(-(L0 - W0), 0, hR);
  const r2 = P(L0 - W0, 0, hR);
  quad(P(-L, -W, topY), P(L, -W, topY), r2, r1);
  quad(P(L, W, topY), P(-L, W, topY), r1, r2);
  tri(P(L, -W, topY), P(L, W, topY), r2);
  tri(P(-L, W, topY), P(-L, -W, topY), r1);
}

// The offset polygon can self-overlap in tight notches. Accept the earcut only
// when the triangle areas add up to the polygon area.
function validTriangulation(poly, tris) {
  if (tris.length < 3) return false;
  let sum = 0;
  for (let k = 0; k < tris.length; k += 3) {
    const a = tris[k], b = tris[k + 1], c = tris[k + 2];
    sum += 0.5 * Math.abs(
      (poly[2 * b] - poly[2 * a]) * (poly[2 * c + 1] - poly[2 * a + 1]) -
      (poly[2 * b + 1] - poly[2 * a + 1]) * (poly[2 * c] - poly[2 * a]),
    );
  }
  const want = Math.abs(polygonArea(poly));
  return want > 0 && Math.abs(sum - want) <= 0.02 * want;
}

/**
 * Build one tile's buildings into a GeomBuf.
 * @param {Array} records buildingsInTile() output
 * @param {{ground:(x:number,z:number)=>number, isSuppressed?:(cx:number,cz:number)=>boolean}} opts
 * @returns {{buf: GeomBuf, buildings: number, skipped: number}}
 */
export function buildTile(records, opts) {
  const buf = new GeomBuf(Math.max(1024, records.length * 96));
  let buildings = 0;
  let skipped = 0;
  const cand = [];
  for (const rec of records) {
    if (opts.isSuppressed && opts.isSuppressed(rec.cx, rec.cz)) { skipped++; continue; }
    if (rec.pts.length < 6 || !Number.isFinite(rec.h) || rec.h <= 0) { skipped++; continue; }
    const an = analyseFootprint(rec.pts);
    if (!(an.area >= MIN_AREA_M2)) { skipped++; continue; }
    cand.push({ rec, an });
  }
  const dropped = dropOverlapDuplicates(cand, opts.ground);
  for (let i = 0; i < cand.length; i++) {
    if (dropped[i]) { skipped++; continue; }
    const { rec, an } = cand[i];
    const plan = planRoof(rec, an);
    if (emitBuilding(buf, rec, an, plan, opts.ground)) buildings++;
    else skipped++;
  }
  return { buf, buildings, skipped };
}

/**
 * OSM footprints overlap in about a quarter of cases (stacked building parts,
 * duplicated outlines). Two overlapping roofs at nearly the same height
 * z-fight, so within a tile the smaller of any overlapping pair whose tops
 * are within 1 m is dropped. Pairs at clearly different heights keep both.
 * @returns {Uint8Array} 1 for each candidate index to drop
 */
export function dropOverlapDuplicates(cand, ground) {
  const n = cand.length;
  const dropped = new Uint8Array(n);
  if (n < 2) return dropped;
  const info = cand.map(({ rec, an }) => {
    const p = rec.pts;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < p.length; k += 2) {
      if (p[k] < minX) minX = p[k];
      if (p[k] > maxX) maxX = p[k];
      if (p[k + 1] < minZ) minZ = p[k + 1];
      if (p[k + 1] > maxZ) maxZ = p[k + 1];
    }
    return { minX, maxX, minZ, maxZ, area: an.area, top: ground(rec.cx, rec.cz) + rec.h };
  });
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => info[a].minX - info[b].minX);
  for (let a = 0; a < n; a++) {
    const i = order[a];
    if (dropped[i]) continue;
    const bi = info[i];
    for (let b = a + 1; b < n; b++) {
      const j = order[b];
      const bj = info[j];
      if (bj.minX > bi.maxX) break;
      if (dropped[j] || bj.minZ > bi.maxZ || bj.maxZ < bi.minZ) continue;
      if (Math.abs(bi.top - bj.top) >= 1.0) continue;
      if (!outlinesOverlap(cand[i].rec.pts, cand[j].rec.pts)) continue;
      if (bi.area >= bj.area) dropped[j] = 1;
      else { dropped[i] = 1; break; }
    }
  }
  return dropped;
}
