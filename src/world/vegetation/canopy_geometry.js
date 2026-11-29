// Pure headless tree canopy geometry builders (merge, AO paint, broadleaf/conifer crowns).
// Split from vegetation.js (pure move, no behaviour change).

import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp } from '../noise.js';

/**
 * Merge geometries that carry `position` / `normal` (and optional `color`)
 * into one indexed BufferGeometry. Only the attributes the vegetation shaders
 * need are copied, so no extra imports are required.
 */
export function mergeSimpleGeometries(geos) {
  const pos = [];
  const nor = [];
  const col = [];
  const idx = [];
  let base = 0;

  for (const g of geos) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const c = g.getAttribute('color');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      if (n) nor.push(n.getX(i), n.getY(i), n.getZ(i));
      else nor.push(0, 1, 0);
      if (c) col.push(c.getX(i), c.getY(i), c.getZ(i));
      else col.push(1, 1, 1);
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
    } else {
      for (let i = 0; i < p.count; i++) idx.push(base + i);
    }
    base += p.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  if (idx.length) out.setIndex(idx);
  out.computeBoundingSphere();
  return out;
}

/** Paint a bottom-to-top baked AO gradient into a merged geometry's colours. */
export function paintCanopyAO(geo, shadeLow, shadeHigh, lift = 0) {
  const p = geo.getAttribute('position');
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(1e-4, maxY - minY);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = clamp((p.getY(i) - minY) / span + lift, 0, 1);
    const shade = shadeLow + (shadeHigh - shadeLow) * t;
    col[i * 3] = shade;
    col[i * 3 + 1] = shade;
    col[i * 3 + 2] = shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Irregular icosahedron lobe: displacement is a function of position, so no
 *  duplicated (non-indexed) vertex can tear away from its neighbours. */
export function makeBroadleafLobe(radius, seed, ox, oy, oz, detail = 1) {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const d = 1 + 0.14 * Math.sin(x * 5.3 + seed) * Math.cos(z * 4.7 - y * 3.9 + seed);
    p.setXYZ(i, x * d, y * d, z * d);
    // Smooth blob shading: sphere normal from the displaced direction.
    n.setXYZ(i, x, y, z);
  }
  const nrm = g.getAttribute('normal');
  const v = new THREE.Vector3();
  for (let i = 0; i < nrm.count; i++) {
    v.fromBufferAttribute(nrm, i);
    if (v.lengthSq() > 0) v.normalize();
    nrm.setXYZ(i, v.x, v.y, v.z);
  }
  g.translate(ox, oy, oz);
  return g;
}

/** Normalise a merged crown: unit height, base sitting on y = 0. */
export function normaliseCrown(geo) {
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const height = Math.max(1e-4, bb.max.y - bb.min.y);
  geo.scale(1 / height, 1 / height, 1 / height);
  geo.computeBoundingBox();
  geo.translate(0, -geo.boundingBox.min.y, 0);
  return geo;
}

/** Weld duplicate (non-indexed) vertices. PolyhedronGeometry emits 3 vertices
 *  per triangle with only position/normal/colour depending on the vertex
 *  itself, so welding is lossless and lets the post-transform cache reuse
 *  vertices (PERF-02). */
export function weldCrown(geo) {
  const welded = mergeVertices(geo);
  geo.dispose();
  welded.computeBoundingSphere();
  return welded;
}

/** Broadleaf crown: central lobe + 3 offset side/upper lobes. Unit height,
 *  base at y = 0, then crown width comes from instance scale. */
export function makeBroadleafCanopy() {
  const parts = [
    makeBroadleafLobe(0.72, 0.7, 0.00, 0.66, 0.00), // central crown
    makeBroadleafLobe(0.56, 2.1, 0.52, 0.48, 0.18), // right shoulder
    makeBroadleafLobe(0.54, 3.7, -0.44, 0.52, -0.30), // left shoulder
    makeBroadleafLobe(0.46, 5.3, 0.06, 0.86, 0.40), // sunlit upper lobe
  ];
  const geo = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();

  normaliseCrown(geo);
  paintCanopyAO(geo, 0.58, 1.08);
  // 4 x 240 non-indexed vertices -> 4 x 42 unique ones (<= 168), 320 tris.
  return weldCrown(geo);
}

/** Far broadleaf crown: the same 4 lobes at detail 0 (20 triangles each, 80 per
 *  crown). At 2.4 km a 12 m crown is only a few pixels wide, so the near
 *  silhouette detail is invisible (PERF-05). */
export function makeBroadleafCanopyFar() {
  const parts = [
    makeBroadleafLobe(0.72, 0.7, 0.00, 0.66, 0.00, 0), // central crown
    makeBroadleafLobe(0.56, 2.1, 0.52, 0.48, 0.18, 0), // right shoulder
    makeBroadleafLobe(0.54, 3.7, -0.44, 0.52, -0.30, 0), // left shoulder
    makeBroadleafLobe(0.46, 5.3, 0.06, 0.86, 0.40, 0), // sunlit upper lobe
  ];
  const geo = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();

  normaliseCrown(geo);
  paintCanopyAO(geo, 0.58, 1.08);
  // 4 x 60 non-indexed vertices -> 4 x 12 unique ones (48), 80 tris.
  return weldCrown(geo);
}

/** Conifer crown: three stacked irregular tapered bough tiers. */
export function makeConiferCanopy() {
  const tiers = [
    { r: 0.62, h: 0.68, y: 0.00, seg: 8, seed: 1.3 }, // wide lower boughs
    { r: 0.48, h: 0.62, y: 0.42, seg: 7, seed: 3.1 }, // mid boughs
    { r: 0.33, h: 0.58, y: 0.82, seg: 6, seed: 5.9 }, // crisp crown
  ];
  const parts = [];
  for (const t of tiers) {
    const g = new THREE.ConeGeometry(t.r, t.h, t.seg, 1);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      const radial = Math.hypot(x, z);
      if (radial < 1e-5) continue; // apex / cap centre stays crisp
      const ang = Math.atan2(z, x);
      const d = 1 + 0.16 * Math.sin(ang * 3 + t.seed) * Math.cos(ang * 2.1 - t.seed);
      p.setXYZ(i, x * d, p.getY(i), z * d);
    }
    g.computeVertexNormals();
    g.translate(0, t.y + t.h * 0.5, 0);
    parts.push(g);
  }
  const geo = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();

  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const height = Math.max(1e-4, bb.max.y - bb.min.y);
  geo.scale(1 / height, 1 / height, 1 / height);
  geo.computeBoundingBox();
  geo.translate(0, -geo.boundingBox.min.y, 0);
  geo.computeBoundingSphere();
  return paintCanopyAO(geo, 0.55, 1.05);
}
