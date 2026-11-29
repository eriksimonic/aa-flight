// CombatVFX methods: pooled fireball/explosion spawning, blast-core puffs and explosion smoke.
// Split from src/sim/vfx.js; mixed into CombatVFX via applyMixin.

import * as THREE from 'three';
import { clamp, smoothstep } from '../../world/noise.js';
import { CORE_TIME, EXPLOSION_DURATION, FIREBALL_TIME, RING_TIME, SMOKE_COLUMN_TIME, TAU } from './common.js';

const MAX_EXPLOSIONS = 12;

const INITIAL_SMOKE_PUFFS = 14;

const HOT_SMOKE_PUFFS = 5; // of the initial burst, ember-lit

const SPARK_MIN = 20;

const SPARK_MAX = 28;

// Feature 24: the BFFG mega-blast (scale = 14) is a different animal — an
// 8.5 s apocalyptic mushroom with a ~336 m shockwave ring (scale * 24), a
// dense 26-puff plasma/fireball burst and 32-40 high-velocity embers.
const MEGA_SCALE = 10;

const MEGA_DURATION = 8.5;

const MEGA_CORE_TIME = 2.8;

const MEGA_FIREBALL_TIME = 2.8;

const MEGA_RING_TIME = 2.2;

const MEGA_SMOKE_TIME = 6.5;

const MEGA_INITIAL_PUFFS = 26;

const MEGA_SPARK_MIN = 32;

const MEGA_SPARK_MAX = 40;

const LOBE_COUNT = 4;

const LOBE_COLORS = [0xff6e1a, 0xff4410, 0xff9926, 0x3a241a];

export class ExplosionMethods {
  /**
   * Turbulent procedural fireball. A flat MeshBasicMaterial sphere reads as a
   * plastic orange balloon, so the fireball shell and its four lobes share this
   * ShaderMaterial instead:
   *
   *  - the vertex stage displaces the sphere along its own normal with a
   *    multi-octave billow field, breaking the perfect silhouette into a
   *    churning, asymmetrical cauliflower mass and rebuilding the shading
   *    normal from the displaced surface (finite differences);
   *  - the fragment stage lays a temperature ramp over two octaves of noise
   *    scrolled upward through the fireball: incandescent white-yellow core ->
   *    roaring orange flames -> crimson embers -> charcoal soot crust, with the
   *    crevices between billows staying hot long after the shells crust over;
   *  - the silhouette is eroded by that same turbulence, so the shell never
   *    shows a hard plastic sphere outline.
   *
   * `opacity` and `color` are re-exposed as accessors over uOpacity/uColor, so
   * every existing caller — and tests/vfx_test.mjs — keeps reading and writing
   * them exactly as it did on the MeshBasicMaterial this replaces.
   */
  _fireballMaterial(color, seed, soot = 0) {
    const uniforms = {
      uTime: { value: 0 },
      uAge: { value: 0 },
      uSeed: { value: seed },
      uSoot: { value: soot },
      uOpacity: { value: 0 },
      uColor: { value: new THREE.Color(color) },
    };

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms,
      vertexShader: /* glsl */`
        uniform float uTime;
        uniform float uAge;
        uniform float uSeed;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        varying float vNoise;

        float hash31(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }

        // Trilinear value noise: cheap, smooth, and enough for two octaves of
        // gas turbulence.
        float noise3(vec3 p) {
          vec3 i = floor(p);
          vec3 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float n000 = hash31(i);
          float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
          float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
          float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
          float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
          float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
          float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
          float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
          float nx00 = mix(n000, n100, f.x);
          float nx10 = mix(n010, n110, f.x);
          float nx01 = mix(n001, n101, f.x);
          float nx11 = mix(n011, n111, f.x);
          return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
        }

        // Radial billow: how far the shell bulges in a given direction. Deliberately
        // low frequency and smooth — the mesh only has ~36 segments, so the fine
        // cauliflower detail is carried by the per-pixel erosion in the fragment
        // stage instead. High-frequency displacement here would alias into
        // per-vertex normal noise and make the shell look like cut glass.
        float billow(vec3 dir) {
          float n1 = noise3(dir * 2.2 + vec3(uSeed, -uTime * 0.45, uSeed * 0.7));
          float n2 = noise3(dir * 4.2 + vec3(uTime * 0.28, -uTime * 0.62, uSeed * 1.7));
          float n = n1 * 0.72 + n2 * 0.28;
          // The shell churns harder as it cools and drags soot, but stays
          // anchored to its radius so the pooled mesh scale still means
          // "fireball radius".
          float amp = 0.28 + 0.30 * clamp(uAge, 0.0, 1.0);
          return (n - 0.5) * amp * 2.0;
        }

        void main() {
          vec3 dir = normalize(position);
          // Tangent frame for a finite-difference normal of the displaced shell.
          // mix/step instead of a ternary keeps this branchless on WebGL1.
          vec3 up = mix(vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), step(0.985, abs(dir.y)));
          vec3 t1 = normalize(cross(up, dir));
          vec3 t2 = cross(dir, t1);

          float eps = 0.09;
          vec3 d1 = normalize(dir + t1 * eps);
          vec3 d2 = normalize(dir + t2 * eps);
          float b0 = billow(dir);
          float b1 = billow(d1);
          float b2 = billow(d2);

          vec3 p0 = dir * (1.0 + b0);
          vec3 p1 = d1 * (1.0 + b1);
          vec3 p2 = d2 * (1.0 + b2);
          vec3 nrm = normalize(cross(p1 - p0, p2 - p0));

          vec4 mv = modelViewMatrix * vec4(p0, 1.0);
          vNormal = normalize(normalMatrix * nrm);
          vViewDir = normalize(-mv.xyz);
          vLocalPos = p0;
          vNoise = b0;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */`
        precision highp float;
        uniform float uTime;
        uniform float uAge;
        uniform float uSeed;
        uniform float uSoot;
        uniform float uOpacity;
        uniform vec3 uColor;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        varying float vNoise;

        float hash31(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }

        float noise3(vec3 p) {
          vec3 i = floor(p);
          vec3 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float n000 = hash31(i);
          float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
          float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
          float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
          float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
          float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
          float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
          float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
          float nx00 = mix(n000, n100, f.x);
          float nx10 = mix(n010, n110, f.x);
          float nx01 = mix(n001, n101, f.x);
          float nx11 = mix(n011, n111, f.x);
          return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
        }

        void main() {
          vec3 N = normalize(vNormal);
          vec3 V = normalize(vViewDir);
          float rim = pow(1.0 - abs(dot(N, V)), 1.6);

          // Two octaves of turbulence scrolled upward through the fireball: the
          // noise field rises with the gas, so the pattern churns rather than
          // sliding past.
          vec3 q = vLocalPos * (4.2 + 2.6 * uAge);
          q.y -= uTime * (1.1 + 1.3 * uAge);
          float f1 = noise3(q + vec3(uSeed * 1.3));
          float f2 = noise3(q * 2.3 + vec3(-uTime * 1.7, uSeed * 2.1, uTime * 1.0));
          // Value noise clusters around 0.5, so stretch it back to a full 0..1
          // range and give it contrast: that is what turns a gentle cloud into
          // distinct billows with deep crevices between them.
          float f = smoothstep(0.30, 0.72, f1 * 0.70 + f2 * 0.30);

          // Temperature. "hot" is the global cooling curve (white-hot at birth,
          // cold soot at the end of the fireball's life); "crev" is the sharpened
          // crevice network between the billows, which stays incandescent long
          // after the exposed shells crust over. The base term is deliberately
          // high so a young fireball is roaring orange everywhere, with white
          // heat only in the cracks; the top of the mass runs cooler than the
          // ground-hugging base, where the fuel is densest.
          float heat = clamp(1.0 - f, 0.0, 1.0);
          float crev = smoothstep(0.40, 0.86, heat);
          float age = clamp(uAge + uSoot * 0.35, 0.0, 1.0);
          float hot = 1.0 - smoothstep(0.10, 1.05, age);
          float temp = hot * (0.55 + 0.45 * crev)
            + vLocalPos.y * 0.16
            - rim * 0.22
            - vNoise * 1.2;
          // Detonation flash: the first ~0.25 of the life is white-heat.
          temp += (1.0 - smoothstep(0.0, 0.25, age)) * 0.30 * (0.5 + 0.5 * crev);
          temp = clamp(temp, 0.0, 1.0);

          vec3 sootCol = vec3(0.06, 0.055, 0.05);
          vec3 crimson = vec3(0.42, 0.08, 0.02);
          vec3 orange = vec3(1.25, 0.42, 0.06);
          vec3 whiteHot = vec3(1.85, 1.35, 0.55);

          vec3 col = sootCol;
          col = mix(col, crimson, smoothstep(0.05, 0.26, temp));
          col = mix(col, orange, smoothstep(0.24, 0.52, temp));
          col = mix(col, whiteHot, smoothstep(0.66, 0.92, temp));

          // Hot crevices glow brighter than the billow faces; the fresnel rim
          // glows while the shell is young, then thickens into a soot crust.
          col *= 1.0 + crev * 0.25;
          col += orange * rim * 0.40 * hot;
          float crust = smoothstep(0.30, 1.0, age) * (0.40 + 0.60 * rim);
          col = mix(col, sootCol * (0.85 + 0.5 * f), crust * 0.8);

          // Per-lobe palette: the fiery lobes warm their flames, the dark lobe
          // pulls its cooling crust toward soot so it ties into the rising plume.
          col = mix(col, col * (0.5 + 1.25 * uColor), 0.30 * (1.0 - temp));

          // Eroded, turbulent edge: no hard sphere outline anywhere. The base
          // erosion term is cut further by the turbulence at the silhouette, so
          // the boundary is a torn, noisy skin instead of a polygonal arc.
          float edge = smoothstep(0.15, 0.72, (1.0 - rim * 0.55) * (0.55 + 0.65 * f));
          edge *= smoothstep(0.30, 0.62, f + (1.0 - rim) * 0.30);
          // Burning gas is densely opaque. A soft rim gradient would leave a
          // pale annulus around a dense middle — i.e. a glass bubble with a
          // shell — so the body is thresholded into a solid mass whose boundary
          // is the noise contour, then it thins into a wispy veil as it cools.
          float density = mix(1.95, 0.75, smoothstep(0.15, 1.0, age));
          float solid = smoothstep(0.26, 0.50, edge * density);
          // Where the gas thins, darken it toward soot instead of opening a
          // window onto the sky: real holes in a fireball are smoke, and a
          // see-through gap is what makes a shell read as glass.
          float thin = 1.0 - smoothstep(0.26, 0.50, edge * density);
          col = mix(col, vec3(0.16, 0.10, 0.07) * (0.7 + 0.5 * f), thin * 0.55);
          float a = solid * uOpacity;
          if (a < 0.004) discard;

          gl_FragColor = vec4(col, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    // Backwards compatibility: the pools (and the tests) treat this material
    // exactly like the MeshBasicMaterial it replaced.
    Object.defineProperty(mat, 'opacity', {
      configurable: true,
      enumerable: true,
      get() { return uniforms.uOpacity.value; },
      set(v) { uniforms.uOpacity.value = v; },
    });
    Object.defineProperty(mat, 'color', {
      configurable: true,
      enumerable: true,
      get() { return uniforms.uColor.value; },
      set(v) {
        if (v && typeof v === 'object' && typeof v.r === 'number') {
          uniforms.uColor.value.copy(v);
        } else {
          uniforms.uColor.value.set(v);
        }
      },
    });

    return mat;
  }

  _buildExplosions() {
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xfff0b8,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const core = new THREE.Mesh(this._coreGeo, coreMat);
      core.frustumCulled = false;
      core.visible = false;
      core.renderOrder = 6;
      this.group.add(core);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffa64d,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const ring = new THREE.Mesh(this._ringGeo, ringMat);
      ring.frustumCulled = false;
      ring.visible = false;
      ring.renderOrder = 6;
      this.group.add(ring);

      // Opaque-ish orange-red shell. Additive fire vanishes against a bright
      // sky; this one is normal-blended so the blast reads in daylight too, and
      // it shades as turbulent incandescent gas rather than a flat orange ball.
      const fireballMat = this._fireballMaterial(0xff5a18, 1.7 + i * 1.13, 0);
      const fireball = new THREE.Mesh(this._coreGeo, fireballMat);
      fireball.frustumCulled = false;
      fireball.visible = false;
      fireball.renderOrder = 5;
      this.group.add(fireball);

      // Feature 25: four extra fireball lobes per slot, each with its own
      // material so it can billow, churn and fade independently. Index 3 is a
      // dark, nearly-blackened lobe that drags the cluster into the smoke
      // column; the rest are fiery orange shades.
      const lobes = [];
      for (let L = 0; L < LOBE_COUNT; L++) {
        // Index LOBE_COUNT - 1 is the soot lobe: uSoot fast-forwards its cooling
        // curve so it crusts over into charcoal while the others still roar.
        const lobeMat = this._fireballMaterial(
          LOBE_COLORS[L],
          4.3 + i * 2.07 + L * 1.71,
          L === LOBE_COUNT - 1 ? 1 : 0,
        );
        const lobe = new THREE.Mesh(this._coreGeo, lobeMat);
        lobe.frustumCulled = false;
        lobe.visible = false;
        lobe.renderOrder = L === LOBE_COUNT - 1 ? 4 : 5;
        this.group.add(lobe);
        lobes.push(lobe);
      }

      this.explosions.push({
        active: false,
        t: 0,
        duration: EXPLOSION_DURATION,
        scale: 1,
        smokeTimer: 0,
        mega: false,
        lobeSeed: 0,
        // Per-slot stage timings: a mega-blast stretches every one of them.
        coreTime: CORE_TIME,
        fireballTime: FIREBALL_TIME,
        ringTime: RING_TIME,
        smokeTime: SMOKE_COLUMN_TIME,
        pos: new THREE.Vector3(),
        core,
        coreMat,
        ring,
        ringMat,
        fireball,
        fireballMat,
        lobes,
      });
    }
  }

  // ---------------------------------------------------------------- spawning
  spawnExplosion(pos, scale = 1) {
    const s = clamp(scale || 1, 0.15, 30);
    let slot = null;
    for (let n = 0; n < MAX_EXPLOSIONS; n++) {
      const idx = (this._explosionCursor + n) % MAX_EXPLOSIONS;
      if (!this.explosions[idx].active) {
        slot = this.explosions[idx];
        this._explosionCursor = (idx + 1) % MAX_EXPLOSIONS;
        break;
      }
    }
    if (!slot) {
      slot = this.explosions[this._explosionCursor];
      this._explosionCursor = (this._explosionCursor + 1) % MAX_EXPLOSIONS;
    }

    slot.active = true;
    slot.t = 0;
    // Feature 24: a mega-blast lingers for 8.5 s with a long-burning core and
    // fireball plus a slow 336 m shockwave; everything smaller keeps the exact
    // Feature 21 timings (5.5 s / 1.8 s / 1.35 s).
    const mega = s >= MEGA_SCALE;
    slot.mega = mega;
    slot.duration = mega ? MEGA_DURATION : EXPLOSION_DURATION;
    slot.coreTime = mega ? MEGA_CORE_TIME : CORE_TIME;
    slot.fireballTime = mega ? MEGA_FIREBALL_TIME : FIREBALL_TIME;
    slot.ringTime = mega ? MEGA_RING_TIME : RING_TIME;
    slot.smokeTime = mega ? MEGA_SMOKE_TIME : SMOKE_COLUMN_TIME;
    slot.scale = s;
    slot.smokeTimer = 0;
    slot.pos.set(pos.x || 0, pos.y || 0, pos.z || 0);
    slot.core.visible = true;
    slot.ring.visible = true;
    slot.fireball.visible = true;
    // Feature 25: give the lobe cluster its own churn phase and start every
    // lobe at the blast centre (update() then throws them outward).
    slot.lobeSeed = this.rng() * TAU;
    // Fresh noise seed (and restart the cooling clock) per detonation, so no
    // two fireballs churn identically out of the shared material pool.
    slot.fireballMat.uniforms.uSeed.value = slot.lobeSeed * 2.3;
    slot.fireballMat.uniforms.uAge.value = 0;
    slot.fireballMat.opacity = 0;
    for (let L = 0; L < slot.lobes.length; L++) {
      const lobe = slot.lobes[L];
      lobe.visible = true;
      lobe.position.copy(slot.pos);
      lobe.scale.setScalar(0.001);
      lobe.material.uniforms.uSeed.value = slot.lobeSeed * 3.7 + L * 1.9;
      lobe.material.uniforms.uAge.value = 0;
      lobe.material.opacity = 0;
    }

    // 20–28 gravity-arcing hot embers and debris (32–40, much faster, for the
    // BFFG mega-blast).
    const sparks = mega
      ? MEGA_SPARK_MIN + Math.floor(this.rng() * (MEGA_SPARK_MAX - MEGA_SPARK_MIN + 1))
      : SPARK_MIN + Math.floor(this.rng() * (SPARK_MAX - SPARK_MIN + 1));
    const megaBoost = Math.pow(s, 0.35);
    for (let i = 0; i < sparks; i++) {
      const theta = this.rng() * Math.PI * 2;
      const phi = this.rng() * 2 - 1;
      const rho = Math.sqrt(Math.max(0, 1 - phi * phi));
      const spd = mega
        ? (22 + this.rng() * 52) * megaBoost
        : (8 + this.rng() * 28) * Math.sqrt(s);
      const sparkSize = mega
        ? (0.16 + this.rng() * 0.2) * Math.min(s, 8)
        : (0.16 + this.rng() * 0.2) * Math.min(s, 3);
      this.sparks.spawn(
        slot.pos.x, slot.pos.y + 0.4 * s, slot.pos.z,
        Math.cos(theta) * rho * spd,
        Math.abs(phi) * spd * 0.8 + 5,
        Math.sin(theta) * rho * spd,
        mega ? 0.9 + this.rng() * 1.2 : 0.55 + this.rng() * 0.85,
        sparkSize,
        1.0, 0.55 + this.rng() * 0.3, 0.12,
        0.95, 0, 0.25, -0.55,
      );
    }

    // Dense detonation burst; the rest of the column is emitted while the
    // fireball is still hot (see update()).
    if (mega) {
      for (let i = 0; i < MEGA_INITIAL_PUFFS; i++) this._emitMegaBurstPuff(slot, i);
    } else {
      for (let i = 0; i < INITIAL_SMOKE_PUFFS; i++) {
        this._emitExplosionSmoke(slot, true, i >= INITIAL_SMOKE_PUFFS - HOT_SMOKE_PUFFS);
      }
    }

    // White-hot multi-core ground fireball plus a thick charcoal soot collar.
    this._emitBlastCorePuffs(slot);

    // Feature 25: pulse the shared blast light and throw the debris field.
    this._fireBlastFlash(slot.pos, s);
    this._spawnDebris(slot.pos, s);

    return slot;
  }

  /**
   * Feature 24: one building-fire pulse — a bright flickering flame puff plus a
   * thick dark smoke puff. Headless-safe, allocation-free (only writes into the
   * preallocated puff pool). Returns the number of puffs emitted.
   */
  spawnFirePuff(pos, scale = 1) {
    const p = pos && typeof pos === 'object' ? pos : null;
    const sc = clamp(Number.isFinite(scale) ? scale : 1, 0.2, 6);
    const px = p && Number.isFinite(p.x) ? p.x : 0;
    const py = p && Number.isFinite(p.y) ? p.y : 0;
    const pz = p && Number.isFinite(p.z) ? p.z : 0;
    const jitter = 0.4 * sc;

    // Flame: #ff6e1a -> #ffb43a, short and violently buoyant.
    const lr = 1 - this.rng() * 0.1;
    this.puffs.spawn(
      px + (this.rng() - 0.5) * jitter,
      py + this.rng() * 0.5 * sc,
      pz + (this.rng() - 0.5) * jitter,
      (this.rng() - 0.5) * 1.6 * sc,
      (5.5 + this.rng() * 4.5) * sc,
      (this.rng() - 0.5) * 1.6 * sc,
      0.6 + this.rng() * 0.5,
      (0.9 + this.rng() * 0.8) * sc,
      1.0, (0.43 + this.rng() * 0.24) * lr, (0.10 + this.rng() * 0.10) * lr,
      0.86, 2.2, 0.55, 1.8,
    );

    // Soot: #1e1d1c, long-lived, drifting downwind with the weather system.
    this.puffs.spawn(
      px + (this.rng() - 0.5) * jitter,
      py + 0.7 * sc + this.rng() * 0.6 * sc,
      pz + (this.rng() - 0.5) * jitter,
      (this.rng() - 0.5) * 1.0 * sc,
      (2.0 + this.rng() * 2.2) * sc,
      (this.rng() - 0.5) * 1.0 * sc,
      2.8 + this.rng() * 1.7,
      (1.6 + this.rng() * 1.4) * sc,
      0.118, 0.114, 0.110,
      0.62, 1.6, 0.9, 2.2,
    );

    return 2;
  }

  // Incandescent multi-core ground fireball: three to five white-hot blobs at
  // the blast centre (bright enough for the tonemapper to bloom them) buried in
  // a wide, slowly expanding charcoal-brown soot cloud, so the detonation has a
  // molten heart wrapped in rolling black smoke instead of one flat orange dome.
  _emitBlastCorePuffs(e) {
    const s = clamp(e.scale, 0.4, 6);
    const cores = e.mega ? 5 : 4;
    for (let i = 0; i < cores; i++) {
      const ang = (i / cores) * TAU + e.lobeSeed;
      const rad = (0.22 + this.rng() * 0.42) * s;
      const k = 0.9 + this.rng() * 0.1; // warm yellow-white, HDR-bright
      this.puffs.spawn(
        e.pos.x + Math.cos(ang) * rad,
        e.pos.y + (0.3 + this.rng() * 0.45) * s,
        e.pos.z + Math.sin(ang) * rad,
        Math.cos(ang) * (1.0 + this.rng() * 2.4) * s,
        (7 + this.rng() * 6) * s,
        Math.sin(ang) * (1.0 + this.rng() * 2.4) * s,
        0.55 + this.rng() * 0.5,
        (1.8 + this.rng() * 1.6) * s,
        1.0 * k, 0.86 * k, 0.42 * k,
        0.92, 3.8, 0.55, 2.4,
      );
    }

    // Thick soot collar: dark, brown-black, wide and slow, expanding as it
    // climbs so the fire sits inside a turbulent charcoal cloud.
    const soot = e.mega ? 9 : 6;
    for (let i = 0; i < soot; i++) {
      const ang = this.rng() * TAU;
      const rad = (0.5 + this.rng() * 1.6) * s;
      const shade = 0.085 + this.rng() * 0.05;
      this.puffs.spawn(
        e.pos.x + Math.cos(ang) * rad,
        e.pos.y + (0.4 + this.rng() * 1.4) * s,
        e.pos.z + Math.sin(ang) * rad,
        Math.cos(ang) * (1.6 + this.rng() * 3.2) * s,
        (3.2 + this.rng() * 4.0) * s,
        Math.sin(ang) * (1.6 + this.rng() * 3.2) * s,
        2.6 + this.rng() * 2.4,
        (2.6 + this.rng() * 2.6) * s,
        shade, shade * 0.93, shade * 0.82,
        0.66, 2.6, 0.7, 2.3,
      );
    }
  }

  // Feature 25: re-pulse the shared blast light. Intensity and range scale
  // with the ordnance; the decay window stretches 0.7 s -> 1.4 s.
  _fireBlastFlash(pos, scale) {
    const light = this._blastLight;
    if (!light) return;
    light.position.set(pos.x, pos.y + Math.max(4, scale * 2), pos.z);
    light.distance = clamp(scale * 45, 90, 900);
    this._blastPeak = clamp(scale * 18, 12, 260);
    this._blastDuration = clamp(0.7 + scale * 0.05, 0.7, 1.4);
    this._blastTimer = this._blastDuration;
    this._blastPhase = 0;
    light.intensity = this._blastPeak;
    light.visible = light.intensity > 0;
  }

  // Feature 24: the BFFG detonation burst is a three-way mix — fiery
  // orange-gold fireball lobes, cyan-white plasma flash and dense charcoal
  // mushroom smoke — all at mega scale.
  _emitMegaBurstPuff(e, i) {
    const s = Math.min(e.scale, 12);
    const k = s / 12;
    const ang = this.rng() * Math.PI * 2;
    const rad = this.rng() * 3.2 * s * 0.5;
    const x = e.pos.x + Math.cos(ang) * rad;
    const z = e.pos.z + Math.sin(ang) * rad;
    const y = e.pos.y + 0.5 * s + this.rng() * 2.2 * s;
    const out = Math.cos(ang) * (6 + this.rng() * 10) * k;
    const outZ = Math.sin(ang) * (6 + this.rng() * 10) * k;

    if (i < 10) {
      // Liquid-fire lobes: bright orange-gold, blooming outward.
      const f = 0.88 + this.rng() * 0.12;
      this.puffs.spawn(
        x, y, z, out, 8 + this.rng() * 9, outZ,
        1.6 + this.rng() * 1.4,
        (5 + this.rng() * 5) * k,
        1.0 * f, (0.52 + this.rng() * 0.14) * f, 0.06 * f,
        0.85, 2.4, 0.6, 2.8,
      );
    } else if (i < 15) {
      // Cyan-white plasma flash: the warhead's thermobaric core igniting.
      const f = 0.9 + this.rng() * 0.1;
      this.puffs.spawn(
        x, y, z, out * 1.6, 14 + this.rng() * 10, outZ * 1.6,
        0.7 + this.rng() * 0.6,
        (4 + this.rng() * 5) * k,
        0.62 * f, 0.95 * f, 1.0,
        0.9, 5.5, 0.5, 3.4,
      );
    } else {
      // Dense charcoal mushroom smoke, already climbing hard at t = 0.
      const shade = 0.10 + this.rng() * 0.08;
      this.puffs.spawn(
        x, y, z, out, 10 + this.rng() * 12, outZ,
        4.5 + this.rng() * 3.0,
        (7 + this.rng() * 6) * k,
        shade, shade * 0.97, shade * 0.92,
        0.8, 4.2, 0.7, 2.4,
      );
    }
  }

  // The stem-and-cap column of a lingering mega mushroom: emissions start
  // higher and rise harder as the cloud billows up.
  _emitMegaColumnSmoke(e, column) {
    const s = Math.min(e.scale, 12);
    const k = s / 12;
    const ang = this.rng() * Math.PI * 2;
    const spread = (2.5 + 7.5 * column) * s * 0.5;
    const rad = this.rng() * spread;
    const shade = 0.09 + this.rng() * 0.08;
    this.puffs.spawn(
      e.pos.x + Math.cos(ang) * rad,
      e.pos.y + (1.2 + 9.5 * column) * s * 0.5 + this.rng() * 2.0 * s * 0.5,
      e.pos.z + Math.sin(ang) * rad,
      Math.cos(ang) * (2 + this.rng() * 3),
      4.0 + this.rng() * 4.0 + 4.0 * column,
      Math.sin(ang) * (2 + this.rng() * 3),
      4.0 + this.rng() * 3.0,
      (6 + this.rng() * 6) * k,
      shade, shade * 0.97, shade * 0.92,
      0.72, 3.0 + 2.0 * column, 0.7, 2.2,
    );
  }

  _emitExplosionSmoke(e, initial = false, hot = false) {
    const s = Math.min(e.scale, 4);
    const spread = (initial ? 1.6 : 2.6) * s;
    const ang = this.rng() * Math.PI * 2;
    const rad = this.rng() * spread;
    const life = 3.0 + this.rng() * 2.5;

    if (hot) {
      // Ember-lit puff at the fireball surface: burning fuel, not soot.
      const k = 0.82 + this.rng() * 0.18;
      this.puffs.spawn(
        e.pos.x + Math.cos(ang) * rad * 0.55,
        e.pos.y + 0.7 * s + this.rng() * 1.2 * s,
        e.pos.z + Math.sin(ang) * rad * 0.55,
        Math.cos(ang) * (1.5 + this.rng() * 2.2),
        3.0 + this.rng() * 3.0,
        Math.sin(ang) * (1.5 + this.rng() * 2.2),
        life * 0.62,
        (2.2 + this.rng() * 2.4) * Math.max(0.6, s),
        1.0 * k, 0.38 * k, 0.08 * k,
        0.7, 3.4, 0.7, 2.2,
      );
      return;
    }

    // Charcoal puffs. Emissions later in the column start higher and rise
    // harder, which builds the classic stem-and-cap mushroom.
    const column = initial ? 0 : clamp(e.t / SMOKE_COLUMN_TIME, 0, 1);
    const base = initial ? 0.8 * s : (1.2 + 5.5 * column) * s;
    const shade = 0.09 + this.rng() * 0.07;
    this.puffs.spawn(
      e.pos.x + Math.cos(ang) * rad,
      e.pos.y + base + this.rng() * 1.6 * s,
      e.pos.z + Math.sin(ang) * rad,
      Math.cos(ang) * (1 + this.rng() * 1.5),
      2.2 + this.rng() * 2.4 + (initial ? 0 : 2.0 * column),
      Math.sin(ang) * (1 + this.rng() * 1.5),
      life,
      (2.0 + this.rng() * 2.2) * Math.max(0.6, s),
      shade, shade * 0.97, shade * 0.92,
      0.62, 2.4 + 1.6 * column, 0.7, 2.1,
    );
  }
}
