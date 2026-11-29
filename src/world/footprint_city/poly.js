// Planar polygon helpers for footprint extrusion (pure JS, Node-safe).
// Footprints are flat Float32Array [x0,z0,x1,z1,...] in world metres, CCW
// (positive shoelace area), without a repeated closing vertex.

/** Signed shoelace area in the x/z plane (positive for CCW). */
export function polygonArea(pts) {
  const n = pts.length >> 1;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += pts[2 * i] * pts[2 * j + 1] - pts[2 * j] * pts[2 * i + 1];
  }
  return 0.5 * a;
}

/**
 * Minimum-area bounding rectangle. Tries every edge direction and keeps the
 * tightest box. The ridge runs along the longer side.
 * @returns {{cx:number,cz:number,rx:number,rz:number,ax:number,az:number,
 *   halfL:number,halfW:number,rectArea:number}}
 *   (rx,rz) = unit long axis, (ax,az) = unit across axis,
 *   halfL = half length along (rx,rz), halfW = half width along (ax,az).
 */
export function minAreaRect(pts) {
  const n = pts.length >> 1;
  let best = null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    let ex = pts[2 * j] - pts[2 * i];
    let ez = pts[2 * j + 1] - pts[2 * i + 1];
    const el = Math.hypot(ex, ez);
    if (!(el > 1e-9)) continue;
    ex /= el;
    ez /= el;
    // u = edge direction, w = its left normal in the x/z plane.
    const wx = -ez;
    const wz = ex;
    let sMin = Infinity, sMax = -Infinity, tMin = Infinity, tMax = -Infinity;
    for (let k = 0; k < n; k++) {
      const x = pts[2 * k];
      const z = pts[2 * k + 1];
      const s = x * ex + z * ez;
      const t = x * wx + z * wz;
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
    }
    const area = (sMax - sMin) * (tMax - tMin);
    if (!best || area < best.rectArea) {
      const sMid = 0.5 * (sMin + sMax);
      const tMid = 0.5 * (tMin + tMax);
      const cx = ex * sMid + wx * tMid;
      const cz = ez * sMid + wz * tMid;
      const halfS = 0.5 * (sMax - sMin);
      const halfT = 0.5 * (tMax - tMin);
      // Ridge along the longer box side.
      if (halfS >= halfT) {
        best = { cx, cz, rx: ex, rz: ez, ax: wx, az: wz, halfL: halfS, halfW: halfT, rectArea: area };
      } else {
        best = { cx, cz, rx: wx, rz: wz, ax: -ex, az: -ez, halfL: halfT, halfW: halfS, rectArea: area };
      }
    }
  }
  return best || { cx: 0, cz: 0, rx: 1, rz: 0, ax: 0, az: 1, halfL: 0, halfW: 0, rectArea: 0 };
}

/** Even-odd point-in-polygon test. */
export function pointInPolygon(x, z, pts) {
  const n = pts.length >> 1;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[2 * i], zi = pts[2 * i + 1];
    const xj = pts[2 * j], zj = pts[2 * j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Unsigned distance from (x,z) to the polygon boundary. */
export function distanceToBoundary(x, z, pts) {
  const n = pts.length >> 1;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = pts[2 * i], az = pts[2 * i + 1];
    const bx = pts[2 * j], bz = pts[2 * j + 1];
    const ex = bx - ax, ez = bz - az;
    const l2 = ex * ex + ez * ez;
    let t = l2 > 0 ? ((x - ax) * ex + (z - az) * ez) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + ex * t - x, pz = az + ez * t - z;
    const d2 = px * px + pz * pz;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/**
 * True when two outlines share plan area: a proper edge crossing (touching
 * walls do not count) or one outline's vertex inside the other.
 */
export function outlinesOverlap(a, b) {
  const na = a.length >> 1, nb = b.length >> 1;
  const orient = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const tol = 0.05;
  for (let i = 0; i < na; i++) {
    const i2 = (i + 1) % na;
    const px = a[2 * i], pz = a[2 * i + 1], qx = a[2 * i2], qz = a[2 * i2 + 1];
    for (let j = 0; j < nb; j++) {
      const j2 = (j + 1) % nb;
      const rx = b[2 * j], rz = b[2 * j + 1], sx = b[2 * j2], sz = b[2 * j2 + 1];
      const d1 = orient(rx, rz, sx, sz, px, pz);
      const d2 = orient(rx, rz, sx, sz, qx, qz);
      const d3 = orient(px, pz, qx, qz, rx, rz);
      const d4 = orient(px, pz, qx, qz, sx, sz);
      if (((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol)) &&
          ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol))) return true;
    }
  }
  return pointInPolygon(a[0], a[1], b) || pointInPolygon(b[0], b[1], a);
}

/**
 * Miter offset of a CCW polygon by `d` metres outward (d > 0 grows it).
 * Returns a new Float64Array [x,z,...]. Miter length is clamped so sharp
 * spikes cannot throw a vertex far away.
 */
export function offsetPolygon(pts, d) {
  const n = pts.length >> 1;
  const out = new Float64Array(n * 2);
  // Outward unit normal of edge i -> i+1 for CCW winding is (ez, -ex).
  const nx = new Float64Array(n);
  const nz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ex = pts[2 * j] - pts[2 * i];
    const ez = pts[2 * j + 1] - pts[2 * i + 1];
    const l = Math.hypot(ex, ez) || 1;
    nx[i] = ez / l;
    nz[i] = -ex / l;
  }
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n;
    let mx = nx[p] + nx[i];
    let mz = nz[p] + nz[i];
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-9) {
      mx = nx[i];
      mz = nz[i];
    } else {
      mx /= ml;
      mz /= ml;
    }
    const cosHalf = Math.max(0.5, mx * nx[i] + mz * nz[i]);
    const len = Math.min(d / cosHalf, 2.5 * d);
    out[2 * i] = pts[2 * i] + mx * len;
    out[2 * i + 1] = pts[2 * i + 1] + mz * len;
  }
  return out;
}

/**
 * Ear-clipping triangulation of a simple polygon (CCW, n <= a few hundred).
 * Returns a flat array of vertex indices, three per triangle, in CCW order.
 * Degenerate leftovers are dropped rather than emitted as slivers.
 */
export function earcut(pts) {
  const n = pts.length >> 1;
  const tris = [];
  if (n < 3) return tris;
  const idx = [];
  for (let i = 0; i < n; i++) idx.push(i);
  const cross = (a, b, c) =>
    (pts[2 * b] - pts[2 * a]) * (pts[2 * c + 1] - pts[2 * a + 1]) -
    (pts[2 * b + 1] - pts[2 * a + 1]) * (pts[2 * c] - pts[2 * a]);
  let guard = 0;
  while (idx.length > 3 && guard++ < 4 * n * n) {
    const m = idx.length;
    let clipped = false;
    for (let i = 0; i < m; i++) {
      const a = idx[(i - 1 + m) % m];
      const b = idx[i];
      const c = idx[(i + 1) % m];
      if (cross(a, b, c) <= 1e-10) continue; // reflex or flat corner
      let blocked = false;
      for (let k = 0; k < m && !blocked; k++) {
        const p = idx[k];
        if (p === a || p === b || p === c) continue;
        // Inclusive test: a vertex on the ear boundary blocks it.
        const c1 = cross(a, b, p), c2 = cross(b, c, p), c3 = cross(c, a, p);
        if (c1 >= -1e-10 && c2 >= -1e-10 && c3 >= -1e-10) blocked = true;
      }
      if (blocked) continue;
      tris.push(a, b, c);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // No convex ear: drop the most collinear vertex and keep going.
      let best = -1, bestAbs = Infinity;
      for (let i = 0; i < m; i++) {
        const v = Math.abs(cross(idx[(i - 1 + m) % m], idx[i], idx[(i + 1) % m]));
        if (v < bestAbs) { bestAbs = v; best = i; }
      }
      idx.splice(best, 1);
    }
  }
  if (idx.length === 3 && Math.abs(cross(idx[0], idx[1], idx[2])) > 1e-10) {
    tris.push(idx[0], idx[1], idx[2]);
  }
  return tris;
}

/**
 * Uniform 1->4 midpoint subdivision of a triangle mesh until every edge is at
 * most `maxEdge` metres, bounded by `maxPasses` and `maxTris`.
 * `verts` is a plain array [x,z,...] (mutated), `tris` a plain index array.
 * Returns the new triangle index array.
 */
export function subdivideTriangles(verts, tris, maxEdge, maxPasses, maxTris) {
  let cur = tris;
  for (let pass = 0; pass < maxPasses; pass++) {
    let long = false;
    for (let t = 0; t < cur.length && !long; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = cur[t + e], b = cur[t + ((e + 1) % 3)];
        const dx = verts[2 * a] - verts[2 * b];
        const dz = verts[2 * a + 1] - verts[2 * b + 1];
        if (dx * dx + dz * dz > maxEdge * maxEdge) { long = true; break; }
      }
    }
    if (!long || cur.length * 4 > maxTris * 3) break;
    const cache = new Map();
    const mid = (a, b) => {
      const key = a < b ? a * 65536 + b : b * 65536 + a;
      let m = cache.get(key);
      if (m === undefined) {
        m = verts.length >> 1;
        verts.push((verts[2 * a] + verts[2 * b]) * 0.5, (verts[2 * a + 1] + verts[2 * b + 1]) * 0.5);
        cache.set(key, m);
      }
      return m;
    };
    const next = [];
    for (let t = 0; t < cur.length; t += 3) {
      const a = cur[t], b = cur[t + 1], c = cur[t + 2];
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    cur = next;
  }
  return cur;
}
