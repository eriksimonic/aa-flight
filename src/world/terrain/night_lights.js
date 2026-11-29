// Distant urban night-light sprite cloud, built from the baked OSM urban zones and buildings.
// Split out of terrainview.js (pure move, no behaviour change).

import * as THREE from 'three';
import { SEA_LEVEL, terrainHeight } from '../terrain.js';

// ---------------------------------------------------------------------------
// Distant urban night-light sprites
// ---------------------------------------------------------------------------

// Deterministic 32-bit PRNG: the same OSM extract always yields the same
// light scatter, on every machine and every reload.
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

// Build one additive THREE.Points cloud from the baked OSM urban zones
// ([[x, z, radius, density], ...]) plus, optionally, the OSM building records
// ([x, z, w, d, h, rot, ...]) so active towns get scattered facade/window
// pinpoints instead of a uniform glow disc. Every point is a pinpoint sprite
// (hot core + wide dispersal halo) and the whole layer is a single draw call.
// The hard point budget bounds the cost at ~2000 sprites with no measurable
// frame cost. Returns null when there is nothing to draw (headless / no OSM).
export function buildUrbanNightLights(zones, maxLights = 2000, buildings = null) {
  if (!Array.isArray(zones) || !zones.length) return null;
  const rnd = mulberry32(0x51ee7);
  const pos = [];
  const col = [];
  const siz = [];
  const warm = [
    [1.0, 0.62, 0.28],
    [1.0, 0.72, 0.42],
    [1.0, 0.55, 0.20],
    [1.0, 0.82, 0.55],
  ];
  const total = Math.max(1, maxLights | 0);
  const list = Array.isArray(buildings) && buildings.length ? buildings : null;
  // Active-building facade lights get at most 55% of the budget (hard-capped
  // at 1200) so the town-core glow scatter always keeps its share.
  const facadeCap = list ? Math.min(1200, Math.floor(total * 0.55)) : 0;
  let budget = total - facadeCap;
  for (let zi = 0; zi < zones.length && budget > 0; zi++) {
    const z = zones[zi];
    if (!Array.isArray(z) || z.length < 2) continue;
    const zx = Number(z[0]);
    const zz = Number(z[1]);
    const radius = Math.max(40, Number(z[2]) || 120);
    if (!Number.isFinite(zx) || !Number.isFinite(zz)) continue;
    const n = Math.min(budget, Math.max(2, Math.min(18, Math.round(radius / 24))));
    for (let i = 0; i < n; i++) {
      const ang = rnd() * Math.PI * 2;
      // Slightly centre-weighted disc: village cores are denser than the rim.
      const rr = Math.pow(rnd(), 0.65) * radius * 0.92;
      const x = zx + Math.cos(ang) * rr;
      const zc = zz + Math.sin(ang) * rr;
      const h = terrainHeight(x, zc);
      // Never float a light over the Adriatic or a lake basin.
      if (!Number.isFinite(h) || h <= SEA_LEVEL + 1.2) continue;
      // Reject near-vertical cliff faces (a glow must sit on a roof, not a wall).
      if (Math.abs(terrainHeight(x + 12, zc) - h) > 7
          || Math.abs(terrainHeight(x, zc + 12) - h) > 7) continue;
      pos.push(x, h + 4.0 + rnd() * 3.0, zc);
      const c = warm[Math.floor(rnd() * warm.length)];
      const cool = rnd() < 0.07;
      if (cool) {
        col.push(0.80, 0.90, 1.0);
      } else {
        const j = 0.82 + rnd() * 0.32;
        col.push(c[0] * j, c[1] * j, c[2] * j);
      }
      // 2.2x the old quad: the dispersal halo now dies at r = 0.5 (half the
      // quad), so the sprite needs the extra room to keep its world size.
      siz.push(24.0 + rnd() * 26.0);
      budget--;
    }
  }

  // Active-building window/facade pinpoints: one or two lights per sampled
  // building, deterministically strided across the whole extract so every town
  // gets its share. Offsetting the point onto a real facade wall (not the roof
  // centre) is what makes a distant town read as scattered street lighting.
  if (list && facadeCap > 0) {
    // Any zone budget the water/cliff rejections left unspent spills over to
    // the facade pinpoints: the hard cap never moves, but a coastal extract
    // still fills its inland towns with window lights.
    const facadeLeft = facadeCap + budget;
    const stride = Math.max(1, Math.floor(list.length / facadeLeft));
    let placed = 0;
    for (let i = 0; i < list.length && placed < facadeLeft; i += stride) {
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
      const gh = terrainHeight(bx, bz);
      if (!Number.isFinite(gh) || gh <= SEA_LEVEL + 1.2) continue;
      const cr = Math.cos(brot);
      const sr = Math.sin(brot);
      const hw = Math.max(bw, 2) * 0.5;
      const hd = Math.max(bd, 2) * 0.5;
      const hh = Number.isFinite(bh) && bh > 0 ? bh : 6;
      const nWin = rnd() < 0.55 ? 2 : 1;
      for (let k = 0; k < nWin && placed < facadeLeft; k++) {
        // Walk one random point along a random facade, pushed 0.35 m outside
        // the wall. Local (su, sv) -> world uses the same Euler(0, rot, 0)
        // transform as the building meshes (see BuildingsSystem._ground).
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
        // Upper-storey windows on towers, ground-floor shopfronts on houses:
        // always inside the building envelope, never in mid-air.
        const y = gh + Math.max(2.2, Math.min(hh * 0.85, hh - 0.8)) + 0.6;
        pos.push(x, y, z);
        const c = warm[Math.floor(rnd() * warm.length)];
        const cool = rnd() < 0.10;
        if (cool) {
          col.push(0.80, 0.90, 1.0);
        } else {
          const j = 0.78 + rnd() * 0.30;
          col.push(c[0] * j, c[1] * j, c[2] * j);
        }
        // Window pinpoints: a touch tighter than the town-core glow.
        siz.push(14.0 + rnd() * 13.0);
        placed++;
      }
    }
  }
  if (!pos.length) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uNight: { value: 0 },
      uSizeScale: { value: 900 },
    },
    vertexShader: /* glsl */`
      uniform float uSizeScale;
      attribute float aSize;
      attribute vec3 aColor;
      varying vec3 vCol;
      varying float vA;
      #include <fog_pars_vertex>
      void main() {
        vec4 mv = modelViewMatrix * vec4( position, 1.0 );
        float d = max( length( mv.xyz ), 1.0 );
        // Fade in exactly where the 3D houses recede (~800 m) and fade out at
        // the far horizon so the world edge never shows a light wall.
        float nearFade = smoothstep( 800.0, 2200.0, d );
        float farFade = 1.0 - smoothstep( 70000.0, 120000.0, d );
        gl_PointSize = clamp( aSize * uSizeScale / d, 1.5, 96.0 );
        gl_Position = projectionMatrix * mv;
        vCol = aColor;
        vA = nearFade * farFade;
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3 vCol;
      varying float vA;
      uniform float uNight;
      #include <common>
      #include <fog_pars_fragment>
      void main() {
        vec2 pc = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot( pc, pc );
        if ( r2 > 1.0 ) discard;
        float r = sqrt( r2 );
        // Pinpoint dot core: exp(-110 r^2) is a sharp ~10% radius hot centre
        // (50% of peak at r = 0.079), so every light reads as a tiny lamp.
        float core = exp( -r2 * 110.0 );
        // Wide dispersal halo: inverse-quadratic shoulder times a steep
        // quadratic window. The window hits EXACTLY 0.0 at r = 0.5 — half way
        // to the quad edge (r = 1.0) — so the glow fades to nothing inside the
        // sprite and there is no clipped-circle rim at any range.
        float halo = 0.28 / ( 1.0 + 42.0 * r2 )
                   * pow( max( 0.0, 1.0 - r * 2.0 ), 2.5 );
        float lum = vA * uNight * ( core * 1.35 + halo * 1.75 );
        if ( lum <= 0.001 ) discard;
        gl_FragColor = vec4( vCol * lum, 1.0 );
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
  return points;
}
