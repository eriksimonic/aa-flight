// Canvas textures for street asphalt, urban ground and crater scorch
// (split from buildings.js; pure move).

import { HAS_DOM } from './constants.js';
import { shade } from './util.js';
import * as THREE from 'three';

// Asphalt with a dashed centre line and crisp shoulders. RepeatWrapping lets
// one ribbon carry the pattern for its whole length.
export function makeStreetTexture() {
  if (!HAS_DOM) return null;
  const W = 64;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#333633';
  ctx.fillRect(0, 0, W, H);
  let a = 987654321;
  const rng = () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
  for (let i = 0; i < 900; i++) {
    const v = 40 + Math.floor(rng() * 34);
    ctx.fillStyle = `rgba(${v},${v},${v},${0.12 + rng() * 0.3})`;
    ctx.fillRect(rng() * W, rng() * H, 1 + rng() * 5, 1 + rng() * 3);
  }
  ctx.fillStyle = 'rgba(226,216,164,0.7)';
  for (let y = 4; y < H; y += 32) ctx.fillRect(W / 2 - 1.5, y, 3, 15);
  ctx.fillStyle = 'rgba(222,222,212,0.34)';
  ctx.fillRect(3, 0, 1.5, H);
  ctx.fillRect(W - 4.5, 0, 1.5, H);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// Mottled urban ground patch with a soft radial edge.
export function makeUrbanTexture() {
  if (!HAS_DOM) return null;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#8a8679';
  ctx.fillRect(0, 0, S, S);
  const rng = (() => { let a = 987654321; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
  for (let i = 0; i < 2600; i++) {
    const v = 104 + Math.floor(rng() * 44);
    ctx.fillStyle = `rgba(${v + 4},${v + 2},${v - 6},${0.08 + rng() * 0.26})`;
    ctx.fillRect(rng() * S, rng() * S, 2 + rng() * 14, 2 + rng() * 10);
  }
  // Fade the edge broadly so the patch melts into the terrain instead of
  // stamping a hard grey circle on the landscape.
  const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.12, S / 2, S / 2, S * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,0.96)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.82)');
  g.addColorStop(0.74, 'rgba(255,255,255,0.42)');
  g.addColorStop(0.9, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = 'source-over';
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// Charred crater decal: crisp dark bowl, radial blast rays, a raised dusty
// earth rim and a cooling ember ring. Drawn once; the crater mesh maps it onto
// every disc (UVs are radial, so one texture serves 4 m scorches and 160 m
// wastelands alike).
export function makeCraterTexture() {
  if (!HAS_DOM) return null;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const cx = S * 0.5;
  const cy = S * 0.5;
  const R = S * 0.5;
  const rng = (() => {
    let a = 0x9e3779b9 >>> 0;
    return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  })();

  ctx.clearRect(0, 0, S, S);

  // Scorched bowl: opaque charred centre fading into thrown-up dust at the lip.
  const bowl = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
  bowl.addColorStop(0.0, 'rgba(6,5,4,0.98)');
  bowl.addColorStop(0.32, 'rgba(14,12,10,0.96)');
  bowl.addColorStop(0.54, 'rgba(32,26,20,0.90)');
  bowl.addColorStop(0.7, 'rgba(66,52,38,0.60)');
  bowl.addColorStop(0.86, 'rgba(108,90,66,0.30)');
  bowl.addColorStop(1.0, 'rgba(124,106,78,0.0)');
  ctx.fillStyle = bowl;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();

  // Radial blast rays: dark char streaks driven out from ground zero.
  for (let i = 0; i < 72; i++) {
    const ang = rng() * Math.PI * 2;
    const inner = R * (0.10 + rng() * 0.16);
    const outer = R * (0.46 + rng() * 0.44);
    const wob = (rng() - 0.5) * 0.16;
    const shade = 10 + ((rng() * 16) | 0);
    ctx.strokeStyle = `rgba(${shade},9,8,${0.14 + rng() * 0.34})`;
    ctx.lineWidth = 0.6 + rng() * 3.2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
    ctx.lineTo(cx + Math.cos(ang + wob) * outer, cy + Math.sin(ang + wob) * outer);
    ctx.stroke();
  }

  // Raised dusty earth rim around the lip of the bowl.
  ctx.strokeStyle = 'rgba(152,134,102,0.42)';
  ctx.lineWidth = S * 0.036;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.8, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(78,64,46,0.30)';
  ctx.lineWidth = S * 0.018;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.73, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle ember glow ring still cooling inside the bowl (also used as the
  // emissive map so the ring glows while the char itself stays black).
  const ember = ctx.createRadialGradient(cx, cy, R * 0.26, cx, cy, R * 0.6);
  ember.addColorStop(0.0, 'rgba(255,96,24,0)');
  ember.addColorStop(0.55, 'rgba(255,104,32,0.2)');
  ember.addColorStop(1.0, 'rgba(210,52,10,0)');
  ctx.fillStyle = ember;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.62, 0, Math.PI * 2);
  ctx.fill();

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 4;
  return t;
}

// ---------------------------------------------------------------------------
// Street ribbons (pure geometry builder, no DOM, no renderer)
