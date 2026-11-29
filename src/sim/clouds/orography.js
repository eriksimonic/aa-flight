// Orographic forcing for the cloud field: a coarse, smoothed terrain grid
// centred on the camera, turned into two ground-fixed fields the clouds drift
// through:
//
//   R = convective trigger: sunlit high ground (plateaus, ridges) heats first
//       and spawns cumulus over it while the valley stays clear.
//   G = forced lift, 0.5 = none: wind blowing up a slope lifts the air (cloud
//       grows / forms on the windward side), wind blowing down it sinks and
//       warms the air (cloud dissolves in the lee). Smeared downstream, since
//       the sinking air keeps eroding clouds well past the foot of the slope.
//   B, A = top / base (m / 4000) of an orographic CAP CLOUD (burja): the
//       flow rides up the windward slope, the part above its condensation
//       level becomes cloud sitting on the crest, then the air plunges down
//       the lee slope, the cloud tumbles a few hundred metres down with it and
//       evaporates as the sinking air warms. top < base = no cloud (kept
//       unclamped so bilinear filtering fades the edges smoothly).
//
// Heights are sampled incrementally (a slice per frame) into a back buffer and
// swapped in when complete, so re-centring never hitches. The lift field is
// recomputed from cached heights whenever the wind changes (cheap arithmetic).
//
// Headless-safe: typed arrays; the DataTexture is only a wrapper.
import * as THREE from 'three';

export const ORO_N = 96;          // grid cells per side
export const ORO_CELL = 1000;     // metres per cell -> 96 km window
const RECENTRE = 12000;           // rebuild when the camera is this far off-centre
const SAMPLES_PER_FRAME = 768;

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

export class Orography {
  constructor(heightFn = null) {
    this.heightFn = heightFn;
    const n = ORO_N;
    this.data = new Uint8Array(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      this.data[i * 4 + 1] = 128; // neutral lift
      this.data[i * 4 + 3] = 255;
    }
    this.tex = new THREE.DataTexture(this.data, n, n, THREE.RGBAFormat);
    this.tex.wrapS = this.tex.wrapT = THREE.ClampToEdgeWrapping;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.needsUpdate = true;
    // Live (front) heights + origin, and the back buffer being filled.
    this.heights = null;          // Float32Array n*n, smoothed
    this.origin = { x: 0, z: 0 }; // world xz of texel (0,0) corner
    this.ready = false;
    this._back = null;
    this._wind = { x: NaN, z: NaN };
    // Per-frame strengths for the CPU twin.
    // Mean of the convective trigger over the window: subtracted, so thermals
    // move cumulus from the valley onto the high ground rather than add more.
    this.convMean = 0;
    // Cap cloud parameters (set by CloudSystem): condensation level and the
    // depth of the flowing layer above the terrain. null = no cap.
    this.cap = null;
    this._capKey = '';
    this.capLo = 0;   // lowest cap base / highest cap top in the window
    this.capHi = 0;
    this.capArea = 0; // fraction of texels with cap cloud
  }

  setHeightFn(fn) { this.heightFn = fn; }

  /** Window size in metres. */
  get size() { return ORO_N * ORO_CELL; }

  update(camX, camZ, windX, windZ) {
    if (!this.heightFn) return;
    const half = this.size * 0.5;
    const cx = this.origin.x + half, cz = this.origin.z + half;
    // Also refresh now and then: terrain detail (DEM tiles) streams in after
    // boot, and the incremental rebuild costs nothing visible.
    this._frames = (this._frames || 0) + 1;
    const stale = this._frames % 3600 === 0;
    if (!this._back && (!this.ready || stale || Math.hypot(camX - cx, camZ - cz) > RECENTRE)) {
      // Snap the new centre to the cell grid so the field doesn't swim.
      const ox = Math.round((camX - half) / ORO_CELL) * ORO_CELL;
      const oz = Math.round((camZ - half) / ORO_CELL) * ORO_CELL;
      this._back = { ox, oz, raw: new Float32Array(ORO_N * ORO_N), i: 0 };
    }
    if (this._back) {
      const b = this._back;
      const end = Math.min(ORO_N * ORO_N, b.i + (this.ready ? SAMPLES_PER_FRAME : ORO_N * ORO_N));
      for (; b.i < end; b.i++) {
        const gx = b.i % ORO_N, gz = (b.i / ORO_N) | 0;
        const h = this.heightFn(b.ox + (gx + 0.5) * ORO_CELL, b.oz + (gz + 0.5) * ORO_CELL);
        b.raw[b.i] = Number.isFinite(h) ? Math.max(0, h) : 0;
      }
      if (b.i >= ORO_N * ORO_N) {
        this.heights = blur(blur(b.raw));
        this.heightsCap = blur(b.raw); // sharper crest for the cap cloud
        this.origin.x = b.ox;
        this.origin.z = b.oz;
        this._back = null;
        this.ready = true;
        this._wind.x = NaN; // force a lift rebuild
      }
    }
    if (!this.ready) return;
    // Rebuild when the wind turns > ~5 deg or its speed changes > 20 %, or
    // the cap parameters move (burja gusts must not rebuild every frame).
    const sp = Math.hypot(windX, windZ), sp0 = Math.hypot(this._wind.x, this._wind.z);
    const turn = Math.abs(Math.atan2(windX * this._wind.z - windZ * this._wind.x,
      windX * this._wind.x + windZ * this._wind.z));
    const capKey = this.cap ? `${Math.round(this.cap.lcl / 25)}|${Math.round(this.cap.depth / 25)}` : '';
    if (!(turn < 0.09) || Math.abs(sp - sp0) > Math.max(1.5, sp0 * 0.2) || capKey !== this._capKey) {
      this._capKey = capKey;
      this._wind.x = windX;
      this._wind.z = windZ;
      this._buildFields(windX, windZ);
    }
  }

  _buildFields(wx, wz) {
    const n = ORO_N, H = this.heights;
    const U = Math.hypot(wx, wz);
    const ux = U > 0.1 ? wx / U : 0, uz = U > 0.1 ? wz / U : 0;
    const at = (x, z) => H[Math.min(n - 1, Math.max(0, z)) * n + Math.min(n - 1, Math.max(0, x))];
    const w = new Float32Array(n * n);
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const gx = (at(x + 1, z) - at(x - 1, z)) / (2 * ORO_CELL);
        const gz = (at(x, z + 1) - at(x, z - 1)) / (2 * ORO_CELL);
        // Surface vertical velocity of air following the terrain (m/s).
        w[z * n + x] = U * (ux * gx + uz * gz);
      }
    }
    // Smear downstream: the air that sank over the lee slope stays dry for a
    // few km, the lifted air keeps its cloud a little past the crest.
    const smear = new Float32Array(n * n);
    const taps = 4, stepC = 1.2; // cells per tap upstream
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        let s = 0, ws = 0;
        for (let k = 0; k <= taps; k++) {
          const sx = Math.round(x - ux * k * stepC), sz = Math.round(z - uz * k * stepC);
          const wk = 1 / (1 + k);
          s += at2(w, n, sx, sz) * wk;
          ws += wk;
        }
        smear[z * n + x] = s / ws;
      }
    }
    let convSum = 0;
    for (let i = 0; i < n * n; i++) {
      const h = H[i];
      // Thermal trigger: plateaus and ridges above ~400 m (the valley floor is
      // ~100 m), strongest on the 1000-1500 m Trnovski gozd / Nanos tops.
      const conv = clamp01((h - 350) / 900);
      convSum += conv;
      const lift = Math.max(-1, Math.min(1, smear[i] / 1.2)); // +-1.2 m/s = full
      this.data[i * 4] = Math.round(conv * 255);
      this.data[i * 4 + 1] = Math.round((0.5 + 0.5 * lift) * 255);
    }
    this.convMean = convSum / (n * n);
    this._buildCap(ux, uz);
    this.tex.needsUpdate = true;
  }

  /**
   * Cap cloud: sweep the grid downwind, carrying along each streamline
   *   S    = height of the flowing air surface (hugs the terrain, lags a
   *          little on steep lee slopes so the cloud spills past the crest),
   *   Smax = the highest that air has been lifted recently.
   * base = condensation level on the windward side / crest; in the lee it
   *        drops into the slope (hidden by the terrain), so the cloud hugs
   *        the escarpment face like a waterfall instead of floating over it
   *        (the 1 km grid cannot resolve the face itself).
   * top  = S + depth (1 - drop / spill): the tongue thins from the top and
   *        dies ~spill (450-550 m) below the crest as the sinking air warms.
   */
  _buildCap(ux, uz) {
    const n = ORO_N, d = this.data;
    const none = () => {
      for (let i = 0; i < n * n; i++) { d[i * 4 + 2] = 0; d[i * 4 + 3] = 255; }
      this.capLo = 0; this.capHi = 0; this.capArea = 0;
    };
    const c = this.cap;
    if (!c || !this.heightsCap || Math.hypot(ux, uz) < 0.5) { none(); return; }
    const H = this.heightsCap;
    const S = new Float32Array(n * n), M = new Float32Array(n * n);
    const order = Array.from({ length: n * n }, (_, i) => i);
    const proj = (i) => (i % n) * ux + ((i / n) | 0) * uz;
    order.sort((a, b) => proj(a) - proj(b));
    const done = new Uint8Array(n * n);
    const LAG = 260;   // m the flow may sink per km before re-attaching
    const FORGET = 70; // m per km: old lifting is mixed away
    const bil = (A, fx, fz) => {
      const x0 = Math.floor(fx), z0 = Math.floor(fz);
      let s = 0, w = 0;
      for (let k = 0; k < 4; k++) {
        const x = x0 + (k & 1), z = z0 + (k >> 1);
        if (x < 0 || z < 0 || x >= n || z >= n || !done[z * n + x]) continue;
        const wk = (1 - Math.abs(fx - x)) * (1 - Math.abs(fz - z));
        s += A[z * n + x] * wk; w += wk;
      }
      return w > 1e-4 ? s / w : NaN;
    };
    let lo = Infinity, hi = 0, area = 0;
    for (const i of order) {
      const x = i % n, z = (i / n) | 0;
      const h = H[i];
      const sUp = bil(S, x - ux, z - uz);
      const mUp = bil(M, x - ux, z - uz);
      const s = Number.isFinite(sUp) ? Math.max(h, sUp - LAG) : h;
      const m = Number.isFinite(mUp) ? Math.max(s, mUp - FORGET) : s;
      S[i] = s; M[i] = m; done[i] = 1;
      const drop = m - s;
      const spill = 300 + 0.4 * c.depth;
      const top = s + c.depth * (1 - drop / spill);
      const lee = Math.min(1, drop / 120);
      const base = Math.max(h + 15 - 135 * lee, c.lcl - 1.1 * drop);
      d[i * 4 + 2] = Math.round(clamp01(top / 4000) * 255);
      d[i * 4 + 3] = Math.round(clamp01(base / 4000) * 255);
      if (top - base > 40) {
        area++;
        lo = Math.min(lo, base);
        hi = Math.max(hi, top);
      }
    }
    this.capLo = area ? lo : 0;
    this.capHi = area ? hi : 0;
    this.capArea = area / (n * n);
  }

  /** CPU twin of the cap lookup: [base, top] (m) at world xz; top<=base = none. */
  sampleCap(x, z, out = [0, 0]) {
    out[0] = 1; out[1] = 0;
    if (!this.ready || !this.cap) return out;
    const fx = (x - this.origin.x) / ORO_CELL - 0.5;
    const fz = (z - this.origin.z) / ORO_CELL - 0.5;
    const n = ORO_N;
    if (fx < 0 || fz < 0 || fx > n - 1 || fz > n - 1) return out;
    const xi = Math.min(n - 2, fx | 0), zi = Math.min(n - 2, fz | 0);
    const tx = fx - xi, tz = fz - zi, dd = this.data;
    const ch = (c) => {
      const a = dd[(zi * n + xi) * 4 + c], b = dd[(zi * n + xi + 1) * 4 + c];
      const e = dd[((zi + 1) * n + xi) * 4 + c], f = dd[((zi + 1) * n + xi + 1) * 4 + c];
      return ((a + (b - a) * tx) + ((e + (f - e) * tx) - (a + (b - a) * tx)) * tz) / 255 * 4000;
    };
    const fade = edgeFade(fx, fz);
    out[0] = ch(3);
    out[1] = out[0] + (ch(2) - out[0]) * fade;
    return out;
  }

  /** CPU twin of the shader lookup: [conv - mean, lift -1..1] at world xz. */
  sample(x, z, out = [0, 0]) {
    out[0] = 0; out[1] = 0;
    if (!this.ready) return out;
    const fx = (x - this.origin.x) / ORO_CELL - 0.5;
    const fz = (z - this.origin.z) / ORO_CELL - 0.5;
    const n = ORO_N;
    if (fx < 0 || fz < 0 || fx > n - 1 || fz > n - 1) return out;
    const fade = edgeFade(fx, fz);
    const xi = Math.min(n - 2, fx | 0), zi = Math.min(n - 2, fz | 0);
    const tx = fx - xi, tz = fz - zi;
    const d = this.data;
    const ch = (c) => {
      const a = d[(zi * n + xi) * 4 + c], b = d[(zi * n + xi + 1) * 4 + c];
      const e = d[((zi + 1) * n + xi) * 4 + c], f = d[((zi + 1) * n + xi + 1) * 4 + c];
      return ((a + (b - a) * tx) + ((e + (f - e) * tx) - (a + (b - a) * tx)) * tz) / 255;
    };
    out[0] = (ch(0) - this.convMean) * fade;
    out[1] = (ch(1) * 2 - 1) * fade;
    return out;
  }
}

function at2(a, n, x, z) {
  return a[Math.min(n - 1, Math.max(0, z)) * n + Math.min(n - 1, Math.max(0, x))];
}

// Fade the forcing to nothing over the outer 8 cells of the window, matching
// the shader, so re-centring doesn't pop.
function edgeFade(fx, fz) {
  const e = Math.min(fx, fz, ORO_N - 1 - fx, ORO_N - 1 - fz);
  return clamp01(e / 8);
}

function blur(src) {
  const n = ORO_N;
  const out = new Float32Array(n * n);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) s += at2(src, n, x + dx, z + dz);
      out[z * n + x] = s / 9;
    }
  }
  return out;
}
