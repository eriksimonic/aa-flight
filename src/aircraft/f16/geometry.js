// Solid, outward-wound procedural geometry builders for the F-16 airframe.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// Solid, properly outward-wound geometry builders
// ---------------------------------------------------------------------------

/**
 * Loft closed rings along Z (ordered from -Z nose toward +Z tail).
 * Produces OUTWARD-facing triangles (CCW from outside) with clean seam UVs.
 * Ring options: { z, rx, ry, y, flatBottom?, chine?, topFlat?, rake? }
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

    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      const t = u * Math.PI * 2;
      const ct = Math.cos(t);
      const st = Math.sin(t);

      // Blended wing-body chine flare near the horizontal midline (st ≈ 0).
      const chineBoost = chine > 0 ? chine * Math.pow(Math.max(0, 1 - Math.abs(st) * 2.1), 2) : 0;
      const x = ct * (ring.rx + chineBoost);
      const ryScale = st < 0 ? flatB : topFlat;
      const y = ring.y + st * ring.ry * ryScale;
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
