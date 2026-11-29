// Footprint -> wall + roof triangles (pure JS, no THREE, Node-safe).
//
// Vertex layout written into GeomBuf (17 floats per vertex, non-indexed):
//   pos(3) nrm(3) uv(2: facade metres u along wall, v above local ground;
//   roofs: metres from centroid) bld(4: cx, cz, colorSeed, code) col(3, linear)
//   aux(2: walls: wall-top Y, 0; roofs: eave Y (wall top), ridge rise above it)
// code = kind + 8 * isRoof + 16 * isFlatRoof + 32 * isRidgeCap + 64 * isChimney.
//
// Walls: one quad per segment of every footprint edge (4 m on gables, 7 m
// otherwise), from ground-1 m (skirt, so nothing floats on slopes) up to the
// wall top. The wall top follows the roof height field, so gable ends fill
// themselves. Each building's eave sits 0.12-0.47 m higher by a stable hash
// (eaveLift), which separates roofs of overlapping footprints.
// Roofs: rectangles (r >= 0.95) get an exact analytic gable or hip over the
// OBB. Other pitched outlines use earcut of the footprint offset outward by
// OVERHANG_M, subdivided to about 3 m edges (at most 160 triangles), sampled
// with the height field of planRoof(). The overhang keeps falling below the
// wall top (eave overhang), so the roof edge sits OVERHANG_M * tan(pitch)
// lower than the wall top. Flat roofs use the footprint at eave height plus
// a 0.6 m parapet ring (the wall top).
// Pitched rectangles also get a ridge cap strip along the ridge and, on about
// a third of them, a brick chimney box on the slope.

import {
  distanceToBoundary, earcut, offsetPolygon, outlinesOverlap, pointInPolygon,
  polygonArea, subdivideTriangles,
} from './poly.js';
import { hash01, planRoof } from './roof_rules.js';
import {
  CONCRETE_PALETTE, FLAT_PALETTE, INDUSTRIAL_PALETTE, TILE_PALETTE, WALL_PALETTE,
  analyseFootprint, footprintAppearance,
} from './appearance.js';

export {
  CONCRETE_PALETTE, FLAT_PALETTE, INDUSTRIAL_PALETTE, TILE_PALETTE, WALL_PALETTE, analyseFootprint,
};

// Wall samples: gables need fine samples for the triangular ends; other walls
// have a constant top, so only terrain-following needs sampling.
export const WALL_SEG_GABLE_M = 4.0;
export const WALL_SEG_M = 7.0;
export const ROOF_SEG_M = 3.0;
// Footprints at least this rectangular get the analytic OBB roof.
export const RECT_ANALYTIC_MIN = 0.95;
export const SKIRT_M = 1.0;
// Eave overhang (0.4-0.6 m real roofs). The roof edge drops by OVERHANG_M * tan(pitch).
export const OVERHANG_M = 0.5;
export const MIN_AREA_M2 = 12;
export const MIN_GROUND_M = -2.2; // same deep-water rule as the box buildings
const ROOF_MAX_PASSES = 2;
const ROOF_MAX_TRIS = 160;
export const FLOATS_PER_VERT = 17;
export const CHIMNEY_CHANCE = 0.35;
export const WALL_NUDGE_MIN_M = 0.02;
export const WALL_NUDGE_RANGE_M = 0.08;
const RIDGE_HALF_M = 0.3;
const RIDGE_LIFT_M = 0.08;
const CHIMNEY_HALF_M = 0.28;
const CHIMNEY_BELOW_M = 0.9;
const CHIMNEY_ABOVE_M = 1.2;

export const CODE_ROOF = 8;
export const CODE_FLAT = 16;
export const CODE_RIDGE = 32;
export const CODE_CHIMNEY = 64;
/** Glazed (tall commercial) building: the spare bit above the chimney flag. */
export const CODE_GLASS = 128;

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const hexLin = (hex) => [
  srgbToLinear(((hex >> 16) & 255) / 255),
  srgbToLinear(((hex >> 8) & 255) / 255),
  srgbToLinear((hex & 255) / 255),
];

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

  push(x, y, z, nx, ny, nz, u, v, cx, cz, seed, code, r, g, b, ax, ay) {
    if (this.count >= this.cap) this.reserve(1);
    const o = this.count * FLOATS_PER_VERT;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = nx; d[o + 4] = ny; d[o + 5] = nz;
    d[o + 6] = u; d[o + 7] = v;
    d[o + 8] = cx; d[o + 9] = cz; d[o + 10] = seed; d[o + 11] = code;
    d[o + 12] = r; d[o + 13] = g; d[o + 14] = b;
    d[o + 15] = ax; d[o + 16] = ay;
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

const NO_AUX = [0, 0];

// Triangle emission with winding forced to agree with `want` (a wanted normal),
// or pointing up when want is null (roofs). `a,b,c` are [x,y,z,u,v(,ax,ay)];
// a vertex without its own aux takes `defAux`.
function emitTri(out, a, b, c, want, cx, cz, seed, code, col, defAux = NO_AUX) {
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
    const ax = v.length > 5 ? v[5] : defAux[0];
    const ay = v.length > 6 ? v[6] : defAux[1];
    out.push(v[0], v[1], v[2], fx, fy, fz, v[3], v[4], cx, cz, seed, code, col[0], col[1], col[2], ax, ay);
  }
}

/**
 * Height field above the wall top for the planned pitched roof. Inside the
 * footprint it rises to the ridge; outside it falls again, down to the eave
 * overhang (OVERHANG_M * tan) and no further.
 */
function makeRise(plan, an) {
  const tanP = Math.tan(plan.pitch);
  if (plan.shape === 'gable') {
    const r = an.rect;
    return (x, z) => {
      const t = (x - r.cx) * r.ax + (z - r.cz) * r.az;
      return tanP * Math.max(-OVERHANG_M, r.halfW - Math.abs(t));
    };
  }
  // hip: exact for equal-pitch hips, approximated elsewhere
  return (x, z, inside, pts) => {
    const d = distanceToBoundary(x, z, pts);
    return tanP * (inside ? d : -Math.min(d, OVERHANG_M));
  };
}

/** Point on the rectangle frame (s along the long axis, t across), at height y. */
function rectPt(rect, s, t, y, cx, cz) {
  const x = rect.cx + rect.rx * s + rect.ax * t;
  const z = rect.cz + rect.rz * s + rect.az * t;
  return [x, y, z, x - cx, z - cz];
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
  // Colours and glazing come from the shared appearance (box LOD reads the same).
  const app = footprintAppearance(rec, an);
  const kindCode = kind + (app.isGlass ? CODE_GLASS : 0);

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
  const wallCol = app.wallLinear;
  const roofCol = app.roofLinear;

  // Walls. Top height per sample = eave + roof rise on the boundary (0 for hips).
  const wallTop = (x, z) => topY + (isFlat ? plan.parapet
    : hipShape ? 0 : Math.max(0, rise(x, z, true, pts)));
  // Overlapping footprints put two walls on one plane; their depth then fights
  // (window grids differ per building). Nudge each building's facade outward by
  // a stable 2-10 cm, which separates the planes and is invisible.
  // Height is part of the hash: stacked parts share an outline and centroid.
  const wallNudge = WALL_NUDGE_MIN_M
    + WALL_NUDGE_RANGE_M * hash01(seedCol, Math.round(cx * 10) + 41, Math.round(cz * 10) + Math.round(rec.h * 10));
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
    const ox = nx * wallNudge, oz = nz * wallNudge;
    let prev = null;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const x = ax + (bx - ax) * t + ox;
      const z = az + (bz - az) * t + oz;
      const gy = s === 0 ? g[i] : s === segs ? g[j] : ground(x, z);
      const yb = lowY !== null ? lowY : gy - SKIRT_M;
      const yt = wallTop(x, z);
      const u = runU + t * L;
      const cur = { b: [x, yb, z, u, yb - gy, yt, 0], t: [x, yt, z, u, yt - gy, yt, 0] };
      if (prev) {
        emitTri(out, prev.b, prev.t, cur.t, want, cx, cz, seedCol, kindCode, wallCol);
        emitTri(out, prev.b, cur.t, cur.b, want, cx, cz, seedCol, kindCode, wallCol);
      }
      prev = cur;
    }
    runU += L;
  }

  // Roof cap.
  const roofCode = kindCode + CODE_ROOF + (isFlat ? CODE_FLAT : 0);
  if (isFlat) {
    const roofAux = [topY, 0];
    const tris = earcut(pts);
    for (let k = 0; k < tris.length; k += 3) {
      const v = [0, 1, 2].map((e) => {
        const idx = tris[k + e];
        const x = pts[2 * idx], z = pts[2 * idx + 1];
        return [x, topY, z, x - cx, z - cz];
      });
      emitTri(out, v[0], v[1], v[2], [0, 1, 0], cx, cz, seedCol, roofCode, roofCol, roofAux);
    }
    return true;
  }

  // True rectangles get an exact analytic gable or hip (a handful of faces).
  if (an.rectangularity >= RECT_ANALYTIC_MIN && plan.shape !== 'flat') {
    emitRectRoof(out, an.rect, plan, topY, cx, cz, seedCol, roofCode, roofCol, kind);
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
  let maxRise = 0;
  for (let v = 0; v < vcount; v++) {
    const x = verts[2 * v], z = verts[2 * v + 1];
    const inside = pointInPolygon(x, z, pts);
    H[v] = topY + rise(x, z, inside, pts);
    if (H[v] - topY > maxRise) maxRise = H[v] - topY;
  }
  const roofAux = [topY, maxRise];
  for (let k = 0; k < tris.length; k += 3) {
    const v = [tris[k], tris[k + 1], tris[k + 2]].map((idx) => {
      const x = verts[2 * idx], z = verts[2 * idx + 1];
      return [x, H[idx], z, x - cx, z - cz];
    });
    emitTri(out, v[0], v[1], v[2], null, cx, cz, seedCol, roofCode, roofCol, roofAux);
  }
  return true;
}

/**
 * Exact gable or hip over an oriented rectangle (OBB), with the eave overhang.
 * Gable: two slope quads meeting at a ridge along the long axis; the gable
 * ends are the walls (their top follows the same rise). Hip: two long-side
 * trapezoids plus two end triangles (a pyramid when the box is square).
 * Adds a ridge cap strip, and a chimney on about a third of the houses.
 */
function emitRectRoof(out, rect, plan, topY, cx, cz, seedCol, roofCode, roofCol, kind) {
  const tanP = Math.tan(plan.pitch);
  const L0 = rect.halfL, W0 = rect.halfW;
  const L = L0 + OVERHANG_M, W = W0 + OVERHANG_M;
  const ey = topY - OVERHANG_M * tanP; // eave overhang drops below the wall top
  const hR = topY + W0 * tanP;
  const maxRise = W0 * tanP;
  const roofAux = [topY, maxRise];
  const P = (s, t, y) => rectPt(rect, s, t, y, cx, cz);
  const tri = (a, b, c) => emitTri(out, a, b, c, null, cx, cz, seedCol, roofCode, roofCol, roofAux);
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  const capCol = roofCol.map((c) => c * 0.8);
  const capCode = roofCode + CODE_RIDGE;
  const cap = (a, b, c) => emitTri(out, a, b, c, null, cx, cz, seedCol, capCode, capCol, roofAux);
  const ridgeY = hR + RIDGE_LIFT_M;
  if (plan.shape === 'gable') {
    quad(P(-L, -W, ey), P(L, -W, ey), P(L, 0, hR), P(-L, 0, hR));
    quad(P(L, W, ey), P(-L, W, ey), P(-L, 0, hR), P(L, 0, hR));
    const a = P(-L, -RIDGE_HALF_M, ridgeY), b = P(L, -RIDGE_HALF_M, ridgeY);
    const c = P(L, RIDGE_HALF_M, ridgeY), d = P(-L, RIDGE_HALF_M, ridgeY);
    cap(a, b, c); cap(a, c, d);
  } else {
    // hip
    if (L0 - W0 < 0.05) {
      const apex = P(0, 0, hR);
      tri(P(-L, -W, ey), P(L, -W, ey), apex);
      tri(P(L, -W, ey), P(L, W, ey), apex);
      tri(P(L, W, ey), P(-L, W, ey), apex);
      tri(P(-L, W, ey), P(-L, -W, ey), apex);
    } else {
      const r1 = P(-(L0 - W0), 0, hR);
      const r2 = P(L0 - W0, 0, hR);
      quad(P(-L, -W, ey), P(L, -W, ey), r2, r1);
      quad(P(L, W, ey), P(-L, W, ey), r1, r2);
      tri(P(L, -W, ey), P(L, W, ey), r2);
      tri(P(-L, W, ey), P(-L, -W, ey), r1);
      const ra = P(-(L0 - W0), -RIDGE_HALF_M, ridgeY), rb = P(L0 - W0, -RIDGE_HALF_M, ridgeY);
      const rc = P(L0 - W0, RIDGE_HALF_M, ridgeY), rd = P(-(L0 - W0), RIDGE_HALF_M, ridgeY);
      cap(ra, rb, rc); cap(ra, rc, rd);
    }
  }

  // Chimney: a brick box standing on the slope, about a third of the houses.
  const h = hash01(seedCol, Math.round(cx * 10), Math.round(cz * 10) + 17);
  if (h < CHIMNEY_CHANCE && W0 >= 3.0 && kind !== 2 && kind !== 5) {
    const sSign = hash01(seedCol, 23, Math.round(cz)) < 0.5 ? -1 : 1;
    const tSign = hash01(seedCol, 29, Math.round(cx)) < 0.5 ? -1 : 1;
    const s = sSign * Math.max(0, Math.min(0.3 * L0, L0 - 0.7));
    const t = tSign * 0.42 * W0;
    const roofY = topY + tanP * (plan.shape === 'hip' ? Math.min(W0 - Math.abs(t), L0 - Math.abs(s)) : W0 - Math.abs(t));
    emitChimney(out, rect, s, t, roofY, cx, cz, seedCol, kind + (roofCode & CODE_GLASS), roofCol);
  }
}

/** Small box chimney (four sides and a top) centred at (s, t) on the rect frame. */
function emitChimney(out, rect, s, t, roofY, cx, cz, seedCol, kind, roofCol) {
  const hs = CHIMNEY_HALF_M;
  const y0 = roofY - CHIMNEY_BELOW_M, y1 = roofY + CHIMNEY_ABOVE_M;
  const code = kind + CODE_CHIMNEY;
  const col = [roofCol[0] * 1.25, roofCol[1] * 1.25, roofCol[2] * 1.25];
  const face = (sa, ta, sb, tb, ns, nt) => {
    // outward world normal of the face with frame normal (ns, nt)
    const want = [rect.rx * ns + rect.ax * nt, 0, rect.rz * ns + rect.az * nt];
    const a = P2(sa, ta, y0), b = P2(sb, tb, y0), c = P2(sb, tb, y1), d = P2(sa, ta, y1);
    emitTri(out, a, b, c, want, cx, cz, seedCol, code, col, NO_AUX);
    emitTri(out, a, c, d, want, cx, cz, seedCol, code, col, NO_AUX);
  };
  const P2 = (ss, tt, y) => rectPt(rect, s + ss, t + tt, y, cx, cz);
  face(hs, -hs, hs, hs, 1, 0);
  face(-hs, hs, -hs, -hs, -1, 0);
  face(-hs, hs, hs, hs, 0, 1);
  face(hs, -hs, -hs, -hs, 0, -1);
  const a = P2(-hs, -hs, y1), b = P2(hs, -hs, y1), c = P2(hs, hs, y1), d = P2(-hs, hs, y1);
  emitTri(out, a, b, c, [0, 1, 0], cx, cz, seedCol, code, col, NO_AUX);
  emitTri(out, a, c, d, [0, 1, 0], cx, cz, seedCol, code, col, NO_AUX);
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
