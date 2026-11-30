// An isolated cumulonimbus over Caven, raining on Lokavec.
//
// Summer thunderstorms in the upper Vipava valley build over the Trnovski
// gozd rim (sun-heated slopes + the escarpment lifting the moist sea breeze)
// and hang over Lokavec / Ajdovscina, which is why Lokavec gets so much rain.
// One cell at a time. Most are modest shower clouds (congestus 3.5-5.5 km
// tall, a drizzle or light shower, no lightning: with a low sun behind you
// that is all a rainbow needs); some grow into a real thunderstorm (8-9 km,
// anvil, heavy rain, lightning). Each runs a life cycle:
//   growth   0.00-0.22  congestus tower shoots from ~3 km to the tropopause
//   mature   0.22-0.70  anvil spreads downwind, heavy rain shaft, lightning
//   decay    0.70-1.00  rain stops, tower collapses, the orphan anvil thins
// then a new cell forms near Lokavec. The cell drifts slowly with the
// steering wind (storms here are anchored by the terrain).
//
// Outputs uniforms for the raymarcher (tower / anvil / rain shaft envelope),
// an in-cloud flash position, cloud-to-ground bolts (camera-facing ribbons in
// the main scene, so rain and cloud in front of them dim them correctly) and
// strike events for thunder.
//
// Headless-safe: the bolt meshes are plain THREE objects.
import * as THREE from 'three';
import { clamp, smoothstep } from '../../world/noise.js';

// Lokavec village ~(−1000, −3000); the cell forms over the Caven slope just
// north of it so the rain shaft stands over the village.
export const LOKAVEC = { x: -1000, z: -3000 };
const HOME = { x: -1200, z: -4300 };
const PERIOD = 1800;      // s per cell life
const START_PHASE = 0.42; // a freshly chosen preset shows a mature cell (full anvil, rain)
const BASE = 1150;        // m ASL, humid summer LCL over the valley
// Cell types: [probability, tower radius, top, anvil, rain, lightning]
const TYPES = {
  shower: { p: 0.6, R: [1100, 1500], top: [3500, 5500], anvil: 0, rain: [0.35, 0.7], lightning: false },
  storm: { p: 0.4, R: [1500, 1900], top: [8000, 9200], anvil: 0.75, rain: [0.85, 1.0], lightning: true },
};
const rnd = (a) => a[0] + Math.random() * (a[1] - a[0]);

const MAX_BOLTS = 3;
const BOLT_SEGS = 48;

export class StormCell {
  constructor(scene) {
    this.strength = 0;     // eases in/out with the preset
    this.phase = START_PHASE;
    this.x = HOME.x;
    this.z = HOME.z;
    this.base = BASE;
    this._pickType();
    this.R = this.type.R;
    this.top = this.type.top;
    this.anvil = 1;
    this.rain = 1;
    this.tower = 1;
    this.flash = 0;        // in-cloud flash intensity
    this.flashPos = new THREE.Vector3();
    this.sceneFlash = 0;   // distance-attenuated flash for sky / scene light
    this._nextFlash = 3;
    this._pulses = [];     // [{t, amp}] return strokes of the current flash
    this._flashT = 0;
    this.onStrike = null;  // (distanceM, cloudToGround) => void
    this.heightFn = null;
    this.bolts = [];
    this.group = new THREE.Group();
    this.group.name = 'storm-cell-bolts';
    if (scene) scene.add(this.group);
    for (let i = 0; i < MAX_BOLTS; i++) this.bolts.push(makeBolt(this.group));
  }

  get active() { return this.strength > 0.002; }

  /** Choose what the next cell grows into (or force: 'shower' | 'storm'). */
  _pickType(force) {
    const name = force || (Math.random() < TYPES.shower.p ? 'shower' : 'storm');
    const t = TYPES[name];
    this.type = {
      name,
      R: rnd(t.R),
      top: rnd(t.top),
      anvil: t.anvil,
      rain: rnd(t.rain),
      lightning: t.lightning,
    };
  }

  /**
   * Deterministic state for a frozen capture: full strength (thunderstorm
   * preset) or none, a mature mid-range cell at HOME, no flash or bolts in
   * flight. A following update(0) derives the envelope from this.
   */
  pin(weather) {
    const want = weather?.presetName === 'thunderstorm' ? 1 : 0;
    this.strength = want;
    this.phase = START_PHASE;
    this.x = HOME.x;
    this.z = HOME.z;
    const name = this.forceType || 'storm';
    const t = TYPES[name];
    const mid = (a) => (a[0] + a[1]) / 2;
    this.type = { name, R: mid(t.R), top: mid(t.top), anvil: t.anvil, rain: mid(t.rain), lightning: t.lightning };
    this.flash = 0;
    this.sceneFlash = 0;
    this._pulses = [];
    this._flashT = 0;
    this._nextFlash = 1e9;
    for (const b of this.bolts) b.mesh.visible = false;
  }

  update(dt, weather, camera, wind) {
    const want = weather?.presetName === 'thunderstorm' ? 1 : 0;
    if (want && this.strength < 0.002) {
      // Preset just chosen: start with a mature cell over Lokavec.
      this.phase = START_PHASE;
      this.x = HOME.x;
      this.z = HOME.z;
      this._pickType(this.forceType);
    }
    this.strength += (want - this.strength) * (1 - Math.exp(-dt / 5));
    if (!want && this.strength < 0.002) this.strength = 0;
    if (!this.active) {
      this.flash = 0;
      this.sceneFlash = 0;
      for (const b of this.bolts) b.mesh.visible = false;
      return;
    }

    this.phase += dt / PERIOD;
    if (this.phase >= 1) {
      this.phase -= 1;
      // A new cell forms over the rim near Lokavec.
      this.x = HOME.x + (Math.random() - 0.5) * 2200;
      this.z = HOME.z + (Math.random() - 0.5) * 1400;
      this._pickType(this.forceType);
    }
    // Slow drift with the steering wind (the terrain anchors the cell).
    const wx = wind?.x ?? 0, wz = wind?.z ?? 0;
    this.x += wx * 0.12 * dt;
    this.z += wz * 0.12 * dt;
    this.windDir = Math.hypot(wx, wz) > 0.3 ? { x: wx / Math.hypot(wx, wz), z: wz / Math.hypot(wx, wz) } : { x: 1, z: 0 };

    const ph = this.phase;
    const grow = smoothstep(0.0, 0.22, ph);
    const decay = smoothstep(0.7, 1.0, ph);
    const ty = this.type;
    const start = Math.min(ty.top, BASE + 1500);
    this.top = start + (ty.top - start) * grow - 0.12 * (ty.top - BASE) * decay;
    this.R = ty.R * (0.55 + 0.45 * smoothstep(0.0, 0.3, ph));
    this.anvil = ty.anvil * smoothstep(0.18, 0.4, ph) * (1 - smoothstep(0.88, 1.0, ph));
    this.rain = ty.rain * smoothstep(0.2, 0.3, ph) * (1 - smoothstep(0.7, 0.85, ph));
    this.tower = 1 - 0.75 * decay;

    this._updateLightning(dt, camera);
  }

  _updateLightning(dt, camera) {
    const live = this.type.lightning ? this.rain * this.strength : 0;
    this._nextFlash -= dt;
    if (live > 0.25 && this._nextFlash <= 0) {
      // Mature Cb: a flash every few seconds to ~20 s, a third cloud-to-ground.
      this._nextFlash = 3 + Math.random() * 14 / Math.max(0.4, live);
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * this.R * 0.7;
      const fx = this.x + Math.cos(a) * r, fz = this.z + Math.sin(a) * r;
      const cg = Math.random() < 0.35;
      this.flashPos.set(fx, cg ? this.base + 900 : this.base + 2500 + Math.random() * 4500, fz);
      // 2-4 return strokes over ~0.3 s.
      const n = 2 + Math.floor(Math.random() * 3);
      this._pulses = [];
      let t = 0;
      for (let i = 0; i < n; i++) {
        this._pulses.push({ t, amp: i === 0 ? 1 : 0.5 + Math.random() * 0.5 });
        t += 0.04 + Math.random() * 0.11;
      }
      this._flashT = 0;
      if (cg) this._strike(fx, fz);
      if (this.onStrike && camera?.position) {
        const d = Math.hypot(fx - camera.position.x, this.flashPos.y - camera.position.y, fz - camera.position.z);
        this.onStrike(d, cg);
      }
    }
    this._flashT += dt;
    let f = 0;
    for (const p of this._pulses) {
      const u = this._flashT - p.t;
      if (u >= 0) f = Math.max(f, p.amp * Math.exp(-u / 0.035));
    }
    this.flash = f * this.strength;
    if (camera?.position) {
      const d = Math.hypot(this.flashPos.x - camera.position.x, this.flashPos.z - camera.position.z);
      this.sceneFlash = this.flash * clamp(2500 / Math.max(1, d), 0.04, 1);
    }
    for (const b of this.bolts) {
      if (!b.mesh.visible) continue;
      b.age += dt;
      const k = b.age < 0.6 ? f : 0;
      b.mat.uniforms.uIntensity.value = k * 9 + (b.age < 0.6 ? 0.6 * Math.exp(-b.age / 0.2) : 0);
      if (b.age > 0.6) b.mesh.visible = false;
    }
  }

  /** Build a jagged, branching cloud-to-ground bolt from the base to the ground. */
  _strike(x, z) {
    const b = this.bolts.find((q) => !q.mesh.visible) || this.bolts[0];
    const ground = this.heightFn ? Math.max(0, this.heightFn(x, z)) : 0;
    const pts = [];
    let px = x, pz = z, py = this.base + 150;
    const steps = 22;
    const dy = (py - ground) / steps;
    pts.push([px, py, pz]);
    for (let i = 1; i <= steps; i++) {
      px += (Math.random() - 0.5) * 140;
      pz += (Math.random() - 0.5) * 140;
      py = i === steps ? ground : py - dy * (0.7 + Math.random() * 0.6);
      pts.push([px, Math.max(ground, py), pz]);
    }
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i], pts[i + 1], 1]);
    // Two or three side branches that fizzle out.
    const nb = 2 + Math.floor(Math.random() * 2);
    for (let k = 0; k < nb; k++) {
      let j = 2 + Math.floor(Math.random() * (pts.length * 0.6));
      let [bx, by, bz] = pts[j];
      for (let s = 0; s < 6; s++) {
        const nx = bx + (Math.random() - 0.5) * 220;
        const nz = bz + (Math.random() - 0.5) * 220;
        const ny = by - dy * (0.5 + Math.random() * 0.6);
        if (ny < ground) break;
        segs.push([[bx, by, bz], [nx, ny, nz], 0.45 - s * 0.06]);
        bx = nx; by = ny; bz = nz;
      }
    }
    fillBolt(b, segs.slice(0, BOLT_SEGS));
    b.age = 0;
    b.mesh.visible = true;
  }

  /** Rain intensity 0..1 at a world point (for the near-camera rain). */
  rainAt(x, y, z) {
    if (!this.active || this.rain <= 0.01 || y > this.base) return 0;
    const drift = (this.base - y) * 0.35;
    const cx = this.x + (this.windDir?.x ?? 0) * drift, cz = this.z + (this.windDir?.z ?? 0) * drift;
    const rr = this.R * 0.7;
    const d = Math.hypot(x - cx, z - cz);
    return this.rain * this.strength * (1 - smoothstep(rr * 0.35, rr, d));
  }
}

// Camera-facing ribbon segments: each segment is a quad expanded in the
// vertex shader perpendicular to the view direction.
function makeBolt(group) {
  const n = BOLT_SEGS;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 4 * 3), 3));
  geo.setAttribute('aOther', new THREE.BufferAttribute(new Float32Array(n * 4 * 3), 3));
  geo.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(n * 4), 1));
  geo.setAttribute('aWidth', new THREE.BufferAttribute(new Float32Array(n * 4), 1));
  const idx = [];
  for (let i = 0; i < n; i++) {
    const v = i * 4;
    idx.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
  }
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uIntensity: { value: 0 } },
    vertexShader: /* glsl */`
      attribute vec3 aOther;
      attribute float aSide;
      attribute float aWidth;
      varying float vSide;
      void main() {
        vec4 a = modelViewMatrix * vec4(position, 1.0);
        vec4 b = modelViewMatrix * vec4(aOther, 1.0);
        vec3 dir = normalize(b.xyz - a.xyz);
        vec3 perp = normalize(cross(dir, normalize(a.xyz)));
        // Real bolts are cm wide but the glow channel reads ~5-10 m; keep at
        // least ~1.5 px so a distant strike is still a crisp line.
        float w = aWidth > 0.0 ? max(6.0 * aWidth, -a.z * 0.0022) : 0.0;
        a.xyz += perp * aSide * w;
        vSide = aSide;
        gl_Position = projectionMatrix * a;
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uIntensity;
      varying float vSide;
      void main() {
        float core = 1.0 - smoothstep(0.0, 1.0, abs(vSide));
        gl_FragColor = vec4(vec3(0.82, 0.88, 1.0) * uIntensity * (0.35 + core), 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.visible = false;
  group.add(mesh);
  return { mesh, mat, geo, age: 0 };
}

function fillBolt(b, segs) {
  const pos = b.geo.attributes.position.array;
  const oth = b.geo.attributes.aOther.array;
  const side = b.geo.attributes.aSide.array;
  const wid = b.geo.attributes.aWidth.array;
  pos.fill(0); wid.fill(0);
  // Unused segments: zero width and a valid (vertical) direction.
  for (let i = 1; i < oth.length; i += 3) { oth[i - 1] = 0; oth[i] = 1; oth[i + 1] = 0; }
  segs.forEach(([p0, p1, w], i) => {
    const v = i * 4;
    const verts = [[p0, p1, -1], [p0, p1, 1], [p1, p0, -1], [p1, p0, 1]];
    verts.forEach(([p, o, s], k) => {
      pos.set(p, (v + k) * 3);
      // For the far end, "other" points back, so flip the side to keep the
      // quad consistent.
      oth.set(o, (v + k) * 3);
      side[v + k] = k < 2 ? s : -s;
      wid[v + k] = w;
    });
  });
  b.geo.attributes.position.needsUpdate = true;
  b.geo.attributes.aOther.needsUpdate = true;
  b.geo.attributes.aSide.needsUpdate = true;
  b.geo.attributes.aWidth.needsUpdate = true;
}
