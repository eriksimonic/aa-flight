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

  // Panel layout instead of a uniform grid. uv.x wraps the circumference
  // (0 right flank, 0.25 spine, 0.5 left flank, 0.75 belly); uv.y runs nose ->
  // tail over ~11.7 m, so one metre is ~44 px in y but ~280 px in x.
  // Fuselage frame stations (circumferential seams), irregular like the real
  // forward / centre / aft fuselage breaks.
  const frames = [0.05, 0.11, 0.17, 0.235, 0.30, 0.355, 0.43, 0.49, 0.555, 0.62, 0.685, 0.745, 0.80, 0.86, 0.92, 0.965];
  // Longerons (longitudinal seams): spine edges, upper/lower flank, chine, belly.
  const longerons = [0.035, 0.105, 0.175, 0.215, 0.285, 0.325, 0.395, 0.465, 0.56, 0.64, 0.71, 0.79, 0.86, 0.94];
  const seam = (x0, y0, x1, y1, a = 0.36) => {
    ctx.strokeStyle = `rgba(36,42,48,${a})`;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    // Sunlit lap edge one pixel over.
    ctx.strokeStyle = 'rgba(220,230,238,0.10)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(x0 + (y0 === y1 ? 0 : 1.2), y0 + (y0 === y1 ? 1.2 : 0));
    ctx.lineTo(x1 + (y0 === y1 ? 0 : 1.2), y1 + (y0 === y1 ? 1.2 : 0));
    ctx.stroke();
  };
  for (const f of frames) seam(0, f * H, W, f * H, 0.40);
  // Longerons run between frames, broken where panels end (staggered).
  for (let li = 0; li < longerons.length; li++) {
    const x = longerons[li] * W;
    for (let fi = 0; fi < frames.length - 1; fi++) {
      if ((li * 7 + fi * 3) % 5 === 0) continue; // panel spans two bays
      seam(x, frames[fi] * H, x, frames[fi + 1] * H, 0.32);
    }
  }

  // Fastener rows along every seam (Hi-Lok / Dzus spacing).
  ctx.fillStyle = 'rgba(38,44,50,0.30)';
  for (const f of frames) {
    for (let x = 3; x < W; x += 7) ctx.fillRect(x, f * H + 3, 1.1, 1.1);
  }
  for (const l of longerons) {
    for (let y = 2; y < H; y += 4) ctx.fillRect(l * W + 3, y, 1.1, 1.1);
  }

  // Access doors: a few per bay, with corner fasteners and a darker hinge line.
  for (let fi = 0; fi < frames.length - 1; fi++) {
    const y0 = frames[fi] * H;
    const y1 = frames[fi + 1] * H;
    for (let k = 0; k < 3; k++) {
      const x = rng() * (W - 70);
      const w = 22 + rng() * 48;
      const h = Math.max(6, (y1 - y0) * (0.35 + rng() * 0.45));
      const y = y0 + (y1 - y0 - h) * rng();
      ctx.fillStyle = `rgba(${rng() < 0.5 ? '96,106,114' : '70,78,86'},${0.05 + rng() * 0.07})`;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = 'rgba(36,42,48,0.48)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = 'rgba(46,52,58,0.6)';
      ctx.fillRect(x + 2, y + 2, 1.6, 1.6);
      ctx.fillRect(x + w - 3.6, y + 2, 1.6, 1.6);
      ctx.fillRect(x + 2, y + h - 3.6, 1.6, 1.6);
      ctx.fillRect(x + w - 3.6, y + h - 3.6, 1.6, 1.6);
    }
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

  // Chordwise panel seams and spanwise spar lines (irregular wing skin panels).
  ctx.lineWidth = 1.1;
  for (const y of [34, 118, 210, 306, 396, 470]) {
    ctx.strokeStyle = 'rgba(44,50,56,0.40)';
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    ctx.fillStyle = 'rgba(40,46,52,0.26)';
    for (let x = 3; x < W; x += 6) ctx.fillRect(x, y + 3, 1.1, 1.1);
  }
  for (const x of [52, 168, 300, 420]) {
    ctx.strokeStyle = 'rgba(44,50,56,0.34)';
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    ctx.fillStyle = 'rgba(40,46,52,0.22)';
    for (let y = 3; y < H; y += 6) ctx.fillRect(x + 3, y, 1.1, 1.1);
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
