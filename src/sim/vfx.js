// Combat VFX — wingtip/LEX high-G vapor ribbons, transonic Mach cone,
// pooled explosions with shockwave rings and sparks, burning wreck smoke
// plumes, missile/flare smoke trails and the M61A1 muzzle flash.
//
// Everything is preallocated: geometry attributes and particle state live in
// typed arrays owned by the pools. spawn*() only writes into free slots, so a
// busy battlefield produces no per-frame garbage. `scene` may be null in
// headless tests: the pools then update without being attached to a scene.

import * as THREE from 'three';
import { clamp, smoothstep, mulberry32 } from '../world/noise.js';
import { CORE_TIME, DEBRIS_CAPACITY, DEBRIS_SMOKE_PERIOD, EXPLOSION_DURATION, FIREBALL_TIME, MAX_PLUMES, RING_TIME, SMOKE_COLUMN_TIME, hasPose } from './vfx/common.js';
import { ParticlePool } from './vfx/particle_pool.js';
import { VaporMachMethods } from './vfx/vapor_mach.js';
import { ExplosionMethods } from './vfx/explosions.js';
import { DebrisMuzzleMethods } from './vfx/debris_muzzle.js';
import { SmokeTrailMethods } from './vfx/smoke_trails.js';
import { getTunable } from '../core/tunables.js';
import { applyMixin } from '../core/mixin.js';

const SPEED_OF_SOUND = 340;

const BOOM_COOLDOWN = 4;

const PUFF_CAPACITY = 1400;

const SPARK_CAPACITY = 420;

// Fixed per-lobe geometry: radius factor, rise factor, size factor, churn rate.
// Deterministic, so the cluster has a recognisable, non-spherical silhouette.
const LOBE_ANGLE = [0.35, 2.25, 4.05, 5.55];

const LOBE_RADIUS = [0.44, 0.68, 0.52, 0.8];

const LOBE_RISE = [1.0, 0.52, 0.82, 0.3];

const LOBE_SIZE = [0.62, 0.48, 0.56, 0.72];

const LOBE_SPIN = [0.85, -1.3, 1.65, -0.55];

const DEBRIS_GRAVITY = -9.81;

const DEBRIS_SMOKE_AGE = 1.5;

const DEBRIS_SMOKE_SPEED = 12;

// Scratch objects for the instanced debris matrices (never reallocated).
const _dMat = new THREE.Matrix4();

const _dPos = new THREE.Vector3();

const _dScale = new THREE.Vector3();

const _dQuat = new THREE.Quaternion();

const _dEuler = new THREE.Euler();

// ------------------------------------------------------------------- CombatVFX
export class CombatVFX {
  constructor(scene) {
    this.scene = scene || null;
    this.group = new THREE.Group();
    this.group.name = 'combat-vfx';
    if (this.scene && typeof this.scene.add === 'function') this.scene.add(this.group);

    this.seed = 0x5f356495;
    this.rng = mulberry32(this.seed);

    // --- wingtip vapor ribbons -------------------------------------------
    this.vaporIntensity = 0;
    // LERX/strake vortices are a separate, later-arriving effect: the strake
    // only squeezes the air hard enough to condense at high AoA or high G.
    this.lerxIntensity = 0;
    // Shared shader clock, advanced once per update() so every ribbon material
    // samples the same uTime and the turbulence churns instead of strobing.
    this.vaporTime = 0;
    this.ribbons = [];
    this._buildRibbons();

    // --- transonic Mach cone ---------------------------------------------
    this.machIntensity = 0;
    this.sonicCooldown = 0;
    this._wasSupersonic = false;
    this.lastSonicBoom = false;
    this.mach = this._buildMachCone();

    // --- explosion pool ---------------------------------------------------
    // The fireball shader displaces this sphere along its own normal, so the
    // shell needs enough vertices for the cauliflower billows to read as
    // turbulence rather than as a lumpy low-poly blob.
    this._coreGeo = new THREE.SphereGeometry(1, 48, 34);
    this._ringGeo = new THREE.RingGeometry(0.82, 1, 48, 1);
    this._ringGeo.rotateX(-Math.PI / 2);
    this.explosions = [];
    this._explosionCursor = 0;
    // Shared shader clock for every fireball/lobe material, so the noise field
    // churns continuously instead of restarting with each detonation.
    this.explosionTime = 0;
    this._buildExplosions();

    // --- Feature 25: dynamic blast flash --------------------------------
    // A single shared warm-orange point light, preallocated and simply
    // repositioned/re-pulsed on detonation, so nearby skyscrapers, streets
    // and terrain catch the muzzle of the fireball.
    this._blastLight = new THREE.PointLight(0xff9b42, 0, 450, 1.5);
    this._blastLight.position.set(0, 0, 0);
    // Starts dark, so keep it out of every lit program's light loop.
    this._blastLight.visible = false;
    this.group.add(this._blastLight);
    this._blastPeak = 0;
    this._blastTimer = 0;
    this._blastDuration = 0.7;
    this._blastPhase = 0;

    // --- Feature 25: tumbling 3D debris field ---------------------------
    this.debris = this._buildDebris();
    this.activeDebris = 0;

    // --- persistent burning wreck plumes ----------------------------------
    this.plumes = [];
    this._plumeCursor = 0;
    for (let i = 0; i < MAX_PLUMES; i++) {
      this.plumes.push({
        active: false,
        pos: new THREE.Vector3(),
        remaining: 0,
        duration: 0,
        emitTimer: 0,
        seed: 0,
        rate: 4.2,
      });
    }

    // --- particle pools ---------------------------------------------------
    this.puffs = new ParticlePool(PUFF_CAPACITY, THREE.NormalBlending, 0.22, 0, 4);
    this.sparks = new ParticlePool(SPARK_CAPACITY, THREE.AdditiveBlending, 0.85, -14, 5);
    this.group.add(this.puffs.points);
    this.group.add(this.sparks.points);

    // --- cannon muzzle flash ----------------------------------------------
    this.muzzleTimer = 0;
    this._muzzlePhase = 0;
    this.muzzle = this._buildMuzzleFlash();

    this.activeParticles = 0;
    this.activeExplosions = 0;
    this.activePlumes = 0;
    this.activeDebris = 0;
    this.stats = {
      sonicBoom: false,
      activeParticles: 0,
      activeExplosions: 0,
      activePlumes: 0,
      activeDebris: 0,
    };
  }

  // ------------------------------------------------------------------ update
  /**
   * Force the jet-attached FX out of frame (wingtip/LEX vapour ribbons, Mach
   * cone, cannon muzzle flash). Their update() re-arms visibility every frame,
   * so call this AFTER update() while the plane is hidden. State is untouched.
   */
  hideJetFx() {
    for (let i = 0; i < this.ribbons.length; i++) {
      if (this.ribbons[i].mesh) this.ribbons[i].mesh.visible = false;
    }
    this.mach.mesh.visible = false;
    this.muzzle.mesh.visible = false;
  }

  update(dt, flight, weather, camera) {
    if (!(dt > 0)) dt = 0;
    const state = weather && weather.state ? weather.state : null;
    const windX = state && state.windX ? state.windX : 0;
    const windZ = state && state.windZ ? state.windZ : 0;

    this.sonicCooldown = Math.max(0, this.sonicCooldown - dt);

    // --- Mach cone & sonic boom ------------------------------------------
    let sonicBoom = false;
    const speed = this._flightSpeed(flight);
    // True Mach from the flight model's ISA air data when it has it: the HUD
    // speed is indicated, so 585 KIAS at 6000 ft is already Mach 0.99, not the
    // 0.88 that TAS / 340 at sea level would suggest.
    const machNow = flight && Number.isFinite(flight.mach) && flight.mach > 0
      ? flight.mach
      : speed / SPEED_OF_SOUND;
    const humid = state
      ? clamp(
        (state.coverage || 0) * 0.5 + (state.density || 0) * 0.3 + (state.rain || 0) * 0.45,
        0, 1,
      )
      : 0.15;
    if (flight) {
      if (machNow >= 1.0) {
        if (!this._wasSupersonic && this.sonicCooldown <= 0) {
          sonicBoom = true;
          this.sonicCooldown = BOOM_COOLDOWN;
        }
        this._wasSupersonic = true;
      } else {
        this._wasSupersonic = false;
      }
    }

    let machTarget = 0;
    if (machNow >= 0.95 && machNow <= 1.06) {
      machTarget = machNow < 1
        ? smoothstep(0.95, 1.0, machNow)
        : 1 - smoothstep(1.0, 1.06, machNow);
    }
    const machRate = machTarget > this.machIntensity ? 16 : 7;
    this.machIntensity += (machTarget - this.machIntensity) * (1 - Math.exp(-machRate * dt));
    if (this.machIntensity < 0.002 && machTarget === 0) this.machIntensity = 0;

    if (this.machIntensity > 0.002 && hasPose(flight)) {
      this.mach.mesh.visible = true;
      this.mach.mesh.position.copy(flight.position);
      this.mach.mesh.quaternion.copy(flight.quaternion);
      // The cloud only condenses in humid air (clear sky: vapor.dryAir of it).
      const dry = getTunable('vapor.dryAir');
      const wet = dry + (1 - dry) * smoothstep(0.03, 0.34, humid);
      const mu = this.mach.mat.uniforms;
      mu.uSize.value = (0.86 + this.machIntensity * 0.14) * getTunable('vapor.size');
      mu.uOpacity.value = 0.62 * this.machIntensity * wet
        * getTunable('vapor.intensity') * getTunable('vapor.cone');
      mu.uNear.value = getTunable('vapor.cockpitFade');
      mu.uTime.value = this.vaporTime;
      mu.uNight.value = weather && Number.isFinite(weather.night) ? clamp(weather.night, 0, 1) : 0;
    } else {
      this.mach.mesh.visible = false;
    }

    // --- high-G wingtip vapor ribbons ------------------------------------
    let vaporTarget = 0;
    let lerxTarget = 0;
    if (flight) {
      const g = Number.isFinite(flight.gForce) ? Math.abs(flight.gForce) : 1;
      const aoa = Number.isFinite(flight.aoa) ? Math.abs(flight.aoa) : 0;
      const airborne = !flight.onGround && speed > 90;
      const condition = airborne && (g > 3.4 || aoa > 0.17);
      if (condition) {
        const gPull = smoothstep(3.4, 6.0, g);
        const aoaPull = smoothstep(0.17, 0.30, aoa);
        const severity = Math.max(gPull, aoaPull);
        vaporTarget = clamp((0.55 + 0.45 * severity) * (0.82 + humid * 0.35), 0, 1);
      }
      // LERX/strake vortices: the strake pair only condenses hard once the jet
      // is genuinely loaded — above 10 deg AoA or 3.5G.
      if (airborne && (aoa > 0.1745 || g > 3.5)) {
        const aoaPull = smoothstep(0.1745, 0.32, aoa);
        const gPull = smoothstep(3.5, 7.0, g);
        lerxTarget = clamp(
          (0.5 + 0.5 * Math.max(aoaPull, gPull)) * (0.86 + humid * 0.28), 0, 1,
        );
      }
    }
    const vaporRate = vaporTarget > this.vaporIntensity ? 6.0 : 2.4;
    this.vaporIntensity += (vaporTarget - this.vaporIntensity)
      * (1 - Math.exp(-vaporRate * dt));
    if (this.vaporIntensity < 0.002 && vaporTarget === 0) this.vaporIntensity = 0;

    const lerxRate = lerxTarget > this.lerxIntensity ? 5.0 : 2.2;
    this.lerxIntensity += (lerxTarget - this.lerxIntensity)
      * (1 - Math.exp(-lerxRate * dt));
    if (this.lerxIntensity < 0.002 && lerxTarget === 0) this.lerxIntensity = 0;

    // One shared clock for every ribbon shader, so the turbulence churns.
    this.vaporTime += dt;
    const night = weather && Number.isFinite(weather.night) ? clamp(weather.night, 0, 1) : 0;
    for (let w = 0; w < this.ribbons.length; w++) {
      const ribbon = this.ribbons[w];
      const level = ribbon.kind === 'lerx' ? this.lerxIntensity : this.vaporIntensity;
      ribbon.mat.uniforms.uTime.value = this.vaporTime;
      ribbon.mat.uniforms.uTurb.value = level;
      ribbon.mat.uniforms.uNight.value = night;
      this._updateRibbon(ribbon, level, flight, camera, dt, windX, windZ);
    }

    // --- muzzle flash -----------------------------------------------------
    if (this.muzzleTimer > 0) {
      this.muzzleTimer = Math.max(0, this.muzzleTimer - dt);
      this._muzzlePhase += dt;
      if (hasPose(flight)) this._placeMuzzle(flight);
      const flicker = 0.65 + 0.35 * Math.sin(this._muzzlePhase * 140) * Math.sin(this._muzzlePhase * 61);
      const on = this.muzzleTimer > 0;
      this.muzzle.mesh.visible = on;
      this.muzzle.mat.opacity = on ? 0.9 * clamp(flicker, 0.25, 1) : 0;
      const k = on ? 0.85 + 0.3 * flicker : 1;
      this.muzzle.mesh.scale.setScalar(k);
    } else {
      this.muzzle.mesh.visible = false;
      this.muzzle.mat.opacity = 0;
    }

    // Shared clock for every fireball/lobe shader, advanced once per frame so the
    // gas churns continuously instead of restarting with each detonation.
    this.explosionTime += dt;

    // --- explosions -------------------------------------------------------
    let activeExplosions = 0;
    for (let i = 0; i < this.explosions.length; i++) {
      const e = this.explosions[i];
      if (!e.active) continue;

      e.t += dt;
      const t = e.t;

      // Incandescent core: additive white-yellow flash. It grows to ~9x scale and
      // is deliberately kept *inside* the fireball shell (which blooms to 11x),
      // so the white heat reads as the heart of the fire rather than a milky
      // dome swallowing it. Mega-blasts keep it burning for 2.8 s instead of 1.8 s.
      const coreT = t / (e.coreTime || CORE_TIME);
      if (coreT < 1) {
        const ease = 1 - (1 - coreT) * (1 - coreT);
        e.core.visible = true;
        e.core.position.copy(e.pos);
        const cs = e.scale * (0.9 + 8.0 * ease);
        e.core.scale.set(cs, cs, cs);
        // The core is a *flash*, not a second fireball: it burns white-hot for
        // the first few tenths of a second and then drops to a whisper, so it
        // cannot show through the fireball's eroded gaps as a pale sphere.
        e.coreMat.opacity = 0.85 * Math.pow(1 - coreT, 4.2);
      } else {
        e.core.visible = false;
        e.coreMat.opacity = 0;
      }

      // Normal-blended orange-red fireball shell, slightly slower to bloom and
      // the part that stays readable against a bright daytime sky. The shader's
      // uAge drives the temperature ramp (white-hot -> orange -> crimson soot).
      const fbT = t / (e.fireballTime || FIREBALL_TIME);
      e.fireballMat.uniforms.uTime.value = this.explosionTime;
      e.fireballMat.uniforms.uAge.value = clamp(fbT, 0, 1);
      if (fbT < 1) {
        const ease = 1 - Math.pow(1 - fbT, 1.7);
        const rise = fbT < 0.12 ? fbT / 0.12 : 1;
        e.fireball.visible = true;
        e.fireball.position.set(e.pos.x, e.pos.y + (e.mega ? 0.32 : 0.08) * e.scale * ease, e.pos.z);
        const fs = e.scale * (0.7 + 10.3 * ease);
        e.fireball.scale.set(fs, fs, fs);
        // The shader runs its own cooling fade (temperature ramp + thinning
        // density), so the pool only has to keep the burning mass fully solid —
        // any alpha below 1 here reads as a see-through bubble — and then let it
        // collapse into smoke over the last 40% of the fireball's life.
        const burnT = fbT < 0.6 ? 1 : (1 - fbT) / 0.4;
        e.fireballMat.opacity = rise * Math.pow(burnT, 1.3);
      } else {
        e.fireball.visible = false;
        e.fireballMat.opacity = 0;
      }

      // Feature 25: four churning lobes orbit out of the core on independent
      // phases, rise at different rates and squeeze/stretch as they billow.
      // They outlive the main shell slightly and dissolve into the smoke.
      const lobeSpan = e.fireballTime || FIREBALL_TIME;
      for (let L = 0; L < e.lobes.length; L++) {
        const lobe = e.lobes[L];
        const lt = t / (lobeSpan * (0.9 + 0.06 * L));
        lobe.material.uniforms.uTime.value = this.explosionTime;
        lobe.material.uniforms.uAge.value = clamp(lt, 0, 1);
        if (lt < 1) {
          const ease = 1 - Math.pow(1 - lt, 1.6);
          const ang = LOBE_ANGLE[L] + e.lobeSeed + lt * LOBE_SPIN[L];
          const rad = e.scale * LOBE_RADIUS[L] * (0.8 + 5.0 * ease);
          const rise = e.scale * LOBE_RISE[L] * (0.1 + 1.05 * ease);
          // Non-negative churn so a lobe never dips through the blast centre.
          const wobble = (0.5 + 0.5 * Math.sin(lt * 9.0 + LOBE_ANGLE[L])) * e.scale * 0.2;
          const ls = e.scale * LOBE_SIZE[L] * (0.55 + 5.4 * ease);
          const fadeIn = lt < 0.08 ? lt / 0.08 : 1;
          lobe.visible = true;
          lobe.position.set(
            e.pos.x + Math.cos(ang) * rad,
            e.pos.y + rise + wobble,
            e.pos.z + Math.sin(ang) * rad,
          );
          lobe.rotation.set(ang * 0.6, ang, ang * 0.35);
          lobe.scale.set(ls, ls * (0.84 + 0.16 * Math.sin(ang * 1.7)), ls);
          lobe.material.opacity = 0.78 * fadeIn * Math.pow(1 - lt, 0.85);
        } else {
          lobe.visible = false;
          lobe.material.opacity = 0;
        }
      }

      // Ground-hugging condensation shockwave ring: scale * 24 at full expansion,
      // so a BFFG mega-blast (scale 14) throws a ~336 m ring over 2.2 s.
      const ringT = t / (e.ringTime || RING_TIME);
      if (ringT < 1) {
        const ease = 1 - (1 - ringT) * (1 - ringT);
        e.ring.visible = true;
        e.ring.position.set(e.pos.x, e.pos.y + 0.6, e.pos.z);
        const rs = e.scale * (0.5 + 23.5 * ease);
        e.ring.scale.set(rs, rs, rs);
        e.ringMat.opacity = 0.82 * (1 - ringT) * (1 - ringT);
      } else {
        e.ring.visible = false;
        e.ringMat.opacity = 0;
      }

      // Bolling smoke column while the fireball is still hot. A mega-blast
      // keeps boiling for 6.5 s and every puff is a 20-40 m mushroom lobe.
      if (t < e.smokeTime) {
        e.smokeTimer -= dt;
        while (e.smokeTimer <= 0 && t < e.smokeTime) {
          e.smokeTimer += e.mega ? 0.1 : 0.085;
          if (e.mega) {
            this._emitMegaColumnSmoke(e, clamp(t / e.smokeTime, 0, 1));
          } else {
            this._emitExplosionSmoke(e, false, false);
          }
        }
      }

      if (t >= e.duration) {
        e.active = false;
        e.core.visible = false;
        e.ring.visible = false;
        e.fireball.visible = false;
        e.coreMat.opacity = 0;
        e.ringMat.opacity = 0;
        e.fireballMat.opacity = 0;
        for (let L = 0; L < e.lobes.length; L++) {
          e.lobes[L].visible = false;
          e.lobes[L].material.opacity = 0;
        }
        continue;
      }
      activeExplosions++;
    }

    // --- Feature 25: blast flash decay ------------------------------------
    if (this._blastTimer > 0) {
      this._blastTimer = Math.max(0, this._blastTimer - dt);
      this._blastPhase += dt;
      const k = this._blastDuration > 0 ? this._blastTimer / this._blastDuration : 0;
      // Fast initial flash with a slight fire flicker, then a smooth falloff.
      const flicker = 0.84 + 0.16 * Math.sin(this._blastPhase * 44.0 + 1.3);
      this._blastLight.intensity = this._blastTimer > 0
        ? this._blastPeak * k * k * flicker
        : 0;
    } else if (this._blastLight.intensity !== 0) {
      this._blastLight.intensity = 0;
    }
    // A dark light still costs a full light evaluation in every lit shader:
    // hide it instead of leaving it in the loop at intensity 0.
    this._blastLight.visible = this._blastLight.intensity > 0;

    // --- Feature 25: tumbling 3D debris -----------------------------------
    const d = this.debris;
    let activeDebris = 0;
    let instances = 0;
    for (let i = 0; i < DEBRIS_CAPACITY; i++) {
      if (!d.active[i]) continue;

      const life = d.life[i] - dt;
      if (life <= 0) {
        d.active[i] = 0;
        continue;
      }
      d.life[i] = life;

      d.vy[i] += DEBRIS_GRAVITY * dt;
      d.px[i] += d.vx[i] * dt;
      d.py[i] += d.vy[i] * dt;
      d.pz[i] += d.vz[i] * dt;
      d.rx[i] += d.avx[i] * dt;
      d.ry[i] += d.avy[i] * dt;
      d.rz[i] += d.avz[i] * dt;

      const floorY = d.floorY[i];
      if (d.py[i] <= floorY) {
        d.py[i] = floorY;
        if (!d.bounced[i]) {
          // First contact: lively bounce that flips and damps vertical speed.
          d.bounced[i] = 1;
          d.vy[i] = -d.vy[i] * 0.35;
          d.vx[i] *= 0.55;
          d.vz[i] *= 0.55;
          d.avx[i] *= 0.6;
          d.avy[i] *= 0.6;
          d.avz[i] *= 0.6;
        } else {
          // Settled: scrub the remaining slide and spin.
          d.vy[i] = 0;
          d.vx[i] *= 0.86;
          d.vz[i] *= 0.86;
          d.avx[i] *= 0.8;
          d.avy[i] *= 0.8;
          d.avz[i] *= 0.8;
        }
      }

      // Burning shards drag a dark, arcing smoke streamer behind them: while the
      // chunk is young and still fast, it peels off a compact soot puff (ember
      // tinted for the first 0.4 s) every ~45 ms at its exact position, so the
      // trail curves with the ballistic arc instead of following the chunk.
      if (d.smoking[i] && life > d.maxLife[i] - DEBRIS_SMOKE_AGE) {
        const fast = Math.abs(d.vy[i]) > DEBRIS_SMOKE_SPEED
          || d.vx[i] * d.vx[i] + d.vz[i] * d.vz[i]
            > DEBRIS_SMOKE_SPEED * DEBRIS_SMOKE_SPEED;
        if (fast) {
          d.trailTimer[i] -= dt;
          let guard = 0;
          while (d.trailTimer[i] <= 0 && guard < 3) {
            this._emitDebrisSmoke(d, i, d.maxLife[i] - life);
            d.trailTimer[i] += DEBRIS_SMOKE_PERIOD;
            guard++;
          }
          if (d.trailTimer[i] <= 0) d.trailTimer[i] = DEBRIS_SMOKE_PERIOD;
        }
      }

      // Fade the chunk out by shrinking it over its last ~35% of life.
      const fade = clamp(life / (d.maxLife[i] * 0.35), 0, 1);
      _dPos.set(d.px[i], d.py[i], d.pz[i]);
      _dQuat.setFromEuler(_dEuler.set(d.rx[i], d.ry[i], d.rz[i]));
      _dScale.set(d.sx[i] * fade, d.sy[i] * fade, d.sz[i] * fade);
      _dMat.compose(_dPos, _dQuat, _dScale);
      d.mesh.setMatrixAt(instances, _dMat);
      instances++;
      activeDebris++;
    }
    d.mesh.count = instances;
    if (instances > 0) {
      // Upload only the live instances (16 floats per matrix), not the pool.
      d.mesh.instanceMatrix.clearUpdateRanges();
      d.mesh.instanceMatrix.addUpdateRange(0, instances * 16);
      d.mesh.instanceMatrix.needsUpdate = true;
    }
    d.rendered = instances;
    d.activeDebris = activeDebris;
    this.activeDebris = activeDebris;

    // --- burning wreck plumes --------------------------------------------
    let activePlumes = 0;
    for (let i = 0; i < this.plumes.length; i++) {
      const p = this.plumes[i];
      if (!p.active) continue;

      p.remaining -= dt;
      if (p.remaining <= 0) {
        p.active = false;
        continue;
      }

      p.emitTimer -= dt;
      while (p.emitTimer <= 0) {
        p.emitTimer += 1 / p.rate;
        this._emitPlumeSmoke(p);
      }
      activePlumes++;
    }

    // --- particle pools ---------------------------------------------------
    const puffCount = this.puffs.update(dt, windX, windZ);
    const sparkCount = this.sparks.update(dt, windX, windZ);

    this.lastSonicBoom = sonicBoom;
    this.activeParticles = puffCount + sparkCount;
    this.activeExplosions = activeExplosions;
    this.activePlumes = activePlumes;
    this.stats.sonicBoom = sonicBoom;
    this.stats.activeParticles = this.activeParticles;
    this.stats.activeExplosions = activeExplosions;
    this.stats.activePlumes = activePlumes;
    this.stats.activeDebris = activeDebris;

    return {
      sonicBoom,
      activeParticles: this.activeParticles,
      activeExplosions,
      activePlumes,
      activeDebris,
    };
  }

  reset() {
    this.vaporIntensity = 0;
    this.lerxIntensity = 0;
    this.vaporTime = 0;
    for (let i = 0; i < this.ribbons.length; i++) {
      const r = this.ribbons[i];
      r.filled = 0;
      r.hist.fill(0);
      r.ages.fill(0);
      r.widths.fill(0);
      r.mat.uniforms.uTime.value = 0;
      r.mat.uniforms.uTurb.value = 0;
      r.mat.uniforms.uNight.value = 0;
      r.geo.setDrawRange(0, 0);
      r.posAttr.clearUpdateRanges();
      r.alphaAttr.clearUpdateRanges();
      r.mesh.visible = false;
    }

    this.machIntensity = 0;
    this.mach.mesh.visible = false;
    this.mach.mat.uniforms.uOpacity.value = 0;
    this.sonicCooldown = 0;
    this._wasSupersonic = false;
    this.lastSonicBoom = false;

    for (let i = 0; i < this.explosions.length; i++) {
      const e = this.explosions[i];
      e.active = false;
      e.t = 0;
      e.mega = false;
      e.duration = EXPLOSION_DURATION;
      e.coreTime = CORE_TIME;
      e.fireballTime = FIREBALL_TIME;
      e.ringTime = RING_TIME;
      e.smokeTime = SMOKE_COLUMN_TIME;
      e.smokeTimer = 0;
      e.core.visible = false;
      e.ring.visible = false;
      e.fireball.visible = false;
      e.coreMat.opacity = 0;
      e.ringMat.opacity = 0;
      e.fireballMat.opacity = 0;
      e.fireballMat.uniforms.uAge.value = 0;
      e.lobeSeed = 0;
      for (let L = 0; L < e.lobes.length; L++) {
        e.lobes[L].visible = false;
        e.lobes[L].material.opacity = 0;
        e.lobes[L].material.uniforms.uAge.value = 0;
      }
    }
    this._explosionCursor = 0;
    this.explosionTime = 0;

    for (let i = 0; i < this.plumes.length; i++) {
      this.plumes[i].active = false;
      this.plumes[i].remaining = 0;
    }
    this._plumeCursor = 0;

    this.puffs.clear();
    this.sparks.clear();

    this.muzzleTimer = 0;
    this.muzzle.mesh.visible = false;
    this.muzzle.mat.opacity = 0;

    // Feature 25: clear the blast flash and every debris chunk.
    this._blastTimer = 0;
    this._blastPeak = 0;
    this._blastPhase = 0;
    this._blastLight.intensity = 0;
    this._blastLight.visible = false;
    const d = this.debris;
    d.active.fill(0);
    d.bounced.fill(0);
    d.smoking.fill(0);
    d.trailTimer.fill(0);
    d.life.fill(0);
    d.maxLife.fill(0);
    d.cursor = 0;
    d.rendered = 0;
    d.activeDebris = 0;
    d.mesh.count = 0;
    d.mesh.instanceMatrix.clearUpdateRanges();
    d.mesh.instanceMatrix.needsUpdate = true;
    this.activeDebris = 0;

    this.rng = mulberry32(this.seed);
    this.activeParticles = 0;
    this.activeExplosions = 0;
    this.activePlumes = 0;
    this.stats.sonicBoom = false;
    this.stats.activeParticles = 0;
    this.stats.activeExplosions = 0;
    this.stats.activePlumes = 0;
    this.stats.activeDebris = 0;
  }
}

applyMixin(CombatVFX, VaporMachMethods);
applyMixin(CombatVFX, ExplosionMethods);
applyMixin(CombatVFX, DebrisMuzzleMethods);
applyMixin(CombatVFX, SmokeTrailMethods);
