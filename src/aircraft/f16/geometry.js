// Solid, outward-wound procedural geometry builders for the F-16 airframe.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// Solid, properly outward-wound geometry builders
// ---------------------------------------------------------------------------

/**
 * Loft closed rings along Z (ordered from -Z nose toward +Z tail).
 * Produces OUTWARD-facing triangles (CCW from outside) with clean seam UVs.
 * Ring options: { z, rx, ry, y, flatBottom?, chine?, chineDrop?, topFlat?, rake? }
 * `rake` pulls the UPPER half of the ring forward (-Z), which builds the swept
 * "smiling" MCID inlet lip and the raked intake splitter.
 */
export function loftRings(rings, segments = 28, opts = {}) {
  const { capStart = false, capEnd = false } = opts;
  const cols = segments + 1; // duplicate seam vertex for crisp UVs
  const pos = [];
  const uv = [];
  const idx = [];

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const flatB = ring.flatBottom ?? 0.85;
    const chine = ring.chine ?? 0;
    const topFlat = ring.topFlat ?? 1.0;
    const rake = ring.rake ?? 0;
    const boxB = ring.boxB ?? 2;

    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      const t = u * Math.PI * 2;
      const ct = Math.cos(t);
      const st = Math.sin(t);

      // Blended wing-body chine flare near the horizontal midline (st ≈ 0).
      const chineBoost = chine > 0 ? chine * Math.pow(Math.max(0, 1 - Math.abs(st) * 2.1), 2) : 0;
      // boxB > 2 turns the lower half into a superellipse (flat belly, fuller
      // lower corners) without moving the keel or the waterline points.
      let cx = ct;
      let sy = st;
      if (st < 0 && boxB > 2) {
        const e = 2 / boxB;
        cx = Math.sign(ct) * Math.pow(Math.abs(ct), e);
        sy = -Math.pow(-st, e);
      }
      const x = cx * (ring.rx + chineBoost);
      const ryScale = st < 0 ? flatB : topFlat;
      // chineDrop lowers the chine blade toward the wing plane (LERX -> wing
      // LE), weighted like the flare itself so the rest of the ring is untouched.
      const y = ring.y + sy * ring.ry * ryScale
        - (chine > 0 && ring.chineDrop ? ring.chineDrop * (chineBoost / chine) : 0);
      const z = ring.z - rake * Math.max(0, st);

      pos.push(x, y, z);
      uv.push(u, r / (rings.length - 1));
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < segments; i++) {
      const a = r * cols + i;
      const b = r * cols + i + 1;
      const c = a + cols;
      const d = b + cols;
      // Outward winding: (b - a) x (c - a) = (+tangent) x (+Z) = outward radial!
      idx.push(a, b, c, b, d, c);
    }
  }

  if (capStart) {
    const ring = rings[0];
    const centerIdx = pos.length / 3;
    pos.push(0, ring.y, ring.z);
    uv.push(0.5, 0);
    for (let i = 0; i < segments; i++) {
      // Faces -Z
      idx.push(centerIdx, i + 1, i);
    }
  }

  if (capEnd) {
    const rLast = rings.length - 1;
    const ring = rings[rLast];
    const centerIdx = pos.length / 3;
    pos.push(0, ring.y, ring.z);
    uv.push(0.5, 1);
    const base = rLast * cols;
    for (let i = 0; i < segments; i++) {
      // Faces +Z
      idx.push(centerIdx, base + i, base + i + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Loft an open arch (e.g., bubble canopy or dorsal spine) along Z.
 * Angle runs from startAng to endAng in XY plane. Outward normals guaranteed.
 */
export function loftArch(rings, segments = 20, startAng = 0, endAng = Math.PI) {
  const cols = segments + 1;
  const pos = [];
  const uv = [];
  const idx = [];

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i <= segments; i++) {
      const f = i / segments;
      const t = startAng + f * (endAng - startAng);
      const x = Math.cos(t) * ring.rx;
      const y = ring.y + Math.sin(t) * ring.ry;
      pos.push(x, y, ring.z);
      uv.push(f, r / (rings.length - 1));
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < segments; i++) {
      const a = r * cols + i;
      const b = r * cols + i + 1;
      const c = a + cols;
      const d = b + cols;
      idx.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build a solid tapered airfoil-section surface (wing, stabilator, LERX, or
 * fin). Root and tip are defined by 3D leading-edge and trailing-edge points
 * plus thickness. `normalAxis` is 'y' for horizontal surfaces or 'x' for fins.
 */
export function createAirfoilSurface({
  rootLE, rootTE, tipLE, tipTE,
  rootThick, tipThick,
  normalAxis = 'y',
  camber = 0.05,
}) {
  // 8-point airfoil loop around chord (0 = LE, upper surface -> TE -> lower).
  const profile = [
    [0.00,  0.00],
    [0.10,  0.38 + camber],
    [0.32,  0.54 + camber],
    [0.65,  0.38 + camber * 0.5],
    [1.00,  0.00],
    [0.65, -0.32 + camber * 0.2],
    [0.30, -0.44 + camber * 0.1],
    [0.10, -0.32],
  ];
  const n = profile.length;

  function sectionPoints(le, te, thick) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const [c, h] = profile[i];
      const px = le[0] + (te[0] - le[0]) * c;
      const py = le[1] + (te[1] - le[1]) * c;
      const pz = le[2] + (te[2] - le[2]) * c;
      const off = h * thick;
      if (normalAxis === 'y') pts.push([px, py + off, pz]);
      else pts.push([px + off, py, pz]);
    }
    return pts;
  }

  const rootPts = sectionPoints(rootLE, rootTE, rootThick);
  const tipPts = sectionPoints(tipLE, tipTE, tipThick);

  const rMid = [
    (rootLE[0] + rootTE[0]) * 0.5,
    (rootLE[1] + rootTE[1]) * 0.5,
    (rootLE[2] + rootTE[2]) * 0.5,
  ];
  const tMid = [
    (tipLE[0] + tipTE[0]) * 0.5,
    (tipLE[1] + tipTE[1]) * 0.5,
    (tipLE[2] + tipTE[2]) * 0.5,
  ];
  const span = [tMid[0] - rMid[0], tMid[1] - rMid[1], tMid[2] - rMid[2]];
  const chord = [rootTE[0] - rootLE[0], rootTE[1] - rootLE[1], rootTE[2] - rootLE[2]];
  const up = normalAxis === 'y' ? [0, 1, 0] : [1, 0, 0];
  const cx = chord[1] * up[2] - chord[2] * up[1];
  const cy = chord[2] * up[0] - chord[0] * up[2];
  const cz = chord[0] * up[1] - chord[1] * up[0];
  const flip = (cx * span[0] + cy * span[1] + cz * span[2]) < 0;

  const pos = [];
  const uv = [];
  const idx = [];

  for (let i = 0; i < n; i++) {
    pos.push(...rootPts[i]);
    uv.push(profile[i][0], 0);
  }
  for (let i = 0; i < n; i++) {
    pos.push(...tipPts[i]);
    uv.push(profile[i][0], 1);
  }

  for (let i = 0; i < n; i++) {
    const ni = (i + 1) % n;
    const a = i;
    const b = ni;
    const c = n + i;
    const d = n + ni;
    if (!flip) idx.push(a, c, b, b, c, d);
    else idx.push(a, b, c, b, d, c);
  }

  const rootCenter = pos.length / 3;
  pos.push(...rMid);
  uv.push(0.5, 0);
  for (let i = 0; i < n; i++) {
    const ni = (i + 1) % n;
    if (!flip) idx.push(rootCenter, i, ni);
    else idx.push(rootCenter, ni, i);
  }

  const tipCenter = pos.length / 3;
  pos.push(...tMid);
  uv.push(0.5, 1);
  for (let i = 0; i < n; i++) {
    const ni = (i + 1) % n;
    if (!flip) idx.push(tipCenter, n + ni, n + i);
    else idx.push(tipCenter, n + i, n + ni);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// The same piecewise-linear aerofoil as createAirfoilSurface, as two curves.
const airfoilUpper = (camber) => [[0, 0], [0.10, 0.38 + camber], [0.32, 0.54 + camber], [0.65, 0.38 + camber * 0.5], [1, 0]];
const airfoilLower = (camber) => [[0, 0], [0.10, -0.32], [0.30, -0.44 + camber * 0.1], [0.65, -0.32 + camber * 0.2], [1, 0]];
function curveAt(pts, c) {
  if (c <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (c <= pts[i][0]) {
      const t = (c - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t;
    }
  }
  return pts[pts.length - 1][1];
}

/**
 * A closed solid cut out of an aerofoil surface (same surface definition as
 * createAirfoilSurface): the span slice s0..s1 (0 = root, 1 = tip) and, at each
 * end, the chord slice c = [c0, c1] (0 = LE, 1 = TE). Used to carve control
 * surfaces (rudder, flaperons, LEFs) out of the fin / wing so they are the
 * surface's own section: same thickness, flush skin, flat hinge faces.
 * `panels` is a list of { s0, s1, cA: [c0, c1], cB: [c0, c1] }; all are merged
 * into one geometry. `origin` is subtracted (pivot-local geometry).
 */
export function createAirfoilPanels({
  rootLE, rootTE, tipLE, tipTE, rootThick, tipThick,
  normalAxis = 'y', camber = 0.05, origin = [0, 0, 0],
}, panels) {
  const up = airfoilUpper(camber);
  const lo = airfoilLower(camber);
  const nrm = normalAxis === 'y' ? [0, 1, 0] : [1, 0, 0];
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const pos = [];
  const uv = [];
  const idx = [];
  const point = (s, c, curve) => {
    const le = lerp3(rootLE, tipLE, s);
    const te = lerp3(rootTE, tipTE, s);
    const p = lerp3(le, te, c);
    const off = (curve ? curveAt(curve, c) : 0) * (rootThick + (tipThick - rootThick) * s);
    pos.push(p[0] + nrm[0] * off - origin[0], p[1] + nrm[1] * off - origin[1], p[2] + nrm[2] * off - origin[2]);
    uv.push(c, s);
    return pos.length / 3 - 1;
  };
  const V = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  // Add a triangle wound so its normal points along `want`.
  const tri = (a, b, c, want) => {
    const A = V(a), B = V(b), C = V(c);
    const e1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const e2 = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  };
  const neg = (v) => [-v[0], -v[1], -v[2]];
  const chordDir = [rootTE[0] - rootLE[0], rootTE[1] - rootLE[1], rootTE[2] - rootLE[2]];
  const rMid = lerp3(rootLE, rootTE, 0.5);
  const tMid = lerp3(tipLE, tipTE, 0.5);
  const spanDir = [tMid[0] - rMid[0], tMid[1] - rMid[1], tMid[2] - rMid[2]];

  for (const { s0, s1, cA, cB } of panels) {
    // Shared parameter samples so both ends carry every profile breakpoint.
    const samples = (curve) => {
      const us = new Set([0, 1]);
      for (const [c0, c1] of [cA, cB]) {
        for (const [bc] of curve) if (bc > c0 + 1e-6 && bc < c1 - 1e-6) us.add((bc - c0) / (c1 - c0));
      }
      return [...us].sort((a, b) => a - b);
    };
    const strip = (curve, want) => {
      const us = samples(curve);
      const a = us.map((u) => point(s0, cA[0] + (cA[1] - cA[0]) * u, curve));
      const b = us.map((u) => point(s1, cB[0] + (cB[1] - cB[0]) * u, curve));
      for (let i = 0; i < us.length - 1; i++) {
        tri(a[i], a[i + 1], b[i], want);
        tri(a[i + 1], b[i + 1], b[i], want);
      }
    };
    strip(up, nrm);
    strip(lo, neg(nrm));
    // Flat faces on the chordwise cuts (hinge faces).
    const cut = (k, want) => {
      const a = point(s0, cA[k], up), b = point(s0, cA[k], lo), c = point(s1, cB[k], up), d = point(s1, cB[k], lo);
      tri(a, b, c, want);
      tri(b, d, c, want);
    };
    if (cA[0] > 1e-6 || cB[0] > 1e-6) cut(0, neg(chordDir));
    if (cA[1] < 1 - 1e-6 || cB[1] < 1 - 1e-6) cut(1, chordDir);
    // End caps.
    const cap = (s, cr, want) => {
      const loop = [];
      for (const u of samples(up)) loop.push(point(s, cr[0] + (cr[1] - cr[0]) * u, up));
      for (const u of samples(lo).reverse()) loop.push(point(s, cr[0] + (cr[1] - cr[0]) * u, lo));
      const centre = point(s, (cr[0] + cr[1]) / 2, null);
      for (let i = 0; i < loop.length; i++) tri(centre, loop[i], loop[(i + 1) % loop.length], want);
    };
    cap(s0, cA, neg(spanDir));
    cap(s1, cB, spanDir);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Thin two-sided dark strip p0 -> p1, `half` wide along `dir`: a hinge-gap filler. */
export function hingeStripGeometry(p0, p1, dir, half) {
  const pos = [];
  for (const p of [p0, p1]) {
    for (const k of [-1, 1]) pos.push(p[0] + dir[0] * half * k, p[1] + dir[1] * half * k, p[2] + dir[2] * half * k);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(8), 2));
  geo.setIndex([0, 1, 2, 1, 3, 2, 0, 2, 1, 1, 2, 3]);
  geo.computeVertexNormals();
  return geo;
}

/**
 * One merged ring of overlapping nozzle petals (a single draw call per ring).
 * Supports a multi-station convergent-divergent profile and an alternating
 * radial feather so the individual carbon-composite flaps read in silhouette.
 * Built around the local origin so scaling the mesh radially constricts / flares
 * the iris.
 */
export function nozzleRingGeometry({ stations, count = 16, feather = 0.012, overlap = 1.16 }) {
  const pos = [];
  const idx = [];
  const step = (Math.PI * 2) / count;
  const half = (step * overlap) * 0.5;
  for (let i = 0; i < count; i++) {
    const a = i * step;
    const rf = 1 + (i % 2 === 0 ? feather : -feather);
    for (let s = 0; s < stations.length - 1; s++) {
      const [z0, r0] = stations[s];
      const [z1, r1] = stations[s + 1];
      const base = pos.length / 3;
      pos.push(Math.cos(a - half) * r0 * rf, Math.sin(a - half) * r0 * rf, z0);
      pos.push(Math.cos(a + half) * r0 * rf, Math.sin(a + half) * r0 * rf, z0);
      pos.push(Math.cos(a + half) * r1 * rf, Math.sin(a + half) * r1 * rf, z1);
      pos.push(Math.cos(a - half) * r1 * rf, Math.sin(a - half) * r1 * rf, z1);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Batching helpers: keep the draw-call / mesh budget low while the part count
// grows. Parts are { geo, mat, matrix? }; geometries are cloned, baked into the
// part matrix and reduced to position/normal/uv so any builder can be merged.
// ---------------------------------------------------------------------------
function normalizeGeo(geo, matrix) {
  let g = geo.index ? geo.clone() : geo.clone();
  if (matrix) g.applyMatrix4(matrix);
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  }
  if (!g.index) {
    const n = g.attributes.position.count;
    const idx = new (n > 65535 ? Uint32Array : Uint16Array)(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  g.morphAttributes = {};
  return g;
}

/**
 * Merge parts into ONE mesh (one geometry group per material). Returns a Mesh
 * whose material is a single material or an array.
 */
export function mergeParts(parts, name = '') {
  const byMat = new Map();
  for (const p of parts) {
    if (!byMat.has(p.mat)) byMat.set(p.mat, []);
    byMat.get(p.mat).push(normalizeGeo(p.geo, p.matrix));
  }
  const mats = [...byMat.keys()];
  const geos = mats.map((m) => mergeGeometries(byMat.get(m), false));
  const geo = geos.length === 1 ? geos[0] : mergeGeometries(geos, true);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, mats.length === 1 ? mats[0] : mats);
  mesh.name = name;
  return mesh;
}

/** Part descriptor with a TRS matrix (rotation as Euler XYZ). */
export function part(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
  return { geo, mat, matrix: m };
}

/**
 * Collapse every static, opaque, unnamed Mesh that is a DIRECT child of
 * `group` into one mesh per material. Animated pivots, named meshes (tests
 * and the cockpit look them up), transparent/additive effects and sprites are
 * left untouched.
 */
export function mergeStaticChildren(group, keep = new Set()) {
  const byMat = new Map();
  const victims = [];
  for (const o of group.children) {
    if (!o.isMesh || o.name || keep.has(o) || Array.isArray(o.material)) continue;
    const m = o.material;
    if (!m || m.transparent || m.blending === THREE.AdditiveBlending) continue;
    o.updateMatrix();
    if (!byMat.has(m)) byMat.set(m, []);
    byMat.get(m).push({ geo: o.geometry, mat: m, matrix: o.matrix.clone() });
    victims.push(o);
  }
  for (const o of victims) group.remove(o);
  for (const [m, parts] of byMat) {
    const mesh = mergeParts(parts);
    mesh.name = '';
    mesh.userData.merged = true;
    group.add(mesh);
    void m;
  }
}
