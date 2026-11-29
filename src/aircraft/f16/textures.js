// Deterministic procedural livery textures for the F-16C exterior (Compass Ghost
// FS 36118 / FS 36270 / FS 36375 wrap). Headless-safe: return null without a DOM.
import * as THREE from 'three';
import { mulberry32 } from '../../world/noise.js';

// Headless-safe canvas factory: Node (tests) has no DOM, so texture builders
// return null and materials fall back to their plain base colours.
export const HAS_DOM = typeof document !== 'undefined' && typeof document.createElement === 'function';

export function createCanvas(w, h) {
  if (!HAS_DOM) return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// ---------------------------------------------------------------------------
// Livery stencils
// ---------------------------------------------------------------------------

/** Low-visibility USAF star-and-bar (grey, no blue field) for Block 50 jets. */
export function drawStarAndBar(ctx, cx, cy, r, color, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  // Star
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.40;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(a) * rad;
    const y = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  // Star-and-bar: the bar sweeps aft of the star, with a thin inset gap.
  const bh = r * 0.52;
  const bw = r * 1.95;
  ctx.beginPath();
  ctx.rect(cx + r * 0.42, cy - bh / 2, bw, bh);
  ctx.rect(cx - r * 0.42 - bw, cy - bh / 2, bw, bh);
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0)';
  ctx.restore();
}

function drawDangerTriangle(ctx, x, y, s, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - s);
  ctx.lineTo(x + s * 0.92, y + s * 0.72);
  ctx.lineTo(x - s * 0.92, y + s * 0.72);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(30,30,32,0.92)';
  ctx.beginPath();
  ctx.moveTo(x, y - s * 0.48);
  ctx.lineTo(x + s * 0.48, y + s * 0.44);
  ctx.lineTo(x - s * 0.48, y + s * 0.44);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Deterministic procedural textures (no Math.random)
// ---------------------------------------------------------------------------

export function createAirframeTexture() {
  const W = 1024;
  const H = 512;
  const c = createCanvas(W, H);
  if (!c) return null;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const rng = mulberry32(160050);

  // USAF Compass Ghost / Have Glass 2-tone wrap. uv.x runs around the
  // circumference: 0 = right flank, 0.25 = dorsal spine, 0.5 = left flank,
  // 0.75 = belly.
  const baseGrad = ctx.createLinearGradient(0, 0, W, 0);
  baseGrad.addColorStop(0.00, '#848e96');  // FS 36270 neutral grey flanks
  baseGrad.addColorStop(0.13, '#6f7982');
  baseGrad.addColorStop(0.25, '#5b646d');  // FS 36118 gunship grey spine
  baseGrad.addColorStop(0.37, '#6f7982');
  baseGrad.addColorStop(0.50, '#848e96');  // FS 36270 left flank
  baseGrad.addColorStop(0.63, '#9aa4ac');
  baseGrad.addColorStop(0.75, '#adb6be');  // FS 36375 light ghost grey belly
  baseGrad.addColorStop(0.88, '#9aa4ac');
  baseGrad.addColorStop(1.00, '#848e96');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, W, H);

  // Operational weathering: exhaust soot aft, sun fade forward.
  const soot = ctx.createLinearGradient(W * 0.58, 0, W, 0);
  soot.addColorStop(0, 'rgba(40,44,48,0)');
  soot.addColorStop(1, 'rgba(34,38,42,0.20)');
  ctx.fillStyle = soot;
  ctx.fillRect(W * 0.58, 0, W * 0.42, H);

  for (let i = 0; i < 460; i++) {
    const shade = 108 + Math.floor(rng() * 60);
    const alpha = 0.02 + rng() * 0.045;
    ctx.fillStyle = `rgba(${shade},${shade + 4},${shade + 9},${alpha})`;
    const x = rng() * W;
    const y = rng() * H;
    const w = 16 + rng() * 92;
    const h = 8 + rng() * 30;
    ctx.fillRect(x, y, w, h);
  }

  // Longitudinal & circumferential panel seams.
  ctx.strokeStyle = 'rgba(42,48,54,0.42)';
  ctx.lineWidth = 1.15;
  for (let y = 22; y < H; y += 34) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  for (let x = 0; x < W; x += 52) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }

  // Panel-line highlight edge (reads as a riveted lap joint in the sun).
  ctx.strokeStyle = 'rgba(222,232,240,0.13)';
  ctx.lineWidth = 0.8;
  for (let y = 23.5; y < H; y += 34) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // Access hatches and inspection doors.
  ctx.strokeStyle = 'rgba(38,44,50,0.5)';
  ctx.lineWidth = 1.05;
  for (let i = 0; i < 44; i++) {
    const x = rng() * (W - 60);
    const y = 24 + rng() * (H - 54);
    const w = 16 + rng() * 46;
    const h = 10 + rng() * 22;
    ctx.fillStyle = `rgba(92,102,110,${0.06 + rng() * 0.09})`;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    // Dzus fasteners on two corners.
    ctx.fillStyle = 'rgba(52,58,64,0.55)';
    ctx.fillRect(x + 2, y + 2, 2, 2);
    ctx.fillRect(x + w - 4, y + h - 4, 2, 2);
  }

  // Rivet rows.
  ctx.fillStyle = 'rgba(40,46,52,0.26)';
  for (let y = 26; y < H; y += 34) {
    for (let x = 6; x < W; x += 13) ctx.fillRect(x, y, 1.2, 1.2);
  }

  // Aerial-refuelling slipway box on the dorsal spine (u ≈ 0.25).
  ctx.strokeStyle = 'rgba(38,44,50,0.85)';
  ctx.lineWidth = 2.2;
  ctx.strokeRect(W * 0.215, H * 0.44, W * 0.07, H * 0.14);
  ctx.fillStyle = 'rgba(70,78,86,0.55)';
  ctx.fillRect(W * 0.222, H * 0.452, W * 0.056, H * 0.116);
  // "REFUEL" tick marks inside the slipway.
  ctx.fillStyle = 'rgba(210,218,226,0.35)';
  for (let i = 0; i < 4; i++) ctx.fillRect(W * 0.23, H * (0.47 + i * 0.026), W * 0.04, 2);

  // Low-vis USAF star-and-bar on both flanks, aft of the wing root.
  drawStarAndBar(ctx, W * 0.055, H * 0.55, 30, 'rgba(58,64,70,0.72)');
  drawStarAndBar(ctx, W * 0.475, H * 0.55, 30, 'rgba(58,64,70,0.72)');

  // Intake danger triangles with jet-blast chevrons on the forward lower flanks.
  drawDangerTriangle(ctx, W * 0.035, H * 0.30, 15, 'rgba(178,48,40,0.9)');
  drawDangerTriangle(ctx, W * 0.452, H * 0.30, 15, 'rgba(178,48,40,0.9)');
  ctx.strokeStyle = 'rgba(60,66,72,0.55)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    const y0 = H * 0.80 + i * 0.030 * H;
    for (const bx of [W * 0.06, W * 0.46]) {
      ctx.beginPath();
      ctx.moveTo(bx, y0);
      ctx.lineTo(bx + 26, y0 + 12);
      ctx.lineTo(bx, y0 + 24);
      ctx.stroke();
    }
  }

  // Low-vis "walkway / no step" dashed borders along the dorsal spine.
  ctx.strokeStyle = 'rgba(58,64,70,0.5)';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([7, 5]);
  ctx.beginPath();
  ctx.moveTo(W * 0.19, H * 0.30);
  ctx.lineTo(W * 0.19, H * 0.86);
  ctx.moveTo(W * 0.31, H * 0.30);
  ctx.lineTo(W * 0.31, H * 0.86);
  ctx.stroke();
  ctx.setLineDash([]);

  // Serial / stencil blocks (low-vis, just readable).
  ctx.fillStyle = 'rgba(46,52,58,0.55)';
  for (let i = 0; i < 10; i++) {
    ctx.fillRect(W * 0.505, H * (0.36 + i * 0.012), 22 + (i % 3) * 8, 2.2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createWingTexture(withInsignia = false) {
  const W = 512;
  const H = 512;
  const c = createCanvas(W, H);
  if (!c) return null;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const rng = mulberry32(160088 + (withInsignia ? 7 : 0));

  ctx.fillStyle = '#6d767f';  // FS 36118/36270 wing upper surface
  ctx.fillRect(0, 0, W, H);

  // Spanwise grey variation (upper wing is FS 36118 over FS 36270).
  for (let i = 0; i < 220; i++) {
    const v = 100 + Math.floor(rng() * 30);
    ctx.fillStyle = `rgba(${v},${v + 4},${v + 8},0.05)`;
    ctx.fillRect(rng() * W, rng() * H, 22 + rng() * 90, 10 + rng() * 46);
  }

  // Chordwise panel seams and spanwise spars.
  ctx.strokeStyle = 'rgba(44,50,56,0.40)';
  ctx.lineWidth = 1.15;
  for (let y = 30; y < H; y += 58) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  for (let x = 38; x < W; x += 66) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }

  // Walkway boundary near the root; no-step dashes over the flaperon bay.
  ctx.strokeStyle = 'rgba(56,62,68,0.42)';
  ctx.lineWidth = 1.3;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(40, 90, W - 80, H - 180);
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(40,46,52,0.28)';
  for (let x = 10; x < W; x += 15) ctx.fillRect(x, H - 34, 1.3, 26);

  // Fuel/tank filler caps and access panels.
  ctx.strokeStyle = 'rgba(40,46,52,0.55)';
  ctx.lineWidth = 1.1;
  for (let i = 0; i < 12; i++) {
    const x = 40 + rng() * (W - 90);
    const y = 50 + rng() * (H - 120);
    const s = 12 + rng() * 26;
    ctx.strokeRect(x, y, s, s * 0.7);
  }

  // Upper-left wing carries the low-vis star-and-bar (Block 50 tactical jet).
  if (withInsignia) {
    drawStarAndBar(ctx, W * 0.56, H * 0.60, 46, 'rgba(52,58,64,0.78)');
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function glowTexture() {
  const s = 64;
  const c = createCanvas(s, s);
  if (!c) return null;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.75)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  return new THREE.CanvasTexture(c);
}
