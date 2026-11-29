// Static geometry batching (GeoBatch) and instancing helpers.
import * as THREE from 'three';

const _bm4 = new THREE.Matrix4();
const _bq = new THREE.Quaternion();
const _be = new THREE.Euler();
const _bp = new THREE.Vector3();
const _bs = new THREE.Vector3();

export function mergeGeoms(parts) {
  let total = 0;
  for (const g of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  let off = 0;
  for (const g of parts) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const t = g.attributes.uv;
    pos.set(p.array, off * 3);
    if (n) nor.set(n.array, off * 3);
    if (t) uv.set(t.array, off * 2);
    off += p.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export class GeoBatch {
  constructor(material) {
    this.material = material;
    this.parts = [];
  }

  add(geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    _bq.setFromEuler(_be.set(rx, ry, rz));
    _bm4.compose(_bp.set(x, y, z), _bq, _bs.set(sx, sy, sz));
    g.applyMatrix4(_bm4);
    this.parts.push(g);
    return this;
  }

  box(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz);
  }

  cyl(rTop, rBot, h, seg, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.CylinderGeometry(rTop, rBot, h, seg), x, y, z, rx, ry, rz);
  }

  sphere(r, x, y, z, wSeg = 8, hSeg = 6) {
    return this.add(new THREE.SphereGeometry(r, wSeg, hSeg), x, y, z);
  }

  torus(r, tube, rSeg, tSeg, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.TorusGeometry(r, tube, rSeg, tSeg), x, y, z, rx, ry, rz);
  }

  build(parent, name) {
    if (!this.parts.length) return null;
    const mesh = new THREE.Mesh(mergeGeoms(this.parts), this.material);
    if (name) mesh.name = name;
    this.parts = [];
    parent.add(mesh);
    return mesh;
  }
}

const _im4 = new THREE.Matrix4();
const _imq = new THREE.Quaternion();
const _ime = new THREE.Euler();
const _imv = new THREE.Vector3();
const _ims = new THREE.Vector3();

export function setInstance(im, i, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _imq.setFromEuler(_ime.set(rx, ry, rz));
  _im4.compose(_imv.set(x, y, z), _imq, _ims.set(sx, sy, sz));
  im.setMatrixAt(i, _im4);
}

// A quad whose UVs sample one cell of the console label atlas.
export function atlasQuad(w, h, u0, v0, u1, v1) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  return g;
}

// A disc quad whose UVs sample one cell of the gauge atlas.
export function circleQuad(r, seg, u0, v0, u1, v1) {
  const g = new THREE.CircleGeometry(r, seg);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  return g;
}

// ---------------------------------------------------------------------------
// Screen drawing
