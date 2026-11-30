// Distant urban night-light sprite cloud, built from the baked OSM urban zones,
// the baked street centrelines and the OSM building records.
//
// Light only where light really is: street lamps are walked along the baked
// street centrelines inside urban land (offset to the kerb, ~8 m high), and
// window lights sit on the facades of in-town buildings. Nothing is scattered
// over fields or yards. Far LOD is a wider lamp spacing (the whole street
// network is re-sampled evenly, so towns still read as street grids), never
// random placement.

import * as THREE from 'three';
import { SEA_LEVEL, terrainHeight } from '../terrain.js';
import { NIGHT_MASTER } from '../night_master.js';

// Deterministic 32-bit PRNG: the same OSM extract always yields the same
// light layout, on every machine and every reload.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Lamp spacing along a street (m) by baked class code (see scripts/bake_streets.py).
// Primary/secondary/trunk are the brightest and densest; service lanes sparsest.
const LAMP_SPACING = {
  0: 32, 2: 32, 13: 34,            // primary, secondary, trunk
  1: 40, 3: 40, 14: 40, 5: 40,     // links
  4: 38, 6: 40,                    // tertiary, unclassified
  7: 46, 8: 46, 9: 50, 10: 50,     // residential, living street, pedestrian, service
};
const LAMP_SKIP = new Set([11, 12]); // motorway carriageways: lit only at junctions (ground shader)
const MAIN_CLS = new Set([0, 2, 13]);

const WARM = [
  [1.0, 0.62, 0.28],
  [1.0, 0.72, 0.42],
  [1.0, 0.55, 0.20],
  [1.0, 0.82, 0.55],
];
const SODIUM = [1.0, 0.58, 0.20];

const CELL_M = 1000;

// Built-up test. A point is "urban" when it sits inside a baked urban zone
// ([x, z, radius, density], padded 10%), OR when its 600 m block holds enough
// OSM building records (the 3D town is drawn from those, so its streets light
// up even where the zone circles are small). Building density is counted on a
// 200 m grid and summed over the 3x3 cells around the point.
const BLOCK_M = 200;
const BLOCK_MIN_BUILDINGS = 90;

function buildUrbanIndex(zones, buildings) {
  const blockCount = new Map();
  if (Array.isArray(buildings)) {
    for (const b of buildings) {
      if (!Array.isArray(b) || b.length < 2) continue;
      const bx = Number(b[0]);
      const bz = Number(b[1]);
      if (!Number.isFinite(bx) || !Number.isFinite(bz)) continue;
      const key = Math.floor(bx / BLOCK_M) + ',' + Math.floor(bz / BLOCK_M);
      blockCount.set(key, (blockCount.get(key) || 0) + 1);
    }
  }
  const denseAt = (x, z) => {
    const cx = Math.floor(x / BLOCK_M);
    const cz = Math.floor(z / BLOCK_M);
    let n = 0;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) n += blockCount.get((cx + i) + ',' + (cz + j)) || 0;
    }
    return n >= BLOCK_MIN_BUILDINGS;
  };
  const circles = [];
  const grid = new Map();
  if (Array.isArray(zones)) {
    for (const z of zones) {
      if (!Array.isArray(z) || z.length < 2) continue;
      const x = Number(z[0]);
      const zz = Number(z[1]);
      if (!Number.isFinite(x) || !Number.isFinite(zz)) continue;
      const r = Math.max(40, Number(z[2]) || 120) * 1.1;
      const k = circles.length;
      circles.push(x, zz, r);
      for (let cx = Math.floor((x - r) / CELL_M); cx <= Math.floor((x + r) / CELL_M); cx++) {
        for (let cz = Math.floor((zz - r) / CELL_M); cz <= Math.floor((zz + r) / CELL_M); cz++) {
          const key = cx + ',' + cz;
          let bucket = grid.get(key);
          if (!bucket) { bucket = []; grid.set(key, bucket); }
          bucket.push(k);
        }
      }
    }
  }
  const inZone = (x, z) => {
    const bucket = grid.get(Math.floor(x / CELL_M) + ',' + Math.floor(z / CELL_M));
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      const k = bucket[i] * 3;
      const dx = x - circles[k];
      const dz = z - circles[k + 1];
      const r = circles[k + 2];
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  };
  // 0..1 "how central": 1 - d/r of the nearest containing zone, 0 outside any
  // zone. Town centres get brighter, denser lights than the outskirts.
  const centreAt = (x, z) => {
    const bucket = grid.get(Math.floor(x / CELL_M) + ',' + Math.floor(z / CELL_M));
    if (!bucket) return 0;
    let best = 0;
    for (let i = 0; i < bucket.length; i++) {
      const k = bucket[i] * 3;
      const dx = x - circles[k];
      const dz = z - circles[k + 1];
      const r = circles[k + 2];
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d <= r) best = Math.max(best, 1 - d / r);
    }
    return best;
  };
  return { inside: (x, z) => inZone(x, z) || denseAt(x, z), inZone, dense: denseAt, centre: centreAt };
}

// Walk every street centreline at its class spacing, calling visit(x, z, tx,
// tz, way, k) at each lamp station. tx/tz is the unit tangent, k the station
// index along the way. spacingScale stretches all spacings (far LOD).
function walkStreets(streets, spacingScale, visit) {
  const tiles = streets && Array.isArray(streets.tiles) ? streets.tiles : null;
  if (!tiles) return;
  for (const tile of tiles) {
    if (!tile || !Array.isArray(tile.ways)) continue;
    for (const way of tile.ways) {
      if (!way || !way.pts || LAMP_SKIP.has(way.cls)) continue;
      const pts = way.pts;
      const n = pts.length >> 1;
      if (n < 2) continue;
      const sp = (LAMP_SPACING[way.cls] || 42) * spacingScale;
      let next = sp * 0.5;
      let acc = 0;
      let k = 0;
      for (let i = 0; i + 1 < n; i++) {
        const ax = pts[i * 2];
        const az = pts[i * 2 + 1];
        const dx = pts[i * 2 + 2] - ax;
        const dz = pts[i * 2 + 3] - az;
        const L = Math.hypot(dx, dz);
        if (L < 1e-3) continue;
        const tx = dx / L;
        const tz = dz / L;
        while (next <= acc + L) {
          const t = next - acc;
          visit(ax + tx * t, az + tz * t, tx, tz, way, k++);
          next += sp;
        }
        acc += L;
      }
    }
  }
}

// Town glow sources for the sky dome: the strongest urban zones, at least
// 2.5 km apart, normalised to the biggest one. Returns [{x, z, strength}].
export function buildTownGlowSources(zones, maxSources = 8) {
  if (!Array.isArray(zones)) return [];
  const cands = [];
  for (const z of zones) {
    if (!Array.isArray(z) || z.length < 2) continue;
    const x = Number(z[0]);
    const zz = Number(z[1]);
    if (!Number.isFinite(x) || !Number.isFinite(zz)) continue;
    const r = Math.max(40, Number(z[2]) || 120);
    const dens = Math.min(1, Math.max(0.2, Number(z[3]) || 0.5));
    cands.push({ x, z: zz, r, score: r * (0.6 + dens) });
  }
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cands) {
    if (out.length >= maxSources) break;
    if (out.some((o) => Math.hypot(o.x - c.x, o.z - c.z) < 2500)) continue;
    out.push(c);
  }
  const top = out.length ? out[0].score : 1;
  return out.map((c) => ({ x: c.x, z: c.z, r: c.r, strength: 0.3 + 0.7 * (c.score / top) }));
}

// Build one additive THREE.Points cloud. Returns null when there is nothing to
// draw (headless / no OSM). One draw call; hard budget = maxLights sprites.
//   zones     [[x, z, radius, density], ...] baked OSM urban zones
//   buildings [[x, z, w, d, h, rot, ...], ...] OSM building records (optional)
//   streets   parsed FSTR street centrelines (optional; no streets, no lamps)
export function buildUrbanNightLights(zones, maxLights = 10000, buildings = null, streets = null) {
  if (!Array.isArray(zones) || !zones.length) return null;
  const buildStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const rnd = mulberry32(0x51ee7);
  const urban = buildUrbanIndex(zones, buildings);
  const total = Math.max(1, maxLights | 0);
  const lampCap = Math.round(total * 0.55);
  const winCap = total - lampCap;

  const pos = [];
  const col = [];
  const siz = [];
  const kind = [];
  const phase = [];
  const pushLight = (x, y, z, r, g, b, size, isLamp) => {
    pos.push(x, y, z);
    col.push(r, g, b);
    siz.push(size);
    kind.push(isLamp ? 1 : 0);
    phase.push(rnd() * Math.PI * 2);
  };

  // --- Street lamps -------------------------------------------------------
  // Pass 1 collects every built-up street station (flat array: x, z, tx, tz,
  // halfWidth, class, station index, tier). Tiers, highest first:
  //   0  main roads (primary / secondary / trunk) in built-up land
  //   1  other streets inside a baked urban zone
  //   2  other streets in dense building blocks only
  // Pass 2 fills the lamp budget tier by tier. Each tier is strided evenly over
  // its own stations, so the whole network keeps an even grid, and far towns
  // keep their arterials when the budget runs out (a plain cap in walk order
  // would light the first town and nothing else).
  const cand = [];
  if (streets) {
    walkStreets(streets, 1, (x, z, tx, tz, way, k) => {
      const inZ = urban.inZone(x, z);
      if (!inZ && !urban.dense(x, z)) return;
      const tier = MAIN_CLS.has(way.cls) ? 0 : (inZ ? 1 : 2);
      cand.push(x, z, tx, tz, Number(way.width) || 6, way.cls, k, tier);
    });
  }
  const nCand = cand.length >> 3;
  const tierCount = [0, 0, 0];
  for (let i = 0; i < nCand; i++) tierCount[cand[i * 8 + 7]]++;
  // Fixed shares of the lamp budget: arterials first, then zone streets, then
  // the sparse dense-block streets.
  const tierShare = [lampCap * 0.55, lampCap * 0.25, lampCap * 0.2];
  const tierStride = [1, 1, 1];
  for (let t = 0; t < 3; t++) {
    tierStride[t] = tierCount[t] > 0 ? Math.max(1, Math.ceil(tierCount[t] / tierShare[t])) : 1;
  }
  let lamps = 0;
  const tierPlaced = [0, 0, 0];
  const tierSeen = [0, 0, 0];
  for (let i = 0; i < nCand && lamps < lampCap; i++) {
    const o = i * 8;
    const tier = cand[o + 7];
    const seen = tierSeen[tier]++;
    if (seen % tierStride[tier] !== 0) continue;
    if (tierPlaced[tier] >= tierShare[tier]) continue;
    const x = cand[o];
    const z = cand[o + 1];
    const tx = cand[o + 2];
    const tz = cand[o + 3];
    const cls = cand[o + 5];
    const k = cand[o + 6];
    // Alternate kerb sides so the lamp row zig-zags like a real street.
    const side = (k & 1) ? 1 : -1;
    const halfW = Math.max(2.5, cand[o + 4] * 0.5);
    const off = halfW + 0.8;
    const lx = x - tz * side * off;
    const lz = z + tx * side * off;
    const gh = terrainHeight(lx, lz);
    if (!Number.isFinite(gh) || gh <= SEA_LEVEL + 1.2) continue;
    // Never hang a lamp off a cliff face.
    if (Math.abs(terrainHeight(lx + 8, lz) - gh) > 6
        || Math.abs(terrainHeight(lx, lz + 8) - gh) > 6) continue;
    const main = MAIN_CLS.has(cls);
    // Town centres: brighter and slightly larger lamps than the outskirts.
    const cen = urban.centre(x, z);
    // Mostly sodium on the arterials; ~20% white LED on the quieter streets.
    const led = !main && rnd() < 0.22;
    let r;
    let g;
    let b;
    if (led) {
      const j = 0.5 + 0.5 * cen;
      r = 0.84 * j; g = 0.92 * j; b = 1.0 * j;
    } else {
      const j = (main ? 1.12 : 0.9) * (0.88 + rnd() * 0.22) * (0.5 + 0.5 * cen);
      r = SODIUM[0] * j; g = SODIUM[1] * j; b = SODIUM[2] * j;
    }
    const size = ((main ? 36 : 27) + rnd() * 9) * (0.85 + 0.3 * cen);
    pushLight(lx, gh + 8.0, lz, r, g, b, size, true);
    lamps++;
    tierPlaced[tier]++;
  }
  const stations = nCand;

  // --- Window lights ------------------------------------------------------
  // In-town buildings only. Each building gets 1-2 lit windows on a random
  // facade at a random storey; about one in five stays dark (asleep).
  const list = Array.isArray(buildings) && buildings.length ? buildings : null;
  let windows = 0;
  if (list && winCap > 0) {
    let inTown = 0;
    for (const b of list) {
      if (Array.isArray(b) && b.length >= 6 && urban.inside(Number(b[0]), Number(b[1]))) inTown++;
    }
    // Expected ~1.45 windows per building, ~80% lit: keep this fraction of
    // buildings so the total lands on the window budget.
    const keepP = Math.min(1, winCap / Math.max(1, inTown * 1.45 * 0.8));
    for (let i = 0; i < list.length && windows < winCap; i++) {
      const b = list[i];
      if (!Array.isArray(b) || b.length < 6) continue;
      const bx = Number(b[0]);
      const bz = Number(b[1]);
      const bw = Number(b[2]);
      const bd = Number(b[3]);
      const bh = Number(b[4]);
      const brot = Number(b[5]);
      if (!Number.isFinite(bx) || !Number.isFinite(bz) || !Number.isFinite(brot)) continue;
      if (!(bw > 0) || !(bd > 0)) continue;
      if (!urban.inside(bx, bz)) continue;
      if (rnd() > keepP) continue;
      const gh = terrainHeight(bx, bz);
      if (!Number.isFinite(gh) || gh <= SEA_LEVEL + 1.2) continue;
      const cr = Math.cos(brot);
      const sr = Math.sin(brot);
      const hw = Math.max(bw, 2) * 0.5;
      const hd = Math.max(bd, 2) * 0.5;
      const hh = Number.isFinite(bh) && bh > 0 ? bh : 6;
      const floors = Math.max(1, Math.min(8, Math.round(hh / 3.1)));
      const nWin = rnd() < 0.55 ? 2 : 1;
      for (let k = 0; k < nWin && windows < winCap; k++) {
        // One point on a random facade, 0.35 m proud of the wall. Local (su, sv)
        // -> world uses the same Euler(0, rot, 0) transform as the building meshes.
        const side = Math.floor(rnd() * 4);
        const t = rnd() * 2 - 1;
        let su;
        let sv;
        if (side === 0) { su = t * hw; sv = hd + 0.35; }
        else if (side === 1) { su = hw + 0.35; sv = t * hd; }
        else if (side === 2) { su = t * hw; sv = -hd - 0.35; }
        else { su = -hw - 0.35; sv = t * hd; }
        const x = bx + su * cr + sv * sr;
        const z = bz - su * sr + sv * cr;
        const h = terrainHeight(x, z);
        if (!Number.isFinite(h) || h <= SEA_LEVEL + 1.2) continue;
        // A wall hanging off a cliff would strand the light in mid-air.
        if (Math.abs(h - gh) > 12) continue;
        if (rnd() < 0.2) continue; // asleep
        const storey = Math.floor(rnd() * floors);
        const y = gh + Math.min(hh - 0.6, 2.4 + storey * 3.1 + 0.9);
        const c = WARM[Math.floor(rnd() * WARM.length)];
        const wCen = urban.centre(x, z);
        const wj = 0.55 + 0.45 * wCen;
        if (rnd() < 0.1) {
          pushLight(x, y, z, 0.80 * wj, 0.90 * wj, 1.0 * wj, 14 + rnd() * 9, false);
        } else {
          const j = (0.78 + rnd() * 0.30) * wj;
          pushLight(x, y, z, c[0] * j, c[1] * j, c[2] * j, 14 + rnd() * 10, false);
        }
        windows++;
      }
    }
  }
  if (!pos.length) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  geo.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phase, 1));
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uNight: { value: 0 },
      uNightMaster: NIGHT_MASTER,
      uSizeScale: { value: 900 },
      // Weather haze (0 clear .. 1 storm) and the sky clock; the sky replaces
      // these with its own shared uniform objects via bindNightSky().
      uHaze: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */`
      uniform float uSizeScale;
      uniform float uHaze;
      uniform float uTime;
      attribute float aSize;
      attribute float aKind;
      attribute float aPhase;
      attribute vec3 aColor;
      varying vec3 vCol;
      varying float vA;
      varying float vHalo;
      varying float vPx;
      varying float vKind;
      #include <fog_pars_vertex>
      void main() {
        vec4 mv = modelViewMatrix * vec4( position, 1.0 );
        float d = max( length( mv.xyz ), 1.0 );
        // Fade in exactly where the 3D houses recede (~800 m) and fade out at
        // the far horizon so the world edge never shows a light wall.
        float nearFade = smoothstep( 800.0, 2200.0, d );
        float farFade = 1.0 - smoothstep( 70000.0, 120000.0, d );
        // Weather halo: haze and rain grow the quad, so the glow spreads into a
        // soft bloom. The fragment keeps the hot core at its world size.
        vHalo = 1.0 + 0.9 * uHaze * mix( 0.6, 1.0, aKind );
        // Sub-pixel lights are drawn at a 1.8 px floor, with their brightness
        // scaled by the true size (energy conserving): smaller reads dimmer,
        // never shimmers in and out of existence.
        float pxTrue = aSize * uSizeScale / d;
        float energy = clamp( pxTrue / 1.8, 0.2, 1.0 );
        vPx = clamp( pxTrue, 1.8, 96.0 );
        gl_PointSize = clamp( vPx * vHalo, 1.8, 128.0 );
        // Distant lights scintillate: slow, low amplitude, per-light phase, and
        // stronger over haze and in low-altitude views through the air column.
        // Near lamps (< 3 km) stay perfectly steady.
        float far = smoothstep( 3000.0, 6500.0, d );
        float low = 1.0 - smoothstep( 300.0, 3000.0, cameraPosition.y );
        float amp = ( 0.06 + 0.07 * uHaze + 0.06 * low ) * far;
        float tw = 0.6 * sin( uTime * ( 0.9 + 0.5 * fract( aPhase ) ) + aPhase )
                 + 0.4 * sin( uTime * ( 1.9 + 0.9 * fract( aPhase * 3.7 ) ) + aPhase * 1.7 );
        gl_Position = projectionMatrix * mv;
        vCol = aColor;
        vKind = aKind;
        vA = nearFade * farFade * energy * ( 1.0 + amp * tw );
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3 vCol;
      varying float vA;
      varying float vHalo;
      varying float vPx;
      varying float vKind;
      uniform float uNight;
      uniform float uNightMaster; // all-lights master brightness (emission only)
      uniform float uHaze;
      #include <common>
      #include <fog_pars_fragment>
      // Dispersal halo in quad units: inverse-quadratic shoulder times a steep
      // window that hits EXACTLY 0.0 at r = 0.5, so there is no rim at any range.
      float haloAt( float r ) {
        return 0.28 / ( 1.0 + 42.0 * r * r ) * pow( max( 0.0, 1.0 - r * 2.0 ), 2.5 );
      }
      void main() {
        vec2 pc = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot( pc, pc );
        if ( r2 > 1.0 ) discard;
        float r = sqrt( r2 );
        // Pinpoint core: exp(-110 r^2) at the un-grown quad size.
        float core = exp( -r2 * vHalo * vHalo * 110.0 );
        // Chromatic fringe in haze and rain: red spreads a little wider than blue.
        float fr = clamp( ( uHaze - 0.2 ) * 1.25, 0.0, 1.0 );
        vec3 halo = vec3( haloAt( r * ( 1.0 - 0.07 * fr ) ),
                          haloAt( r ),
                          haloAt( r * ( 1.0 + 0.07 * fr ) ) );
        float hazeK = 1.0 + 1.1 * uHaze;
        vec3 glow = vCol * ( core * 1.35 + halo * ( 1.75 * hazeK * mix( 0.6, 1.0, vKind ) ) );
        // Faint diffraction streak on close street lamps (a thin cross).
        float streak = exp( -abs( pc.x ) * 30.0 ) * exp( -abs( pc.y ) * 4.5 )
                     + exp( -abs( pc.y ) * 30.0 ) * exp( -abs( pc.x ) * 4.5 );
        float starK = vKind * smoothstep( 14.0, 30.0, vPx ) * ( 0.5 + 0.5 * uHaze );
        glow += vCol * streak * starK * 0.22 * exp( -r * 3.0 );
        vec3 lit = glow * ( vA * uNight * uNightMaster );
        if ( max( lit.r, max( lit.g, lit.b ) ) <= 0.001 ) discard;
        gl_FragColor = vec4( lit, 1.0 );
        #include <fog_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'urban-night-lights';
  points.frustumCulled = false;
  points.renderOrder = 4;
  points.visible = false;
  points.userData.lightCount = pos.length / 3;
  points.userData.lamps = lamps;
  points.userData.windows = windows;
  points.userData.lampTierStride = tierStride;
  points.userData.lampTierCount = tierCount;
  points.userData.streetStations = stations;
  points.userData.buildMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - buildStart;
  return points;
}
