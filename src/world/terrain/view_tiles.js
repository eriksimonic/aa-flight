// Quadtree tile streaming + geometry build for TerrainView. Mixed into the
// TerrainView prototype by terrainview.js (see applyMixin).
import * as THREE from 'three';
import { SEA_LEVEL, terrainHeight } from '../terrain.js';
import { CONFIG } from '../../config.js';
import { PALETTES, vertexColor } from './palettes.js';
import { distanceToRect } from './textures.js';

export class TerrainTileMethods {
  /** Force a rebuild of the visible quadtree (used at boot and on teleport). */
  refresh(center, immediate = 0) {
    // A refresh means the height field under us changed; stale LODs kept for
    // streaming continuity would now overlap the new tiles, so clear first.
    this._clearTiles();
    this._rebuild(center);
    // An explicit sync refresh must fill up to `immediate` tiles in one go, so
    // the frame-time budget is disabled here.
    if (immediate > 0) this._buildPending(immediate, Infinity);
  }

  /** Remove every tile mesh and its GPU geometry, resetting streaming state. */
  _clearTiles() {
    for (const mesh of this.tiles.values()) this._releaseMesh(mesh);
    this.tiles.clear();
    for (const mesh of this._staleTiles.values()) this._releaseMesh(mesh);
    this._staleTiles.clear();
    this._stale.clear();
    this.pending.length = 0;
  }

  /** Remove one tile mesh from the scene and free its per-tile geometry. */
  _releaseMesh(mesh) {
    this.group.remove(mesh);
    const geo = mesh.geometry;
    if (!geo) return;
    // The index attribute is shared by every tile of a `segs` band, so detach
    // it before dispose: WebGLGeometries deletes geometry.index on dispose,
    // which would throw away the cached GPU index buffer for all other tiles.
    geo.setIndex(null);
    geo.dispose();
  }

  /** One index BufferAttribute per `segs`, shared by every tile of that band. */
  _sharedIndex(segs) {
    const cached = this._indexCache.get(segs);
    if (cached) return cached;
    const N = segs + 1;
    const mainCount = N * N;
    const vertexCount = mainCount + 4 * N;
    const indexCount = segs * segs * 6 + 4 * (N - 1) * 6;
    const arr = vertexCount < 65536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
    let o = 0;
    for (let j = 0; j < segs; j++) {
      for (let i = 0; i < segs; i++) {
        const a = j * N + i;
        const b = a + 1;
        const c = a + N;
        const d = c + 1;
        arr[o++] = a; arr[o++] = c; arr[o++] = b;
        arr[o++] = b; arr[o++] = c; arr[o++] = d;
      }
    }
    // skirt faces
    for (let e = 0; e < 4; e++) {
      const s = mainCount + e * N;
      for (let k = 0; k < N - 1; k++) {
        // find main-grid partners for skirt index k
        let m0, m1;
        if (e === 0) { m0 = k; m1 = k + 1; }
        else if (e === 1) { m0 = (N - 1) * N + k; m1 = m0 + 1; }
        else if (e === 2) { m0 = k * N; m1 = (k + 1) * N; }
        else { m0 = k * N + N - 1; m1 = (k + 1) * N + N - 1; }
        arr[o++] = m0; arr[o++] = s + k; arr[o++] = m1;
        arr[o++] = m1; arr[o++] = s + k; arr[o++] = s + k + 1;
      }
    }
    const attr = new THREE.BufferAttribute(arr, 1);
    this._indexCache.set(segs, attr);
    return attr;
  }

  _rebuild(center) {
    const camX = center.x;
    const camZ = center.z;
    const ROOT = CONFIG.world.terrainRootSize;
    const half = ROOT * 0.5;
    const baseX = Math.floor((camX - half) / ROOT) * ROOT;
    const baseZ = Math.floor((camZ - half) / ROOT) * ROOT;
    const leaves = [];
    const maxLevel = CONFIG.world.terrainMaxLevel;
    const minSize = CONFIG.world.terrainMinSize;
    // Split earlier than the config radius: ~22% more leaves, so ridge
    // silhouettes and valley slopes gain geometric resolution while still
    // approaching from altitude, without a tile-count blow-up.
    const factor = CONFIG.world.terrainDetailDistance * 1.22;

    // Horizon mountain ring: the quadtree used to stop at the 2x2 root tiles
    // around the jet, so the ground ended as little as 16.4 km behind it.
    // An 8x8 macro grid keeps the Julian Alps, Triglav, Nanos, Sneznik, the
    // Dolomites, the Karst and the Istria coastline on the horizon out to
    // 135 km, inside the 160 km far plane.
    const HORIZON_RANGE = 135000; // outer cull distance
    const HORIZON_FULL = 48000;   // beyond this: level 0 only (~800 tris)
    const HORIZON_MID = 30000;    // beyond this: level 1 max (~819 m spacing)

    const seen = new Set();

    const visit = (x, z, size, level) => {
      const d = distanceToRect(camX, camZ, x, z, size);
      // distanceToRect is monotonic down the tree, so culling here discards
      // whole subtrees without building them.
      if (d > HORIZON_RANGE) return;
      // Horizon bands cap the subdivision level, so the far ring costs almost
      // no triangles and builds fast: level 0 roots (32,768 m, segmentsFar) are
      // silhouette-only, the mid ring may reach level 1 (16,384 m) where the
      // ~819 m vertex spacing is enough to read Alpine/Karst ridgelines. Inner
      // tiles (d <= 30 km) keep the exact existing quadtree rules.
      const bandLevel = d > HORIZON_FULL ? 0 : d > HORIZON_MID ? 1 : maxLevel;
      // Feature 37: mid-level tiles over steep ground (Nanos, Trnovski gozd,
      // the Solkan gorge, Stanjel hill) split one level deeper than flat
      // valley floor / ocean, so ridges keep their silhouette without spending
      // triangles on plains.
      let splitFactor = factor;
      if (level >= 3 && level < maxLevel) {
        const h = size * 0.5;
        const c = terrainHeight(x + h, z + h);
        let lo = c;
        let hi = c;
        for (let k = 0; k < 4; k++) {
          const hx = terrainHeight(k & 1 ? x + size : x, k & 2 ? z + size : z);
          if (hx < lo) lo = hx;
          else if (hx > hi) hi = hx;
        }
        if (hi - lo > Math.max(35, size * 0.06)) splitFactor = factor * 1.3;
      }
      if (level < bandLevel && level < maxLevel && size > minSize && d < size * splitFactor) {
        const h = size * 0.5;
        visit(x, z, h, level + 1);
        visit(x + h, z, h, level + 1);
        visit(x, z + h, h, level + 1);
        visit(x + h, z + h, h, level + 1);
        return;
      }
      const key = level + ':' + x + ':' + z;
      if (seen.has(key)) return;
      seen.add(key);
      leaves.push({ x, z, size, level });
    };

    // Centered 8x8 macro grid: two root tiles of margin around the camera, so
    // the horizon ring wraps the aircraft on every side.
    for (let oz = -3; oz <= 4; oz++) {
      for (let ox = -3; ox <= 4; ox++) {
        visit(baseX + ox * ROOT, baseZ + oz * ROOT, ROOT, 0);
      }
    }

    this.leaves = leaves;
    const activeKeys = new Set(leaves.map((l) => l.level + ':' + l.x + ':' + l.z));

    // Keep meshes that are no longer visible until their LOD replacements are
    // built, otherwise fast flight shows rectangular holes at tile boundaries.
    for (const key of activeKeys) this._stale.delete(key);
    for (const [key] of this.tiles) {
      if (!activeKeys.has(key)) this._stale.add(key);
    }
    // Invalidated meshes still drawing: keep them while their key is part of
    // the visible quadtree, drop them once it leaves range with no replacement.
    for (const [key, mesh] of this._staleTiles) {
      if (activeKeys.has(key)) continue;
      this._staleTiles.delete(key);
      this._releaseMesh(mesh);
    }

    // queue missing leaves, farthest first: _buildPending pops the nearest
    // tile with O(1) pop() instead of an O(n) shift() per tile.
    this.pending.length = 0;
    for (const leaf of leaves) {
      const key = leaf.level + ':' + leaf.x + ':' + leaf.z;
      if (this.tiles.has(key)) continue;
      leaf.key = key;
      leaf.dist = distanceToRect(camX, camZ, leaf.x, leaf.z, leaf.size);
      this.pending.push(leaf);
    }
    this.pending.sort((a, b) => b.dist - a.dist);
    this.lastBuildX = camX;
    this.lastBuildZ = camZ;
  }

  _buildPending(budgetTiles = 4, budgetMs = 4) {
    // Wall-clock budget: a High near tile costs ~8.5k terrainHeight samples, so
    // streaming must stop on time, not only on a tile count.
    const clock = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance
      : Date;
    const start = clock.now();
    let built = 0;
    while (this.pending.length && built < budgetTiles) {
      const node = this.pending.pop();
      if (this.tiles.has(node.key)) continue;
      const mesh = this._buildTile(node);
      // Swap the invalidated placeholder out only once its replacement exists,
      // so the ground never blinks while a streamed DEM patch is re-sampled.
      const stale = this._staleTiles.get(node.key);
      if (stale) {
        this._staleTiles.delete(node.key);
        this._releaseMesh(stale);
      }
      this.tiles.set(node.key, mesh);
      this.group.add(mesh);
      built++;
      // Always build at least one tile, then honour the time budget.
      if (clock.now() - start >= budgetMs) break;
    }
    return built;
  }

  _buildTile(node) {
    const { x, z, size, level } = node;
    // Mid rings go slightly denser than far ones (capped by the quality
    // preset); near rings already use segmentsNear.
    const segs = level >= 6 ? this.preset.segmentsNear
      : level >= 3 ? Math.max(30, Math.min(this.preset.segmentsNear, 36)) : this.preset.segmentsFar;
    const N = segs + 1;
    const step = size / segs;

    // heights including one sample border for normals
    const H = new Float32Array((N + 2) * (N + 2));
    for (let j = -1; j <= segs + 1; j++) {
      for (let i = -1; i <= segs + 1; i++) {
        H[(j + 1) * (N + 2) + (i + 1)] = terrainHeight(x + i * step, z + j * step);
      }
    }
    const hAt = (i, j) => H[(j + 1) * (N + 2) + (i + 1)];

    const skirtDepth = Math.max(40, Math.min(size * 0.12, 900));
    const mainCount = N * N;
    const skirtCount = 4 * N;
    const total = mainCount + skirtCount;

    const positions = new Float32Array(total * 3);
    const normals = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const color = new THREE.Color();

    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const idx = j * N + i;
        const wx = x + i * step;
        const wz = z + j * step;
        const h = hAt(i, j);
        // Single-surface sea: pure sea/seabed vertices (h <= 0.03) are pinned
        // exactly at SEA_LEVEL, and land vertices keep their true DEM height.
        // No sinking to -16 m, no coastline jitter vertices: the terrain mesh
        // itself is the water surface, so the old jagged horizontal tearing
        // bands across Grado are gone and there is no second plane to overlap.
        const meshH = h <= 0.03 ? SEA_LEVEL : h;
        positions[idx * 3] = wx;

        positions[idx * 3 + 1] = meshH;
        positions[idx * 3 + 2] = wz;

        // Normals / slope only, evaluated on the DEM field (not meshH) so the sun
        // lighting stays smooth across the shoreline ramp. Sampled on a fixed
        // 14 m world-space baseline when step < DEM pixel size: it depends only on
        // (wx, wz), so neighbouring tiles agree exactly and the DEM's sub-pixel
        // interpolation steps don't facet the shading.
        let dx;
        let dz;
        if (step >= 12) {
          dx = (hAt(i + 1, j) - hAt(i - 1, j)) / (2 * step);
          dz = (hAt(i, j + 1) - hAt(i, j - 1)) / (2 * step);
        } else {
          const nStep = 14;
          dx = (terrainHeight(wx + nStep, wz) - terrainHeight(wx - nStep, wz)) / (2 * nStep);
          dz = (terrainHeight(wx, wz + nStep) - terrainHeight(wx, wz - nStep)) / (2 * nStep);
        }
        const inv = 1 / Math.hypot(dx, 1, dz);
        normals[idx * 3] = -dx * inv;
        normals[idx * 3 + 1] = inv;
        normals[idx * 3 + 2] = -dz * inv;

        const slope = Math.hypot(dx, dz);
        vertexColor(h, slope, wx, wz, color, PALETTES[this.theater] || PALETTES.temperate);
        colors[idx * 3] = color.r;
        colors[idx * 3 + 1] = color.g;
        colors[idx * 3 + 2] = color.b;
      }
    }

    // skirts around the four edges
    let vi = mainCount;
    const addSkirt = (getI, getJ, outward) => {
      for (let k = 0; k < N; k++) {
        const i = getI(k);
        const j = getJ(k);
        const src = j * N + i;
        positions[vi * 3] = positions[src * 3];
        positions[vi * 3 + 1] = positions[src * 3 + 1] - skirtDepth;
        positions[vi * 3 + 2] = positions[src * 3 + 2];
        normals[vi * 3] = normals[src * 3];
        normals[vi * 3 + 1] = normals[src * 3 + 1];
        normals[vi * 3 + 2] = normals[src * 3 + 2];
        colors[vi * 3] = colors[src * 3] * 0.55;
        colors[vi * 3 + 1] = colors[src * 3 + 1] * 0.55;
        colors[vi * 3 + 2] = colors[src * 3 + 2] * 0.55;
        vi++;
      }
    };
    addSkirt((k) => k, () => 0, 0);
    addSkirt((k) => k, () => N - 1, 0);
    addSkirt(() => 0, (k) => k, 0);
    addSkirt(() => N - 1, (k) => k, 0);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    // The index depends only on `segs`: share one attribute per level band.
    geo.setIndex(this._sharedIndex(segs));
    geo.computeBoundingSphere();
    geo.boundingSphere.radius += skirtDepth;

    const mesh = new THREE.Mesh(geo, this.material);
    mesh.name = 'tile-' + node.key;
    // Receive real-time shadows from buildings, landmarks, trees and the F-16.
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.userData = { level, size };
    this.tilesBuilt++;
    return mesh;
  }
}
