// Cloud weather map: a tileable 2D field that says WHERE clouds are, how tall
// each one grows and how ragged it is. Built on the CPU so the exact same data
// drives both the GPU raymarcher and the CPU queries (in-cloud mist, sun-flare
// occlusion) — the jet's cloud-entry wash always matches what is on screen.
//
//   R = coverage potential (blobby cumulus cells modulated by regional fBm)
//   G = tower height of the cell (constant-ish per cumulus cell)
//   B = raggedness / type variation (low-frequency fBm)
//   A = lifecycle phase (smooth, histogram-equalised to uniform 0..1), so
//       neighbouring clouds are at different stages of growing / decaying
//       and the sky's total cover stays steady while each cloud lives.
//
// Headless-safe: pure typed arrays; the THREE.DataTexture is only a wrapper.
import * as THREE from 'three';
import { hash2 } from '../../world/noise.js';

export const WEATHER_MAP_SIZE = 256;

const fract = (x) => x - Math.floor(x);
const smooth = (t) => t * t * (3 - 2 * t);

/** Tileable value noise on an integer period. */
function valueNoise(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = smooth(xf), v = smooth(yf);
  const w = (i) => ((i % period) + period) % period;
  const a = hash2(w(xi), w(yi), seed);
  const b = hash2(w(xi + 1), w(yi), seed);
  const c = hash2(w(xi), w(yi + 1), seed);
  const d = hash2(w(xi + 1), w(yi + 1), seed);
  return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}

function fbm(x, y, period, seed, octaves) {
  let s = 0, n = 0, amp = 1, f = 1;
  for (let o = 0; o < octaves; o++) {
    s += valueNoise(x * f, y * f, period * f, seed + o * 97) * amp;
    n += amp;
    amp *= 0.5;
    f *= 2;
  }
  return s / n;
}

/**
 * Tileable Worley: returns [F1 distance, cell hash] for a jittered grid of
 * `cells` x `cells` points over the unit square.
 */
function worley(u, v, cells, seed) {
  const x = u * cells, y = v * cells;
  const xi = Math.floor(x), yi = Math.floor(y);
  let best = 9, bestId = 0;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = xi + ox, cy = yi + oy;
      const wx = ((cx % cells) + cells) % cells;
      const wy = ((cy % cells) + cells) % cells;
      const px = cx + 0.15 + 0.7 * hash2(wx, wy, seed);
      const py = cy + 0.15 + 0.7 * hash2(wx, wy, seed + 1);
      const d = Math.hypot(x - px, y - py);
      if (d < best) { best = d; bestId = hash2(wx, wy, seed + 2); }
    }
  }
  return [best, bestId];
}

/**
 * Build the weather map bytes. Deterministic for a given seed.
 * @returns {{data: Uint8Array, size: number, cdf: Float32Array}}
 */
export function buildWeatherMap(size = WEATHER_MAP_SIZE, seed = 7001) {
  const data = new Uint8Array(size * size * 4);
  const cov = new Float32Array(size * size);
  const phase = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size;
      // Cumulus cells: ~14 per tile side. Inverted F1 gives a round blob per
      // cell; a second, finer Worley breaks the blob into sub-cells (clusters
      // of turrets rather than perfect discs).
      const [f1, id] = worley(u, v, 14, seed);
      const [f1b] = worley(u, v, 37, seed + 11);
      const blob = Math.max(0, 1 - f1 * 1.15);
      const sub = Math.max(0, 1 - f1b * 1.05);
      // Regional fBm: whole districts are cloudier than others, so the field
      // never reads as a regular lattice even at high coverage.
      const region = fbm(u * 4, v * 4, 4, seed + 31, 4);
      const ragged = fbm(u * 16, v * 16, 16, seed + 57, 3);
      let c = blob * 0.62 + sub * 0.22 + region * 0.34 + (ragged - 0.5) * 0.18;
      c = Math.min(1, Math.max(0, c));
      cov[y * size + x] = c;
      // Tower height: per-cell random, nudged up where the region is cloudy
      // (convection organises — big towers sit in the cloudy districts).
      const tower = Math.min(1, Math.max(0, id * 0.75 + region * 0.45 - 0.1));
      const i = (y * size + x) * 4;
      data[i] = Math.round(c * 255);
      data[i + 1] = Math.round(tower * 255);
      data[i + 2] = Math.round(ragged * 255);
      // Lifecycle phase: ~5 noise cells per tile (~3 cumulus cells), so one
      // side of a cloud runs a little ahead of the other.
      phase[y * size + x] = fbm(u * 5, v * 5, 5, seed + 83, 2);
    }
  }
  // Equalise the phase histogram: fBm piles up around 0.5, which would make
  // most clouds grow and die together (the whole sky pulsing).
  const order = Array.from(phase.keys()).sort((a, b) => phase[a] - phase[b]);
  for (let r = 0; r < order.length; r++) {
    data[order[r] * 4 + 3] = Math.round((r / (order.length - 1)) * 255);
  }
  // Empirical CDF of the coverage channel: lets a requested sky fraction
  // (0.22 = FEW) map to the exact threshold that covers that fraction.
  const sorted = Float32Array.from(cov).sort();
  const cdf = new Float32Array(101);
  for (let k = 0; k <= 100; k++) {
    cdf[k] = sorted[Math.min(sorted.length - 1, Math.floor((k / 100) * (sorted.length - 1)))];
  }
  return { data, size, cdf };
}

/** Threshold on R so that `fraction` of the map is above it. */
export function coverageThreshold(cdf, fraction) {
  const f = Math.min(1, Math.max(0, fraction));
  const k = (1 - f) * 100;
  const k0 = Math.floor(k), k1 = Math.min(100, k0 + 1);
  return cdf[k0] + (cdf[k1] - cdf[k0]) * (k - k0);
}

export function makeWeatherTexture(map) {
  const tex = new THREE.DataTexture(map.data, map.size, map.size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Bilinear, repeat-wrapped sample of one channel (0..1). u,v in texture UV. */
export function sampleWeather(map, u, v, ch) {
  const s = map.size;
  const x = fract(u) * s - 0.5, y = fract(v) * s - 0.5;
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const w = (i) => ((i % s) + s) % s;
  const at = (ix, iy) => map.data[(w(iy) * s + w(ix)) * 4 + ch] / 255;
  const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}
