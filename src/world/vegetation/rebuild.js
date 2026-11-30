// Frame update, streaming rebuild, instance pool upload and dispose, as VegetationSystem methods.
// Split from vegetation.js (pure move, no behaviour change).

import { CELL_KEY_AREA, VEG_BUCKETS, VEG_BUCKET_M, VEG_CELL, VEG_NEAR_R, _fwd } from './constants.js';
import { cellKey, cellKeyX, cellKeyZ } from './raster.js';

export class VegetationRebuildMethods {
  update(dt, camera, sky) {
    if (!camera || !camera.position) return;
    // Keep the forest haze inside the same atmosphere as the sky dome: copy the
    // live sun/sky colours into the shared uniform table (no allocation, no
    // recompile). `sky` is optional so headless callers and tests that pass
    // only (dt, camera) behave exactly as before.
    if (sky) {
      const a = this._atmosUniforms;
      if (sky.sunDir) a.uVegSunDir.value.copy(sky.sunDir);
      if (sky.sunColor) a.uVegSunColor.value.copy(sky.sunColor);
      if (sky.skyColor) a.uVegSkyColor.value.copy(sky.skyColor);
    }
    // Projected-size fade uniforms (fov + viewport) every frame; cheap, and
    // independent of whether the camera moved enough to rebuild.
    this._syncTreeFade(camera);
    // Translation only: a rebuild re-runs the radial walk, which is stable
    // under movement, but re-running it because the player *looked* around
    // would still re-walk (and re-upload) an unchanged forest. Rotating the
    // camera in cockpit / chase / free cam therefore never rebuilds.
    const dx = camera.position.x - this._lastX;
    const dz = camera.position.z - this._lastZ;
    if (this._lastX === Infinity || dx * dx + dz * dz > 360 * 360) {
      this.rebuild(camera);
    }
  }

  rebuild(camera) {
    const camX = camera && camera.position ? camera.position.x : 0;
    const camZ = camera && camera.position ? camera.position.z : 0;
    const radius = (this.preset && this.preset.treeRadius) || 5000;
    const limit = Math.max(0, Math.floor((this.preset && this.preset.treeLimit) || 9000));
    const cell = VEG_CELL;

    // A theater switch swaps the DEM or the baked airport set, which changes
    // every terrainHeight / slopeAt / airportNear answer for the same cell key.
    this._syncTerrainEpoch();
    this._heightSamples = 0;
    this._pruneCellCache(camX, camZ, radius);

    const x0 = Math.floor((camX - radius) / cell);
    const x1 = Math.floor((camX + radius) / cell);
    const z0 = Math.floor((camZ - radius) / cell);
    const z1 = Math.floor((camZ + radius) / cell);
    const nx = x1 - x0 + 1;
    const nz = z1 - z0 + 1;
    const total = nx * nz;

    const acc = {
      n: 0, // every emitted tree (baseline total)
      nb: 0, // broadleaf total, drives the species cap clamp
      nc: 0, // conifer total, drives the species cap clamp
      nbN: 0, // leavesNear slots written
      nbF: 0, // leavesFar slots written
      ncN: 0, // conifersNear slots written
      ncF: 0, // conifersFar slots written
      tn: 0, // trunk slots written (near trees only)
      camX,
      camZ,
      nearR2: VEG_NEAR_R * VEG_NEAR_R,
      limit,
    };

    if (total > 0) {
      // Horizontal camera heading. A stub camera without `getWorldDirection`
      // (headless tests), or one pointing straight up / down, has no usable
      // heading: the walk then falls back to pure isotropic radial distance.
      let fwdX = 0;
      let fwdZ = 0;
      let hasFwd = false;
      if (camera && typeof camera.getWorldDirection === 'function') {
        camera.getWorldDirection(_fwd);
        const len = Math.hypot(_fwd.x, _fwd.z);
        if (len > 1e-6) {
          fwdX = _fwd.x / len;
          fwdZ = _fwd.z / len;
          hasFwd = true;
        }
      }

      // Pass 1 — score the circular footprint. Nearest-first, with an
      // out-of-FOV penalty only for far cells behind the camera, so a tight
      // `treeLimit` trims the tail behind the aircraft and never the forest
      // the pilot is actually looking at.
      let buf = this._orderBuf;
      if (!buf || buf.length < total) {
        buf = new Float64Array(total);
        this._orderBuf = buf;
      }
      const reach = radius + cell;
      const reach2 = reach * reach;
      const nearR = VEG_NEAR_R;
      const invBucket = 1 / VEG_BUCKET_M;
      const lastBucket = VEG_BUCKETS - 1;
      let n = 0;

      for (let cz = z0; cz <= z1; cz++) {
        const dz = cz * cell + cell * 0.5 - camZ;
        const dz2 = dz * dz;
        for (let cx = x0; cx <= x1; cx++) {
          const dx = cx * cell + cell * 0.5 - camX;
          const d2 = dx * dx + dz2;
          if (d2 > reach2) continue; // outside the circular footprint
          const d = Math.sqrt(d2);

          // Inside the near 360° protection zone the score is the plain
          // distance: every tree around the jet is emitted first, so looking
          // around can never reveal a hole. Beyond it, cells behind the camera
          // ramp up to a +2,600 m penalty.
          let score = d;
          if (hasFwd && d > nearR) {
            const cosAng = (dx * fwdX + dz * fwdZ) / d;
            if (cosAng < 0) {
              score = d + -cosAng * Math.min(1, (d - nearR) * 0.001) * 2600;
            }
          }

          let bucket = (score * invBucket) | 0;
          if (bucket > lastBucket) bucket = lastBucket;
          buf[n++] = bucket * CELL_KEY_AREA + cellKey(cx, cz);
        }
      }

      // Pass 2 — bucket-major, then world cell key inside the bucket. Only the
      // outermost bucket that meets `treeLimit` can be partially emitted, and
      // its order is a pure function of world coordinates, so moving the
      // camera never re-shuffles the trees already inside the emitted disc.
      const parked = this.broadCap <= 0 && this.coniferCap <= 0;
      const emitting = !parked && limit > 0;

      if (emitting) {
        const order = buf.subarray(0, n);
        order.sort();

        // Stopping at `treeLimit` leaves the emitted region a compact disc (or
        // a forward-biased teardrop) around the camera, so a 400 m step only
        // has to sample the newly entered outer rim: the cache-warmth property
        // of PKT-11 survives without walking the whole square.
        for (let i = 0; i < n; i++) {
          const packed = order[i];
          const bucket = Math.floor(packed / CELL_KEY_AREA);
          const key = packed - bucket * CELL_KEY_AREA;
          const cx = cellKeyX(key);
          const cz = cellKeyZ(key);
          const baseX = cx * cell + cell * 0.5;
          const baseZ = cz * cell + cell * 0.5;

          let trees = this._cellCache.get(key);
          if (trees === undefined) {
            trees = this._sampleCell(cx, cz);
            this._storeCell(key, trees);
            this._cellMisses++;
          } else {
            this._cellHits++;
          }
          // A cached empty cell (`null`) costs nothing at all.
          if (trees === null) continue;
          if (!this._emitCell(trees, baseX, baseZ, acc)) break;
        }
      }
    }

    // Hard clamp to the allocated pools (quality switches may shrink presets).
    const trunkOut = Math.min(acc.tn, this.trunks.instanceMatrix.count);
    const nbNOut = Math.min(acc.nbN, this.leavesNear.instanceMatrix.count);
    const nbFOut = Math.min(acc.nbF, this.leavesFar.instanceMatrix.count);
    const ncNOut = Math.min(acc.ncN, this.conifersNear.instanceMatrix.count);
    const ncFOut = Math.min(acc.ncF, this.conifersFar.instanceMatrix.count);

    this.trunks.count = trunkOut;
    this.leavesNear.count = nbNOut;
    this.leavesFar.count = nbFOut;
    this.conifersNear.count = ncNOut;
    this.conifersFar.count = ncFOut;

    this._uploadPool('trunks', this.trunks);
    this._uploadPool('leavesNear', this.leavesNear);
    this._uploadPool('leavesFar', this.leavesFar);
    this._uploadPool('conifersNear', this.conifersNear);
    this._uploadPool('conifersFar', this.conifersFar);

    this._trees = nbNOut + nbFOut + ncNOut + ncFOut;
    this._broad = nbNOut + nbFOut;
    this._conifer = ncNOut + ncFOut;
    this._lastX = camX;
    this._lastZ = camZ;
  }

  /**
   * Upload only the live prefix of an instance pool (PERF-06). The full pool
   * is 14,400 or 18,000 instances, so uploading `count` instead of the whole
   * buffer cuts the streaming rebuild spike to the actual tree count.
   */
  _uploadPool(key, mesh) {
    const count = mesh.count;
    const prev = this._lastCounts[key] || 0;
    // An idle pool (empty now and empty before) has nothing to upload.
    if (count === 0 && prev === 0) return;
    const matrix = mesh.instanceMatrix;
    matrix.clearUpdateRanges();
    if (count > 0) matrix.addUpdateRange(0, count * 16); // 16 floats per instance
    matrix.needsUpdate = true;
    const color = mesh.instanceColor;
    if (color) {
      color.clearUpdateRanges();
      if (count > 0) color.addUpdateRange(0, count * 3); // 3 floats per instance
      color.needsUpdate = true;
    }
    this._lastCounts[key] = count;
  }

  dispose() {
    this.clearCellCache();
    this._waterData = null;
    this._waterGrid = null;
    this._epochWater = null;
    this._roadData = null;
    this._roadGrid = null;
    this._roadSdfs = [];
    this._riverSdfs = [];
    this._seaMask = null;
    this._bakedMasks = null;
    this._epochRoad = null;
    this._epochMasks = null;
    this.trunkGeo.dispose();
    this.trunkMat.dispose();
    this.leafGeo.dispose();
    this.leafFarGeo.dispose();
    this.leafMat.dispose();
    this.coniferGeo.dispose();
    this.coniferMat.dispose();
    for (const mesh of [this.trunks, this.leavesNear, this.leavesFar, this.conifersNear, this.conifersFar]) {
      mesh.dispose();
    }
    this.group.removeFromParent();
    if (this.scene && typeof this.scene.remove === 'function') {
      this.scene.remove(this.group);
    }
    this.group.clear();
  }
}
