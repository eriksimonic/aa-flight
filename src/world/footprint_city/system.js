// FootprintCity: streams the real OSM building footprints (FPRT v1) as one
// merged mesh per 500 m tile within FP_NEAR of the camera, with hysteresis.
// Beyond the near ring, a far layer keeps only landmark-sized footprints
// (tank farms, tall stacks, large halls) as one merged mesh per tile out to
// FP_FAR, dithered out over the last FP_FAR_FADE_M metres.
// Tiles are built time-sliced (BUILD_PER_FRAME per update) so the stream never
// hitches; a tile swaps its mesh only when the replacement is ready.
//
// Headless-safe: with a null scene nothing is built or drawn.

import * as THREE from 'three';
import { terrainHeight } from '../terrain.js';
import { buildTile, FLOATS_PER_VERT } from './geometry.js';
import { makeFootprintMaterial } from './material.js';

export const FP_NEAR = 1800;
export const FP_HYST = 250;
export const BUILD_PER_FRAME = 2;
export const BUILD_BUDGET_MS = 3;
const SUPPRESS_MARGIN_M = 0.5;

// Far landmark layer. Tank-sized rounds (~77 m, 16-20 m high) and big halls
// qualify; ordinary houses never reach the far layer, so their radius is
// unchanged. Fade band: full until FP_FAR - FP_FAR_FADE_M, gone at FP_FAR.
export const FP_FAR = 14000;
export const FP_FAR_FADE_M = 1500;
export const FP_LANDMARK_MIN_H = 12;
export const FP_LANDMARK_MIN_AREA = 300;
export const FP_TALL_MIN_H = 25;
export const FP_TALL_MIN_AREA = 60;
export const FAR_BUILD_PER_FRAME = 1;

function polyArea(pts) {
  const n = pts.length / 2;
  let a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += (pts[2 * j] * pts[2 * i + 1]) - (pts[2 * i] * pts[2 * j + 1]);
  }
  return Math.abs(a) * 0.5;
}

/** True for footprints big enough to stay visible in the far layer. */
export function isLandmarkRecord(rec) {
  if (!(rec.h > 0) || rec.pts.length < 6) return false;
  const a = polyArea(rec.pts);
  return (rec.h >= FP_LANDMARK_MIN_H && a >= FP_LANDMARK_MIN_AREA)
    || (rec.h >= FP_TALL_MIN_H && a >= FP_TALL_MIN_AREA);
}

function rectDist(px, pz, x0, z0, x1, z1) {
  const dx = Math.max(x0 - px, 0, px - x1);
  const dz = Math.max(z0 - pz, 0, pz - z1);
  return Math.hypot(dx, dz);
}

export class FootprintCity {
  /**
   * @param {THREE.Scene|null} scene
   * @param {{ground?: (x:number,z:number)=>number}} [opts]
   */
  constructor(scene, opts = {}) {
    this.scene = scene || null;
    this.ground = opts.ground || terrainHeight;
    this.data = null;
    this.index = new Map(); // "tx,tz" -> tile index into data.tiles
    this.tiles = new Map(); // "tx,tz" -> entry (only tiles inside the ring)
    this.suppressors = new Map(); // "tx,tz" -> [{x,z,c,s,hw,hd}] destroyed box OBBs
    this._suppressKeys = new Set();
    this.material = this.scene ? makeFootprintMaterial() : null;
    this.root = null;
    this.farTiles = new Map(); // "tx,tz" -> far landmark entry (outside the near ring)
    this.farMaterial = this.scene
      ? makeFootprintMaterial({ farFade: [FP_FAR - FP_FAR_FADE_M, FP_FAR] }) : null;
    this.farRoot = null;
    if (this.scene) {
      this.root = new THREE.Group();
      this.root.name = 'footprint-city';
      this.scene.add(this.root);
      this.farRoot = new THREE.Group();
      this.farRoot.name = 'footprint-city-far';
      this.scene.add(this.farRoot);
    }
    this.stats = { tiles: 0, buildings: 0, verts: 0, built: 0, lastBuildMs: 0, maxBuildMs: 0,
      farTiles: 0, farBuildings: 0 };
  }

  /** Install a parsed FPRT payload (or null to clear). */
  setData(parsed) {
    this._disposeTiles();
    this._disposeFar();
    this.suppressors.clear();
    this._suppressKeys.clear();
    this.data = parsed || null;
    this.index.clear();
    if (this.data) {
      for (let i = 0; i < this.data.tiles.length; i++) {
        const t = this.data.tiles[i];
        this.index.set(`${t.tx},${t.tz}`, i);
      }
    }
    this._refreshStats();
  }

  /** Tile key of a world point, or null when outside the baked area. */
  tileKeyAt(x, z) {
    if (!this.data) return null;
    const T = this.data.tileSize;
    const tx = Math.floor((x - this.data.origin.x) / T);
    const tz = Math.floor((z - this.data.origin.z) / T);
    return `${tx},${tz}`;
  }

  /**
   * Stream tiles around the camera. Returns true when any tile mesh was added
   * or removed, so the caller can re-run the box-building rebuild.
   */
  update(camera) {
    if (!this.data || !this.scene || !camera) return false;
    const T = this.data.tileSize;
    const ox = this.data.origin.x;
    const oz = this.data.origin.z;
    const cx = camera.position.x;
    const cz = camera.position.z;
    let changed = false;

    // Wanted tiles: inside FP_NEAR. Scan only the candidate index box.
    const R = FP_NEAR + FP_HYST;
    const tx0 = Math.floor((cx - R - ox) / T), tx1 = Math.floor((cx + R - ox) / T);
    const tz0 = Math.floor((cz - R - oz) / T), tz1 = Math.floor((cz + R - oz) / T);
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${tx},${tz}`;
        if (!this.index.has(key) || this.tiles.has(key)) continue;
        const x0 = ox + tx * T, z0 = oz + tz * T;
        const d = rectDist(cx, cz, x0, z0, x0 + T, z0 + T);
        if (d <= FP_NEAR) {
          this.tiles.set(key, { key, idx: this.index.get(key), x0, z0, x1: x0 + T, z1: z0 + T,
            d, built: false, dirty: false, mesh: null, geo: null, count: 0 });
        }
      }
    }

    // Retire tiles that left the hysteresis ring.
    for (const [key, e] of this.tiles) {
      e.d = rectDist(cx, cz, e.x0, e.z0, e.x1, e.z1);
      if (e.d > FP_NEAR + FP_HYST) {
        if (this._dropTile(e)) changed = true;
        this.tiles.delete(key);
      }
    }

    // Time-sliced builds: nearest pending tiles first.
    const pending = [];
    for (const e of this.tiles.values()) if (!e.built || e.dirty) pending.push(e);
    if (pending.length > 0) {
      pending.sort((a, b) => a.d - b.d);
      const t0 = performance.now();
      for (let i = 0; i < Math.min(BUILD_PER_FRAME, pending.length); i++) {
        // At least one tile per frame; further tiles only while the slice is cheap.
        if (i > 0 && performance.now() - t0 > BUILD_BUDGET_MS) break;
        if (this._buildTile(pending[i])) changed = true;
      }
    }
    this._updateFar(cx, cz);
    if (changed) this._refreshStats();
    return changed;
  }

  /**
   * Far landmark layer: tiles outside the near ring (and not held by it) get
   * one merged mesh of their landmark footprints, built one per frame.
   * Returns nothing: far meshes never hide boxes, so no box rebuild is needed.
   */
  _updateFar(cx, cz) {
    const T = this.data.tileSize;
    const ox = this.data.origin.x;
    const oz = this.data.origin.z;
    const RF = FP_FAR + FP_HYST;
    const tx0 = Math.floor((cx - RF - ox) / T), tx1 = Math.floor((cx + RF - ox) / T);
    const tz0 = Math.floor((cz - RF - oz) / T), tz1 = Math.floor((cz + RF - oz) / T);
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${tx},${tz}`;
        if (!this.index.has(key) || this.farTiles.has(key) || this.tiles.has(key)) continue;
        const x0 = ox + tx * T, z0 = oz + tz * T;
        const d = rectDist(cx, cz, x0, z0, x0 + T, z0 + T);
        if (d > FP_NEAR && d <= FP_FAR) {
          this.farTiles.set(key, { key, idx: this.index.get(key), x0, z0, x1: x0 + T, z1: z0 + T,
            d, built: false, dirty: false, mesh: null, count: 0, vertCount: 0 });
        }
      }
    }
    for (const [key, e] of this.farTiles) {
      e.d = rectDist(cx, cz, e.x0, e.z0, e.x1, e.z1);
      // Near tiles take over their area; far tiles past the outer ring go too.
      if (e.d > FP_FAR + FP_HYST || e.d <= FP_NEAR || this.tiles.has(key)) {
        this._dropFar(e);
        this.farTiles.delete(key);
      }
    }
    const pending = [];
    for (const e of this.farTiles.values()) if (!e.built || e.dirty) pending.push(e);
    if (pending.length > 0) {
      pending.sort((a, b) => a.d - b.d);
      for (let i = 0; i < Math.min(FAR_BUILD_PER_FRAME, pending.length); i++) this._buildFar(pending[i]);
    }
    this._refreshFarStats();
  }

  _buildFar(e) {
    const t0 = performance.now();
    const records = this.data.buildingsInTile(e.idx).filter(isLandmarkRecord);
    const { buf, buildings } = buildTile(records, {
      ground: this.ground,
      isSuppressed: this._suppressedFn(e.key),
    });
    if (e.mesh) this._freeFar(e.mesh);
    e.mesh = null;
    e.built = true;
    e.dirty = false;
    e.count = buildings;
    e.vertCount = 0;
    if (buf.count > 0) {
      const geo = new THREE.BufferGeometry();
      const ib = new THREE.InterleavedBuffer(buf.data.subarray(0, buf.count * FLOATS_PER_VERT), FLOATS_PER_VERT);
      geo.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0));
      geo.setAttribute('normal', new THREE.InterleavedBufferAttribute(ib, 3, 3));
      geo.setAttribute('aUv', new THREE.InterleavedBufferAttribute(ib, 2, 6));
      geo.setAttribute('aBld', new THREE.InterleavedBufferAttribute(ib, 4, 8));
      geo.setAttribute('aCol', new THREE.InterleavedBufferAttribute(ib, 3, 12));
      geo.setAttribute('aAux', new THREE.InterleavedBufferAttribute(ib, 2, 15));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.farMaterial);
      mesh.name = `footprints-far-${e.key}`;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      this.farRoot.add(mesh);
      e.mesh = mesh;
      e.vertCount = buf.count;
    }
    const ms = performance.now() - t0;
    this.stats.lastBuildMs = ms;
    if (ms > this.stats.maxBuildMs) this.stats.maxBuildMs = ms;
    this.stats.built++;
  }

  _freeFar(mesh) {
    this.farRoot?.remove(mesh);
    mesh.geometry?.dispose();
  }

  _dropFar(e) {
    if (e.mesh) this._freeFar(e.mesh);
    e.mesh = null;
    e.built = false;
    e.count = 0;
    e.vertCount = 0;
  }

  _disposeFar() {
    for (const e of this.farTiles.values()) this._dropFar(e);
    this.farTiles.clear();
    this._refreshFarStats();
  }

  _refreshFarStats() {
    let tiles = 0, buildings = 0;
    for (const e of this.farTiles.values()) {
      if (!e.mesh) continue;
      tiles++;
      buildings += e.count;
    }
    this.stats.farTiles = tiles;
    this.stats.farBuildings = buildings;
  }

  /** True when the tile holding (x,z) has a visible footprint mesh. */
  isCovered(x, z) {
    const key = this.tileKeyAt(x, z);
    if (key === null) return false;
    const e = this.tiles.get(key);
    return !!(e && e.mesh && e.mesh.visible);
  }

  /**
   * A destroyed or collapsing box: footprints whose centroid lies inside its
   * OBB are hidden, and the affected built tiles are rebuilt.
   */
  suppressBox(b) {
    if (!this.data || !b) return;
    const key = `${Math.round(b.x)}:${Math.round(b.z)}`;
    if (this._suppressKeys.has(key)) return;
    this._suppressKeys.add(key);
    const tkey = this.tileKeyAt(b.x, b.z);
    if (tkey === null) return;
    const c = Math.cos(b.rot), s = Math.sin(b.rot);
    const rec = { x: b.x, z: b.z, c, s, hw: b.w * 0.5 + SUPPRESS_MARGIN_M, hd: b.d * 0.5 + SUPPRESS_MARGIN_M };
    const list = this.suppressors.get(tkey);
    if (list) list.push(rec); else this.suppressors.set(tkey, [rec]);
    this._markNeighbourhoodDirty(tkey);
  }

  /** Forget every destroyed-box suppression (damage reset). */
  clearSuppression() {
    if (this._suppressKeys.size === 0) return;
    this._suppressKeys.clear();
    this.suppressors.clear();
    for (const e of this.tiles.values()) if (e.mesh) e.dirty = true;
    for (const e of this.farTiles.values()) if (e.mesh) e.dirty = true;
  }

  dispose() {
    this._disposeTiles();
    this._disposeFar();
    this.suppressors.clear();
    this._suppressKeys.clear();
    this.material?.dispose();
    this.material = null;
    this.farMaterial?.dispose();
    this.farMaterial = null;
    this.root?.removeFromParent();
    this.root = null;
    this.farRoot?.removeFromParent();
    this.farRoot = null;
    this.scene = null;
  }

  // ---------------------------------------------------------------------------

  _suppressedFn(tkey) {
    const [tx, tz] = tkey.split(',').map(Number);
    const list = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = this.suppressors.get(`${tx + dx},${tz + dz}`);
        if (arr) for (const r of arr) list.push(r);
      }
    }
    if (list.length === 0) return null;
    return (x, z) => {
      for (const r of list) {
        const dx = x - r.x, dz = z - r.z;
        const su = dx * r.c - dz * r.s;
        const sv = dx * r.s + dz * r.c;
        if (Math.abs(su) <= r.hw && Math.abs(sv) <= r.hd) return true;
      }
      return false;
    };
  }

  _buildTile(e) {
    const t0 = performance.now();
    const records = this.data.buildingsInTile(e.idx);
    const { buf, buildings } = buildTile(records, {
      ground: this.ground,
      isSuppressed: this._suppressedFn(e.key),
    });
    // The replacement is ready, so the stale mesh goes in the same slice.
    if (e.mesh) this._freeMesh(e.mesh, null);
    e.mesh = null;
    e.built = true;
    e.dirty = false;
    e.count = buildings;
    let mesh = null;
    if (buf.count > 0) {
      const geo = new THREE.BufferGeometry();
      const ib = new THREE.InterleavedBuffer(buf.data.subarray(0, buf.count * FLOATS_PER_VERT), FLOATS_PER_VERT);
      geo.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0));
      geo.setAttribute('normal', new THREE.InterleavedBufferAttribute(ib, 3, 3));
      geo.setAttribute('aUv', new THREE.InterleavedBufferAttribute(ib, 2, 6));
      geo.setAttribute('aBld', new THREE.InterleavedBufferAttribute(ib, 4, 8));
      geo.setAttribute('aCol', new THREE.InterleavedBufferAttribute(ib, 3, 12));
      geo.setAttribute('aAux', new THREE.InterleavedBufferAttribute(ib, 2, 15));
      geo.computeBoundingSphere();
      mesh = new THREE.Mesh(geo, this.material);
      mesh.name = `footprints-${e.key}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      this.root.add(mesh);
      e.geo = geo;
      e.vertCount = buf.count;
    }
    e.mesh = mesh;
    const ms = performance.now() - t0;
    this.stats.lastBuildMs = ms;
    if (ms > this.stats.maxBuildMs) this.stats.maxBuildMs = ms;
    this.stats.built++;
    return true;
  }

  _freeMesh(mesh, e) {
    this.root?.remove(mesh);
    mesh.geometry?.dispose();
    if (e) { e.geo = null; e.vertCount = 0; }
  }

  _dropTile(e) {
    const had = !!e.mesh;
    if (e.mesh) this._freeMesh(e.mesh, e);
    e.mesh = null;
    e.built = false;
    e.count = 0;
    return had;
  }

  _markNeighbourhoodDirty(tkey) {
    const [tx, tz] = tkey.split(',').map(Number);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const k = `${tx + dx},${tz + dz}`;
        const e = this.tiles.get(k);
        if (e && e.built) e.dirty = true;
        const f = this.farTiles.get(k);
        if (f && f.built) f.dirty = true;
      }
    }
  }

  _disposeTiles() {
    for (const e of this.tiles.values()) this._dropTile(e);
    this.tiles.clear();
  }

  _refreshStats() {
    let tiles = 0, buildings = 0, verts = 0;
    for (const e of this.tiles.values()) {
      if (!e.mesh) continue;
      tiles++;
      buildings += e.count;
      verts += e.vertCount || 0;
    }
    this.stats.tiles = tiles;
    this.stats.buildings = buildings;
    this.stats.verts = verts;
  }
}
