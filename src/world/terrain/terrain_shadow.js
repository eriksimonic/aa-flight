// Mountain self-shadow map: a CPU horizon sweep over a height window that
// follows the camera. Node-safe (imports THREE only, no DOM / WebGL access).
//
// Every heavy step is time-budgeted and spread over frames:
//   1. height fill  - heightAt(x, z) sampled row-chunk by row-chunk into one of
//                     two Float32 buffers (the other holds the window in use);
//   2. sweep        - a horizon march from the sun side outward, lines along
//                     the dominant sun axis, written into a scratch byte buffer;
//   3. commit       - one copy into the texture + one needsUpdate, bounds set
//                     together with the upload.
// The previously committed shadow stays on screen until a new one is complete.

import * as THREE from 'three';

// "No occluder yet" height. Finite (not -Infinity) so the bilinear taps never
// produce NaN; a value this low always resolves to fully lit.
const NEG = -1e9;
const DEG = Math.PI / 180;
const COS_RESWEEP = Math.cos(0.3 * DEG);   // re-sweep when the sun moved > 0.3 deg
const RECENTRE_FRAC = 0.22;                // recentre when the camera drifts this far
const SUN_UP_Y = 0.02;                     // at or below this the sun is "down": all lit

const now = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
  ? () => performance.now()
  : () => Date.now();

function smooth01(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export class TerrainShadow {
  constructor({ heightAt, size = 768, texelM = 64, softM = 35 } = {}) {
    if (typeof heightAt !== 'function') throw new TypeError('TerrainShadow: heightAt(x, z) is required');
    this.heightAt = heightAt;
    this.size = size | 0;
    this.texelM = texelM;
    this.softM = softM;
    this.spanM = this.size * texelM;
    this.enabled = true;
    this.ready = false;          // true once a shadow has been committed
    this.sweepCount = 0;         // completed sun sweeps (not night/all-lit commits)
    this.texture = null;         // THREE.DataTexture, created on first use
    // x0, z0, 1/span, 1/span of the window whose shadow is in the texture.
    this.bounds = new THREE.Vector4(0, 0, 1 / this.spanM, 1 / this.spanM);

    this._bufs = null;           // two Float32Array(size^2) height buffers
    this._S = null;              // running occluder height (sweep scratch)
    this._lit = null;            // Uint8 sweep output (scratch)
    this._data = null;           // texture image data
    this._fill = null;           // window being height-filled
    this._pending = null;        // completed window waiting for a sweep
    this._disp = null;           // window whose shadow is displayed
    this._sweep = null;          // sweep in flight
    this._sunStarted = null;     // sun dir of the last sweep started
    this._litAll = false;
  }

  _init() {
    const N = this.size;
    const N2 = N * N;
    this._bufs = [new Float32Array(N2), new Float32Array(N2)];
    this._S = new Float32Array(N2);
    this._lit = new Uint8Array(N2);
    this._data = new Uint8Array(N2);
    const tex = new THREE.DataTexture(this._data, N, N, THREE.RedFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.flipY = false;
    this.texture = tex;
  }

  /**
   * Advance heights and shadow work by at most ~budgetMs. sunDir is the unit
   * vector TOWARD the sun (y up), the same convention as uTerrSunDir.
   */
  update(cameraPos, sunDir, budgetMs = 2.5) {
    if (!this.enabled || !cameraPos || !sunDir) return;
    if (!this._bufs) this._init();
    const deadline = now() + budgetMs;

    const len = Math.hypot(sunDir.x, sunDir.y, sunDir.z);
    const up = len > 1e-9 && sunDir.y / len > SUN_UP_Y;
    const sun = len > 1e-9
      ? { x: sunDir.x / len, y: sunDir.y / len, z: sunDir.z / len }
      : { x: 0, y: -1, z: 0 };

    this._maybeStartFill(cameraPos.x, cameraPos.z);
    if (this._fill) {
      this._runFill(deadline);
      if (this._fill.next >= this.size * this.size) {
        this._pending = this._fill;
        this._fill = null;
      }
    }

    if (!up) {
      this._enterNight();
      return;
    }
    this._litAll = false;

    if (!this._sweep) {
      if (this._pending) {
        const win = this._pending;
        this._pending = null;
        this._startSweep(win, sun);
      } else if (this._disp && (!this._sunStarted || this._dot(sun, this._sunStarted) < COS_RESWEEP)) {
        this._startSweep(this._disp, sun);
      }
    }
    if (this._sweep) this._runSweep(deadline);
  }

  /** Release GPU texture and CPU buffers. The instance can be used again. */
  dispose() {
    this._sweep = null;
    this._fill = null;
    this._pending = null;
    this._disp = null;
    this._sunStarted = null;
    this._bufs = null;
    this._S = null;
    this._lit = null;
    this._data = null;
    if (this.texture) this.texture.dispose();
    this.texture = null;
    this.ready = false;
    this._litAll = false;
  }

  /** True while a height fill, a completed window or a sweep is still outstanding. */
  get busy() {
    return !!(this._fill || this._pending || this._sweep);
  }

  _dot(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  }

  _maybeStartFill(x, z) {
    if (this._fill || this._pending) return;
    const span = this.spanM;
    if (this._disp) {
      const d = Math.hypot(x - this._disp.cx, z - this._disp.cz);
      if (d <= RECENTRE_FRAC * span) return;
    }
    const used = new Set();
    if (this._disp) used.add(this._disp.buf);
    if (this._sweep) used.add(this._sweep.src.buf);
    let buf = -1;
    for (let b = 0; b < 2; b++) {
      if (!used.has(b)) { buf = b; break; }
    }
    if (buf < 0) return;
    const tM = this.texelM;
    const cx = Math.round(x / tM) * tM;
    const cz = Math.round(z / tM) * tM;
    this._fill = { buf, cx, cz, xMin: cx - span / 2, zMin: cz - span / 2, next: 0 };
  }

  _runFill(deadline) {
    const f = this._fill;
    const N = this.size;
    const N2 = N * N;
    const H = this._bufs[f.buf];
    const tM = this.texelM;
    const ht = this.heightAt;
    let n = f.next;
    let cnt = 0;
    while (n < N2) {
      const i = n % N;
      const j = (n - i) / N;
      const h = ht(f.xMin + (i + 0.5) * tM, f.zMin + (j + 0.5) * tM);
      H[n] = Number.isFinite(h) ? h : 0;
      n++;
      if ((++cnt & 63) === 0 && now() >= deadline) break;
    }
    f.next = n;
  }

  // Replace the displayed shadow. lit === null means all lit.
  _commit(win, lit) {
    if (lit) this._data.set(lit);
    else this._data.fill(255);
    this.texture.needsUpdate = true;
    this.bounds.set(win.xMin, win.zMin, 1 / this.spanM, 1 / this.spanM);
    this._disp = win;
    this.ready = true;
  }

  _enterNight() {
    this._sweep = null;
    this._sunStarted = null;
    if (this._pending) {
      const win = this._pending;
      this._pending = null;
      this._commit(win, null);
    } else if (this._disp && !this._litAll) {
      this._commit(this._disp, null);
    }
    this._litAll = true;
  }

  _startSweep(win, sun) {
    this._sunStarted = { x: sun.x, y: sun.y, z: sun.z };
    const hl = Math.hypot(sun.x, sun.z);
    if (hl < 1e-6) {
      // Sun straight overhead: no horizontal displacement, nothing is shadowed.
      this._commit(win, null);
      this.sweepCount++;
      return;
    }
    const N = this.size;
    const tM = this.texelM;
    const ax = Math.abs(sun.x);
    const az = Math.abs(sun.z);
    let sMaj;
    let sMin;
    let majStep;
    let dMinor;
    if (ax >= az) {
      // Major axis = x (column index), minor = z (row index).
      sMaj = 1; sMin = N;
      majStep = sun.x > 0 ? 1 : -1;
      dMinor = -sun.z / ax;
    } else {
      sMaj = N; sMin = 1;
      majStep = sun.z > 0 ? 1 : -1;
      dMinor = -sun.x / az;
    }
    const stepM = Math.hypot(1, dMinor) * tM;
    const tanE = sun.y / hl;
    this._sweep = {
      src: win,
      H: this._bufs[win.buf],
      sMaj, sMin, majStep, dMinor,
      stepTanE: stepM * tanE,
      k: 0,
    };
  }

  // Horizon march. Lines run from the sun side outward; each texel reads the
  // previous (sunward) line at the upstream point q = p - d, bilinear along the
  // minor axis. S(p) = max(S(q), H(q)) - stepLen * tanE is the sun-ray height
  // above p, and lit = 1 - smoothstep(0, softM, S - H).
  _runSweep(deadline) {
    const sw = this._sweep;
    const N = this.size;
    const H = sw.H;
    const S = this._S;
    const L = this._lit;
    const { sMaj, sMin, majStep, dMinor, stepTanE } = sw;
    const softM = this.softM;
    while (sw.k < N) {
      const k = sw.k;
      const maj = majStep > 0 ? N - 1 - k : k;
      const baseP = maj * sMaj;
      const baseQ = (maj + majStep) * sMaj;
      for (let min = 0; min < N; min++) {
        const p = baseP + min * sMin;
        const hp = H[p];
        let sp = NEG;
        if (k > 0) {
          let mq = min - dMinor;
          if (mq < 0) mq = 0;
          else if (mq > N - 1) mq = N - 1;
          const m0 = Math.floor(mq);
          const f = mq - m0;
          const m1 = m0 < N - 1 ? m0 + 1 : m0;
          const a = baseQ + m0 * sMin;
          const b = baseQ + m1 * sMin;
          const hq = H[a] + (H[b] - H[a]) * f;
          const sq = S[a] + (S[b] - S[a]) * f;
          sp = (sq > hq ? sq : hq) - stepTanE;
        }
        S[p] = sp;
        const lit = 1 - (softM > 0 ? smooth01(0, softM, sp - hp) : (sp - hp > 0 ? 1 : 0));
        L[p] = Math.round(255 * lit);
      }
      sw.k++;
      if (now() >= deadline) break;
    }
    if (sw.k >= N) {
      this._commit(sw.src, L);
      this.sweepCount++;
      this._sweep = null;
    }
  }
}
