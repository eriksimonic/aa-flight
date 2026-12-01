// Deterministic procedural livery textures for the F-16C exterior (Compass Ghost
// FS 36118 / FS 36270 / FS 36375). Headless-safe: return null without a DOM.
//
// The skin is NOT a UV atlas. Code draws three orthographic "layout" sheets in
// jet space (metres): a plan view for upward-facing skin, a plan view for the
// underside and a side elevation (one copy per flank so stencils read the
// right way round). materials.js projects them onto every airframe part, so
// panel lines follow each part's real outline (wing spars converge to the tip,
// fin ribs follow the fin sweep) and line up across part seams. A tileable
// gen-AI detail tile (tools/texgen presets af_*) adds the plate tonal
// variation, grime streaks and bare-metal chips on top (I-C60).
import * as THREE from 'three';
import { mulberry32 } from '../../world/noise.js';
import {
  LEF_HINGE_Z0, LEF_HINGE_SLOPE, WING as WING_C, WING_FILLET, STAB as STAB_C, FIN, DORSAL_FILLET, RADOME_JOINT_Z,
} from './constants.js';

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

// ---------------------------------------------------------------------------
// Skin layout sheets (jet space, metres: +x right wing, +y up, +z aft)
// ---------------------------------------------------------------------------

/** World window the layout sheets cover; materials.js maps positions with it. */
export const SKIN_BOUNDS = { x0: -5.2, x1: 5.2, y0: -1.9, y1: 4.0, z0: -8.0, z1: 7.6 };

// Two-tone scheme (ref 05): dark FS 36118 over the upper fuselage, wings and
// stabilators; FS 36270 on the forebody and the fin; FS 36375 underneath.
export const SKIN_DARK = '#525962';
export const SKIN_MED = '#7f878e';
export const SKIN_LIGHT = '#a0a8af';
const INK = '38,43,49';        // panel-line / stencil ink
const SLIME = 'rgba(206,212,150,0.85)'; // formation ("slime") light strips

// Fuselage frame stations shared by the plan and side sheets, so a frame seam
// drawn on the flank meets the same seam on the back and the belly.
const FRAMES = [-5.14, -4.70, -4.20, -3.68, -3.05, -2.40, -1.72, -1.00, -0.30, 0.45, 1.20, 2.00, 2.80, 3.55, 4.25, 4.90, 5.50, 6.05, 6.45];
const MAJOR_FRAMES = new Set([-3.68, -1.00, 3.55, 6.05]); // production breaks

// Wing / stabilator / fin outlines, derived from the constants the geometry
// builders use (constants.js), so the lines follow any planform change.
const WING = {
  x0: WING_C.X0, x1: WING_C.X1, le0: WING_C.ROOT_LE_Z, le1: WING_C.TIP_LE_Z, te: WING_C.TE_Z,
  flapZ: WING_C.FLAP_HINGE_Z, flapX0: WING_C.FLAP_X0, flapX1: WING_C.FLAP_X1,
};
const wingLE = (x) => WING.le0 + (WING.le1 - WING.le0) * (x - WING.x0) / (WING.x1 - WING.x0);
const wingLEF = (x) => LEF_HINGE_Z0 + LEF_HINGE_SLOPE * x;
const STAB = {
  x0: STAB_C.PIVOT_X, x1: STAB_C.PIVOT_X + STAB_C.HALF_SPAN,
  le0: STAB_C.PIVOT_Z + STAB_C.ROOT_LE_Z, le1: STAB_C.PIVOT_Z + STAB_C.TIP_LE_Z,
  te0: STAB_C.PIVOT_Z + STAB_C.ROOT_TE_Z, te1: STAB_C.PIVOT_Z + STAB_C.TIP_TE_Z,
};
const stabPt = (s, c) => {
  const le = STAB.le0 + (STAB.le1 - STAB.le0) * s;
  const te = STAB.te0 + (STAB.te1 - STAB.te0) * s;
  return [STAB.x0 + (STAB.x1 - STAB.x0) * s, le + (te - le) * c];
};
// Fin in the side sheet: [z, y] at span s (0 root .. 1 tip) and chord c.
const finPt = (s, c) => {
  const le = FIN.ROOT_LE_Z + (FIN.TIP_LE_Z - FIN.ROOT_LE_Z) * s;
  const te = FIN.ROOT_TE_Z + (FIN.TIP_TE_Z - FIN.ROOT_TE_Z) * s;
  return [le + (te - le) * c, FIN.ROOT_Y + (FIN.TIP_Y - FIN.ROOT_Y) * s];
};
const SPINE_TOP = [[RADOME_JOINT_Z, 0.50], [-5.15, 0.54], [-3.68, 0.72], [-0.96, 0.95], [0.70, 0.86], [2.70, 0.745], [4.70, 0.625], [5.60, 0.585], [6.55, 0.59]];
function lerpTable(t, x) {
  if (x <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (x <= t[i][0]) return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (x - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
  }
  return t[t.length - 1][1];
}

/**
 * Drawing helpers on a context whose transform maps metres to pixels. All
 * sizes below are metres, so the sheets can change resolution freely.
 */
function makePen(ctx, rng) {
  const path = (pts, close = false) => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (close) ctx.closePath();
  };
  const stroke = (pts, style, w, close = false) => {
    path(pts, close);
    ctx.strokeStyle = style;
    ctx.lineWidth = w;
    ctx.stroke();
  };
  // Flush fastener row beside a line (both sides when `both`).
  const fasteners = (pts, a = 0.34, pitch = 0.05, off = 0.024, both = true) => {
    ctx.fillStyle = `rgba(${INK},${a})`;
    const d = 0.013;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1e-4) continue;
      const nx = -(by - ay) / len;
      const ny = (bx - ax) / len;
      const n = Math.max(1, Math.round(len / pitch));
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        const px = ax + (bx - ax) * t;
        const py = ay + (by - ay) * t;
        ctx.fillRect(px + nx * off - d / 2, py + ny * off - d / 2, d, d);
        if (both) ctx.fillRect(px - nx * off - d / 2, py - ny * off - d / 2, d, d);
      }
    }
  };
  // Skin seam: soft grime halo, dark gap, thin sunlit lap edge, fastener rows.
  const seam = (pts, a = 0.5, opts = {}) => {
    const { close = false, rivets = true, w = 0.012, grime = true } = opts;
    const p = close ? [...pts, pts[0]] : pts;
    if (grime) stroke(p, `rgba(${INK},${a * 0.13})`, 0.085);
    stroke(p, `rgba(${INK},${a})`, w);
    ctx.save();
    ctx.translate(0.009, 0.009);
    stroke(p, `rgba(226,234,240,${a * 0.22})`, 0.006);
    ctx.restore();
    if (rivets) fasteners(p, a * 0.62);
  };
  // Rows of fasteners over hidden structure (spars, ribs): no skin joint.
  const rivetRow = (pts, a = 0.26) => {
    stroke(pts, `rgba(${INK},${a * 0.16})`, 0.05);
    fasteners(pts, a, 0.045, 0.0, false);
  };
  // Slightly different paint tone for one plate (repaint / replacement panel).
  const tone = (pts, amount = 0.07) => {
    const v = rng();
    path(pts, true);
    ctx.fillStyle = v < 0.5
      ? `rgba(22,26,30,${(0.25 + rng() * 0.75) * amount})`
      : `rgba(236,240,244,${(0.25 + rng() * 0.75) * amount})`;
    ctx.fill();
  };
  const rect = (a0, a1, b0, b1) => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
  // Access door: toned plate, seam all round, dense fasteners.
  const door = (pts, a = 0.5) => {
    tone(pts, 0.10);
    seam(pts, a, { close: true, grime: false });
  };
  const disc = (x, y, r, a = 0.5) => {
    ctx.beginPath();
    ctx.ellipse(x, y, r, r, 0, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${INK},${a})`;
    ctx.lineWidth = 0.012;
    ctx.stroke();
  };
  return { path, stroke, fasteners, seam, rivetRow, tone, rect, door, disc };
}

/** Soft-edged camouflage field (ctx.filter where supported, hard edge otherwise). */
function softFill(ctx, pen, pts, color, blurPx) {
  ctx.save();
  if ('filter' in ctx) ctx.filter = `blur(${blurPx}px)`;
  pen.path(pts, true);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/** Stencil text of height h (metres) centred on (x, y); `flip` = [sx, sy]. */
function stencil(ctx, str, x, y, h, color, flip = [1, 1]) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(flip[0] * h / 100, flip[1] * h / 100);
  ctx.font = 'bold 100px "Arial Narrow", "Liberation Sans Narrow", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(str, 0, 0);
  ctx.restore();
}

function finishTexture(c) {
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false; // v = 0 is the canvas top row (see materials.js mapping)
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// One wing's skin in plan view (x spanwise, z chordwise).
function drawWingPlan(ctx, pen, side, bottom) {
  const X = (x) => side * x;
  const P = (x, z) => [X(x), z];
  const { x0, x1, te, flapZ, flapX0, flapX1 } = WING;
  const boxZ = (x, t) => wingLEF(x) + (flapZ - wingLEF(x)) * t;
  const fl = (t) => flapX0 + (flapX1 - flapX0) * t;
  const ribs = [x0 + 0.02, flapX0, fl(0.25), fl(0.5), fl(0.75), flapX1, (flapX1 + x1) / 2, x1 - 0.03];
  const spars = [0, 0.17, 0.34, 0.50, 0.66, 0.83, 1];
  // Plate tone per rib bay / spar band, then the structure on top.
  for (let i = 0; i < ribs.length - 1; i++) {
    for (let j = 0; j < spars.length - 1; j += 2) {
      const j1 = Math.min(j + 2, spars.length - 1);
      pen.tone([P(ribs[i], boxZ(ribs[i], spars[j])), P(ribs[i + 1], boxZ(ribs[i + 1], spars[j])),
        P(ribs[i + 1], boxZ(ribs[i + 1], spars[j1])), P(ribs[i], boxZ(ribs[i], spars[j1]))], 0.04);
    }
  }
  // Spars: fastener rows converging toward the tip; two are skin splices.
  for (let j = 1; j < spars.length - 1; j++) {
    const row = [P(x0 + 0.04, boxZ(x0 + 0.04, spars[j])), P(x1 - 0.05, boxZ(x1 - 0.05, spars[j]))];
    if (j === 2 || j === 4) pen.seam(row, 0.30, { grime: false });
    else pen.rivetRow(row, 0.30);
  }
  // Ribs across the wing box.
  for (let i = 0; i < ribs.length; i++) {
    const x = ribs[i];
    const row = [P(x, wingLEF(x) + 0.03), P(x, flapZ - 0.03)];
    if (i === 0 || i === ribs.length - 1 || i === 3) pen.seam(row, 0.42);
    else pen.rivetRow(row, 0.30);
  }
  // Fixed skin edges along the two hinge lines and the outboard trailing edge.
  pen.seam([P(x0 + 0.02, wingLEF(x0 + 0.02) + 0.035), P(x1 - 0.03, wingLEF(x1 - 0.03) + 0.035)], 0.38, { grime: false });
  pen.seam([P(x0 + 0.02, flapZ - 0.035), P(x1 - 0.03, flapZ - 0.035)], 0.38, { grime: false });
  pen.rivetRow([P(flapX1 + 0.03, te - 0.07), P(x1 - 0.05, te - 0.07)], 0.3);
  // Leading-edge flap: closely spaced ribs, nose strip.
  for (let x = x0 + 0.30; x < x1 - 0.1; x += 0.46) {
    pen.rivetRow([P(x, wingLE(x) + 0.03), P(x, wingLEF(x) - 0.03)], 0.26);
  }
  pen.stroke([P(x0 + 0.05, wingLE(x0 + 0.05) + 0.07), P(x1 - 0.05, wingLE(x1 - 0.05) + 0.07)], `rgba(${INK},0.22)`, 0.01);
  // Flaperon: ribs, hinge-side and trailing-edge fastener rows.
  for (let x = flapX0 + 0.33; x < flapX1 - 0.1; x += 0.33) {
    pen.rivetRow([P(x, flapZ + 0.04), P(x, te - 0.03)], 0.26);
  }
  pen.rivetRow([P(flapX0 + 0.03, flapZ + 0.05), P(flapX1 - 0.03, flapZ + 0.05)], 0.3);
  pen.rivetRow([P(flapX0 + 0.03, te - 0.05), P(flapX1 - 0.03, te - 0.05)], 0.3);
  // Hard-point / fuel access doors on the pylon stations and a filler cap.
  // Placed as [span fraction, width, box fraction t0..t1] so they stay inside
  // the wing box whatever the planform.
  const xs = (s) => x0 + (x1 - x0) * s;
  const doors = [[0.24, 0.24, 0.22, 0.40], [0.56, 0.22, 0.24, 0.50], [0.83, 0.16, 0.28, 0.62], [0.09, 0.30, 0.12, 0.26], [0.38, 0.22, 0.14, 0.30]];
  for (const [s, w, t0, t1] of doors) {
    const xm = xs(s);
    pen.door(pen.rect(X(xm - w / 2), X(xm + w / 2), boxZ(xm, t0), boxZ(xm, t1)), 0.46);
  }
  pen.disc(X(xs(0.17)), boxZ(xs(0.17), 0.72), 0.07, 0.5);
  pen.disc(X(xs(0.47)), boxZ(xs(0.47), 0.62), 0.05, 0.4);
  // Grime bleeding aft from the hinge lines and the root.
  const g = ctx.createLinearGradient(0, flapZ - 0.5, 0, te);
  g.addColorStop(0, `rgba(${INK},0)`);
  g.addColorStop(1, `rgba(${INK},${bottom ? 0.16 : 0.09})`);
  pen.path([P(x0, flapZ - 0.5), P(x1, flapZ - 0.5), P(x1, te), P(x0, te)], true);
  ctx.fillStyle = g;
  ctx.fill();
  if (!bottom) {
    // Walkway boundary beside the fuselage (dashed, low-vis).
    ctx.setLineDash([0.09, 0.06]);
    const wx = x0 + 0.21;
    pen.stroke([P(wx, wingLEF(wx) + 0.12), P(wx, flapZ - 0.14), P(wx + 0.54, flapZ - 0.14)], `rgba(${INK},0.42)`, 0.014);
    ctx.setLineDash([]);
  }
}

function drawStabPlan(pen, side) {
  const P = (s, c) => { const [x, z] = stabPt(s, c); return [side * x, z]; };
  for (let i = 0; i < 4; i++) {
    pen.tone([P(i / 4 + 0.01, 0.13), P((i + 1) / 4, 0.13), P((i + 1) / 4, 0.9), P(i / 4 + 0.01, 0.9)], 0.06);
  }
  pen.seam([P(0.02, 0.12), P(0.98, 0.12)], 0.38, { grime: false }); // leading-edge strip
  pen.rivetRow([P(0.02, 0.36), P(0.98, 0.36)], 0.3);
  pen.rivetRow([P(0.02, 0.62), P(0.98, 0.62)], 0.3);
  pen.seam([P(0.02, 0.90), P(0.98, 0.90)], 0.32, { grime: false });
  for (const s of [0.03, 0.27, 0.52, 0.76, 0.97]) {
    const row = [P(s, 0.13), P(s, 0.89)];
    if (s === 0.52) pen.seam(row, 0.36);
    else pen.rivetRow(row, 0.3);
  }
  // Pivot shaft doubler at the root.
  pen.door([P(0.02, 0.42), P(0.14, 0.44), P(0.14, 0.62), P(0.02, 0.62)], 0.42);
}

/** Plan-view sheet: upper skin (`bottom` false) or underside (`bottom` true). */
export function createSkinPlanTexture(bottom = false) {
  const W = bottom ? 1024 : 2048;
  const H = bottom ? 1024 : 2048;
  const c = createCanvas(W, H);
  if (!c) return null;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const rng = mulberry32(bottom ? 160071 : 160050);
  const B = SKIN_BOUNDS;
  const sx = W / (B.x1 - B.x0);
  const sz = H / (B.z1 - B.z0);
  ctx.setTransform(sx, 0, 0, sz, -B.x0 * sx, -B.z0 * sz);
  const pen = makePen(ctx, rng);

  ctx.fillStyle = bottom ? SKIN_LIGHT : SKIN_MED;
  ctx.fillRect(B.x0, B.z0, B.x1 - B.x0, B.z1 - B.z0);
  if (!bottom) {
    // Dark upper field: from the canopy aft over the back, wings and stabs.
    softFill(ctx, pen, [[-5.3, 7.7], [-5.3, 0.45], [-1.0, -2.95], [-0.36, -3.50], [0.36, -3.50], [1.0, -2.95], [5.3, 0.45], [5.3, 7.7]], SKIN_DARK, 9);
  } else {
    // Oil / hydraulic staining down the centreline and behind the gear bays.
    const g = ctx.createLinearGradient(-0.9, 0, 0.9, 0);
    g.addColorStop(0, `rgba(${INK},0)`);
    g.addColorStop(0.5, `rgba(${INK},0.16)`);
    g.addColorStop(1, `rgba(${INK},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(-0.9, -1.0, 1.8, 7.6);
  }

  // National insignia: mid wing box at 58% semi-span.
  const STAR_X = WING.x0 + (WING.x1 - WING.x0) * 0.58;
  const STAR_Z = wingLEF(STAR_X) + (WING.flapZ - wingLEF(STAR_X)) * 0.5;
  // Fuselage: half-width the frame seams run to at station z (the LERX chine
  // ahead of the wing root, the wing root, then the stabilator root).
  const halfW = (z) => (z < WING.le0 ? 1.3 : z < STAB.le0 ? WING.x0 + 0.01 : STAB.x0 + 0.02);
  for (let i = 0; i < FRAMES.length - 1; i++) {
    const z0 = FRAMES[i];
    const z1 = FRAMES[i + 1];
    const hw = Math.min(halfW(z0), halfW(z1));
    for (const [a, b] of [[-hw, -0.3], [-0.3, 0.3], [0.3, hw]]) pen.tone(pen.rect(a, b, z0, z1), 0.07);
  }
  for (const z of FRAMES) {
    const hw = halfW(z);
    pen.seam([[-hw, z], [hw, z]], MAJOR_FRAMES.has(z) ? 0.58 : 0.40);
  }
  // Longitudinal joints: fuselage / wing-root fairing and the nose chine.
  for (const side of [-1, 1]) {
    for (let i = 0; i < FRAMES.length - 1; i++) {
      if (FRAMES[i] < -1.8 || (i * 5) % 7 === 0) continue; // aft of the canopy; some plates span two bays
      pen.seam([[side * 0.60, FRAMES[i]], [side * 0.60, FRAMES[i + 1]]], 0.36);
    }
    pen.seam([[side * 0.28, RADOME_JOINT_Z + 0.06], [side * 0.34, -3.7]], 0.36);
    if (!bottom) {
      // Spine edge and the access doors between the spine and the wing root.
      pen.seam([[-0.96, 0.50], [-0.2, 0.43], [0.7, 0.37], [1.7, 0.32], [2.7, 0.27], [3.7, 0.21], [4.7, 0.14], [5.6, 0.08]].map(([z, r]) => [side * (r + 0.02), z]), 0.40);
      const doors = [[0.30, 0.56, -0.74, -0.38], [0.36, 0.57, 0.58, 1.10], [0.33, 0.56, 1.34, 1.88], [0.29, 0.55, 2.94, 3.44], [0.22, 0.50, 4.34, 4.80], [0.14, 0.42, 5.62, 5.96], [0.07, 0.27, -4.62, -4.28], [0.66, 0.90, -2.30, -1.80]];
      for (const [a0, a1, b0, b1] of doors) pen.door(pen.rect(side * a0, side * a1, b0, b1), 0.48);
      pen.disc(side * 0.44, 2.36, 0.06, 0.45);
    } else {
      // Main gear doors, engine bay doors and hard points.
      // Main gear bay around MAIN_GEAR_Z (gear.js, 1.75).
      pen.door(pen.rect(side * 0.20, side * 0.74, 0.95, 2.45), 0.6);
      pen.seam([[side * 0.47, 0.95], [side * 0.47, 2.45]], 0.4, { grime: false });
      pen.door(pen.rect(side * 0.05, side * 0.44, 2.62, 3.98), 0.5);
      pen.door(pen.rect(side * 0.05, side * 0.42, 4.06, 5.58), 0.5);
      pen.door(pen.rect(side * 0.10, side * 0.34, -4.66, -4.26), 0.45);
    }
    drawWingPlan(ctx, pen, side, bottom);
    drawStabPlan(pen, side);
    // Wing-root fairing skin and tail-boom plates.
    pen.rivetRow([[side * 0.72, WING_FILLET.ROOT_LE_Z + 0.25], [side * 0.72, WING_FILLET.ROOT_TE_Z - 0.1]], 0.26);
    pen.seam([[side * 0.80, 4.42], [side * 0.80, 6.2]], 0.3, { grime: false });
  }
  if (!bottom) {
    // Gun-gas vent slots on the port strake.
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = `rgba(${INK},0.62)`;
      ctx.fillRect(-0.80, -2.36 + i * 0.062, 0.15, 0.028);
    }
    // Aerial-refuelling receptacle lead-in markings on the spine.
    for (const side of [-1, 1]) {
      pen.stroke([[side * 0.19, 0.12], [side * 0.19, 0.74]], 'rgba(214,220,226,0.55)', 0.02);
      pen.stroke([[side * 0.19, 0.74], [side * 0.05, 1.18]], 'rgba(214,220,226,0.45)', 0.02);
    }
    // Low-vis star-and-bar on the port upper wing.
    drawStarAndBar(ctx, -STAR_X, STAR_Z, 0.34, 'rgba(46,51,58,0.85)');
    // Tonal fade behind the canopy where crews walk.
    ctx.fillStyle = 'rgba(210,216,222,0.05)';
    ctx.fillRect(-0.5, -1.0, 1.0, 2.6);
  } else {
    pen.seam([[0, 1.3], [0, 6.4]], 0.4);
    drawStarAndBar(ctx, STAR_X, STAR_Z, 0.34, 'rgba(70,77,86,0.8)');
  }
  return finishTexture(c);
}

// One flank in side elevation: horizontal z, vertical y. `flipX` mirrors the
// stencil text for the starboard copy (seen with the nose pointing right).
function drawSideSheet(ctx, rng, flipX) {
  const pen = makePen(ctx, rng);
  const B = SKIN_BOUNDS;
  const txt = [flipX ? -1 : 1, -1];
  ctx.fillStyle = SKIN_LIGHT;
  ctx.fillRect(B.z0, B.y0, B.z1 - B.z0, B.y1 - B.y0);
  // Forebody FS 36270 above the chine; dark FS 36118 flank from the canopy aft.
  softFill(ctx, pen, [[-8.1, -0.04], [-3.0, -0.04], [-3.0, 4.1], [-8.1, 4.1]], SKIN_MED, 7);
  softFill(ctx, pen, [[-3.25, 0.50], [-2.5, 0.12], [7.7, 0.12], [7.7, 4.1], [-3.25, 4.1]], SKIN_DARK, 7);

  const top = (z) => lerpTable(SPINE_TOP, z) + 0.03;
  const bot = (z) => (z > -3.4 && z < 1.3 ? -1.0 : -0.48);
  const longerons = [-0.62, -0.22, 0.05, 0.34, 0.56];
  const z0 = RADOME_JOINT_Z + 0.05;
  const lonSpan = { '-0.62': [-3.3, 0.7], '-0.22': [z0, 6.5], '0.05': [z0, 6.5], '0.34': [z0, 6.5], '0.56': [-4.6, 1.2] };
  // Plate tones per frame bay and longeron band.
  for (let i = 0; i < FRAMES.length - 1; i++) {
    const ys = [bot(FRAMES[i] + 0.01), ...longerons.filter((y) => y > bot(FRAMES[i] + 0.01) + 0.1), top(FRAMES[i])];
    for (let j = 0; j < ys.length - 1; j++) pen.tone(pen.rect(FRAMES[i], FRAMES[i + 1], ys[j], ys[j + 1]), 0.075);
  }
  for (const z of FRAMES) pen.seam([[z, bot(z)], [z, top(z)]], MAJOR_FRAMES.has(z) ? 0.58 : 0.40);
  for (let li = 0; li < longerons.length; li++) {
    const y = longerons[li];
    const [za, zb] = lonSpan[String(y)];
    const st = [za, ...FRAMES.filter((z) => z > za && z < zb), zb];
    for (let i = 0; i < st.length - 1; i++) {
      if ((li * 7 + i * 3) % 5 === 0) continue; // plate spans two bands
      pen.seam([[st[i], y], [st[i + 1], y]], 0.36);
    }
  }
  // Access doors (avionics bays, gun / ammunition, hydraulics, engine bay).
  const doors = [[-4.95, -4.34, 0.08, 0.30], [-4.12, -3.76, -0.16, 0.02], [-2.32, -1.80, 0.10, 0.30], [-1.62, -1.10, 0.38, 0.54],
    [-0.86, -0.38, 0.10, 0.30], [0.55, 1.10, 0.36, 0.60], [2.10, 2.70, 0.38, 0.62], [3.66, 4.16, 0.38, 0.56], [4.36, 4.82, -0.18, 0.02],
    [5.02, 5.44, 0.38, 0.52], [5.60, 5.98, -0.18, 0.02], [-2.20, -1.50, -0.56, -0.28], [-1.10, -0.50, -0.90, -0.66], [1.40, 1.90, -0.40, -0.24]];
  for (const [a0, a1, b0, b1] of doors) pen.door(pen.rect(a0, a1, b0, b1), 0.5);
  pen.disc(-3.38, 0.18, 0.05, 0.5);
  pen.disc(2.46, 0.22, 0.06, 0.45);
  pen.disc(0.10, -0.36, 0.05, 0.45);
  // Speedbrake halves on the tail boom.
  pen.door(pen.rect(5.44, 6.24, -0.12, 0.36), 0.5);
  pen.seam([[5.44, 0.12], [6.24, 0.12]], 0.5, { rivets: false });
  // Ventral fin below the aft fuselage.
  pen.rivetRow([[4.30, -0.52], [5.86, -0.52]], 0.3);
  pen.rivetRow([[4.62, -0.70], [5.80, -0.70]], 0.3);
  pen.seam([[4.20, -0.40], [4.92, -0.84]], 0.3, { grime: false });

  // Engine-bay heat / soot staining toward the nozzle.
  const soot = ctx.createLinearGradient(4.6, 0, 6.6, 0);
  soot.addColorStop(0, `rgba(${INK},0)`);
  soot.addColorStop(1, `rgba(${INK},0.22)`);
  ctx.fillStyle = soot;
  ctx.fillRect(4.6, -0.5, 2.0, 1.1);
  // Gun-gas staining aft of the muzzle (port side on the real jet).
  const gun = ctx.createLinearGradient(-2.5, 0, -0.9, 0);
  gun.addColorStop(0, `rgba(${INK},0.20)`);
  gun.addColorStop(1, `rgba(${INK},0)`);
  ctx.fillStyle = gun;
  ctx.fillRect(-2.5, 0.16, 1.6, 0.20);

  // Fin + dorsal fairing: FS 36270, drawn over the fuselage frames it covers.
  const finPoly = [finPt(0, 0), finPt(1, 0), finPt(1, 1), finPt(0, 1)];
  const DF = DORSAL_FILLET;
  const fairing = [[DF.ROOT_LE_Z, DF.ROOT_Y], [DF.TIP_LE_Z, DF.TIP_Y], [DF.TE_Z, DF.TIP_Y], [DF.TE_Z, DF.ROOT_Y]];
  for (const poly of [fairing, finPoly]) {
    pen.path(poly, true);
    ctx.fillStyle = SKIN_MED;
    ctx.fill();
  }
  ctx.save();
  pen.path(finPoly, true);
  ctx.clip();
  const ribs = [0.13, 0.36, 0.58, 0.78, 0.93];
  for (let i = 0; i < ribs.length - 1; i++) {
    for (const [c0, c1] of [[0.10, 0.40], [0.40, 0.70]]) {
      pen.tone([finPt(ribs[i], c0), finPt(ribs[i + 1], c0), finPt(ribs[i + 1], c1), finPt(ribs[i], c1)], 0.07);
    }
  }
  pen.tone([finPt(0, 0), finPt(0.13, 0), finPt(0.13, 1), finPt(0, 1)], 0.09); // base fairing
  pen.seam([finPt(0.13, 0), finPt(0.13, 1)], 0.5);
  pen.seam([finPt(0.93, 0), finPt(0.93, 1)], 0.45);
  pen.seam([finPt(0.02, 0.10), finPt(1, 0.10)], 0.42, { grime: false }); // leading-edge strip
  pen.seam([finPt(0.13, FIN.HINGE_C - 0.035), finPt(0.93, FIN.HINGE_C - 0.035)], 0.36, { grime: false }); // fin aft spar
  for (const c of [0.26, 0.42, 0.56]) pen.rivetRow([finPt(0.13, c), finPt(0.93, c)], 0.3);
  for (const s of [0.36, 0.58, 0.78]) {
    pen.seam([finPt(s, 0.10), finPt(s, FIN.HINGE_C - 0.035)], 0.34);
    pen.rivetRow([finPt(s, FIN.HINGE_C + 0.03), finPt(s, 0.985)], 0.28); // rudder ribs
  }
  for (const s of [0.24, 0.47, 0.68, 0.86]) pen.rivetRow([finPt(s, FIN.HINGE_C + 0.03), finPt(s, 0.985)], 0.24);
  pen.rivetRow([finPt(FIN.RUD_S0 + 0.01, FIN.HINGE_C + 0.05), finPt(FIN.RUD_S1, FIN.HINGE_C + 0.05)], 0.28);
  pen.door([finPt(0.03, 0.16), finPt(0.10, 0.16), finPt(0.10, 0.34), finPt(0.03, 0.34)], 0.46);
  pen.door([finPt(0.03, 0.42), finPt(0.10, 0.42), finPt(0.10, 0.62), finPt(0.03, 0.62)], 0.46);
  pen.door([finPt(0.17, 0.30), finPt(0.27, 0.30), finPt(0.27, 0.40), finPt(0.17, 0.40)], 0.42);
  // Rudder actuator fairing stain and formation light strip.
  pen.path([finPt(0.80, 0.135), finPt(0.90, 0.135), finPt(0.90, 0.165), finPt(0.80, 0.165)], true);
  ctx.fillStyle = SLIME;
  ctx.fill();
  ctx.restore();
  pen.seam(fairing.slice(0, 3), 0.34, { grime: false });

  // Formation light strips on the forebody and the aft fuselage.
  for (const [a0, a1, b0, b1] of [[-4.56, -4.06, 0.36, 0.40], [4.52, 5.00, 0.26, 0.30]]) {
    ctx.fillStyle = SLIME;
    ctx.fillRect(a0, b0, a1 - a0, b1 - b0);
    pen.stroke(pen.rect(a0, a1, b0, b1), `rgba(${INK},0.5)`, 0.008, true);
  }
  // Stencils: tail code + serial, nose number, national insignia, warnings.
  const ink = 'rgba(48,53,60,0.86)';
  stencil(ctx, 'AV', ...finPt(0.605, 0.41), 0.46, ink, txt);
  stencil(ctx, 'AF 89', ...finPt(0.435, 0.44), 0.13, ink, txt);
  stencil(ctx, '035', ...finPt(0.36, 0.45), 0.22, ink, txt);
  stencil(ctx, '035', -4.50, 0.17, 0.14, 'rgba(60,66,74,0.8)', txt);
  ctx.save();
  ctx.translate(3.10, 0.30);
  ctx.scale(1, -1);
  drawStarAndBar(ctx, 0, 0, 0.15, 'rgba(40,45,52,0.82)');
  ctx.restore();
  // Ejection-seat warning triangle under the canopy sill, intake danger band.
  pen.path([[-3.52, 0.40], [-3.36, 0.40], [-3.44, 0.27]], true);
  ctx.fillStyle = 'rgba(170,44,36,0.9)';
  ctx.fill();
  pen.stroke([[-3.02, -0.92], [-3.02, -0.34]], 'rgba(170,44,36,0.8)', 0.03);
  stencil(ctx, 'DANGER', -2.72, -0.44, 0.07, 'rgba(170,44,36,0.85)', txt);
  stencil(ctx, 'RESCUE', -3.94, 0.20, 0.07, 'rgba(56,62,70,0.8)', txt);
  pen.stroke(pen.rect(-4.14, -3.74, 0.14, 0.26), 'rgba(56,62,70,0.7)', 0.01, true);
}

/** Side-elevation sheet: top half = starboard flank, bottom half = port flank. */
export function createSkinSideTexture() {
  const W = 2048;
  const H = 2048;
  const c = createCanvas(W, H);
  if (!c) return null;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const B = SKIN_BOUNDS;
  const sz = W / (B.z1 - B.z0);
  const sy = (H / 2) / (B.y1 - B.y0);
  for (const half of [0, 1]) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, half * H / 2, W, H / 2);
    ctx.clip();
    ctx.setTransform(sz, 0, 0, -sy, -B.z0 * sz, B.y1 * sy + half * H / 2);
    // Same seed for both flanks: the plates match, only the stencils flip.
    drawSideSheet(ctx, mulberry32(160088), half === 0);
    ctx.restore();
  }
  return finishTexture(c);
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
