import { COLLAPSE_MIN, COLLAPSE_SPAN, MAX_CRATERS, RUIN_FIRE_CAP, RUIN_FIRE_LIFE, _c, _e, _m, _p, _q, _s, buildingKey } from './constants.js';
import { craterRadiusFor } from './util.js';
import { clamp, hash2 } from '../noise.js';
import { terrainHeight } from '../terrain.js';
import * as THREE from 'three';

// Crater / damage / ruin-fire / collapse methods for BuildingSystem.
export class BuildingDamageMethods {
  // -------------------------------------------------------------------------
  // Damage
  // -------------------------------------------------------------------------
  /** Effective structural HP of one building: tall blocks soak more punishment. */
  _hpFor(b) {
    const h = Number.isFinite(b.h) ? b.h : 0;
    return Math.max(40, Math.min(180, h * 2.2));
  }

  /**
   * Apply a blast at a world position.
   *
   * `splashRadius` is the lethal radius in metres; buildings whose centre is
   * within `splashRadius + max(w, d) * 0.4` take distance-falloff damage.
   * Heavy ordnance (`damage >= 40`: AIM-9, Mk-82, BFFG) levels everything in
   * that radius outright; light ordnance (20 mm GUN, 18) chips each building's
   * cumulative `buildingHp` until the block ignites and collapses. A permanent
   * scorch crater is added for `damage >= 15`, scaled by weapon class.
   *
   * Returns `{ destroyedCount, damagedCount, positions }` so callers can spawn
   * fires, smoke and toasts; the positions are the burning centre of each
   * building that started collapsing.
   */
  applyBlast(position, splashRadius = 30, damage = 100) {
    const px = Number.isFinite(position?.x) ? position.x : 0;
    const pz = Number.isFinite(position?.z) ? position.z : 0;
    const splash = Math.max(1, Number.isFinite(splashRadius) ? splashRadius : 30);
    const power = Number.isFinite(damage) ? Math.max(0, damage) : 100;
    const heavy = power >= 40; // AIM-9 / Mk-82 / BFFG level structures outright
    const result = { destroyedCount: 0, damagedCount: 0, positions: [] };

    // Weapon-scaled permanent craters: 20 mm scorch -> 160 m BFFG wasteland.
    if (power >= 15) {
      const r = craterRadiusFor(power, splash);
      this.craters.push({ x: px, y: terrainHeight(px, pz), z: pz, r, damage: power });
      while (this.craters.length > MAX_CRATERS) this.craters.shift();
      this._cratersDirty = true;
    }

    const near = this._settlementsNear(px, pz, splash + 1600);
    for (const s of near) {
      const candidates = s.cells ? this._buildingsInBox(s, px, pz, splash + 140) : s.buildings;
      for (const b of candidates) {
        const key = buildingKey(s, b);
        if (this.destroyed.has(key) || this.collapsing.has(key)) continue;
        const reach = splash + Math.max(b.w, b.d) * 0.4;
        const dx = b.x - px;
        const dz = b.z - pz;
        const dist2 = dx * dx + dz * dz;
        if (dist2 > reach * reach) continue;

        // Distance falloff, floored so the blast edge still hurts.
        const dist = Math.sqrt(dist2);
        const falloff = clamp(1 - dist / (reach + 1), 0.25, 1);
        const dmg = power * falloff;

        const hpMax = this._hpFor(b);
        const prevHp = this.buildingHp.has(key) ? this.buildingHp.get(key) : hpMax;
        if (!heavy && prevHp - dmg > 0) {
          // Small arms: accumulate structural damage and char the block a bit.
          const hp = prevHp - dmg;
          this.buildingHp.set(key, hp);
          result.damagedCount++;
          // Only re-instance when the scorch tier visibly changes.
          if (Math.ceil((hp / hpMax) * 3) !== Math.ceil((prevHp / hpMax) * 3)) {
            this._needsRebuild = true;
          }
          continue;
        }
        this.buildingHp.delete(key);

        const g = this._ground(b);
        const minY = g.base;
        const topY = g.top;
        const seed = hash2(Math.round(b.x), Math.round(b.z), 0x2c1b3c6d);
        const h2 = hash2(Math.round(b.z), Math.round(b.x), 0x7f4a7c15);
        const lean = 0.14 + h2 * 0.18; // 0.14..0.32 rad
        // Burning and falling: the building stays standing (and shootable)
        // until the collapse timer runs out in update().
        this.collapsing.set(key, {
          key,
          b,
          s,
          minY,
          topY,
          height: Math.max(1, topY - minY),
          t: 0,
          duration: COLLAPSE_MIN + seed * COLLAPSE_SPAN,
          tiltX: lean * (seed < 0.5 ? -1 : 1),
          tiltZ: lean * (h2 < 0.5 ? -1 : 1),
          seed,
        });

        const baseY = Number.isFinite(b.y) ? b.y : terrainHeight(b.x, b.z);
        result.positions.push({ x: b.x, y: baseY + b.h * 0.45, z: b.z });
      }
    }

    result.destroyedCount = result.positions.length;
    this.stats.destroyed = this.destroyed.size + this.collapsing.size;
    this.stats.craters = this.craters.length;
    if (result.destroyedCount > 0 || heavy) this._needsRebuild = true;
    return result;
  }

  /** Register a finished collapse as a smouldering ruin emitter (capped). */
  _registerRuinFire(c) {
    this.ruinFires.push({
      key: c.key,
      x: c.b.x,
      y: c.minY + 1.4 + Math.min(6, c.height * 0.08),
      z: c.b.z,
      t: 0,
      life: RUIN_FIRE_LIFE,
      seed: c.seed,
    });
    while (this.ruinFires.length > RUIN_FIRE_CAP) this.ruinFires.shift();
  }

  /**
   * World-space ember/smoke emitters for collapsed buildings that are still
   * smouldering. Each entry lives RUIN_FIRE_LIFE seconds (75 s) after its
   * collapse finished; the rubble itself is permanent.
   */
  getRuinFirePoints() {
    const out = [];
    for (const f of this.ruinFires) {
      const life = f.life || RUIN_FIRE_LIFE;
      const progress = clamp(life > 0 ? f.t / life : 1, 0, 1);
      out.push({
        x: f.x,
        y: f.y,
        z: f.z,
        age: f.t,
        life,
        progress,
        intensity: 1 - progress,
      });
    }
    return out;
  }

  /**
   * First standing building hit by the world-space segment `p0 -> p1`.
   *
   * Exact slab ray/AABB test against each building's rotated footprint and its
   * full height, so ordnance aimed at a tower facade detonates on the wall
   * instead of falling through to the street. Buildings that are already flat
   * rubble are ignored; buildings mid-collapse use their current height.
   * Headless-safe: it only reads deterministic settlement data.
   *
   * Returns `{ x, y, z, t, key, building, settlement }` or `null`.
   */
  hitBuilding(p0, p1) {
    if (!p0 || !p1) return null;
    const ax = p0.x;
    const ay = p0.y;
    const az = p0.z;
    const ex = p1.x - ax;
    const ey = p1.y - ay;
    const ez = p1.z - az;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
        !Number.isFinite(ex) || !Number.isFinite(ey) || !Number.isFinite(ez)) {
      return null;
    }
    const len2 = ex * ex + ey * ey + ez * ez;
    if (len2 < 1e-9) return null;

    const mx = ax + ex * 0.5;
    const mz = az + ez * 0.5;
    const halfLen = 0.5 * Math.hypot(ex, ez);
    const near = this._settlementsNear(mx, mz, halfLen + 1600);

    let bestT = 1;
    let best = null;

    for (const s of near) {
      const sdx = s.x - mx;
      const sdz = s.z - mz;
      const sReach = s.radius + halfLen + 60;
      if (sdx * sdx + sdz * sdz > sReach * sReach) continue;

      const candidates = s.cells ? this._buildingsInBox(s, mx, mz, halfLen + 140) : s.buildings;
      for (const b of candidates) {
        const key = buildingKey(s, b);
        if (this.destroyed.has(key)) continue;

        const g = this._ground(b);
        const minY = g.base;
        let topY = g.top;
        const c = this.collapsing.get(key);
        if (c) {
          const remain = 1 - clamp(c.t / c.duration, 0, 1);
          topY = minY + Math.max(0.5, g.top - minY) * remain;
        }

        // Bounding circle around the segment midpoint rejects most buildings
        // with two multiplies, before the exact slab test.
        const br = Math.hypot(b.w, b.d) * 0.5;
        const bdx = b.x - mx;
        const bdz = b.z - mz;
        const bReach = br + halfLen;
        if (bdx * bdx + bdz * bdz > bReach * bReach) continue;

        // World -> building-local (inverse of rotation.y = rot as addBox uses).
        const cos = Math.cos(b.rot);
        const sin = Math.sin(b.rot);
        const dx0 = ax - b.x;
        const dz0 = az - b.z;
        const oX = dx0 * cos - dz0 * sin;
        const oZ = dx0 * sin + dz0 * cos;
        const dX = ex * cos - ez * sin;
        const dZ = ex * sin + ez * cos;

        const hw = b.w * 0.5;
        const hd = b.d * 0.5;
        let tMin = 0;
        let tMax = 1;

        // X slab
        if (Math.abs(dX) < 1e-9) {
          if (oX < -hw || oX > hw) continue;
        } else {
          let t1 = (-hw - oX) / dX;
          let t2 = (hw - oX) / dX;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        // Y slab
        if (Math.abs(ey) < 1e-9) {
          if (ay < minY || ay > topY) continue;
        } else {
          const inv = 1 / ey;
          let t1 = (minY - ay) * inv;
          let t2 = (topY - ay) * inv;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        // Z slab
        if (Math.abs(dZ) < 1e-9) {
          if (oZ < -hd || oZ > hd) continue;
        } else {
          let t1 = (-hd - oZ) / dZ;
          let t2 = (hd - oZ) / dZ;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }

        if (tMin < bestT) {
          bestT = tMin;
          best = { key, building: b, settlement: s };
        }
      }
    }

    if (!best) return null;
    return {
      x: ax + ex * bestT,
      y: ay + ey * bestT,
      z: az + ez * bestT,
      t: bestT,
      key: best.key,
      building: best.building,
      settlement: best.settlement,
    };
  }

  /**
   * World-space fire/smoke emitters for every burning, still-falling building.
   * `progress` runs 0 -> 1 across the collapse so VFX can scale the plume.
   */
  getCollapsingFirePoints() {
    const out = [];
    for (const c of this.collapsing.values()) {
      const progress = clamp(c.duration > 0 ? c.t / c.duration : 1, 0, 1);
      out.push({
        x: c.b.x,
        y: c.minY + c.height * 0.45 * (1 - progress),
        z: c.b.z,
        progress,
      });
    }
    return out;
  }

  /** Clear every destroyed building, in-flight collapse, partial damage and crater (mission reset / respawn). */
  resetDamage() {
    this.destroyed.clear();
    this.collapsing.clear();
    this.footprintCity?.clearSuppression();
    this._updateCollapseMesh(); // drops the collapse pool back to 0 instances
    this.buildingHp.clear();
    this.ruinFires.length = 0;
    this.craters.length = 0;
    this._cratersDirty = true;
    this._needsRebuild = true;
    this.stats.destroyed = 0;
    this.stats.craters = 0;
    this.stats.ruinFires = 0;
  }

  // Re-instance every building that is currently mid-collapse into the small
  // dedicated pool. Called once per frame while `collapsing` is non-empty (and
  // on the frame it empties, so `count` drops back to 0) instead of rebuilding
  // the whole city.
  _updateCollapseMesh() {
    const mesh = this.collapseMesh;
    if (!mesh) return;
    const cap = mesh.instanceMatrix.count;
    let n = 0;

    const addBox = (x, baseY, z, w, h, d, rot, color, tiltX = 0, tiltZ = 0) => {
      if (n >= cap || !(h > 0) || !(w > 0) || !(d > 0)) return false;
      _p.set(x, baseY, z);
      _e.set(tiltX, rot || 0, tiltZ);
      _q.setFromEuler(_e);
      _s.set(w, h, d);
      _m.compose(_p, _q, _s);
      mesh.setMatrixAt(n, _m);
      _c.setHex(color).convertSRGBToLinear();
      mesh.setColorAt(n, _c);
      n++;
      return true;
    };

    for (const c of this.collapsing.values()) {
      if (n >= cap) break;
      // Same grounding record the city rebuild uses, so the leaning block keeps
      // standing exactly where its intact counterpart stood.
      this._addCollapse(addBox, c.b, this._ground(c.b), c);
    }

    mesh.count = n;
    this._uploadInstances('collapse', mesh, n, n > 0);
  }

  // Live burn & collapse: the same footprint leans, shakes, shrinks and turns
  // from fire orange through ember red into charred black as `c.t` advances.
  _addCollapse(addBox, b, g, c) {
    const p = clamp(c.duration > 0 ? c.t / c.duration : 1, 0, 1);
    const eased = p * p * (3 - 2 * p);
    const h = (g.top - g.base) * (1 - eased);
    if (h < 0.6) return;
    const wobble = Math.sin(p * Math.PI) * (1 - p * 0.55);
    const shakeX = Math.sin(c.t * 9.5 + c.seed * 31.4) * 0.9 * wobble;
    const shakeZ = Math.cos(c.t * 11.7 + c.seed * 17.9) * 0.9 * wobble;
    const lean = Math.min(1, p * 1.5);
    const color = p < 0.35 ? 0xff6a1a : p < 0.75 ? 0xb8350c : 0x22201e;

    addBox(
      b.x + shakeX, g.base, b.z + shakeZ,
      b.w, h, b.d, b.rot, color,
      c.tiltX * lean, c.tiltZ * lean,
    );

    // Once it is properly coming down, a second broken slab shears off and
    // slides outwards so the silhouette is not just a shrinking prism.
    if (p > 0.35) {
      const fall = (p - 0.35) / 0.65;
      addBox(
        b.x + shakeX - c.tiltX * b.w * 1.6 * fall,
        g.base,
        b.z + shakeZ + c.tiltZ * b.d * 1.6 * fall,
        b.w * 0.55, h * 0.5, b.d * 0.55,
        b.rot + 0.45 * fall,
        p < 0.75 ? 0x6d2a10 : 0x2c2724,
        c.tiltX * lean * 1.5, c.tiltZ * lean * 1.5,
      );
    }
  }

  // Permanent ruin of one levelled building: a scorched debris core, 3-4
  // jagged broken wall stubs along the old footprint edge and two tilted
  // concrete slabs. Fully deterministic from the building position.
  _addRuin(addBox, b, g) {
    const base = g.base;
    const rx = Math.round(b.x);
    const rz = Math.round(b.z);
    const h1 = hash2(rx, rz, 0x9e3779b1);
    const h2 = hash2(rz, rx, 0x85ebca6b);
    const h3 = hash2(rx + 17, rz - 31, 0xc2b2ae35);
    const h4 = hash2(rx - 53, rz + 11, 0x27d4eb2f);
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    const cos = Math.cos(b.rot);
    const sin = Math.sin(b.rot);

    // Dark scorched debris core: low, wide and slightly skewed off-axis.
    addBox(
      b.x, base, b.z,
      b.w * (0.84 + h1 * 0.14),
      0.8 + h2 * 1.3,
      b.d * (0.84 + h3 * 0.14),
      b.rot + (h4 - 0.5) * 0.22,
      0x1a1817,
    );

    // Broken perimeter walls: 3-4 chars of the old facade, each a tall stub
    // plus a smaller jagged chunk sheared off its top.
    const pieces = 3 + (h1 > 0.5 ? 1 : 0);
    for (let i = 0; i < pieces; i++) {
      const a = hash2(rx + i * 131, rz - i * 71, 0x5bd1e995);
      const c = hash2(rx - i * 37, rz + i * 113, 0x1b56c4e9);
      const alongX = (i & 1) === 0; // stub runs along a ±Z wall
      const sign = (i & 2) ? 1 : -1;
      let lx;
      let lz;
      if (alongX) {
        lx = (a - 0.5) * b.w * 0.84;
        lz = sign * hd;
      } else {
        lx = sign * hw;
        lz = (c - 0.5) * b.d * 0.84;
      }
      const wx = b.x + lx * cos + lz * sin;
      const wz = b.z - lx * sin + lz * cos;

      const span = alongX ? b.w : b.d;
      const len = span * (0.2 + a * 0.24);
      const thick = 0.9 + c * 0.9;
      const stubH = 2.2 + c * 4.6;
      const wallRot = b.rot + (a - 0.5) * 0.16;

      addBox(
        wx, base, wz,
        alongX ? len : thick,
        stubH,
        alongX ? thick : len,
        wallRot,
        i & 1 ? 0x33302b : 0x2a2724,
        (a - 0.5) * 0.16, (c - 0.5) * 0.16,
      );
      // Jagged break: a narrower, lower chunk hanging off the top.
      addBox(
        wx + (c - 0.5) * 1.4, base, wz + (a - 0.5) * 1.4,
        alongX ? len * (0.32 + c * 0.22) : thick * 0.85,
        stubH * (0.32 + a * 0.3),
        alongX ? thick * 0.85 : len * (0.32 + c * 0.22),
        wallRot + (c - 0.5) * 0.5,
        0x3b342d,
        (c - 0.5) * 0.42, (a - 0.5) * 0.42,
      );
    }

    // Two tilted concrete slabs lying in the debris field.
    for (let i = 0; i < 2; i++) {
      const t = hash2(rx + 300 + i * 91, rz - 200 + i * 53, 0x2545f491);
      const s = hash2(rz + 400 - i * 61, rx - 100 + i * 79, 0x7f4a7c15);
      addBox(
        b.x + (t - 0.5) * b.w * 0.55,
        base + 0.2,
        b.z + (s - 0.5) * b.d * 0.55,
        b.w * (0.22 + t * 0.18),
        0.5 + s * 0.4,
        b.d * (0.16 + s * 0.16),
        b.rot + (t - 0.5) * 1.6,
        i === 0 ? 0x4a443d : 0x3c3732,
        0.22 + t * 0.26, (s - 0.5) * 0.34,
      );
    }
  }

  // Charred crater discs, draped on the terrain in one merged mesh.
  _rebuildCraters() {
    this._cratersDirty = false;
    if (!this.craterMesh) return;
    const RINGS = 18;
    const INNER = 12;
    const pos = [];
    const uv = [];
    const idx = [];
    for (const c of this.craters) {
      const base = pos.length / 3;
      const ground = Number.isFinite(c.y) ? c.y : terrainHeight(c.x, c.z);
      pos.push(c.x, ground - 0.55, c.z); // 0: bowl centre
      uv.push(0.5, 0.5);
      for (let i = 0; i < INNER; i++) {
        const a = (i / INNER) * Math.PI * 2;
        const rr = c.r * 0.55;
        const x = c.x + Math.cos(a) * rr;
        const z = c.z + Math.sin(a) * rr;
        pos.push(x, terrainHeight(x, z) - 0.25, z);
        uv.push(0.5 + Math.cos(a) * 0.275, 0.5 + Math.sin(a) * 0.275);
      }
      for (let i = 0; i < RINGS; i++) {
        const a = (i / RINGS) * Math.PI * 2;
        const x = c.x + Math.cos(a) * c.r;
        const z = c.z + Math.sin(a) * c.r;
        pos.push(x, terrainHeight(x, z) + 0.06, z);
        uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
      }
      const inner0 = base + 1;
      const outer0 = base + 1 + INNER;
      for (let i = 0; i < INNER; i++) {
        const i0 = inner0 + i;
        const i1 = inner0 + ((i + 1) % INNER);
        idx.push(base, i0, i1);
      }
      for (let i = 0; i < RINGS; i++) {
        const o0 = outer0 + i;
        const o1 = outer0 + ((i + 1) % RINGS);
        const i0 = inner0 + (i % INNER);
        const i1 = inner0 + ((i + 1) % INNER);
        idx.push(i0, o0, o1);
        idx.push(i0, o1, i1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    this.craterMesh.geometry.dispose();
    this.craterMesh.geometry = geo;
    this.craterMesh.visible = this.craters.length > 0;
    this.stats.craters = this.craters.length;
  }
}
