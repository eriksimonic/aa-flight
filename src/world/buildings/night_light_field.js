// Night light field (I-A45 tiers + street-anchored village fallback, I-A51
// horizon lights). Pure data, no scene access: safe to import in headless Node.
//
// Owns everything the house lights need beyond the per-building porch light:
//   - settlement tier per 100 m cell (0 open country, 1 village, 2 town) from
//     baked building counts and residential street length;
//   - per-tile street lights: corners / crossings of paved streets and lamp
//     stations along the main roads (town: every lamp station, village: every
//     4th), plus street-anchored lights for place nodes with no baked houses;
//   - per 1 km cell far points (lit houses + street lights) for the horizon
//     layer.
// All work is incremental: step(budgetMs) advances a chunked job list, so no
// frame pays for the whole map (grids ~25 ms, corners ~230 ms map-wide).
import * as THREE from 'three';
import { hash2 } from '../noise.js';
import { terrainHeight } from '../terrain.js';

export const FIELD_CELL = 1000;          // far / record bucket size (m)
export const FAR_RANGE = 20000;          // default horizon layer radius (m)
export const FAR_RANGE_MIN = 5000;       // live knob bounds (m)
export const FAR_RANGE_MAX = 60000;
const FAR_PRUNE_MARGIN = 5000;           // cached cells beyond range + margin are dropped
export const REC = 24;                   // record stride: pool mat16, bulb xyz, rgb, kind, hash
export const FAR = 7;                    // far point stride: xyz, rgb, hash

// Tier thresholds (calibrated on Ajdovscina / Vipava / Palcje / Pobegi).
const TOWN_STREET_900 = 6000;            // m of residential street in the 900 m square
const TOWN_BLD_900 = 260;                // or buildings in the 900 m square
const VILLAGE_STREET_300 = 400;          // m of residential street in the 300 m square
const VILLAGE_BLD_300 = 10;              // or buildings in the 300 m square
const LAMP_LIT_MIN = 10;                 // = STREET_LIT_MIN_BUILDINGS (rebuild.js _streetIsLit)
const LAMP_SPACING = 34;                 // = STREET_LAMP_SPACING
const VILLAGE_STATION_EVERY = 4;         // village main road: every 4th lamp station
const VILLAGE_CORNER_KEEP = 0.85;

// Village fallback (place nodes with no baked houses).
const ANCHOR_MIN_BUILDINGS = 8;          // within 400 m
const ANCHOR_STREET_R = 300;
const ANCHOR_STREET_STEP = 25;
const ANCHOR_STREET_LIT = 0.5;
const ANCHOR_RADIUS = 150;               // grid fallback when no street is found
const ANCHOR_PITCH = 30;
const ANCHOR_LIT = 0.55;
const ANCHOR_MIN_LIT = 6;
const ANCHOR_SKIP_KINDS = new Set(['city', 'town', 'landmark']);

const LIT_KINDS = new Set(['house', 'apartment']);

/** Warm light colours (linear rgb): porch, warm LED, sodium. */
export const WARM_RGB = [
  [1.0, 0.60, 0.26],
  [1.0, 0.70, 0.40],
  [1.0, 0.54, 0.20],
];
/** House-light brightness multiplier per tier (open, village, town). */
export const TIER_BRIGHT = [0.9, 1.0, 1.2];

/** Lit chance of a house with `nb` neighbours (3x3 block of 40 m cells). */
export function housePLit(tier, nb) {
  const base = Math.min(1, Math.max(0.10, 1 - (nb - 14) / 18));
  return tier === 2 ? 0.78 * Math.max(0.30, base) : 0.66 * base;
}

const key = (ix, iz) => ix * 100003 + iz;
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _n = new THREE.Vector3();
const _up = new THREE.Vector3(0, 0, 1);
const _zero = new THREE.Vector3(0, 0, 0);

/**
 * Pool matrix for a warm ground disc of radius R at (px, pz), tilted onto the
 * terrain slope; R = 0 gives a collapsed (invisible) pool. Writes 16 floats.
 */
export function poolMatrix(out, o, px, py, pz, R) {
  if (R > 0) {
    const e = Math.max(2, R * 0.6);
    const gxS = (terrainHeight(px + e, pz) - py) / e;
    const gzS = (terrainHeight(px, pz + e) - py) / e;
    _n.set(-gxS, 1, -gzS).normalize();
    _q.setFromUnitVectors(_up, _n);
    _s.set(R, R, 1);
  } else {
    _q.identity();
    _s.copy(_zero);
  }
  _p.set(px, py + 0.25, pz);
  _m.compose(_p, _q, _s);
  const el = _m.elements;
  for (let i = 0; i < 16; i++) out[o + i] = el[i];
}

/** Grid anchors around a place node (old I-A45 fallback, no street found). */
export function gridAnchors(p, out) {
  const pq = Math.round(p.x) * 7 + Math.round(p.z) * 13;
  const first = out.length;
  const span = Math.ceil(ANCHOR_RADIUS / ANCHOR_PITCH);
  for (let ix = -span; ix <= span; ix++) {
    for (let iz = -span; iz <= span; iz++) {
      const jx = (hash2(ix + pq, iz, 9201) - 0.5) * ANCHOR_PITCH * 0.6;
      const jz = (hash2(ix, iz + pq, 9203) - 0.5) * ANCHOR_PITCH * 0.6;
      const x = p.x + ix * ANCHOR_PITCH + jx;
      const z = p.z + iz * ANCHOR_PITCH + jz;
      if (Math.hypot(x - p.x, z - p.z) > ANCHOR_RADIUS) continue;
      if (hash2(ix + pq, iz + 3, 9205) >= ANCHOR_LIT) continue;
      out.push(anchorAt(x, z, ix + pq, iz));
    }
  }
  if (out.length - first < ANCHOR_MIN_LIT) {
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]]) {
      if (out.length - first >= ANCHOR_MIN_LIT) break;
      out.push(anchorAt(p.x + ox * ANCHOR_PITCH, p.z + oz * ANCHOR_PITCH, pq + ox, oz));
    }
  }
  return out;
}

function anchorAt(x, z, qa, qb) {
  return {
    x,
    z,
    R: 7 + 5 * hash2(qa, qb, 9207),
    tint: Math.floor(hash2(qa, qb, 9209) * WARM_RGB.length) % WARM_RGB.length,
    bright: 0.75 + 0.5 * hash2(qa, qb, 9211),
  };
}

/**
 * Street corners / crossings of one FSTR tile: way ends that touch another
 * way (T junction) or meet >= 2 other way ends, plus proper crossings.
 * Ends on the tile border are tile clips, not junctions. 12 m dedupe.
 */
export function tileCorners(ways, x0, z0, S) {
  const W = [];
  for (const w of ways) if (!w.unpaved && w.cls <= 9 && w.pts.length >= 4) W.push(w.pts);
  const out = [];
  const T = 3;
  const add = (x, z) => {
    for (let i = 0; i < out.length; i += 2) {
      if ((out[i] - x) ** 2 + (out[i + 1] - z) ** 2 < 144) return;
    }
    out.push(x, z);
  };
  for (let a = 0; a < W.length; a++) {
    const p = W[a];
    const nv = p.length / 2;
    for (let pass = 0; pass < 2; pass++) {
      const e = pass ? nv - 1 : 0;
      const ex = p[2 * e];
      const ez = p[2 * e + 1];
      if (ex - x0 < 0.6 || x0 + S - ex < 0.6 || ez - z0 < 0.6 || z0 + S - ez < 0.6) continue;
      let ends = 0;
      let interior = false;
      for (let b = 0; b < W.length && !interior; b++) {
        if (b === a) continue;
        const q = W[b];
        const nq = q.length / 2;
        for (let i = 0; i + 1 < nq; i++) {
          const x1 = q[2 * i], z1 = q[2 * i + 1], x2 = q[2 * i + 2], z2 = q[2 * i + 3];
          const sx = x2 - x1, sz = z2 - z1, l2 = sx * sx + sz * sz;
          let u = l2 > 0 ? ((ex - x1) * sx + (ez - z1) * sz) / l2 : 0;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          const dx = x1 + sx * u - ex, dz = z1 + sz * u - ez;
          if (dx * dx + dz * dz > T * T) continue;
          const L = Math.sqrt(l2);
          const atEnd = (i === 0 && u * L < T) || (i === nq - 2 && (1 - u) * L < T);
          if (atEnd) { ends++; break; }
          interior = true;
          break;
        }
      }
      if (interior || ends >= 2) add(ex, ez);
    }
  }
  for (let a = 0; a < W.length; a++) {
    const p = W[a];
    for (let b = a + 1; b < W.length; b++) {
      const q = W[b];
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
        for (let j = 0; j + 3 < q.length; j += 2) {
          const cx = q[j], cz = q[j + 1], dx = q[j + 2], dz = q[j + 3];
          const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
          if (Math.abs(den) < 1e-9) continue;
          const u = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den;
          const v = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
          if (u < 0 || u > 1 || v < 0 || v > 1) continue;
          add(ax + (bx - ax) * u, az + (bz - az) * u);
        }
      }
    }
  }
  return out;
}

const isMainRoad = (w) => !w.unpaved && (w.cls <= 5 || w.cls === 13 || w.cls === 14);

export class NightLightField {
  constructor() {
    this.version = 0;
    this.farRange = FAR_RANGE;   // horizon radius for queue() (live knob)
    this._b = null;
    this._st = null;
    this._pl = null;
    this._reset();
  }

  _reset() {
    this.version++;
    this.phase = 0;
    this._i = 0;
    this.grid40 = new Map();     // building count per 40 m cell (house lit chance)
    this.grid100 = new Map();    // building count per 100 m cell (tier, lit street)
    this.street100 = new Map();  // residential street metres per 100 m cell
    this.houses = new Map();     // 1 km cell -> lit-kind buildings
    this.tiles = new Map();      // tile key -> FSTR tile
    this.extra = new Map();      // 1 km cell -> fallback records (number[])
    this._tier = new Map();
    this._tileRec = new Map();   // tile key -> Float32Array records
    this.cells = new Map();      // 1 km cell -> { rec, far }
    this.basicsReady = false;
    this._queue = null;
    this._qi = 0;
    this._cur = null;
    this.cx = NaN;
    this.cz = NaN;
  }

  /** Data sources (identity compared). Returns true when the field was reset. */
  setSources(buildings, streets, places) {
    const b = Array.isArray(buildings) ? buildings : null;
    const st = streets && Array.isArray(streets.tiles) ? streets : null;
    const pl = Array.isArray(places) ? places : null;
    if (b === this._b && st === this._st && pl === this._pl) return false;
    this._b = b;
    this._st = st;
    this._pl = pl;
    this._reset();
    return true;
  }

  /** Work centre; re-sorts the cell queue only after > 1 km of travel. */
  setCentre(x, z) {
    if (Math.hypot(x - this.cx, z - this.cz) <= 1000) return false;
    this.cx = x;
    this.cz = z;
    this._queue = null;
    return true;
  }

  /**
   * Horizon radius (m). Changing it re-sorts the cell queue (cached cells are
   * kept) and drops cached cells beyond range + FAR_PRUNE_MARGIN.
   */
  setFarRange(r) {
    const v = Math.min(FAR_RANGE_MAX, Math.max(FAR_RANGE_MIN, Number.isFinite(r) ? r : FAR_RANGE));
    if (v === this.farRange) return false;
    this.farRange = v;
    this._queue = null;
    this._qi = 0;
    return true;
  }

  /** Drop cached cells that are beyond the range plus the prune margin. */
  _prune() {
    const lim = this.farRange + FAR_PRUNE_MARGIN;
    const C = FIELD_CELL;
    let dropped = 0;
    for (const [k, c] of this.cells) {
      const ddx = Math.max(c.ix * C - this.cx, 0, this.cx - (c.ix + 1) * C);
      const ddz = Math.max(c.iz * C - this.cz, 0, this.cz - (c.iz + 1) * C);
      if (Math.hypot(ddx, ddz) > lim) { this.cells.delete(k); dropped++; }
    }
    return dropped;
  }

  /** 1 km cells within farRange of the centre, nearest first (key, dmin). */
  queue() {
    if (this._queue || !Number.isFinite(this.cx)) return this._queue;
    const C = FIELD_CELL;
    const R = this.farRange;
    const span = Math.ceil(R / C) + 1;
    const ix0 = Math.floor(this.cx / C);
    const iz0 = Math.floor(this.cz / C);
    const list = [];
    for (let ix = ix0 - span; ix <= ix0 + span; ix++) {
      for (let iz = iz0 - span; iz <= iz0 + span; iz++) {
        const ddx = Math.max(ix * C - this.cx, 0, this.cx - (ix + 1) * C);
        const ddz = Math.max(iz * C - this.cz, 0, this.cz - (iz + 1) * C);
        const dmin = Math.hypot(ddx, ddz);
        if (dmin > R) continue;
        const fx = Math.max(Math.abs(ix * C - this.cx), Math.abs((ix + 1) * C - this.cx));
        const fz = Math.max(Math.abs(iz * C - this.cz), Math.abs((iz + 1) * C - this.cz));
        list.push({ ix, iz, k: key(ix, iz), dmin, dmax: Math.hypot(fx, fz) });
      }
    }
    list.sort((a, b) => a.dmin - b.dmin);
    this._queue = list;
    this._qi = 0;
    this._prune();
    return list;
  }

  get done() {
    return this.basicsReady && !!this._queue && this._qi >= this._queue.length && !this._cur;
  }

  /**
   * Advance the job list for about `budgetMs`. Returns the number of 1 km
   * cells completed in this call.
   */
  step(budgetMs = 3) {
    const t0 = performance.now();
    let did = 0;
    do {
      if (!this.basicsReady) { this._stepBasics(); continue; }
      if (!this._cur) {
        const q = this.queue();
        if (!q) break;
        while (this._qi < q.length && this.cells.has(q[this._qi].k)) this._qi++;
        if (this._qi >= q.length) break;
        const c = q[this._qi++];
        this._cur = { ix: c.ix, iz: c.iz, k: c.k, tiles: this._cellTiles(c.ix, c.iz), t: 0 };
      }
      if (this._stepCell()) did++;
    } while (performance.now() - t0 < budgetMs);
    return did;
  }

  _stepBasics() {
    if (this.phase === 0) {
      const bs = this._b || [];
      const end = Math.min(bs.length, this._i + 8192);
      for (let i = this._i; i < end; i++) {
        const b = bs[i];
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) continue;
        const k4 = key(Math.floor(b.x / 40), Math.floor(b.z / 40));
        this.grid40.set(k4, (this.grid40.get(k4) || 0) + 1);
        const k1 = key(Math.floor(b.x / 100), Math.floor(b.z / 100));
        this.grid100.set(k1, (this.grid100.get(k1) || 0) + 1);
        if (LIT_KINDS.has(b.kind)) {
          const kc = key(Math.floor(b.x / FIELD_CELL), Math.floor(b.z / FIELD_CELL));
          let arr = this.houses.get(kc);
          if (!arr) { arr = []; this.houses.set(kc, arr); }
          arr.push(b);
        }
      }
      this._i = end;
      if (end >= bs.length) { this.phase = 1; this._i = 0; }
    } else if (this.phase === 1) {
      const tiles = this._st ? this._st.tiles : [];
      const end = Math.min(tiles.length, this._i + 256);
      for (let i = this._i; i < end; i++) {
        const t = tiles[i];
        this.tiles.set(key(t.tx, t.tz), t);
        for (const w of t.ways) {
          if (w.unpaved || w.cls < 7 || w.cls > 9) continue;
          const a = w.pts;
          for (let j = 2; j + 1 < a.length; j += 2) {
            const L = Math.hypot(a[j] - a[j - 2], a[j + 1] - a[j - 1]);
            const k = key(Math.floor((a[j] + a[j - 2]) * 0.005), Math.floor((a[j + 1] + a[j - 1]) * 0.005));
            this.street100.set(k, (this.street100.get(k) || 0) + L);
          }
        }
      }
      this._i = end;
      if (end >= tiles.length) { this.phase = 2; this._i = 0; }
    } else {
      const pl = this._pl || [];
      // Time-sliced per place: a node on a dense street web costs ~1 ms.
      const t0 = performance.now();
      while (this._i < pl.length) {
        this._fallback(pl[this._i++]);
        if (performance.now() - t0 > 1) break;
      }
      if (this._i >= pl.length) { this.phase = 3; this.basicsReady = true; }
    }
  }

  /** Settlement tier at a point: 2 town, 1 village, 0 open country. */
  tierAt(x, z) {
    const ix = Math.floor(x / 100);
    const iz = Math.floor(z / 100);
    const k = key(ix, iz);
    let t = this._tier.get(k);
    if (t !== undefined) return t;
    let s9 = 0, b9 = 0, s3 = 0, b3 = 0;
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        const kk = key(ix + dx, iz + dz);
        const sl = this.street100.get(kk) || 0;
        const bc = this.grid100.get(kk) || 0;
        s9 += sl; b9 += bc;
        if (dx >= -1 && dx <= 1 && dz >= -1 && dz <= 1) { s3 += sl; b3 += bc; }
      }
    }
    t = (s9 >= TOWN_STREET_900 || b9 >= TOWN_BLD_900) ? 2
      : (s3 >= VILLAGE_STREET_300 || b3 >= VILLAGE_BLD_300) ? 1 : 0;
    this._tier.set(k, t);
    return t;
  }

  /** Neighbour count for the house lit chance (3x3 block of 40 m cells). */
  nb40(x, z) {
    const gx = Math.floor(x / 40);
    const gz = Math.floor(z / 40);
    let nb = 0;
    for (let ix = -1; ix <= 1; ix++) {
      for (let iz = -1; iz <= 1; iz++) nb += this.grid40.get(key(gx + ix, gz + iz)) || 0;
    }
    return nb;
  }

  /** Same built-up test as BuildingSystem._streetIsLit (street lamps + road pools). */
  lampLit(x, z) {
    const ci = Math.floor(x / 100);
    const cj = Math.floor(z / 100);
    let n = 0;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) n += this.grid100.get(key(ci + i, cj + j)) || 0;
    }
    return n >= LAMP_LIT_MIN;
  }

  /** Records of a ready 1 km cell (Float32Array, stride REC) or null. */
  cellRecords(ix, iz) {
    const c = this.cells.get(key(ix, iz));
    return c ? c.rec : null;
  }

  cell(ix, iz) {
    return this.cells.get(key(ix, iz));
  }

  _cellTiles(ix, iz) {
    const st = this._st;
    if (!st) return [];
    const S = st.tileSize;
    const x0 = ix * FIELD_CELL, z0 = iz * FIELD_CELL;
    const out = [];
    const ta = Math.floor((x0 - st.originX) / S), tb = Math.floor((x0 + FIELD_CELL - 1e-3 - st.originX) / S);
    const ua = Math.floor((z0 - st.originZ) / S), ub = Math.floor((z0 + FIELD_CELL - 1e-3 - st.originZ) / S);
    for (let tx = ta; tx <= tb; tx++) for (let tz = ua; tz <= ub; tz++) out.push(key(tx, tz));
    return out;
  }

  /** One sub-step of the current cell; returns true when the cell finished. */
  _stepCell() {
    const c = this._cur;
    if (c.t < c.tiles.length) {
      const tk = c.tiles[c.t++];
      if (!this._tileRec.has(tk)) {
        const tile = this.tiles.get(tk);
        this._tileRec.set(tk, tile ? this._tileRecords(tile) : null);
      }
      return false;
    }
    // Finalise: records whose bulb lies in this cell + fallback lights.
    const C = FIELD_CELL;
    const x0 = c.ix * C, z0 = c.iz * C;
    const rec = [];
    for (const tk of c.tiles) {
      const r = this._tileRec.get(tk);
      if (!r) continue;
      for (let o = 0; o < r.length; o += REC) {
        const x = r[o + 16], z = r[o + 18];
        if (x < x0 || x >= x0 + C || z < z0 || z >= z0 + C) continue;
        for (let i = 0; i < REC; i++) rec.push(r[o + i]);
      }
    }
    const ex = this.extra.get(c.k);
    if (ex) for (let i = 0; i < ex.length; i++) rec.push(ex[i]);
    // Far points: lit houses (same decision as the near porch lights) + bulbs.
    const far = [];
    for (const b of this.houses.get(c.k) || []) {
      const qx = Math.round(b.x * 4);
      const qz = Math.round(b.z * 4);
      const tier = this.tierAt(b.x, b.z);
      if (hash2(qx, qz, 9101) >= housePLit(tier, this.nb40(b.x, b.z))) continue;
      const y = terrainHeight(b.x, b.z);
      if (!Number.isFinite(y) || y < 0.25) continue;
      const w = WARM_RGB[Math.floor(hash2(qx, qz, 9109) * WARM_RGB.length) % WARM_RGB.length];
      const br = (0.75 + 0.5 * hash2(qx, qz, 9113)) * TIER_BRIGHT[tier];
      far.push(b.x, y + 3, b.z, w[0] * br, w[1] * br, w[2] * br, hash2(qx, qz, 9115));
    }
    for (let o = 0; o < rec.length; o += REC) {
      far.push(rec[o + 16], rec[o + 17], rec[o + 18], rec[o + 19], rec[o + 20], rec[o + 21], rec[o + 23]);
    }
    this.cells.set(c.k, { ix: c.ix, iz: c.iz, rec: new Float32Array(rec), far: new Float32Array(far) });
    this._cur = null;
    return true;
  }

  /** Push one light record. kind 1: bulb + pool, kind 2: bulb only, faded in beyond the lamp range. */
  _push(out, x, z, height, R, rgb, bright, kind, h) {
    const gy = terrainHeight(x, z);
    if (!Number.isFinite(gy) || gy < 0.25) return;
    const o = out.length;
    out.length = o + REC;
    poolMatrix(out, o, x, gy, z, kind === 1 ? R : 0);
    out[o + 16] = x; out[o + 17] = gy + height; out[o + 18] = z;
    out[o + 19] = rgb[0] * bright; out[o + 20] = rgb[1] * bright; out[o + 21] = rgb[2] * bright;
    out[o + 22] = kind;
    out[o + 23] = h;
  }

  /** Corner and main-road station lights of one FSTR tile. */
  _tileRecords(t) {
    const st = this._st;
    const S = st.tileSize;
    const x0 = st.originX + t.tx * S;
    const z0 = st.originZ + t.tz * S;
    const out = [];
    const cs = tileCorners(t.ways, x0, z0, S);
    for (let i = 0; i < cs.length; i += 2) {
      const ex = cs[i], ez = cs[i + 1];
      const tier = this.tierAt(ex, ez);
      if (tier === 0) continue;
      const qx = Math.round(ex * 4), qz = Math.round(ez * 4);
      if (tier === 1 && hash2(qx, qz, 9301) >= VILLAGE_CORNER_KEEP) continue;
      const a = hash2(qx, qz, 9303) * Math.PI * 2;
      const off = 4 + 2 * hash2(qx, qz, 9305);
      const lx = ex + Math.cos(a) * off, lz = ez + Math.sin(a) * off;
      const rgb = WARM_RGB[hash2(qx, qz, 9309) < 0.6 ? 2 : 0];
      this._push(out, lx, lz, 6.5, 8 + 2 * hash2(qx, qz, 9307), rgb, tier === 2 ? 1.2 : 0.9,
        this.lampLit(lx, lz) ? 2 : 1, hash2(qx, qz, 9311));
    }
    // Lamp stations: same stations and kerb offset as BuildingSystem._placeStreetLamps.
    const sp = LAMP_SPACING;
    for (const w of t.ways) {
      if (!isMainRoad(w)) continue;
      const pts = w.pts;
      let s0 = 0;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const x1 = pts[i], z1 = pts[i + 1], x2 = pts[i + 2], z2 = pts[i + 3];
        const dx = x2 - x1, dz = z2 - z1;
        const l = Math.hypot(dx, dz);
        const segS = s0;
        s0 += l;
        if (!(l > 0.5)) continue;
        const tx = dx / l, tz = dz / l;
        for (let k = Math.ceil(segS / sp - 0.5); ; k++) {
          const sAlong = (k + 0.5) * sp - segS;
          if (sAlong > l) break;
          if (sAlong < 0) continue;
          const cx = x1 + tx * sAlong, cz = z1 + tz * sAlong;
          const tier = this.tierAt(cx, cz);
          if (tier === 0 || (tier === 1 && k % VILLAGE_STATION_EVERY !== 0)) continue;
          const side = (k & 1) ? -1 : 1;
          const off = w.width * 0.5 + 0.9;
          const lx = cx - tz * off * side, lz = cz + tx * off * side;
          const qx = Math.round(lx * 4), qz = Math.round(lz * 4);
          this._push(out, lx, lz, 7.5, 9 + 2 * hash2(qx, qz, 9321), WARM_RGB[2], tier === 2 ? 1.1 : 0.85,
            this.lampLit(cx, cz) ? 2 : 1, hash2(qx, qz, 9323));
        }
      }
    }
    return new Float32Array(out);
  }

  /**
   * Street-anchored lights for a place node with no baked houses: house
   * lights every ~25 m along the paved streets within 300 m of the node,
   * alternating sides 8-15 m off the road, ~50 % lit. Grid anchors only when
   * no street runs near the node.
   */
  _fallback(p) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z) || ANCHOR_SKIP_KINDS.has(p.kind)) return;
    const ix = Math.floor(p.x / 100), iz = Math.floor(p.z / 100);
    let near = 0;
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        const ccx = (ix + dx + 0.5) * 100 - p.x, ccz = (iz + dz + 0.5) * 100 - p.z;
        if (ccx * ccx + ccz * ccz <= 400 * 400) near += this.grid100.get(key(ix + dx, iz + dz)) || 0;
      }
    }
    if (near >= ANCHOR_MIN_BUILDINGS) return;
    const cand = [];
    const st = this._st;
    const R = ANCHOR_STREET_R;
    if (st) {
      const S = st.tileSize;
      const ta = Math.floor((p.x - R - st.originX) / S), tb = Math.floor((p.x + R - st.originX) / S);
      const ua = Math.floor((p.z - R - st.originZ) / S), ub = Math.floor((p.z + R - st.originZ) / S);
      for (let tx = ta; tx <= tb; tx++) {
        for (let tz = ua; tz <= ub; tz++) {
          const t = this.tiles.get(key(tx, tz));
          if (!t) continue;
          for (const w of t.ways) {
            if (w.unpaved || w.cls === 11 || w.cls === 12) continue;
            const pts = w.pts;
            let s0 = 0;
            for (let i = 0; i + 3 < pts.length; i += 2) {
              const x1 = pts[i], z1 = pts[i + 1];
              const ddx = pts[i + 2] - x1, ddz = pts[i + 3] - z1;
              const l = Math.hypot(ddx, ddz);
              const segS = s0;
              s0 += l;
              if (!(l > 0.5)) continue;
              for (let k = Math.ceil(segS / ANCHOR_STREET_STEP - 0.5); ; k++) {
                const sAlong = (k + 0.5) * ANCHOR_STREET_STEP - segS;
                if (sAlong > l) break;
                if (sAlong < 0) continue;
                const cx = x1 + ddx / l * sAlong, cz = z1 + ddz / l * sAlong;
                if ((cx - p.x) ** 2 + (cz - p.z) ** 2 > R * R) continue;
                const qx = Math.round(cx * 4), qz = Math.round(cz * 4);
                const side = (k & 1) ? -1 : 1;
                const off = 8 + 7 * hash2(qx, qz, 9401);
                cand.push(cx - ddz / l * off * side, cz + ddx / l * off * side, hash2(qx, qz, 9403));
              }
            }
          }
        }
      }
    }
    const lights = [];
    if (cand.length >= 12) {
      for (let i = 0; i < cand.length; i += 3) if (cand[i + 2] < ANCHOR_STREET_LIT) lights.push(cand[i], cand[i + 1]);
      for (let i = 0; i < cand.length && lights.length < ANCHOR_MIN_LIT * 2; i += 3) {
        if (cand[i + 2] >= ANCHOR_STREET_LIT) lights.push(cand[i], cand[i + 1]);
      }
    } else {
      for (const a of gridAnchors(p, [])) lights.push(a.x, a.z);
    }
    for (let i = 0; i < lights.length; i += 2) {
      const x = lights[i], z = lights[i + 1];
      const qx = Math.round(x * 4), qz = Math.round(z * 4);
      const kc = key(Math.floor(x / FIELD_CELL), Math.floor(z / FIELD_CELL));
      let arr = this.extra.get(kc);
      if (!arr) { arr = []; this.extra.set(kc, arr); }
      const rgb = WARM_RGB[Math.floor(hash2(qx, qz, 9407) * WARM_RGB.length) % WARM_RGB.length];
      this._push(arr, x, z, 2.2, 5 + 7 * hash2(qx, qz, 9405), rgb, 0.75 + 0.5 * hash2(qx, qz, 9409), 1, hash2(qx, qz, 9411));
    }
  }
}
