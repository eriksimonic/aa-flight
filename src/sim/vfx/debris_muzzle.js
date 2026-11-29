// CombatVFX methods: tumbling debris field, M61A1 muzzle flash and ground placement.
// Split from src/sim/vfx.js; mixed into CombatVFX via applyMixin.

import * as THREE from 'three';
import { terrainHeight } from '../../world/terrain.js';
import { DEBRIS_CAPACITY, DEBRIS_SMOKE_PERIOD, TAU, hasPose } from './common.js';

// Debris trail smoke. The fastest third of every burst is modelled as a burning
// wing/fuselage shard: it drags a dark arcing smoke streamer behind it while it
// is still fast and young, exactly like the shrapnel in a real aircraft kill.
const DEBRIS_SMOKING_FRACTION = 0.35;

const GUN_PORT = new THREE.Vector3(-0.75, 0.25, -2.5);

const _local = new THREE.Vector3();

// Scratch list of the pool slots launched by one burst, so _spawnDebris() can
// pick out the fastest chunks without allocating (a burst is at most 44).
const _debrisBatch = new Int16Array(DEBRIS_CAPACITY);

export class DebrisMuzzleMethods {
  _buildDebris() {
    const geo = new THREE.BoxGeometry(1, 0.7, 0.85);
    // Concrete/steel rubble: lit by the scene's sun + our own blast flash, so
    // a Lambert material is enough and stays cheap with 160 instances.
    const mat = new THREE.MeshLambertMaterial({ color: 0x4a4540 });
    const mesh = new THREE.InstancedMesh(geo, mat, DEBRIS_CAPACITY);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.renderOrder = 5;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(mesh);

    return {
      capacity: DEBRIS_CAPACITY,
      mesh,
      cursor: 0,
      rendered: 0,
      activeDebris: 0,
      // Flat state, one entry per chunk: position, velocity, Euler angles,
      // angular velocity, size, lifetime, ground plane and occupancy.
      px: new Float32Array(DEBRIS_CAPACITY),
      py: new Float32Array(DEBRIS_CAPACITY),
      pz: new Float32Array(DEBRIS_CAPACITY),
      vx: new Float32Array(DEBRIS_CAPACITY),
      vy: new Float32Array(DEBRIS_CAPACITY),
      vz: new Float32Array(DEBRIS_CAPACITY),
      rx: new Float32Array(DEBRIS_CAPACITY),
      ry: new Float32Array(DEBRIS_CAPACITY),
      rz: new Float32Array(DEBRIS_CAPACITY),
      avx: new Float32Array(DEBRIS_CAPACITY),
      avy: new Float32Array(DEBRIS_CAPACITY),
      avz: new Float32Array(DEBRIS_CAPACITY),
      sx: new Float32Array(DEBRIS_CAPACITY),
      sy: new Float32Array(DEBRIS_CAPACITY),
      sz: new Float32Array(DEBRIS_CAPACITY),
      life: new Float32Array(DEBRIS_CAPACITY),
      maxLife: new Float32Array(DEBRIS_CAPACITY),
      floorY: new Float32Array(DEBRIS_CAPACITY),
      active: new Uint8Array(DEBRIS_CAPACITY),
      bounced: new Uint8Array(DEBRIS_CAPACITY),
      // Ember trail state: `smoking` flags the fastest chunks of a burst as
      // burning shards, `trailTimer` counts down to their next smoke puff.
      smoking: new Uint8Array(DEBRIS_CAPACITY),
      trailTimer: new Float32Array(DEBRIS_CAPACITY),
    };
  }

  _buildMuzzleFlash() {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffd07a,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const coneGeo = new THREE.ConeGeometry(0.22, 1.1, 8, 1, true);
    coneGeo.rotateX(-Math.PI / 2);
    const cone = new THREE.Mesh(coneGeo, mat);
    cone.position.z = -0.45;
    cone.frustumCulled = false;

    const coreGeo = new THREE.SphereGeometry(0.16, 8, 6);
    const core = new THREE.Mesh(coreGeo, mat);
    core.position.z = -0.05;
    core.frustumCulled = false;

    const mesh = new THREE.Group();
    mesh.add(cone);
    mesh.add(core);
    mesh.visible = false;
    mesh.renderOrder = 7;
    this.group.add(mesh);
    return { mesh, mat };
  }

  triggerMuzzleFlash(flight) {
    this.muzzleTimer = 0.06;
    if (hasPose(flight)) {
      this._placeMuzzle(flight);
      this.muzzle.mesh.visible = true;
    }
  }

  _placeMuzzle(flight) {
    _local.copy(GUN_PORT).applyQuaternion(flight.quaternion).add(flight.position);
    this.muzzle.mesh.position.copy(_local);
    this.muzzle.mesh.quaternion.copy(flight.quaternion);
  }

  // Ground plane for a chunk: real terrain when it lies below the blast,
  // otherwise the blast point itself (airburst over water/ridge).
  _groundBelow(pos) {
    const ground = terrainHeight(pos.x, pos.z);
    if (!Number.isFinite(ground) || ground > pos.y) return pos.y;
    return ground;
  }

  _allocDebris() {
    const d = this.debris;
    if (!d) return -1;
    for (let n = 0; n < DEBRIS_CAPACITY; n++) {
      const i = (d.cursor + n) % DEBRIS_CAPACITY;
      if (!d.active[i]) {
        d.cursor = (i + 1) % DEBRIS_CAPACITY;
        return i;
      }
    }
    // Saturated: recycle the oldest slot rather than growing the pool.
    const i = d.cursor;
    d.cursor = (i + 1) % DEBRIS_CAPACITY;
    return i;
  }

  // Feature 25: ballistic debris burst. 4 chips for cannon hits, 12 shrapnel
  // chunks for an AIM-9 kill, 22 rubble blocks for a Mk-82, 44 massive slabs
  // for the BFFG mega-blast — all written into the fixed 160-chunk pool.
  _spawnDebris(pos, scale) {
    const d = this.debris;
    if (!d) return 0;
    const mega = scale >= 10;
    const count = mega ? 44 : scale >= 3.5 ? 22 : scale >= 1.5 ? 12 : 4;
    const floorY = this._groundBelow(pos);
    const sizeK = 0.75 + Math.min(scale, 14) * 0.2;
    const speedK = Math.sqrt(scale);
    let launched = 0;

    for (let n = 0; n < count; n++) {
      const i = this._allocDebris();
      if (i < 0) break;

      const ang = this.rng() * TAU;
      const outward = (5 + this.rng() * 17) * speedK * (mega ? 1.2 : 1);
      const spread = 0.45 + this.rng() * 0.55;
      const base = (0.35 + this.rng() * 0.85) * sizeK;

      d.active[i] = 1;
      d.bounced[i] = 0;
      // A recycled slot must never inherit the previous chunk's ember trail.
      d.smoking[i] = 0;
      d.trailTimer[i] = 0;
      d.px[i] = pos.x + Math.cos(ang) * 0.8 * scale;
      d.py[i] = pos.y + 0.4 * scale + this.rng() * scale;
      d.pz[i] = pos.z + Math.sin(ang) * 0.8 * scale;
      d.vx[i] = Math.cos(ang) * outward * spread;
      d.vy[i] = (6 + this.rng() * 14) * speedK * (mega ? 1.35 : 1) + 4;
      d.vz[i] = Math.sin(ang) * outward * spread;
      d.rx[i] = this.rng() * TAU;
      d.ry[i] = this.rng() * TAU;
      d.rz[i] = this.rng() * TAU;
      d.avx[i] = (this.rng() - 0.5) * 11;
      d.avy[i] = (this.rng() - 0.5) * 11;
      d.avz[i] = (this.rng() - 0.5) * 11;
      d.sx[i] = base * (0.75 + this.rng() * 0.6);
      d.sy[i] = base * (0.5 + this.rng() * 0.5);
      d.sz[i] = base * (0.75 + this.rng() * 0.6);
      const life = mega ? 7 + this.rng() * 3 : 4 + this.rng() * 3;
      d.life[i] = life;
      d.maxLife[i] = life;
      d.floorY[i] = floorY;
      _debrisBatch[launched] = i;
      launched++;
    }

    // The fastest third of the burst is a burning wing/fuselage shard dragging
    // an arcing soot streamer behind it (see the debris update loop).
    this._markSmokingDebris(launched);
    return launched;
  }

  // Pick the fastest ~35% of a fresh burst and flag them as burning shards.
  // A plain O(n^2) sweep over the preallocated scratch list: n is at most 44
  // and it allocates nothing, which keeps the spawn path garbage-free.
  _markSmokingDebris(count) {
    const d = this.debris;
    const want = Math.max(1, Math.round(count * DEBRIS_SMOKING_FRACTION));
    for (let m = 0; m < want; m++) {
      let best = -1;
      let bestSpd = -1;
      for (let k = 0; k < count; k++) {
        const i = _debrisBatch[k];
        if (d.smoking[i]) continue;
        const spd = d.vx[i] * d.vx[i] + d.vy[i] * d.vy[i] + d.vz[i] * d.vz[i];
        if (spd > bestSpd) {
          bestSpd = spd;
          best = i;
        }
      }
      if (best < 0) break;
      d.smoking[best] = 1;
      // Stagger the first puff so the streamers do not pulse in lockstep.
      d.trailTimer[best] = this.rng() * DEBRIS_SMOKE_PERIOD;
    }
  }

  // One compact charcoal-brown puff peeling off a burning shard. Almost zero
  // inherited velocity, so the trail hangs where the chunk has been instead of
  // riding along with it; the first 0.4 s carry an ember tint.
  _emitDebrisSmoke(d, i, age) {
    const ember = age < 0.4 ? 1 - age / 0.4 : 0;
    const shade = 0.075 + this.rng() * 0.045;
    this.puffs.spawn(
      d.px[i], d.py[i], d.pz[i],
      d.vx[i] * 0.05 + (this.rng() - 0.5) * 0.6,
      d.vy[i] * 0.04 + 0.4 + this.rng() * 0.6,
      d.vz[i] * 0.05 + (this.rng() - 0.5) * 0.6,
      0.55 + this.rng() * 0.55,
      0.8 + this.rng() * 0.8 + ember * 0.5,
      shade + 0.62 * ember,
      shade * 0.95 + 0.24 * ember,
      shade * 0.86 + 0.04 * ember,
      0.78, 0.9 + 0.6 * ember, 0.85, 2.6,
    );
  }
}
