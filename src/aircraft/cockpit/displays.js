// Canvas drawing for the MFDs, ADI/HSI, DED, RWR, ICP, labels and gauges.
import {  } from './shared.js';
import { seeded } from './canvas.js';


// ---------------------------------------------------------------------------
export function drawADI(ctx, W, H, t) {
  ctx.fillStyle = '#04100a';
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2;
  const cy = H / 2;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-t.roll * Math.PI) / 180);
  const pitchPx = (t.pitch * Math.PI) / 180 * 2.1;
  ctx.translate(0, pitchPx);

  // sky / ground
  ctx.fillStyle = '#0d3f2a';
  ctx.fillRect(-W, -H * 2, W * 2, H * 2);
  ctx.fillStyle = '#3d2a13';
  ctx.fillRect(-W, 0, W * 2, H * 2);
  ctx.strokeStyle = '#8dffb4';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-W, 0);
  ctx.lineTo(W, 0);
  ctx.stroke();

  // pitch ladder
  ctx.font = '11px monospace';
  ctx.fillStyle = '#8dffb4';
  ctx.textAlign = 'center';
  for (let d = -30; d <= 30; d += 10) {
    if (d === 0) continue;
    const y = -d * 2.1;
    const w = d % 20 === 0 ? 46 : 28;
    ctx.beginPath();
    ctx.moveTo(-w, y);
    ctx.lineTo(-14, y);
    ctx.moveTo(14, y);
    ctx.lineTo(w, y);
    ctx.strokeStyle = '#5fae76';
    ctx.stroke();
    ctx.fillText(String(Math.abs(d)), -w - 14, y + 4);
  }
  ctx.restore();

  // aircraft reference
  ctx.strokeStyle = '#c8ffd8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - 34, cy);
  ctx.lineTo(cx - 12, cy);
  ctx.lineTo(cx - 5, cy + 7);
  ctx.moveTo(cx + 34, cy);
  ctx.lineTo(cx + 12, cy);
  ctx.lineTo(cx + 5, cy + 7);
  ctx.stroke();

  // data blocks
  ctx.font = 'bold 12px monospace';
  ctx.fillStyle = '#8dffb4';
  ctx.textAlign = 'left';
  ctx.fillText('SPD', 10, 20);
  ctx.font = 'bold 17px monospace';
  ctx.fillText(String(Math.round(t.kts)).padStart(3, '0'), 10, 38);
  ctx.font = 'bold 12px monospace';
  ctx.textAlign = 'right';
  ctx.fillText('ALT', W - 10, 20);
  ctx.font = 'bold 17px monospace';
  ctx.fillText((Math.round(t.altFt / 10) * 10).toString(), W - 10, 38);
  ctx.font = '10px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('G ' + t.g.toFixed(1), 10, H - 26);
  ctx.fillText('AOA ' + (t.aoa * 57.3).toFixed(1), 10, H - 14);
  ctx.textAlign = 'right';
  ctx.fillText('VS ' + Math.round(t.vs / 100) * 100, W - 10, H - 26);
  ctx.fillText(t.gear ? 'GEAR DN' : 'GEAR UP', W - 10, H - 14);
  if (t.stall) {
    ctx.fillStyle = '#ff5b4a';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('STALL', W / 2, H - 16);
  }
}

// Standby attitude indicator: a classic instrument ball — blue sky over brown
// ground, white horizon + pitch bars, a fixed bank scale and the yellow
// inverted-V aircraft symbol. (The 100 mm MFD raster uses drawADI above; a
// 30 mm standby gauge cannot resolve its SPD/ALT data blocks, so it gets its
// own scale-free face.)
export function drawStandbyADI(ctx, W, H) {
  const cx = W / 2;
  const cy = H / 2;
  const R = Math.min(W, H) * 0.47;
  ctx.fillStyle = '#0b0e0c';
  ctx.fillRect(0, 0, W, H);

  // attitude ball
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#2266a8';
  ctx.fillRect(cx - R, cy - R, R * 2, R);
  ctx.fillStyle = '#8a5a2a';
  ctx.fillRect(cx - R, cy, R * 2, R);
  ctx.strokeStyle = '#f2f6f0';
  ctx.lineWidth = Math.max(1.5, W / 70);
  ctx.beginPath();
  ctx.moveTo(cx - R, cy);
  ctx.lineTo(cx + R, cy);
  ctx.stroke();
  // pitch bars every 5°, longer every 10°
  ctx.lineWidth = Math.max(1, W / 110);
  for (let d = -20; d <= 20; d += 5) {
    if (d === 0) continue;
    const y = cy - d * (H / 120);
    const w = (Math.abs(d) % 10 === 0 ? 0.20 : 0.11) * W;
    ctx.beginPath();
    ctx.moveTo(cx - w, y);
    ctx.lineTo(cx - w * 0.34, y);
    ctx.moveTo(cx + w * 0.34, y);
    ctx.lineTo(cx + w, y);
    ctx.stroke();
  }
  ctx.restore();

  // fixed bank scale
  ctx.strokeStyle = '#e9eee6';
  ctx.lineWidth = Math.max(1, W / 100);
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const rad = ((a - 90) * Math.PI) / 180;
    const r0 = R * 0.88;
    const r1 = R * (a % 30 === 0 ? 1.0 : 0.95);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(rad) * r0, cy + Math.sin(rad) * r0);
    ctx.lineTo(cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1);
    ctx.stroke();
  }

  // yellow aircraft reference: wings + inverted V
  ctx.strokeStyle = '#ffcc22';
  ctx.lineWidth = Math.max(2, W / 34);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - R * 0.60, cy);
  ctx.lineTo(cx - R * 0.20, cy);
  ctx.lineTo(cx, cy + R * 0.24);
  ctx.lineTo(cx + R * 0.20, cy);
  ctx.lineTo(cx + R * 0.60, cy);
  ctx.stroke();
  ctx.lineCap = 'butt';

  // bezel
  ctx.strokeStyle = '#20241f';
  ctx.lineWidth = Math.max(2, W / 26);
  ctx.beginPath();
  ctx.arc(cx, cy, R + ctx.lineWidth / 2, 0, Math.PI * 2);
  ctx.stroke();
}

export function drawHSI(ctx, W, H, t) {
  ctx.fillStyle = '#04100a';
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2;
  const cy = H / 2 + 8;
  const R = W * 0.34;

  ctx.strokeStyle = '#3f8a5a';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.stroke();

  // compass rose
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-t.heading * Math.PI) / 180);
  ctx.font = '10px monospace';
  ctx.fillStyle = '#8dffb4';
  ctx.textAlign = 'center';
  for (let a = 0; a < 360; a += 10) {
    const rad = (a * Math.PI) / 180;
    const big = a % 30 === 0;
    const r1 = R - (big ? 12 : 6);
    ctx.beginPath();
    ctx.moveTo(Math.sin(rad) * r1, -Math.cos(rad) * r1);
    ctx.lineTo(Math.sin(rad) * R, -Math.cos(rad) * R);
    ctx.strokeStyle = big ? '#8dffb4' : '#3f8a5a';
    ctx.stroke();
    if (a % 90 === 0) {
      const lbl = ['N', 'E', 'S', 'W'][a / 90];
      ctx.fillText(lbl, Math.sin(rad) * (R - 24), -Math.cos(rad) * (R - 24) + 4);
    }
  }
  // waypoint
  if (t.airport) {
    const brg = ((t.airport.bearing - t.heading) * Math.PI) / 180;
    ctx.strokeStyle = '#ffd479';
    ctx.fillStyle = '#ffd479';
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(brg) * R * 0.86, cy - Math.cos(brg) * R * 0.86);
    ctx.lineTo(cx + Math.sin(brg + 0.05) * R * 0.72, cy - Math.cos(brg + 0.05) * R * 0.72);
    ctx.lineTo(cx + Math.sin(brg - 0.05) * R * 0.72, cy - Math.cos(brg - 0.05) * R * 0.72);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // aircraft symbol
  ctx.strokeStyle = '#e7fff0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx, cy + 14);
  ctx.moveTo(cx - 10, cy);
  ctx.lineTo(cx + 10, cy);
  ctx.stroke();

  // heading readout
  ctx.fillStyle = '#8dffb4';
  ctx.font = 'bold 16px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(String(Math.round(t.heading)).padStart(3, '0') + '°', cx, 26);

  if (t.airport) {
    ctx.font = '10px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(t.airport.code || '----', 10, H - 28);
    ctx.fillText((t.airport.name || '').slice(0, 20), 10, H - 16);
    ctx.textAlign = 'right';
    ctx.fillText((t.airport.dist / 1000).toFixed(1) + ' NM', W - 10, H - 16);
  }
  // wind
  ctx.font = '10px monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#7fbf94';
  ctx.fillText('WIND ' + String(Math.round(t.windDir)).padStart(3, '0') + '/' + Math.round(t.windKts), cx, H - 6);
}

// DED: 5 rows × 24 characters, LED green.
export function drawDED(ctx, W, H) {
  ctx.fillStyle = '#06130b';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#8dffb4';
  ctx.font = 'bold 15px monospace';
  ctx.textAlign = 'left';
  const lines = [
    'VIPER  1.03   CAT I',
    'UHF  251.000',
    'TACAN 098X',
    'STPT 04  142.300',
    'WIND 210/12',
  ];
  for (let i = 0; i < lines.length; i++) {
    ctx.fillStyle = i === 0 ? '#c8ffd8' : '#8dffb4';
    ctx.fillText(lines[i], 8, 19 + i * 17);
  }
}

export function drawRWR(ctx, W, H) {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#04100a';
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2;
  const cy = H / 2;
  const R = W * 0.42;
  ctx.strokeStyle = '#2f7a4a';
  ctx.lineWidth = 1.5;
  for (const k of [0.34, 0.68, 1]) {
    ctx.beginPath();
    ctx.arc(cx, cy, R * k, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = '#1f5232';
  ctx.lineWidth = 1;
  for (let a = 0; a < 360; a += 30) {
    const rad = (a * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(rad) * R * 0.3, cy - Math.cos(rad) * R * 0.3);
    ctx.lineTo(cx + Math.sin(rad) * R, cy - Math.cos(rad) * R);
    ctx.stroke();
  }
  // deterministic threat blips
  const blips = [[42, 0.55, '#ffd479'], [128, 0.35, '#ff7a5c'], [256, 0.78, '#ffd479'], [318, 0.45, '#8dffb4']];
  for (const [az, rad, col] of blips) {
    const a = (az * Math.PI) / 180;
    const x = cx + Math.sin(a) * R * rad;
    const y = cy - Math.cos(a) * R * rad;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x, y - 5);
    ctx.lineTo(x + 4, y + 4);
    ctx.lineTo(x - 4, y + 4);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = '#8dffb4';
  ctx.font = 'bold 9px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('ALR-56M', cx, H - 6);
  ctx.fillStyle = '#c8ffd8';
  ctx.font = '8px monospace';
  ctx.fillText('SEARCH', cx, 12);
}

// AoA tape: ±32° vertical tape with the on-speed index at 11°.
export function drawAoaTape(ctx, W, H, aoaDeg) {
  ctx.fillStyle = '#0b0f0c';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#2f3a31';
  ctx.lineWidth = 2;
  ctx.strokeRect(2, 2, W - 4, H - 4);
  const cx = W * 0.62;
  const dyPerDeg = H / 64;
  const cy = H / 2 + (aoaDeg - 11) * dyPerDeg;
  ctx.strokeStyle = '#7fbf94';
  ctx.lineWidth = 1;
  ctx.font = '9px monospace';
  ctx.fillStyle = '#8dffb4';
  ctx.textAlign = 'right';
  for (let d = -6; d <= 32; d += 2) {
    const y = cy - (d - 11) * dyPerDeg;
    if (y < 4 || y > H - 4) continue;
    const big = d % 4 === 0;
    ctx.beginPath();
    ctx.moveTo(cx + (big ? 6 : 10), y);
    ctx.lineTo(W - 5, y);
    ctx.stroke();
    if (big) ctx.fillText(String(d), cx - 2, y + 3);
  }
  // on-speed bracket at 11°
  const yOn = cy;
  ctx.strokeStyle = '#33ff77';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(4, yOn - 5);
  ctx.lineTo(10, yOn);
  ctx.lineTo(4, yOn + 5);
  ctx.stroke();
  // current-AoA pointer
  const yCur = cy;
  ctx.fillStyle = '#e7fff0';
  ctx.beginPath();
  ctx.moveTo(W - 6, yCur - 4);
  ctx.lineTo(W - 14, yCur);
  ctx.lineTo(W - 6, yCur + 4);
  ctx.closePath();
  ctx.fill();
}

export function drawMiniGauge(ctx, W, H, label, value, max, unit) {
  ctx.fillStyle = '#0b0f0c';
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2;
  const cy = H / 2 + 2;
  const R = W * 0.44;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fillStyle = '#090c0a';
  ctx.fill();
  ctx.strokeStyle = '#3d4a40';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = '#8dffb4';
  ctx.lineWidth = 0.8;
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI * 0.78 + (i / 8) * Math.PI * 1.44;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * R * 0.78, cy + Math.sin(a) * R * 0.78);
    ctx.lineTo(cx + Math.cos(a) * R * 0.94, cy + Math.sin(a) * R * 0.94);
    ctx.stroke();
  }
  const frac = Math.min(1, Math.max(0, value / max));
  const a = Math.PI * 0.78 + frac * Math.PI * 1.44;
  ctx.strokeStyle = '#e8fff0';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * R * 0.7, cy + Math.sin(a) * R * 0.7);
  ctx.stroke();
  ctx.fillStyle = '#8dffb4';
  ctx.font = 'bold 7px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, 10);
  ctx.fillText(Math.round(value) + unit, cx, H - 4);
}

// Left eyebrow lamp legends: 3 rows, 9 annunciators + the master-caution lamp
// window (drawn dark; the lamp itself is a separate mesh so it can flash).
export function drawEyebrowLeft(ctx, W, H) {
  ctx.clearRect(0, 0, W, H);
  const rowY = [0.200, 0.5, 0.800];
  const row1 = [['TF FAIL', -0.105], ['DBU ON', 0], ['TO/LDG CONFIG', 0.105]];
  const row2 = [['ENG FIRE', -0.115], ['ENGINE', -0.038], ['HYD/OIL PRESS', 0.038], ['FLCS', 0.115]];
  const row3 = [['CANOPY', 0.02], ['OXY LOW', 0.105]];
  ctx.font = 'bold 11px monospace';
  ctx.textAlign = 'center';
  const put = (text, lx, ry) => {
    const u = 0.5 + lx / 0.27;
    const v = ry * H;
    ctx.fillStyle = '#0a0d0b';
    ctx.fillRect(u * W - 26, v - 8, 52, 10);
    ctx.fillStyle = '#cfd8cb';
    ctx.fillText(text, u * W, v + 15);
  };
  for (const [t, x] of row1) put(t, x, rowY[0]);
  for (const [t, x] of row2) put(t, x, rowY[1]);
  for (const [t, x] of row3) put(t, x, rowY[2]);
  // master caution label under its wide lamp
  ctx.fillStyle = '#cfd8cb';
  ctx.fillText('MASTER CAUTION', (0.5 - 0.100 / 0.27) * W, rowY[2] * H + 15);
}

// Right eyebrow lighting-plate face: HUD up-front block, Threat Warning Prime
// legends, RWR and standby-ADI frames (the two round displays sit on top).
export function drawEyebrowRight(ctx, W, H) {
  ctx.fillStyle = '#101312';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#39413a';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(2, 2, W - 4, H - 4);
  const px = (lx) => (0.5 + lx / 0.29) * W;
  const py = (ly) => (0.5 - ly / 0.085) * H;
  // HUD up-front control block
  const bx = px(-0.100);
  const bw = (0.085 / 0.29) * W;
  const bh = (0.078 / 0.085) * H;
  ctx.fillStyle = '#181c19';
  ctx.fillRect(bx - bw / 2, py(0) - bh / 2, bw, bh);
  ctx.strokeStyle = '#3a423b';
  ctx.strokeRect(bx - bw / 2, py(0) - bh / 2, bw, bh);
  ctx.fillStyle = '#cfd8cb';
  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('HUD', bx, py(0) - bh * 0.22);
  ctx.fillStyle = '#8fa08f';
  ctx.font = '8px monospace';
  ctx.fillText('SYMB  RASTER  CONT', bx, py(0) + bh * 0.34);
  // Threat Warning Prime legends
  const tx = px(0.020);
  ctx.fillStyle = '#cfd8cb';
  ctx.font = 'bold 8px monospace';
  ctx.fillText('THREAT', tx, py(0.020));
  ctx.fillText('WARNING', tx, py(0.006));
  ctx.fillStyle = '#8fa08f';
  ctx.font = '7px monospace';
  ctx.fillText('HANDOFF', tx, py(-0.010));
  ctx.fillText('MSL LAUNCH', tx, py(-0.022));
  ctx.fillText('PRIORITY', tx, py(-0.034));
  // display captions
  ctx.fillStyle = '#8fa08f';
  ctx.font = 'bold 8px monospace';
  ctx.fillText('ALR-56M', px(-0.045), py(-0.040));
  ctx.fillText('STBY ADI', px(0.090), py(-0.034));
  // Dzus screw heads
  ctx.fillStyle = '#46504a';
  for (let k = 0; k < 4; k++) {
    ctx.beginPath();
    ctx.arc(k % 2 ? W - 7 : 7, k < 2 ? 7 : H - 7, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function drawInstrMode(ctx, W, H) {
  ctx.fillStyle = '#151816';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#3a423b';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, W - 1, H - 1);
  ctx.fillStyle = '#cfd8cb';
  ctx.font = 'bold 9px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('INSTR MODE', 5, 12);
  ctx.fillStyle = '#8fa08f';
  ctx.font = '8px monospace';
  ctx.fillText('ILS TCN   TCN   NAV   ILS NAV', 5, 24);
  ctx.fillStyle = '#c9cdc4';
  ctx.beginPath();
  ctx.arc(W * 0.82, H * 0.72, 4, 0, Math.PI * 2);
  ctx.fill();
}

export function drawArNws(ctx, W, H) {
  ctx.fillStyle = '#111413';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#33ff77';
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.24, H * 0.13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffb020';
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.70, H * 0.13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#cfd8cb';
  ctx.font = 'bold 13px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('AR', W / 2, H * 0.45);
  ctx.fillText('NWS', W / 2, H * 0.93);
}

// ---------------------------------------------------------------------------
// F-16C ICP key field. One table drives both the painted face (drawICPFront)
// and the instanced keycaps, so a legend can never drift off its key.
// Units: metres in the `icp` group frame (+x pilot's right, +y up, +z aft).
// ---------------------------------------------------------------------------
export const ICP_W = 0.140;
export const ICP_H = 0.120;
// [label, x, y, width, height]
export const ICP_KEYS = [
  // top row — mode select keys
  ['COM1', -0.0560, 0.0400, 0.0165, 0.0100],
  ['COM2', -0.0336, 0.0400, 0.0165, 0.0100],
  ['IFF', -0.0112, 0.0400, 0.0165, 0.0100],
  ['LIST', 0.0112, 0.0400, 0.0165, 0.0100],
  ['A-A', 0.0336, 0.0400, 0.0165, 0.0100],
  ['A-G', 0.0560, 0.0400, 0.0165, 0.0100],
  // 3 × 3 numeric block
  ['1', -0.0470, 0.0190, 0.0195, 0.0100],
  ['2', -0.0220, 0.0190, 0.0195, 0.0100],
  ['3', 0.0030, 0.0190, 0.0195, 0.0100],
  ['4', -0.0470, -0.0020, 0.0195, 0.0100],
  ['5', -0.0220, -0.0020, 0.0195, 0.0100],
  ['6', 0.0030, -0.0020, 0.0195, 0.0100],
  ['7', -0.0470, -0.0230, 0.0195, 0.0100],
  ['8', -0.0220, -0.0230, 0.0195, 0.0100],
  ['9', 0.0030, -0.0230, 0.0195, 0.0100],
  // data-entry column
  ['RCL', 0.0430, 0.0190, 0.0260, 0.0100],
  ['ENTR', 0.0430, -0.0020, 0.0260, 0.0100],
  // bottom row
  ['0', -0.0470, -0.0440, 0.0195, 0.0100],
  ['M-SEL', -0.0095, -0.0440, 0.0480, 0.0100],
  ['WX', 0.0430, -0.0440, 0.0260, 0.0100],
];

// ICP face plate: printed key legends, thumbwheel windows and the DCS/steer
// wells. The raised keycaps sit in the upper half of each printed key so the
// legend stays readable underneath them.
export function drawICPFront(ctx, W, H) {
  ctx.fillStyle = '#191d1b';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#333a35';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, W - 2, H - 2);
  const px = (x) => W * (0.5 + x / ICP_W);
  const py = (y) => H * (0.5 - y / ICP_H);
  const sx = W / ICP_W;
  const sy = H / ICP_H;

  ctx.textAlign = 'center';
  for (const [label, kx, ky, kw, kh] of ICP_KEYS) {
    const w = kw * sx;
    const h = (kh + 0.0062) * sy;
    const top = py(ky + 0.0019) - h / 2;
    ctx.fillStyle = '#101312';
    ctx.fillRect(px(kx) - w / 2, top, w, h);
    ctx.strokeStyle = '#3d453e';
    ctx.lineWidth = 1;
    ctx.strokeRect(px(kx) - w / 2 + 0.5, top + 0.5, w - 1, h - 1);
    // legend under the raised cap
    ctx.fillStyle = '#d6ded2';
    ctx.font = 'bold ' + Math.round(0.0046 * sy) + 'px monospace';
    ctx.fillText(label, px(kx), py(ky - 0.0052));
  }

  // four knurled thumbwheel windows along the top edge
  for (let i = 0; i < 4; i++) {
    const x = -0.048 + i * 0.030;
    ctx.fillStyle = '#080a09';
    ctx.fillRect(px(x) - 0.013 * sx, py(0.0645), 0.026 * sx, 0.014 * sy);
    ctx.strokeStyle = '#2b312c';
    ctx.lineWidth = 1;
    for (let k = 1; k < 5; k++) {
      const yy = py(0.0645) + (0.014 * sy * k) / 5;
      ctx.beginPath();
      ctx.moveTo(px(x) - 0.013 * sx, yy);
      ctx.lineTo(px(x) + 0.013 * sx, yy);
      ctx.stroke();
    }
  }

  // lower lip: steer / DCS selector wells
  ctx.fillStyle = '#0d100e';
  ctx.fillRect(px(-0.060), py(-0.0500), 0.050 * sx, 0.009 * sy);
  ctx.fillRect(px(0.006), py(-0.0500), 0.048 * sx, 0.009 * sy);
  ctx.fillStyle = '#8f9c8f';
  ctx.font = Math.round(0.0038 * sy) + 'px monospace';
  ctx.fillText('STEER', px(-0.035), py(-0.0535));
  ctx.fillText('DCLT', px(0.030), py(-0.0535));
}

export function drawGearPanel(ctx, W, H) {
  ctx.fillStyle = '#151816';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#3a423b';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(2, 2, W - 4, H - 4);
  ctx.fillStyle = '#cfd8cb';
  ctx.font = 'bold 15px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('LG', 14, 26);
  ctx.fillStyle = '#9aa89a';
  ctx.font = '9px monospace';
  ctx.fillText('DN LOCK REL', 14, 42);
  // three green gear-down lamp windows, top right
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = '#0d2413';
    ctx.fillRect(148 + i * 34, 20, 26, 16);
    ctx.fillStyle = '#33ff77';
    ctx.fillRect(151 + i * 34, 23, 20, 10);
  }
  // five legend rows down the aft edge, each with its toggle well at x = 46
  const rows = ['HOOK', 'GND JETT', 'BRAKES', 'PARK BRK', 'STORES'];
  ctx.textAlign = 'left';
  for (let i = 0; i < rows.length; i++) {
    const y = 74 + i * 40;
    ctx.fillStyle = '#0a0d0b';
    ctx.beginPath();
    ctx.arc(46, y, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#39413a';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#9aa89a';
    ctx.font = 'bold 13px monospace';
    ctx.fillText(rows[i], 66, y + 5);
  }
  ctx.fillStyle = '#6f7b6f';
  ctx.font = '9px monospace';
  ctx.textAlign = 'right';
  ctx.fillText('GEAR DOWN', 240, 250);
}

export function drawCmds(ctx, W, H) {
  ctx.fillStyle = '#151816';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#3a423b';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(2, 2, W - 4, H - 4);
  ctx.fillStyle = '#cfd8cb';
  ctx.font = 'bold 15px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('CMDS', 10, 24);
  // 3 × 2 toggle matrix: legends above each well
  const labels = [['RWR', 'JMR', 'MWS'], ['CH', 'FL', 'JETT']];
  const cols = [60, 128, 196];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      const x = cols[c];
      const y = 70 + r * 60;
      ctx.fillStyle = '#9aa89a';
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(labels[r][c], x, y - 14);
      ctx.fillStyle = '#0a0d0b';
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#39413a';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  // status lamps
  ctx.fillStyle = '#33ff77';
  ctx.fillRect(206, 148, 9, 9);
  ctx.fillStyle = '#ffd479';
  ctx.fillRect(228, 148, 9, 9);
  ctx.fillStyle = '#9aa89a';
  ctx.font = '9px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('GO', 204, 170);
  ctx.fillText('RDY', 226, 170);
}

// ENGINE START panel face. Mirrored in X because it is mounted on the left
// console's inboard side wall (rot.y = +π/2 turns the plane's +x to −z).
export function drawEngineStart(ctx, W, H) {
  ctx.fillStyle = '#151816';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W, 0);
  ctx.scale(-1, 1);
  ctx.strokeStyle = '#3a423b';
  ctx.strokeRect(1, 1, W - 2, H - 2);
  ctx.fillStyle = '#cfd8cb';
  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('ENGINE', W / 2, 14);
  ctx.fillText('START', W / 2, 26);
  ctx.font = '8px monospace';
  ctx.fillStyle = '#9aa89a';
  const rows = ['RUN', 'JFS', 'EEC', 'FUEL', 'MAX PWR'];
  for (let i = 0; i < rows.length; i++) ctx.fillText(rows[i], W / 2, 46 + i * 24);
  ctx.restore();
}

// Labelled Dzus sub-panel atlas: 4 columns × 6 rows of console panel faces.
export const CONSOLE_PANELS = [
  ['TEST', 'FIRE DET  OXY QTY  PROBE HEAT  EPU GEN  FLCS PWR'],
  ['MISC ARM', 'RF  LASER  MASTER ARM  ALT REL  A/P ROLL  A/P PITCH'],
  ['FLCS', 'DIGITAL  ALT FLAPS  MAN TF FLYUP  FLCS/BIT  SERVO'],
  ['FUEL', 'FUEL MASTER  TANK INERTING  ENG FEED  AIR REFUEL'],
  ['AUX COMM', 'IFF MASTER  M-4 CODE  CNI  REPLY  MONITOR'],
  ['EXT LIGHT', 'ANTI COLL  POSITION  WING/TRAIL  FUSELAGE  FORM'],
  ['EPU / ELEC', 'EPU  MAIN PWR  CAUTION RESET  GEN  BATT'],
  ['AUDIO 1', 'COMM1  COMM2  MSL  TF  THREAT  SECURE VOICE'],
  ['AUDIO 2', 'INTERCOM  TACAN  ILS  HOT MIC'],
  ['MAN TRIM', 'ROLL TRIM  YAW TRIM  PITCH TRIM  TRIM AP/DISC'],
  ['UHF', 'PRESET  A-3-2-T  MANUAL  TONE  VOL  SQUELCH'],
  ['ECM', 'OPR  XMIT  DIM  RESET  BIT  PROGRAM 1-5'],
  ['AVTR', 'CTVS  AVTR  TEST  DISPLAY SELECT'],
  ['SNSR PWR', 'RDR  ALT  TGP  HTS'],
  ['HUD', 'VV/VAH  ATT/FPM  DED DATA  DEPR RET  CAS  ALT RADAR'],
  ['AVIONICS', 'FCC  SMS  MFD  UFC  INS  GPS  DL  MAP  MMC  ST STA'],
  ['ANTI-ICE', 'ENGINE  IFF  UHF'],
  ['AIR COND', 'TEMP  AIR SOURCE'],
  ['INT LIGHT', 'CONSOLES  INST PNL  DED  CONSOLES FLD  INST FLD'],
  ['DTU', 'CARTRIDGE  STATUS'],
  ['NUCLEAR', 'CONSENT  SUIT PRESS'],
  ['KY-58', 'MODE  VOLUME  FILL  CODE  ZEROIZE  PLAIN'],
];

export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 6;

export function drawConsoleAtlas(ctx, W, H) {
  ctx.fillStyle = '#1b1d1f';
  ctx.fillRect(0, 0, W, H);
  const cw = W / ATLAS_COLS;
  const ch = H / ATLAS_ROWS;
  for (let i = 0; i < CONSOLE_PANELS.length; i++) {
    const x = (i % ATLAS_COLS) * cw;
    const y = Math.floor(i / ATLAS_COLS) * ch;
    ctx.fillStyle = '#151718';
    ctx.fillRect(x + 1, y + 1, cw - 2, ch - 2);
    ctx.strokeStyle = '#39413a';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 2.5, y + 2.5, cw - 5, ch - 5);
    ctx.fillStyle = '#cfd8cb';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(CONSOLE_PANELS[i][0], x + 6, y + 16);
    ctx.fillStyle = '#8fa08f';
    ctx.font = '7px monospace';
    // wrap the legend into two short rows
    const words = CONSOLE_PANELS[i][1].split('  ');
    let line = '';
    let row = 0;
    const flush = () => {
      if (!line) return;
      ctx.fillText(line, x + 6, y + 32 + row * 10);
      row++;
      line = '';
    };
    for (const w of words) {
      const next = line ? line + '  ' + w : w;
      if (ctx.measureText(next).width > cw - 12) flush();
      line = line ? line + '  ' + w : w;
    }
    flush();
    // four Dzus screw heads
    ctx.fillStyle = '#46504a';
    for (let k = 0; k < 4; k++) {
      ctx.beginPath();
      const sx = x + 7 + (k % 2) * (cw - 14);
      const sy = y + 7 + Math.floor(k / 2) * (ch - 14);
      ctx.arc(sx, sy, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// MIP gauge field: 9 instruments on one 3 × 3 face atlas (one mesh, one 10 Hz
// redraw) — left wing ASI/ALT/VVI, right wing engine cluster + oil/hyd.
export const GAUGE_LAYOUT = [
  // Centre column top: airspeed / Mach and altimeter side by side.
  { key: 'asi', label: 'ASI', max: 600, unit: '', x: -0.042, y: 0.692, dia: 0.072 },
  { key: 'alt', label: 'ALT', max: 50000, unit: '', x: 0.042, y: 0.692, dia: 0.072 },
  // VVI right of the ADI.
  { key: 'vvi', label: 'VVI', max: 6000, unit: '', x: 0.082, y: 0.612, dia: 0.034 },
  // Engine stack down the right edge, outboard of the right MFD and on down
  // the strip beside the right knee (refs 12/16).
  { key: 'noz', label: 'NOZ', max: 100, unit: '', x: 0.293, y: 0.862, dia: 0.046 },
  { key: 'rpm', label: 'RPM', max: 110, unit: '', x: 0.293, y: 0.808, dia: 0.046 },
  { key: 'ftit', label: 'FTIT', max: 1000, unit: '', x: 0.293, y: 0.754, dia: 0.046 },
  { key: 'oil', label: 'OIL', max: 100, unit: '', x: 0.293, y: 0.700, dia: 0.046 },
  { key: 'ff', label: 'FF', max: 10000, unit: '', x: 0.293, y: 0.646, dia: 0.046 },
  { key: 'hyd', label: 'HYD', max: 3000, unit: '', x: 0.293, y: 0.592, dia: 0.046 },
];

export function drawGaugeAtlas(ctx, W, H, vals) {
  const cw = W / 3;
  const ch = H / 3;
  for (let i = 0; i < GAUGE_LAYOUT.length; i++) {
    const g = GAUGE_LAYOUT[i];
    ctx.save();
    ctx.translate((i % 3) * cw, Math.floor(i / 3) * ch);
    drawMiniGauge(ctx, cw, ch, g.label, vals[i] ?? 0, g.max, g.unit);
    ctx.restore();
  }
}

export function drawJettison(ctx, W, H) {
  ctx.fillStyle = '#1b1d1a';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.beginPath();
  ctx.rect(2, 2, W - 4, H - 4);
  ctx.clip();
  for (let i = -H; i < W + H; i += 14) {
    ctx.strokeStyle = '#d9b23a';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + H, H);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = '#141512';
  ctx.fillRect(W * 0.16, H * 0.22, W * 0.68, H * 0.56);
  ctx.fillStyle = '#ffd479';
  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('EMER JETT', W / 2, H * 0.62);
}

// ---------------------------------------------------------------------------
// Canopy rain streak texture (deterministic procedural streaks + droplets)
// ---------------------------------------------------------------------------
export function drawRainStreaks(ctx, W, H) {
  ctx.clearRect(0, 0, W, H);
  const rnd = seeded(0x9e3779b9);
  ctx.lineCap = 'round';
  for (let i = 0; i < 110; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const len = 16 + rnd() * 96;
    const lean = 0.10 + rnd() * 0.16;
    const alpha = 0.05 + rnd() * 0.20;
    ctx.strokeStyle = `rgba(198, 226, 240, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 0.6 + rnd() * 1.9;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + len * lean, y + len);
    ctx.stroke();
  }
  for (let i = 0; i < 46; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const r = 0.6 + rnd() * 2.4;
    ctx.fillStyle = `rgba(210, 235, 246, ${(0.05 + rnd() * 0.16).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 1.7, 0.15, 0, Math.PI * 2);
    ctx.fill();
  }
}
