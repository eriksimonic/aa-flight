// Animated OSM highway traffic for the Vipava Valley.
//
// Virtual cars cruise the real baked OpenStreetMap polylines (H4 expressway,
// the Vipava valley arteries and the coastal roads) and are drawn as two
// instanced pools of glowing streaks: warm-white headlights for traffic coming
// towards the camera and crimson taillights for traffic pulling away. The
// streaky look is what sells night traffic from altitude; there is no car body
// geometry at all, so the whole system is two draw calls.
//
// Direction & lane coherence is the whole point of the system:
//   - every road carries two pre-offset lane polylines (right-hand traffic), so
//     a car never jumps laterally at a polyline vertex and never drives on the
//     wrong side,
//   - all cars of one lane share one class speed, so nobody overtakes anybody
//     (the old random 18..34 m/s spread made streaking dots merge, split and
//     "blink" as they passed through each other),
//   - density comes from real headway (a car every ~7.5 s of travel) instead of
//     a share of the vehicle budget, so an expressway no longer turns into a
//     crowded chain of lights,
//   - brightness is per-instance and view dependent: headlights face the
//     camera while a car closes, taillights once it has passed, both fade out
//     with distance and at the polyline ends instead of popping.
//
// The class is headless-safe: `new RoadTrafficSystem(null)` still normalizes
// the roads, spawns vehicles and advances them along their polylines, so
// `tests/living_vipava_test.mjs` can verify motion and wrapping without WebGL.
import * as THREE from 'three';
import { terrainHeight } from './terrain.js';
import { hash2, clamp } from './noise.js';

// Roads shorter than this read as driveways at 10 km altitude; skip them.
const MIN_ROAD_LENGTH = 350; // metres of polyline
const MAX_ROADS = 180; // longest/major polylines kept per theater
const LIGHT_LIFT = 1.15; // lamps this far above the sampled terrain
const CULL_RANGE = 22000; // streaks are sub-pixel beyond this
const CULL_FADE_START = 0.72; // fraction of CULL_RANGE where glows start to die
const END_FADE = 70; // metres of ramp-in/out at each polyline end
const OPACITY_DAY = 0.18; // subtle daytime glint
const OPACITY_NIGHT = 0.95; // full glowing streaks after dusk

// Road classes: 0 = secondary, 1 = trunk/primary, 2 = motorway/expressway.
const CLASS_SECONDARY = 0;
const CLASS_PRIMARY = 1;
const CLASS_MOTORWAY = 2;

// Cruise bands (m/s) per class. The headless acceptance test pins every speed
// inside 18..34 m/s, so village streets cruise at ~18-20 m/s instead of the
// 12-16 m/s a real hamlet road would see.
const SPEED_BANDS = [
  [18, 20.5], // secondary
  [20, 23], // trunk / primary
  [28, 33], // motorway / expressway
];

// Right-hand lane offset (metres off the centreline) per class.
const LANE_OFFSETS = [1.5, 1.8, 1.8];

// Realistic spacing: a car every `speed * HEADWAY_SECONDS` metres of lane.
const HEADWAY_SECONDS = 7.5;
const MIN_SPACING = 130;
const MAX_SPACING = 260;
const MAX_PER_DIRECTION = 60; // sanity cap for one immense polyline
const MAX_PASSES = 6; // leftover budget redistribution passes

// Vehicle budget per quality preset. The instanced pools are sized once.
const VEHICLES_BY_QUALITY = { low: 120, medium: 220, high: 320 };

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _m = new THREE.Matrix4();
// Transient sample target (position + unit tangent); callers read it at once.
const _smp = { x: 0, y: 0, z: 0, tx: 0, tz: 1 };

/** Smooth 0..1 ramp; the JS twin of GLSL smoothstep. */
function smooth01(edge0, edge1, x) {
  const span = edge1 - edge0;
  const t = clamp(span !== 0 ? (x - edge0) / span : 0, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * One vehicle's logical state and world position.
 * `x/y/z` is the car centre (for tests, stats and culling); the visual
 * streaks are placed ~2.7 m fore and ~2.5 m aft of it.
 */
function makeVehicle(roadIndex, s, dir, speed) {
  return { road: roadIndex, s, dir, speed, x: 0, y: 0, z: 0 };
}

/**
 * Offset a polyline into one traffic lane.
 *
 * `offset` is positive for the right-hand lane of the +s direction. Each
 * vertex uses the bisector tangent of its neighbours, so the lane polyline
 * chamfers through junctions instead of jumping sideways by the full lateral
 * offset the way a raw per-segment normal does.
 */
function offsetPolyline(points, offset) {
  const n = points.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const p0 = points[i > 0 ? i - 1 : 0];
    const p1 = points[i < n - 1 ? i + 1 : n - 1];
    let tx = p1.x - p0.x;
    let tz = p1.z - p0.z;
    const len = Math.hypot(tx, tz);
    if (len > 1e-6) {
      tx /= len;
      tz /= len;
    } else {
      tx = 0;
      tz = 1;
    }
    out[i] = { x: points[i].x - tz * offset, z: points[i].z + tx * offset };
  }
  return out;
}

export class RoadTrafficSystem {
  /**
   * @param {THREE.Scene|{add:Function,remove:Function}|null} scene
   *        null keeps the whole system headless (no meshes are built).
   * @param {object|null} preset QUALITY preset; only `name` is read.
   */
  constructor(scene = null, preset = null) {
    this.scene = scene || null;
    this.preset = preset || {};
    const quality = String(this.preset.name || 'medium').toLowerCase();
    this.maxVehicles = VEHICLES_BY_QUALITY[quality] || VEHICLES_BY_QUALITY.medium;

    this.roads = [];
    this.vehicles = [];
    this.stats = { roads: 0, vehicles: 0, visible: 0 };

    this.headMesh = null;
    this.tailMesh = null;
    this.headMaterial = null;
    this.tailMaterial = null;
    this._opacity = -1;

    if (!this.scene) return;

    // Headlights: a long warm-white streak; taillights: a shorter, redder one.
    // Both are additive glows: on a dark valley floor an additive streak reads
    // as emitted light, and it lets the per-instance colour fade to black
    // (invisible) instead of drawing a dark box over the terrain.
    this.headMaterial = new THREE.MeshBasicMaterial({
      color: 0xfff2d2,
      toneMapped: false,
      transparent: true,
      opacity: OPACITY_DAY,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.tailMaterial = new THREE.MeshBasicMaterial({
      color: 0xff2a1e,
      toneMapped: false,
      transparent: true,
      opacity: OPACITY_DAY,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const headGeo = new THREE.BoxGeometry(0.7, 0.42, 5.6);
    const tailGeo = new THREE.BoxGeometry(0.6, 0.36, 4.2);
    this.headMesh = new THREE.InstancedMesh(headGeo, this.headMaterial, this.maxVehicles);
    this.tailMesh = new THREE.InstancedMesh(tailGeo, this.tailMaterial, this.maxVehicles);
    for (const mesh of [this.headMesh, this.tailMesh]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // Per-instance brightness: distance fade, end-of-road fade and the
      // view-dependent head/tail split all live in the instance colour.
      mesh.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(this.maxVehicles * 3), 3,
      );
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.renderOrder = 2;
    }
    this.headMesh.name = 'traffic-headlights';
    this.tailMesh.name = 'traffic-taillights';
    this.scene.add(this.headMesh);
    this.scene.add(this.tailMesh);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------
  /**
   * Replace the traffic network with the baked OSM road array.
   *
   * Accepts both the raw bake shape `{ w, pts: [[x, z], ...] }` and the
   * normalized shape `{ width, points: [{ x, z }, ...], kind }`. Only polylines
   * at least 350 m long are used, highways/arterials are preferred, and the
   * result is capped at the 180 longest/most major roads.
   *
   * @param {Array<object>} roads
   * @param {(x:number, z:number) => number} heightAt terrain sampler
   * @returns {number} number of roads carrying traffic
   */
  setCustomRoads(roads, heightAt = terrainHeight) {
    this.clear();
    if (!Array.isArray(roads) || roads.length === 0) return 0;

    const sample = typeof heightAt === 'function' ? heightAt : terrainHeight;
    const prepared = [];

    for (const raw of roads) {
      if (!raw || typeof raw !== 'object') continue;
      const src = Array.isArray(raw.points) ? raw.points
        : Array.isArray(raw.pts) ? raw.pts
          : null;
      if (!src || src.length < 2) continue;

      const points = [];
      for (const p of src) {
        const x = Array.isArray(p) ? Number(p[0]) : Number(p && p.x);
        const z = Array.isArray(p) ? Number(p[1]) : Number(p && p.z);
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
        const tail = points.length ? points[points.length - 1] : null;
        if (tail && Math.hypot(x - tail.x, z - tail.z) < 0.5) continue;
        points.push({ x, z });
      }
      if (points.length < 2) continue;

      const cum = new Float64Array(points.length);
      let total = 0;
      for (let i = 1; i < points.length; i++) {
        total += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
        cum[i] = total;
      }
      if (total < MIN_ROAD_LENGTH) continue;

      const rawWidth = Number.isFinite(raw.w) ? raw.w : Number(raw.width);
      const width = Number.isFinite(rawWidth) ? Math.max(2, rawWidth) : 9;
      const kind = typeof raw.kind === 'string' ? raw.kind : '';
      // Prefer real highways/arterials; the bake has no kind tags, so a wide
      // carriageway is the reliable proxy for the H4 expressway.
      let cls;
      if (/motorway|express|trunk|highway/i.test(kind)) cls = CLASS_MOTORWAY;
      else if (/primary|arterial|secondary/i.test(kind)) cls = CLASS_PRIMARY;
      else cls = width >= 13 ? CLASS_MOTORWAY : width >= 8.5 ? CLASS_PRIMARY : CLASS_SECONDARY;
      const bridge = raw.b === 1 || raw.bridge === true;

      prepared.push({ points, cum, total, width, kind, major: cls, cls, bridge });
    }

    prepared.sort((a, b) => (b.major - a.major) || (b.total - a.total));
    if (prepared.length > MAX_ROADS) prepared.length = MAX_ROADS;

    const sampleHeight = (x, z) => {
      const h = sample(x, z);
      return Number.isFinite(h) ? h : 0;
    };

    this.roads = prepared.map((r) => {
      const n = r.points.length;
      const ys = new Float32Array(n);
      if (r.bridge) {
        const hStart = sampleHeight(r.points[0].x, r.points[0].z);
        const hEnd = sampleHeight(r.points[n - 1].x, r.points[n - 1].z);
        const total = r.total || 1;
        for (let i = 0; i < n; i++) {
          const t = r.cum[i] / total;
          const localH = sampleHeight(r.points[i].x, r.points[i].z);
          const interpY = hStart * (1 - t) + hEnd * t;
          const deckY = (i === 0 || i === n - 1)
            ? Math.max(interpY, localH)
            : Math.max(interpY, localH + 1.2);
          ys[i] = deckY + LIGHT_LIFT;
        }
      } else {
        for (let i = 0; i < n; i++) {
          ys[i] = sampleHeight(r.points[i].x, r.points[i].z) + LIGHT_LIFT;
        }
      }

      const [speedLo, speedHi] = SPEED_BANDS[r.cls] || SPEED_BANDS[CLASS_PRIMARY];
      const lane = LANE_OFFSETS[r.cls] || LANE_OFFSETS[CLASS_PRIMARY];
      const speedMid = (speedLo + speedHi) * 0.5;
      const spacing = clamp(speedMid * HEADWAY_SECONDS, MIN_SPACING, MAX_SPACING);

      return {
        ...r,
        ys,
        lane,
        speedLo,
        speedHi,
        spacing,
        laneFwd: offsetPolyline(r.points, lane),
        laneRev: offsetPolyline(r.points, -lane),
      };
    });

    this._spawnVehicles();
    this.stats.roads = this.roads.length;
    this.stats.vehicles = this.vehicles.length;
    this.stats.visible = this.vehicles.length;
    return this.roads.length;
  }

  /**
   * Advance every car along its lane polyline, wrapping seamlessly, and rewrite
   * the instanced streak matrices. `night` fades the glow in from a daytime
   * glint (0.18) to full brightness (0.95) and culls anything beyond 22 km.
   */
  update(dt, cameraPos = null, night = 0) {
    const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    const n = clamp(Number.isFinite(night) ? night : 0, 0, 1);
    const camX = cameraPos ? Number(cameraPos.x) : NaN;
    const camZ = cameraPos ? Number(cameraPos.z) : NaN;
    const hasCam = Number.isFinite(camX) && Number.isFinite(camZ);
    const range2 = CULL_RANGE * CULL_RANGE;
    const fadeStart = CULL_RANGE * CULL_FADE_START;

    const opacity = OPACITY_DAY + (OPACITY_NIGHT - OPACITY_DAY) * n;
    if (this.headMaterial && opacity !== this._opacity) {
      this.headMaterial.opacity = opacity;
      this.tailMaterial.opacity = opacity;
      this._opacity = opacity;
    }

    const head = this.headMesh;
    const tail = this.tailMesh;
    const headColor = head ? head.instanceColor : null;
    const tailColor = tail ? tail.instanceColor : null;
    const headScaleZ = 1 + 0.55 * n;
    let out = 0;

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const road = this.roads[v.road];
      if (!road) continue;

      v.s += v.speed * step * v.dir;
      const total = road.total;
      v.s = ((v.s % total) + total) % total;

      // Lane-coherent sample: the pre-offset polyline already sits 1.5-1.8 m
      // right of the centreline for this travel direction.
      const sample = this._sampleAt(road, v.s, v.dir);
      const fx = sample.tx * v.dir;
      const fz = sample.tz * v.dir;
      v.x = sample.x;
      v.y = sample.y;
      v.z = sample.z;

      // Soft ramp at both polyline ends: a car reaching the end of the baked
      // extract fades out instead of popping out mid-highway.
      let glow = 1;
      if (total > END_FADE * 2) {
        glow = smooth01(0, END_FADE, v.s) * smooth01(0, END_FADE, total - v.s);
      }

      // View-dependent head/tail split: headlights only face the camera while
      // the car is closing on it, taillights only once it has passed. Seen
      // from the side both read at about half strength, exactly like real
      // traffic seen from altitude.
      let headVis = 1;
      let tailVis = 1;
      if (hasCam) {
        // (dx, dz) points from the car towards the camera, so `align` is +1
        // when the camera sits straight ahead of the car (headlights face us)
        // and -1 once the car has driven past (we see its taillights).
        const dx = camX - v.x;
        const dz = camZ - v.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > range2) continue;
        const d = Math.sqrt(d2);
        glow *= 1 - smooth01(fadeStart, CULL_RANGE, d);
        const inv = d > 1 ? 1 / d : 1;
        const align = (fx * dx + fz * dz) * inv;
        headVis = 0.14 + 0.86 * smooth01(-0.55, 0.45, align);
        tailVis = 0.14 + 0.86 * smooth01(0.55, -0.45, align);
      }

      if (head && tail && out < this.maxVehicles) {
        const yaw = Math.atan2(fx, fz);
        _e.set(0, yaw, 0);
        _q.setFromEuler(_e);

        _p.set(v.x + fx * 2.7, sample.y, v.z + fz * 2.7);
        _s.set(1, 1, headScaleZ);
        _m.compose(_p, _q, _s);
        head.setMatrixAt(out, _m);

        _p.set(v.x - fx * 2.5, sample.y - 0.08, v.z - fz * 2.5);
        _s.set(1, 1, 1);
        _m.compose(_p, _q, _s);
        tail.setMatrixAt(out, _m);

        if (headColor) {
          const k = glow * headVis;
          headColor.setXYZ(out, k, k * 0.93, k * 0.80);
        }
        if (tailColor) {
          const k = glow * tailVis;
          tailColor.setXYZ(out, k, k * 0.20, k * 0.13);
        }
      }

      out++;
    }

    if (head) {
      // A quality switch can shrink `maxVehicles` before the next respawn;
      // never ask the pool to draw past its allocation.
      const drawn = Math.min(out, this.maxVehicles);
      head.count = drawn;
      tail.count = drawn;
      head.instanceMatrix.needsUpdate = true;
      tail.instanceMatrix.needsUpdate = true;
      if (headColor) headColor.needsUpdate = true;
      if (tailColor) tailColor.needsUpdate = true;
      this.stats.visible = drawn;
    } else {
      this.stats.visible = out;
    }
    this.stats.vehicles = this.vehicles.length;
    return this.stats.visible;
  }

  /** Drop every custom road and vehicle (meshes are kept for reuse). */
  clear() {
    this.roads = [];
    this.vehicles = [];
    this._opacity = -1;
    if (this.headMesh) this.headMesh.count = 0;
    if (this.tailMesh) this.tailMesh.count = 0;
    this.stats.roads = 0;
    this.stats.vehicles = 0;
    this.stats.visible = 0;
  }

  /** Detach from the scene and free the two instanced pools. */
  dispose() {
    this.clear();
    if (this.headMesh) {
      this.headMesh.removeFromParent();
      this.headMesh.geometry.dispose();
    }
    if (this.tailMesh) {
      this.tailMesh.removeFromParent();
      this.tailMesh.geometry.dispose();
    }
    this.headMaterial?.dispose();
    this.tailMaterial?.dispose();
    this.headMesh = null;
    this.tailMesh = null;
    this.headMaterial = null;
    this.tailMaterial = null;
    this._opacity = -1;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------
  /**
   * Spawn cars at realistic headway, both directions, then thin the whole
   * network proportionally if the quality preset cannot pay for that density.
   * One lane = one speed, so no car ever overtakes (and overlaps) another.
   */
  _spawnVehicles() {
    this.vehicles = [];
    if (this.roads.length === 0) return;
    const budget = Math.max(0, Math.floor(this.maxVehicles || 0));
    if (budget <= 0) return;

    // 1) What the real headway asks for, per road and direction.
    const caps = new Array(this.roads.length);
    let desired = 0;
    for (let ri = 0; ri < this.roads.length; ri++) {
      const road = this.roads[ri];
      const cap = clamp(Math.floor(road.total / road.spacing), 1, MAX_PER_DIRECTION);
      caps[ri] = cap;
      desired += cap * 2;
    }

    // 2) Fit the budget: scale everything down, then hand the leftover slots
    // back to the most major / longest roads (this.roads is already sorted).
    let perDir;
    if (desired <= budget) {
      perDir = caps;
    } else {
      const keep = budget / desired;
      perDir = new Array(this.roads.length);
      let used = 0;
      for (let ri = 0; ri < this.roads.length; ri++) {
        const c = Math.floor(caps[ri] * keep);
        perDir[ri] = c;
        used += c * 2;
      }
      let left = budget - used;
      for (let pass = 0; pass < MAX_PASSES && left >= 2; pass++) {
        let grew = false;
        for (let ri = 0; ri < perDir.length && left >= 2; ri++) {
          if (perDir[ri] < caps[ri]) {
            perDir[ri]++;
            left -= 2;
            grew = true;
          }
        }
        if (!grew) break;
      }
    }

    // 3) Space the cars evenly down each lane. The two directions use a half
    // slot phase offset so opposing headlights never sit wing-to-wing.
    let spawned = 0;
    for (let ri = 0; ri < this.roads.length && spawned < budget; ri++) {
      const want = Math.min(perDir[ri], Math.floor((budget - spawned) / 2));
      if (want <= 0) continue;
      const road = this.roads[ri];
      for (let d = 0; d < 2; d++) {
        const dir = d === 0 ? 1 : -1;
        // One deterministic cruise speed per lane, inside the class band.
        const t = hash2(ri * 17 + (dir > 0 ? 5 : 11), dir > 0 ? 3 : 7, 0x9e3779b1);
        const speed = road.speedLo + (road.speedHi - road.speedLo) * t;
        const phase = dir > 0 ? 0 : 0.5;
        for (let k = 0; k < want; k++) {
          const s = (((k + 0.5 + phase) / want) % 1) * road.total;
          const v = makeVehicle(ri, s, dir, speed);
          const sample = this._sampleAt(road, s, dir);
          v.x = sample.x;
          v.y = sample.y;
          v.z = sample.z;
          this.vehicles.push(v);
          spawned++;
        }
      }
    }
  }

  /**
   * Interpolate lane position, elevation and unit tangent at arc length `s`.
   * `cum` is a sorted cumulative-length table, so this is a binary search.
   * Returns the module-level `_smp` scratch object: read it immediately.
   */
  _sampleAt(road, s, dir = 1) {
    const cum = road.cum;
    const last = cum.length - 1;
    const dist = clamp(s, 0, road.total);
    let lo = 0;
    let hi = last;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= dist) lo = mid;
      else hi = mid;
    }
    const segLen = cum[lo + 1] - cum[lo];
    const t = segLen > 1e-6 ? (dist - cum[lo]) / segLen : 0;
    const pts = dir < 0 ? road.laneRev : road.laneFwd;
    const p0 = pts[lo];
    const p1 = pts[lo + 1];
    const out = _smp;
    out.x = p0.x + (p1.x - p0.x) * t;
    out.z = p0.z + (p1.z - p0.z) * t;
    out.y = road.ys[lo] + (road.ys[lo + 1] - road.ys[lo]) * t;
    let tx = p1.x - p0.x;
    let tz = p1.z - p0.z;
    const len = Math.hypot(tx, tz);
    if (len > 1e-6) {
      tx /= len;
      tz /= len;
    } else {
      tx = 0;
      tz = 1;
    }
    out.tx = tx;
    out.tz = tz;
    return out;
  }
}