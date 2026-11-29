// F-16C Block 50 (Viper) cockpit interior — placement-accurate rebuild.
//
// Geometry follows docs/findings/f16_cockpit_reference.md §7 (recommended
// layout in the cockpit.js group-local frame: metres, +X = pilot's right,
// +Y = up, −Z = nose, pilot eye ≈ (0, 1.02, −2.40)):
//   • MIP plate 0.70 × 0.42 × 0.06, tilt −0.262 rad, centre (0, 0.726, −3.22)
//   • 141 mm MFD bezels at x ±0.153 with 20 OSBs + 100 mm raster
//   • ADI/HSI directly under the ICP, AOA/airspeed/altimeter/VVI on the left
//     wing, the six-gauge engine cluster on the right wing
//   • 20-key labelled ICP (COM1…A-G, 1-9, RCL/ENTR, 0/M-SEL/WX) + DED on a
//     −0.28 rad plinth flush with the MIP, WAR HUD combiner 0.20 × 0.16
//   • labelled Dzus sub-panels with the row counts in §8 (never a uniform grid)
//   • ACES II seat reclined 30°, aft canopy arch only, no forward bow
//
// Architecture notes:
//  - Every static detail is merged into a handful of per-material BufferGeometry
//    batches (GeoBatch) and every repeated part (OSB buttons, console switches,
//    ICP keys, rivets) is a single InstancedMesh, so the whole 10x-detail
//    interior stays well under the 75-mesh cockpit budget.
//  - A cockpit-only SpotLight (cockpitSun) rakes a 1024^2 shadow map across a
//    ~2.5 m cone (≈2.4 mm per shadow texel) and is hidden outside the cockpit
//    view / at night / in heavy overcast, so it costs nothing in external views.
//  - Everything DOM-dependent is behind HAS_DOM: importing this module in
//    headless Node is completely safe.
import * as THREE from 'three';

const HAS_DOM = typeof document !== 'undefined';

// FS 37038 instrument faces, FS 36231 gull-grey structure, dead-matte glare
// shield, ACES II olive shell (reference §6).
const C = {
  body: 0x464a4d, // FS 36231 dark gull grey tub, sidewalls, coaming sides
  panel: 0x141617, // FS 37038 lusterless black instrument / console faces
  panelLight: 0x35393c, // lighter FS 36231 bezels and knee panels
  shield: 0x232526, // dead-matte black glare shield
  seat: 0x2f3429,
  cushion: 0x4b5140,
  harness: 0x3a3d33,
  metal: 0x8b8f92,
  anodized: 0x1b1d1f,
  suit: 0x4b5340,
  glove: 0x2c3229,
  hudGreen: '#7dff9f',
};

const _sunLocal = new THREE.Vector3();
const _sunWorld = new THREE.Vector3();
const _invQ = new THREE.Quaternion();
// Cockpit interior centre of interest for the shadow spotlight (MIP + ICP +
// stick/throttle/seat, not the old 1.00 m-away panel).
const _sunTarget = new THREE.Vector3(0, 0.70, -2.84);

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (edge0, edge1, x) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Pure cockpit indicator logic (headless-safe: no DOM / WebGL touched)
// ---------------------------------------------------------------------------
export function computeCockpitIndicators(flight, env = {}) {
  const f = flight || {};
  const e = env || {};

  const aoaDeg = (f.aoa || 0) * (180 / Math.PI);
  const gearDown = (f.gearPos ?? 0) > 0.5;

  // AoA indexer: amber up-chevron = slow/high AoA, green donut = on-speed,
  // red down-chevron = fast/low AoA. Only lit airborne with gear down.
  let aoaState = 'off';
  if (gearDown && !f.onGround) {
    if (aoaDeg > 13.0) aoaState = 'slow';
    else if (aoaDeg >= 10.0) aoaState = 'onspeed';
    else aoaState = 'fast';
  }

  // Master caution: stall, overspeed, low fuel, RWR threat or flameout.
  const kts = (f.speed || 0) * 1.94384;
  const cautionActive = !!(f.stall || kts > 620 || e.lowFuel || e.rwrThreat || e.flameout);
  const cautionFlash = cautionActive ? (Math.sin((e.time || 0) * 10) > -0.25) : false;

  // Night backlighting / NVG-friendly flood.
  const night = Math.max(0, Math.min(1, e.night || 0));
  const panelEmissive = 0.7 + night * 1.4;
  const floodIntensity = 1.6 + night * 2.4;

  // Canopy rain streaks.
  const rain = Math.max(0, Math.min(1, e.rain || 0));
  const rainOpacity = rain > 0.05 ? Math.min(0.65, rain * 0.65) : 0;
  const rainScrollSpeed = 0.6 + Math.min(3.5, (f.speed || 0) / 70);

  return {
    aoaState,
    cautionActive,
    cautionFlash,
    panelEmissive,
    floodIntensity,
    rainOpacity,
    rainScrollSpeed,
  };
}

// ---------------------------------------------------------------------------
// Screen / decal canvases
// ---------------------------------------------------------------------------
function canvasTex(w, h, draw) {
  if (!HAS_DOM) return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  // Panel screens are read at about 1:1 from the seat: a mip chain costs a
  // full generateMipmaps() pass per 10 Hz redraw and buys nothing.
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return { canvas: c, ctx, tex: t };
}

function repaint(tex, draw) {
  if (!tex) return;
  draw(tex.ctx);
  tex.tex.needsUpdate = true;
}

function screenMaterial(tex, fallback = 0x061009) {
  return tex
    ? new THREE.MeshBasicMaterial({ map: tex.tex, toneMapped: false })
    : new THREE.MeshBasicMaterial({ color: fallback, toneMapped: false });
}

function seeded(seedIn) {
  let seed = seedIn >>> 0;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Deterministic matte pebble/wrinkle finish for the glare shield and sill
// rails. Returns null in headless Node (no DOM, no canvas).
function createGlareTexture() {
  if (!HAS_DOM) return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#c6cac3';
  ctx.fillRect(0, 0, 256, 256);
  const rnd = seeded(0x1f123bb5);
  for (let i = 0; i < 5400; i++) {
    const x = rnd() * 256;
    const y = rnd() * 256;
    const r = 0.4 + rnd() * 1.9;
    const v = 150 + Math.floor(rnd() * 92);
    ctx.fillStyle = `rgba(${v},${v + 4},${v - 3},${(0.08 + rnd() * 0.24).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Weathered machined edge scuffs.
  ctx.lineWidth = 0.9;
  for (let i = 0; i < 110; i++) {
    const x = rnd() * 256;
    const y = rnd() * 256;
    ctx.strokeStyle = `rgba(214,218,210,${(0.04 + rnd() * 0.10).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 30, y + (rnd() - 0.5) * 7);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 2);
  t.anisotropy = 4;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return t;
}

// ---------------------------------------------------------------------------
// Geometry batching (keeps the draw-call budget tiny without addons)
// ---------------------------------------------------------------------------
const _bm4 = new THREE.Matrix4();
const _bq = new THREE.Quaternion();
const _be = new THREE.Euler();
const _bp = new THREE.Vector3();
const _bs = new THREE.Vector3();

function mergeGeoms(parts) {
  let total = 0;
  for (const g of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  let off = 0;
  for (const g of parts) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const t = g.attributes.uv;
    pos.set(p.array, off * 3);
    if (n) nor.set(n.array, off * 3);
    if (t) uv.set(t.array, off * 2);
    off += p.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

class GeoBatch {
  constructor(material) {
    this.material = material;
    this.parts = [];
  }

  add(geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    _bq.setFromEuler(_be.set(rx, ry, rz));
    _bm4.compose(_bp.set(x, y, z), _bq, _bs.set(sx, sy, sz));
    g.applyMatrix4(_bm4);
    this.parts.push(g);
    return this;
  }

  box(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz);
  }

  cyl(rTop, rBot, h, seg, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.CylinderGeometry(rTop, rBot, h, seg), x, y, z, rx, ry, rz);
  }

  sphere(r, x, y, z, wSeg = 8, hSeg = 6) {
    return this.add(new THREE.SphereGeometry(r, wSeg, hSeg), x, y, z);
  }

  torus(r, tube, rSeg, tSeg, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.TorusGeometry(r, tube, rSeg, tSeg), x, y, z, rx, ry, rz);
  }

  build(parent, name) {
    if (!this.parts.length) return null;
    const mesh = new THREE.Mesh(mergeGeoms(this.parts), this.material);
    if (name) mesh.name = name;
    this.parts = [];
    parent.add(mesh);
    return mesh;
  }
}

const _im4 = new THREE.Matrix4();
const _imq = new THREE.Quaternion();
const _ime = new THREE.Euler();
const _imv = new THREE.Vector3();
const _ims = new THREE.Vector3();

function setInstance(im, i, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _imq.setFromEuler(_ime.set(rx, ry, rz));
  _im4.compose(_imv.set(x, y, z), _imq, _ims.set(sx, sy, sz));
  im.setMatrixAt(i, _im4);
}

// A quad whose UVs sample one cell of the console label atlas.
function atlasQuad(w, h, u0, v0, u1, v1) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  return g;
}

// A disc quad whose UVs sample one cell of the gauge atlas.
function circleQuad(r, seg, u0, v0, u1, v1) {
  const g = new THREE.CircleGeometry(r, seg);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  return g;
}

// ---------------------------------------------------------------------------
// Screen drawing
// ---------------------------------------------------------------------------
function drawADI(ctx, W, H, t) {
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
function drawStandbyADI(ctx, W, H) {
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

function drawHSI(ctx, W, H, t) {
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
function drawDED(ctx, W, H) {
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

function drawRWR(ctx, W, H) {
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
function drawAoaTape(ctx, W, H, aoaDeg) {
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

function drawMiniGauge(ctx, W, H, label, value, max, unit) {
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
function drawEyebrowLeft(ctx, W, H) {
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
function drawEyebrowRight(ctx, W, H) {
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

function drawInstrMode(ctx, W, H) {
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

function drawArNws(ctx, W, H) {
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
const ICP_W = 0.140;
const ICP_H = 0.120;
// [label, x, y, width, height]
const ICP_KEYS = [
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
function drawICPFront(ctx, W, H) {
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

function drawGearPanel(ctx, W, H) {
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

function drawCmds(ctx, W, H) {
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
function drawEngineStart(ctx, W, H) {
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
const CONSOLE_PANELS = [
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

const ATLAS_COLS = 4;
const ATLAS_ROWS = 6;

function drawConsoleAtlas(ctx, W, H) {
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
const GAUGE_LAYOUT = [
  { key: 'asi', label: 'ASI', max: 600, unit: '', x: -0.290, y: 0.797, dia: 0.083 },
  { key: 'alt', label: 'ALT', max: 50000, unit: '', x: -0.290, y: 0.674, dia: 0.083 },
  { key: 'vvi', label: 'VVI', max: 6000, unit: '', x: -0.290, y: 0.550, dia: 0.083 },
  { key: 'rpm', label: 'RPM', max: 110, unit: '', x: 0.255, y: 0.882, dia: 0.060 },
  { key: 'ftit', label: 'FTIT', max: 1000, unit: '', x: 0.315, y: 0.882, dia: 0.060 },
  { key: 'noz', label: 'NOZ', max: 100, unit: '', x: 0.255, y: 0.756, dia: 0.060 },
  { key: 'ff', label: 'FF', max: 10000, unit: '', x: 0.315, y: 0.756, dia: 0.060 },
  { key: 'oil', label: 'OIL', max: 100, unit: '', x: 0.255, y: 0.631, dia: 0.045 },
  { key: 'hyd', label: 'HYD', max: 3000, unit: '', x: 0.315, y: 0.631, dia: 0.045 },
];

function drawGaugeAtlas(ctx, W, H, vals) {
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

function drawJettison(ctx, W, H) {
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
function drawRainStreaks(ctx, W, H) {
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

// ---------------------------------------------------------------------------
export function createCockpit() {
  const group = new THREE.Group();
  group.name = 'cockpit';

  // ---- shared materials (every detail reuses these instances) ------------
  const matPanel = new THREE.MeshStandardMaterial({
    color: C.body, roughness: 0.8, metalness: 0.1,
    emissive: 0x131516, emissiveIntensity: 1.0,
  });
  const matDark = new THREE.MeshStandardMaterial({
    color: C.panel, roughness: 0.85, metalness: 0.05,
    emissive: 0x0f1012, emissiveIntensity: 1.0,
  });
  const matLight = new THREE.MeshStandardMaterial({
    color: C.panelLight, roughness: 0.7, metalness: 0.14,
    emissive: 0x16181a, emissiveIntensity: 1.0,
  });
  const matMetal = new THREE.MeshStandardMaterial({ color: C.metal, roughness: 0.35, metalness: 0.8 });
  const matSwitch = new THREE.MeshStandardMaterial({ color: 0x6c7378, roughness: 0.50, metalness: 0.65 });
  const matAnod = new THREE.MeshStandardMaterial({ color: C.anodized, roughness: 0.5, metalness: 0.6 });
  const matBlack = new THREE.MeshStandardMaterial({ color: 0x101312, roughness: 0.62, metalness: 0.2 });
  const matSeat = new THREE.MeshStandardMaterial({
    color: C.seat, roughness: 0.9, metalness: 0.04, emissive: 0x0b0f0a, emissiveIntensity: 0.8,
  });
  const matHarness = new THREE.MeshStandardMaterial({ color: C.harness, roughness: 0.95 });
  const matSuit = new THREE.MeshStandardMaterial({ color: C.suit, roughness: 0.88, metalness: 0.03 });
  const matGlove = new THREE.MeshStandardMaterial({ color: C.glove, roughness: 0.76, metalness: 0.08 });
  const matWhite = new THREE.MeshStandardMaterial({ color: 0xe6e8e2, roughness: 0.55, metalness: 0.1 });

  // Matte pebble coaming: the canvas texture doubles as a bump map so the
  // low sun rakes real texture across the glare shield.
  const glareTex = createGlareTexture();
  const matGlare = new THREE.MeshStandardMaterial({
    color: C.shield, map: glareTex || null, bumpMap: glareTex || null, bumpScale: 0.0022,
    roughness: 0.95, metalness: 0.02, emissive: 0x0b0c0d, emissiveIntensity: 0.7,
  });
  const matStripe = new THREE.MeshBasicMaterial({
    map: (HAS_DOM ? canvasTex(128, 32, drawJettison) : null)?.tex || null,
    color: 0xffffff, toneMapped: false,
  });
  const consoleAtlas = canvasTex(512, 512, drawConsoleAtlas);
  const matConsole = new THREE.MeshStandardMaterial({
    color: consoleAtlas ? 0xffffff : 0x1b1f1c,
    map: consoleAtlas ? consoleAtlas.tex : null,
    roughness: 0.85, metalness: 0.05,
  });

  // ---- static geometry batches -------------------------------------------
  const bGlare = new GeoBatch(matGlare);
  const bPanel = new GeoBatch(matPanel);
  const bDark = new GeoBatch(matDark);
  const bLight = new GeoBatch(matLight);
  const bMetal = new GeoBatch(matMetal);
  const bAnod = new GeoBatch(matAnod);
  const bBlack = new GeoBatch(matBlack);
  const bSeat = new GeoBatch(matSeat);
  const bHarness = new GeoBatch(matHarness);
  const bWhite = new GeoBatch(matWhite);

  // ---- tub / floor -------------------------------------------------------
  bDark.box(0.98, 0.05, 2.06, 0, 0.24, -2.58);
  // non-slip floor treads
  for (let i = 0; i < 7; i++) {
    bPanel.box(0.86, 0.012, 0.035, 0, 0.268, -3.32 + i * 0.30);
  }
  for (const side of [-1, 1]) {
    // side wall from console top up to the sill coaming
    bPanel.box(0.05, 0.30, 2.40, side * 0.525, 0.66, -2.30);
    // angled side coaming rising to the canopy sill
    bPanel.box(0.055, 0.24, 2.15, side * 0.535, 0.700, -2.45, 0, 0, side * -0.06);
    // kick panels closing the forward corners
    bDark.box(0.05, 0.42, 0.55, side * 0.51, 0.51, -3.40);
  }
  // rear bulkhead 0.35 m behind the seat back, canopy actuator above it
  bDark.box(1.02, 0.72, 0.07, 0, 0.600, -1.550);
  bAnod.box(0.24, 0.16, 0.10, 0, 0.86, -1.560);
  // front lower dash shelf closing the tub under the windshield
  bDark.box(0.70, 0.26, 0.05, 0, 0.380, -3.150, -0.262, 0, 0);
  bDark.box(0.96, 0.08, 0.30, 0, 0.400, -3.480);
  bAnod.box(0.98, 0.14, 0.08, 0, 0.470, -3.640);
  // aft canopy arch behind the headrest (no forward bow on the F-16)
  bPanel.add(new THREE.TorusGeometry(0.54, 0.02, 6, 22, Math.PI), 0, 0.780, -1.620, 0, 0, 0, 1, 0.66, 1);
  bAnod.box(0.06, 0.10, 0.05, -0.54, 0.735, -1.620);
  bAnod.box(0.06, 0.10, 0.05, 0.54, 0.735, -1.620);

  // ---- heavy machined canopy sill rails ----------------------------------
  for (const side of [-1, 1]) {
    const x = side * 0.545;
    bAnod.box(0.08, 0.062, 2.44, x, 0.792, -2.28);
    bMetal.box(0.092, 0.016, 2.44, x, 0.826, -2.28);
    bAnod.box(0.06, 0.03, 2.44, x, 0.758, -2.28);
    // rail tube
    bMetal.cyl(0.021, 0.021, 2.44, 8, x, 0.742, -2.28, Math.PI / 2, 0, 0);
    // canopy locking hooks
    for (let i = 0; i < 4; i++) {
      bMetal.box(0.028, 0.05, 0.045, x - side * 0.03, 0.762, -3.16 + i * 0.62);
    }
    // grab handle
    bMetal.torus(0.042, 0.008, 5, 10, side * 0.50, 0.845, -2.02, 0, Math.PI / 2, 0);
    // yellow/black jettison striping on the outer sill face
    bMetal.box(0.006, 0.04, 0.17, side * 0.588, 0.79, -1.62);
  }
  {
    const stripes = new GeoBatch(matStripe);
    for (const side of [-1, 1]) {
      stripes.add(new THREE.PlaneGeometry(0.165, 0.036), side * 0.5905, 0.79, -1.62, 0, side * Math.PI / 2, 0);
    }
    stripes.build(group, 'sillJettisonStripes');
  }

  // ---- glare shield -------------------------------------------------------
  // Top plate leaning back over the MIP, front lip down to the windshield.
  // The plate is 1.04 m wide so it stays inside the ±0.545 sill rails, with
  // the side cheeks tucked against the rail inner faces — no floating wings.
  // The aft edge stops at z −3.15 so the eyebrow annunciator faces (mounted on
  // its aft face) and the HUD-flanking indexers stay clear of the overhang.
  bGlare.box(1.04, 0.040, 0.29, 0, 1.025, -3.295, 0.06, 0, 0);
  bGlare.box(0.98, 0.035, 0.14, 0, 0.985, -3.460, 0.50, 0, 0);
  for (const side of [-1, 1]) {
    // strip the eyebrow panels bolt onto
    bGlare.box(0.42, 0.045, 0.024, side * 0.30, 0.987, -3.152, -0.46, 0, 0);
    bGlare.box(0.07, 0.05, 0.24, side * 0.515, 1.005, -3.28, 0, 0, side * 0.12);
    // forward coaming cheek: closes the sky gap between the glare-shield edge
    // (±0.52 at y 0.99) and the canopy sill rail (±0.545 at y 0.80), so the tub
    // wraps continuously around the front dash with no holes.
    bGlare.box(0.060, 0.200, 0.380, side * 0.5275, 0.905, -3.190, 0, 0, side * 0.06);
  }

  // ---- Main Instrument Panel ---------------------------------------------
  // Plate 0.70 × 0.42 × 0.06, tilt −0.262 rad, centre (0, 0.726, −3.22).
  // The plate is trimmed to the instrument field (AOA tape top -> VVI bottom)
  // so there is no blank slab below ADI/HSI.
  const MIP_TILT = -0.262;
  const MIP_COS = Math.cos(0.262);
  const MIP_Y = 0.726;
  const mip = new THREE.Group();
  mip.name = 'mainInstrumentPanel';
  mip.position.set(0, MIP_Y, -3.220);
  mip.rotation.x = MIP_TILT;
  group.add(mip);
  // world-space panel Y -> local dy up the tilted face
  const mipDy = (y) => (y - MIP_Y) / MIP_COS;

  const mipDark = new GeoBatch(matDark);
  const mipAnod = new GeoBatch(matAnod);
  const mipBlack = new GeoBatch(matBlack);
  const mipMetal = new GeoBatch(matMetal);
  const bLabels = new GeoBatch(matConsole);

  mipDark.box(0.70, 0.42, 0.06, 0, 0, 0);
  mipAnod.box(0.72, 0.018, 0.072, 0, 0.211, 0.004);
  mipAnod.box(0.72, 0.018, 0.072, 0, -0.211, 0.004);
  // canted outer wings hint (panel is one Dzus field in this frame)
  mipDark.box(0.70, 0.028, 0.02, 0, 0.185, 0.030);
  mipDark.box(0.70, 0.028, 0.02, 0, -0.185, 0.030);

  // ---- MFDs: 141 mm bezel, 100 mm raster, 20 OSBs each -------------------
  const mfdGeo = new THREE.PlaneGeometry(0.100, 0.100);
  const mfdL = canvasTex(256, 256, (ctx, w, h) => drawADI(ctx, w, h, {
    roll: 0, pitch: 0, kts: 0, altFt: 0, g: 1, aoa: 0, vs: 0, gear: true, stall: false,
  }));
  const mfdR = canvasTex(256, 256, (ctx, w, h) => drawHSI(ctx, w, h, { heading: 0 }));
  const mfdMatL = screenMaterial(mfdL);
  const mfdMatR = screenMaterial(mfdR);
  const MFD_X = 0.153;
  const MFD_DY = mipDy(0.802);

  const screenL = new THREE.Mesh(mfdGeo, mfdMatL);
  screenL.name = 'mfdScreenL';
  screenL.position.set(-MFD_X, MFD_DY, 0.0455);
  const screenR = new THREE.Mesh(mfdGeo, mfdMatR);
  screenR.name = 'mfdScreenR';
  screenR.position.set(MFD_X, MFD_DY, 0.0455);
  mip.add(screenL, screenR);

  for (const cx0 of [-MFD_X, MFD_X]) {
    // recessed back plate + four raised bezel lips
    mipBlack.box(0.141, 0.141, 0.012, cx0, MFD_DY, 0.034);
    mipAnod.box(0.141, 0.020, 0.030, cx0, MFD_DY + 0.0605, 0.045);
    mipAnod.box(0.141, 0.020, 0.030, cx0, MFD_DY - 0.0605, 0.045);
    mipAnod.box(0.020, 0.101, 0.030, cx0 - 0.0605, MFD_DY, 0.045);
    mipAnod.box(0.020, 0.101, 0.030, cx0 + 0.0605, MFD_DY, 0.045);
  }

  // 20 OSB pushbuttons per MFD — 5 per edge, one InstancedMesh for both.
  const osbGeo = new THREE.BoxGeometry(0.015, 0.015, 0.010);
  const osb = new THREE.InstancedMesh(osbGeo, matLight, 40);
  osb.name = 'mfdOsb';
  osb.frustumCulled = false;
  mip.add(osb);
  {
    let oi = 0;
    for (const cx0 of [-MFD_X, MFD_X]) {
      for (let i = 0; i < 5; i++) {
        const off = (i - 2) * 0.025;
        setInstance(osb, oi++, cx0 + off, MFD_DY + 0.0705, 0.0615);
        setInstance(osb, oi++, cx0 + off, MFD_DY - 0.0705, 0.0615);
        setInstance(osb, oi++, cx0 - 0.0705, MFD_DY + off, 0.0615);
        setInstance(osb, oi++, cx0 + 0.0705, MFD_DY + off, 0.0615);
      }
    }
    osb.instanceMatrix.needsUpdate = true;
  }

  // ---- ADI + HSI directly under the ICP, INSTR MODE panel ----------------
  const adiTex = canvasTex(128, 128, (ctx, w, h) => drawADI(ctx, w, h, {
    roll: 0, pitch: 0, kts: 0, altFt: 0, g: 1, aoa: 0, vs: 0, gear: true, stall: false,
  }));
  const hsiTex = canvasTex(128, 128, (ctx, w, h) => drawHSI(ctx, w, h, { heading: 0 }));
  const centerDy = mipDy(0.588);
  for (const [x, tex, nm] of [[-0.055, adiTex, 'adiScreen'], [0.055, hsiTex, 'hsiScreen']]) {
    mipBlack.cyl(0.0415, 0.0415, 0.012, 20, x, centerDy, 0.040, Math.PI / 2, 0, 0);
    mipAnod.torus(0.0405, 0.006, 6, 20, x, centerDy, 0.052);
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.0385, 24), screenMaterial(tex));
    mesh.name = nm;
    mesh.position.set(x, centerDy, 0.047);
    mip.add(mesh);
  }
  {
    const imDy = mipDy(0.544);
    mipBlack.box(0.083, 0.040, 0.020, -0.160, imDy, 0.040);
    const tex = canvasTex(158, 72, drawInstrMode);
    const im = new THREE.Mesh(new THREE.PlaneGeometry(0.078, 0.036), screenMaterial(tex));
    im.name = 'instrModePanel';
    im.position.set(-0.160, imDy, 0.0505);
    mip.add(im);
  }

  // ---- left wing: AOA tape, airspeed, altimeter, VVI ---------------------
  // (the 9 round gauges share one atlas texture and one merged mesh)

  // AOA tape: rectangular, 0.045 × 0.078, top of the left wing (sits a little
  // below the reference y so it clears the overhanging eyebrow annunciators).
  const aoaTapeDy = mipDy(0.892);
  mipBlack.box(0.053, 0.086, 0.018, -0.245, aoaTapeDy, 0.040);
  const aoaTex = canvasTex(90, 166, (ctx, w, h) => drawAoaTape(ctx, w, h, 11));
  const aoaTapeMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.045, 0.078), screenMaterial(aoaTex));
  aoaTapeMesh.name = 'aoaTape';
  aoaTapeMesh.position.set(-0.245, aoaTapeDy, 0.0515);
  mip.add(aoaTapeMesh);

  // ---- gauge field: ASI/ALT/VVI left wing, RPM/FTIT/NOZ/FF + OIL/HYD right
  const gaugeTex = canvasTex(192, 192, (ctx, w, h) => drawGaugeAtlas(ctx, w, h, []));
  const gaugeBatch = new GeoBatch(
    gaugeTex
      ? new THREE.MeshBasicMaterial({ map: gaugeTex.tex, toneMapped: false })
      : new THREE.MeshBasicMaterial({ color: 0x070a08, toneMapped: false }),
  );
  for (let i = 0; i < GAUGE_LAYOUT.length; i++) {
    const g = GAUGE_LAYOUT[i];
    const dy = mipDy(g.y);
    const r = g.dia / 2;
    mipBlack.cyl(r + 0.004, r + 0.004, 0.012, 20, g.x, dy, 0.040, Math.PI / 2, 0, 0);
    mipAnod.torus(r + 0.0035, 0.005, 6, 20, g.x, dy, 0.052);
    const col = i % 3;
    const row = Math.floor(i / 3);
    gaugeBatch.add(
      circleQuad(r, 24, col / 3, 1 - (row + 1) / 3, (col + 1) / 3, 1 - row / 3),
      g.x, dy, 0.047,
    );
  }
  gaugeBatch.build(mip, 'mipGauges');

  mipDark.build(mip, 'mipPlate');
  mipAnod.build(mip, 'mipBezels');
  mipBlack.build(mip, 'mipRecesses');
  mipMetal.build(mip, 'mipHardware');

  // ---- ICP plinth + DED at the panel centre line -------------------------
  // Plinth sits nearly flush with the −0.262 MIP so the keypad reads as a
  // mounted panel instead of a steep floating wedge.
  const icp = new THREE.Group();
  icp.name = 'icp';
  icp.position.set(0, 0.875, -3.180);
  icp.rotation.x = -0.28;
  group.add(icp);
  const icpAnod = new GeoBatch(matAnod);
  const icpBlack = new GeoBatch(matBlack);
  icpAnod.box(0.146, 0.128, 0.045, 0, 0, 0);
  icpAnod.box(0.160, 0.030, 0.060, 0, 0.070, -0.006);
  icpAnod.box(0.160, 0.060, 0.070, 0, -0.072, -0.010);
  // dark recess the painted keypad plate is seated in (front face at z 0.0265)
  icpBlack.box(0.140, 0.120, 0.006, 0, 0, 0.0235);
  // 4 knurled thumbwheels along the top edge (SYM / BRT / RET DEPR / CONT)
  for (let i = 0; i < 4; i++) {
    const x = -0.048 + i * 0.030;
    icpAnod.cyl(0.0065, 0.0065, 0.026, 10, x, 0.057, 0.030, 0, 0, Math.PI / 2);
    icpAnod.box(0.003, 0.004, 0.006, x, 0.057, 0.0335);
  }
  // DCS 4-way dobber in the data-entry cell + two seesaws and 2 × 3-way
  // multifunction switches on the lower lip, dark matte anodised so the cockpit
  // sun never blows them out to white specular.
  icpBlack.box(0.022, 0.018, 0.010, 0.043, -0.0230, 0.032);
  icpBlack.box(0.008, 0.008, 0.016, 0.043, -0.0230, 0.040);
  icpBlack.box(0.020, 0.007, 0.010, -0.030, -0.0600, 0.030, 0, 0, 0.12);
  icpBlack.box(0.020, 0.007, 0.010, -0.030, -0.0680, 0.030, 0, 0, -0.12);
  icpBlack.box(0.016, 0.011, 0.009, -0.004, -0.0640, 0.030);
  icpBlack.box(0.016, 0.011, 0.009, 0.020, -0.0640, 0.030);
  icpAnod.build(icp, 'icpHousing');

  // Painted ICP face: labelled F-16 ICP keys (COM1/COM2/IFF/LIST/A-A/A-G,
  // 1-9, RCL/ENTR, 0/M-SEL/WX), thumbwheel windows and the STEER/DCLT wells.
  {
    const icpFront = canvasTex(512, 440, drawICPFront);
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(ICP_W, ICP_H),
      new THREE.MeshStandardMaterial({
        map: icpFront ? icpFront.tex : null,
        color: icpFront ? 0xffffff : 0x191d1b,
        roughness: 0.86, metalness: 0.06,
      }),
    );
    face.name = 'icpFace';
    face.position.set(0, 0, 0.0272);
    icp.add(face);
  }

  // 20 raised keycaps, dark-grey matte and clearly spaced, standing 8.8 mm proud
  // of the painted plate (z 0.026 .. 0.036) so the keypad reads as hardware
  // instead of a flat grey rectangle.
  {
    const keyGeo = new THREE.BoxGeometry(1, 1, 1);
    const keyMat = new THREE.MeshStandardMaterial({ color: 0x262a28, roughness: 0.78, metalness: 0.08 });
    const keys = new THREE.InstancedMesh(keyGeo, keyMat, ICP_KEYS.length);
    keys.name = 'icpKeys';
    keys.frustumCulled = false;
    icp.add(keys);
    for (let i = 0; i < ICP_KEYS.length; i++) {
      const [, kx, ky, kw, kh] = ICP_KEYS[i];
      setInstance(keys, i, kx, ky + 0.0035, 0.031, 0, 0, 0, kw, kh, 0.010);
    }
    keys.instanceMatrix.needsUpdate = true;
  }

  // DED sits directly above the ICP keypad on the same plinth, leaning back
  // with it (rotation.x −0.28, matching `icp`).
  const dedTex = canvasTex(256, 96, drawDED);
  {
    // frame + mounting neck, static, in the root anodised batch (world coords)
    bAnod.box(0.098, 0.042, 0.014, 0.025, 0.945, -3.1755, -0.28, 0, 0);
    bAnod.box(0.040, 0.046, 0.030, 0.007, 0.923, -3.192, -0.28, 0, 0);
    const ded = new THREE.Mesh(new THREE.PlaneGeometry(0.0857, 0.0318), screenMaterial(dedTex));
    ded.name = 'ded';
    ded.position.set(0.025, 0.948, -3.168);
    ded.rotation.x = -0.28;
    group.add(ded);
  }
  icpBlack.build(icp, 'icpRecesses');

  // ---- eyebrow clusters ---------------------------------------------------
  const aoaLampMat = (hex) => new THREE.MeshStandardMaterial({
    color: 0x111310, roughness: 0.42, metalness: 0.08,
    emissive: hex, emissiveIntensity: 0.05,
  });
  const chevronShape = new THREE.Shape();
  chevronShape.moveTo(0, 0.016);
  chevronShape.lineTo(0.017, -0.011);
  chevronShape.lineTo(-0.017, -0.011);
  chevronShape.closePath();
  const chevronGeo = new THREE.ShapeGeometry(chevronShape);

  // AoA indexer perched on the glare shield just left of the HUD combiner
  // (authentic F-16C placement): above the coaming, clear of both MFDs and
  // the eyebrow plates.
  const aoaIndexer = new THREE.Group();
  aoaIndexer.name = 'aoaIndexer';
  aoaIndexer.position.set(-0.132, 1.055, -3.155);
  aoaIndexer.rotation.x = -0.12;
  group.add(aoaIndexer);
  bAnod.box(0.038, 0.098, 0.020, -0.132, 1.055, -3.155, -0.12, 0, 0);
  const aoaUp = new THREE.Mesh(chevronGeo, aoaLampMat(0xffaa22));
  aoaUp.name = 'aoaUp';
  aoaUp.position.set(0, 0.030, 0.0115);
  const aoaMid = new THREE.Mesh(new THREE.TorusGeometry(0.0125, 0.0045, 6, 16), aoaLampMat(0x33ff77));
  aoaMid.name = 'aoaMid';
  aoaMid.position.set(0, 0, 0.0115);
  const aoaDown = new THREE.Mesh(chevronGeo, aoaLampMat(0xff3322));
  aoaDown.name = 'aoaDown';
  aoaDown.rotation.z = Math.PI;
  aoaDown.position.set(0, -0.030, 0.0115);
  aoaIndexer.add(aoaUp, aoaMid, aoaDown);

  // AR / NWS indexer right of the HUD, on the glare shield. The face rides its
  // own group with the identical −0.12 tilt as aoaIndexer, at local z +0.0115:
  // 1.5 mm proud of the housing front face instead of buried inside it.
  {
    bAnod.box(0.038, 0.098, 0.020, 0.132, 1.055, -3.155, -0.12, 0, 0);
    const arNws = new THREE.Group();
    arNws.name = 'arNwsIndexerGroup';
    arNws.position.set(0.132, 1.055, -3.155);
    arNws.rotation.x = -0.12;
    group.add(arNws);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.034, 0.094),
      screenMaterial(canvasTex(82, 200, drawArNws), 0x121513),
    );
    mesh.name = 'arNwsIndexer';
    mesh.position.set(0, 0, 0.0115);
    arNws.add(mesh);
  }

  // Left eyebrow: 10 discrete annunciators in 3 rows (master caution flashing).
  const eyebrowL = new THREE.Group();
  eyebrowL.name = 'eyebrowLeft';
  eyebrowL.position.set(-0.315, 0.978, -3.150);
  eyebrowL.rotation.x = -0.46;
  group.add(eyebrowL);
  {
    const eb = new GeoBatch(matAnod);
    eb.box(0.27, 0.085, 0.030, 0, 0, 0);
    eb.box(0.28, 0.010, 0.036, 0, 0.045, 0);
    // master-caution lamp housing (the lamp itself is a separate mesh)
    eb.box(0.072, 0.028, 0.012, -0.100, -0.022, 0.010);
    eb.build(eyebrowL, 'eyebrowLeftPlate');
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(0.258, 0.077),
      screenMaterial(canvasTex(640, 156, drawEyebrowLeft), 0x121513),
    );
    face.position.set(0, 0, 0.0155);
    eyebrowL.add(face);
    // nine flush annunciator caps (one InstancedMesh, per-lamp off colour):
    // thin dark-tinted windows, never bright unlit blocks.
    const lampGeo = new THREE.BoxGeometry(0.024, 0.010, 0.0025);
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.1 });
    const lamps = new THREE.InstancedMesh(lampGeo, lampMat, 9);
    lamps.name = 'eyebrowLamps';
    lamps.frustumCulled = false;
    eyebrowL.add(lamps);
    const spots = [
      [-0.105, 0.022, 0x282214], [0, 0.022, 0x1b201c], [0.105, 0.022, 0x1b201c],
      [-0.115, 0.000, 0x281818], [-0.038, 0.000, 0x1b201c], [0.038, 0.000, 0x282214], [0.115, 0.000, 0x1b201c],
      [0.020, -0.022, 0x1b201c], [0.105, -0.022, 0x282214],
    ];
    const col = new THREE.Color();
    for (let i = 0; i < spots.length; i++) {
      const [x, y, hex] = spots[i];
      setInstance(lamps, i, x, y, 0.0168);
      col.setHex(hex);
      lamps.setColorAt(i, col);
    }
    lamps.instanceMatrix.needsUpdate = true;
    if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
  }

  const cautionMat = new THREE.MeshStandardMaterial({
    color: 0x3a2606, roughness: 0.45, metalness: 0.12,
    emissive: 0xffb020, emissiveIntensity: 0.05,
  });
  const masterCaution = new THREE.Group();
  masterCaution.name = 'masterCautionGroup';
  masterCaution.position.set(-0.100, -0.022, 0.014);
  eyebrowL.add(masterCaution);
  const cautionLamp = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.019, 0.006), cautionMat);
  cautionLamp.name = 'masterCaution';
  cautionLamp.position.set(0, 0, 0.002);
  masterCaution.add(cautionLamp);

  // Right eyebrow: RWR indicator, Threat Warning Prime, standby ADI and the
  // HUD up-front control block, all on one plate.
  const eyebrowR = new THREE.Group();
  eyebrowR.name = 'eyebrowRight';
  eyebrowR.position.set(0.315, 0.978, -3.150);
  eyebrowR.rotation.x = -0.46;
  group.add(eyebrowR);
  {
    const eb = new GeoBatch(matAnod);
    eb.box(0.29, 0.085, 0.030, 0, 0, 0);
    eb.box(0.30, 0.010, 0.036, 0, 0.045, 0);
    // TWA/RWR ring
    eb.torus(0.0435, 0.006, 6, 24, -0.045, 0, 0.017);
    // Threat Warning Prime housing
    eb.box(0.048, 0.089, 0.020, 0.020, 0, 0.014);
    // standby ADI ring
    eb.torus(0.0332, 0.005, 6, 20, 0.090, 0, 0.016);
    // HUD up-front control block (tucked inside the narrower plate)
    eb.box(0.085, 0.078, 0.020, -0.100, 0.002, 0.014);
    for (let i = 0; i < 4; i++) {
      eb.cyl(0.007, 0.007, 0.012, 10, -0.128 + i * 0.018, -0.010, 0.028, Math.PI / 2, 0, 0);
    }
    eb.build(eyebrowR, 'eyebrowRightPlate');

    const rwr = new THREE.Mesh(
      new THREE.CircleGeometry(0.0405, 24),
      screenMaterial(canvasTex(128, 128, drawRWR), 0x061009),
    );
    rwr.name = 'rwrDisplay';
    rwr.position.set(-0.045, 0, 0.0155);
    eyebrowR.add(rwr);

    const stby = new THREE.Mesh(
      new THREE.CircleGeometry(0.0302, 20),
      screenMaterial(canvasTex(128, 128, drawStandbyADI), 0x061009),
    );
    stby.name = 'standbyAdi';
    stby.position.set(0.090, 0, 0.0155);
    eyebrowR.add(stby);

    // lighting-plate face: HUD up-front block + Threat Warning Prime legends
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(0.284, 0.0838),
      screenMaterial(canvasTex(720, 170, drawEyebrowRight), 0x121513),
    );
    face.name = 'eyebrowRightFace';
    face.position.set(0, 0, 0.0152);
    eyebrowR.add(face);
  }

  // ---- WAR HUD ------------------------------------------------------------
  // Combiner 0.200 × 0.160 × 0.006 at (0, 1.105, −3.150), rot.x 0.14.
  const hud = new THREE.Group();
  hud.name = 'hud';
  hud.position.set(0, 1.105, -3.150);
  hud.rotation.x = 0.14;
  group.add(hud);
  {
    const hw = 0.100;
    const hh = 0.080;
    const r = 0.014;
    const shape = new THREE.Shape();
    shape.moveTo(-hw + r, -hh);
    shape.lineTo(hw - r, -hh);
    shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
    shape.lineTo(hw, hh - r);
    shape.quadraticCurveTo(hw, hh, hw - r, hh);
    shape.lineTo(-hw + r, hh);
    shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
    shape.lineTo(-hw, -hh + r);
    shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
    const glassGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.006, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.002, bevelSegments: 2,
    });
    glassGeo.translate(0, 0, -0.003);
    const glass = new THREE.Mesh(
      glassGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38d870, transparent: true, opacity: 0.016,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
      }),
    );
    glass.name = 'hudGlass';
    hud.add(glass);

    // twin side struts standing on the glare shield + top/bottom rails. The
    // struts now run only from the combiner frame down onto the coaming: their
    // feet bottom out at y_local −0.095 (world ≈ 1.012), so nothing reaches
    // through the glare shield (y = 1.02) or hangs in front of the MFDs.
    const bStrut = new GeoBatch(matAnod);
    for (const side of [-1, 1]) {
      bStrut.box(0.012, 0.175, 0.012, side * 0.115, 0.000, -0.005);
      bStrut.box(0.024, 0.011, 0.030, side * 0.115, -0.0860, -0.005);
      bStrut.cyl(0.0045, 0.0045, 0.009, 6, side * 0.115, -0.0775, 0.010, Math.PI / 2, 0, 0);
    }
    bStrut.box(0.230, 0.014, 0.014, 0, 0.086, -0.005);
    bStrut.box(0.230, 0.014, 0.014, 0, -0.086, -0.005);
    bStrut.build(hud, 'hudFrame');
  }
  // collimator base + optical lens dish set into the glare shield
  {
    bAnod.box(0.16, 0.05, 0.16, 0, 0.992, -3.200);
    const lensMat = new THREE.MeshStandardMaterial({
      color: 0x0b2a18, roughness: 0.25, metalness: 0.2,
      emissive: 0x2f7a4a, emissiveIntensity: 0.75,
    });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.026, 20), lensMat);
    lens.name = 'hudLens';
    lens.position.set(0, 1.0395, -3.200);
    lens.rotation.x = -Math.PI / 2;
    group.add(lens);
    bMetal.torus(0.030, 0.004, 4, 14, 0, 1.0365, -3.200, -Math.PI / 2, 0, 0);
  }

  // ---- side consoles ------------------------------------------------------
  for (const side of [-1, 1]) {
    bPanel.box(0.200, 0.160, 1.40, side * 0.450, 0.435, -2.45);
    // console top Dzus field at y = 0.515
    bDark.box(0.190, 0.008, 1.36, side * 0.450, 0.519, -2.45);
    // outboard riser between the console top and the sill
    bPanel.box(0.055, 0.20, 1.40, side * 0.525, 0.560, -2.45);
    // forward aux sidewall beside the knee: slim, flush into the tub wall,
    // standing on the console top (y = 0.515) and tucked under the sill riser
    bPanel.box(0.040, 0.19, 0.28, side * 0.515, 0.610, -3.02, -0.10, 0, side * 0.14);
  }

  // ---- inner sidewall / knee-bolster fairing ------------------------------
  // Continuous dark-grey wall on BOTH sides tying the console top (y = 0.515)
  // to the canopy sill rail (y = 0.792) and, through an angled cheek, to the
  // side of the MIP (|x| 0.35). Inboard face at |x| = 0.485: the gear and CMDS
  // panels bolt flat onto it, so nothing floats in front of daylight any more.
  const FAIRING_FACE = 0.485;
  for (const side of [-1, 1]) {
    bPanel.box(0.045, 0.345, 0.470, side * (FAIRING_FACE + 0.0225), 0.6475, -2.985);
    // angled transition cheek from the MIP side edge up into the glare shield:
    // it closes the whole slot between |x| 0.35 and the tub wall, from the
    // console top (0.475) to the underside of the eyebrow plates (0.930).
    bPanel.box(0.200, 0.455, 0.130, side * 0.420, 0.7025, -3.155, 0, 0, side * 0.055);
    // outboard wedge filling the last corner beside the eyebrow plate
    bPanel.box(0.080, 0.075, 0.130, side * 0.480, 0.960, -3.155, 0, 0, side * 0.03);
  }

  // Labelled Dzus sub-panels: one atlas, one draw call, 23 panel faces.
  {
    const uW = 1 / ATLAS_COLS;
    const vH = 1 / ATLAS_ROWS;
    let idx = 0;
    const place = (side, z0, z1) => {
      if (idx >= CONSOLE_PANELS.length) return;
      const col = idx % ATLAS_COLS;
      const row = Math.floor(idx / ATLAS_COLS);
      const u0 = col * uW + 0.002;
      const u1 = (col + 1) * uW - 0.002;
      const v0 = 1 - (row + 1) * vH + 0.002;
      const v1 = 1 - row * vH - 0.002;
      const len = Math.max(0.05, z1 - z0);
      bLabels.add(atlasQuad(0.184, len, u0, v0, u1, v1), side * 0.450, 0.5235, (z0 + z1) / 2, -Math.PI / 2, 0, 0);
      idx++;
    };
    // left console front -> aft (§3)
    const leftPanels = [
      [-3.10, -2.96], [-2.96, -2.86], [-2.86, -2.74], [-2.74, -2.68], [-2.68, -2.58],
      [-2.58, -2.50], [-2.50, -2.42], [-2.42, -2.34], [-2.34, -2.30], [-2.30, -2.20],
      [-2.20, -2.08], [-2.08, -2.00], [-2.00, -1.94],
    ];
    for (const [z0, z1] of leftPanels) place(-1, z0, z1);
    const rightPanels = [
      [-3.10, -3.06], [-3.06, -2.99], [-2.99, -2.89], [-2.89, -2.85], [-2.85, -2.79],
      [-2.79, -2.60], [-2.60, -2.49], [-2.49, -2.45], [-2.45, -2.32], [-2.32, -2.12],
    ];
    for (const [z0, z1] of rightPanels) place(1, z0, z1);
  }

  // ---- console switches: real rows per sub-panel (§8), not a grid ---------
  // Instance lists are filled first, then baked into three InstancedMeshes.
  const swToggles = [];
  const swKnobs = [];
  const swPush = [];
  const TOP = 0.526;
  // Every console control is clamped to the console Dzus field (|x| 0.375 ..
  // 0.515) so nothing can float inboard of the console edge or past the sill.
  const clampX = (x) => (x < 0 ? -1 : 1) * Math.min(0.515, Math.max(0.375, Math.abs(x)));
  const T = (x, z, opts = {}) => {
    const px = clampX(x);
    swToggles.push([px, opts.y ?? TOP, z, opts.rx ?? 0, opts.ry ?? 0, opts.rz ?? 0, opts.s ?? 1]);
    if (opts.guard) {
      const rx = opts.rx ?? 0;
      swPush.push([px, (opts.y ?? TOP) + (rx ? 0 : 0.004), z + (rx ? 0.004 : 0), rx, 0, opts.rz ?? 0, 2.4, 0.7, 1.6, 0xb3352a]);
    }
  };
  const K = (x, z, cols = 1) => swKnobs.push([clampX(x), TOP - 0.002, z, 0, 0, 0, cols]);
  const P = (x, z, hex = 0x2b2f2c) => swPush.push([clampX(x), TOP - 0.003, z, 0, 0, 0, 1, 1, 1, hex]);

  // LEFT console
  // TEST: two push-buttons over three toggles, FLCS PWR lamp block
  P(-0.505, -3.075, 0x8a2f24); P(-0.450, -3.075, 0x2c4a5a);
  T(-0.505, -3.035); T(-0.455, -3.035); T(-0.405, -3.035);
  P(-0.505, -2.995, 0x224a30); P(-0.455, -2.995, 0x224a30);
  P(-0.405, -2.995, 0x224a30); P(-0.355, -2.995, 0x224a30);
  // MISC ARM: single row of guarded toggles, MASTER ARM centre
  for (let i = 0; i < 6; i++) T(-0.512 + i * 0.030, -2.908, { guard: i === 2 });
  P(-0.362, -2.908, 0x2c5a38);
  // FLCS: lever-lock column left, BIT + servo arms right
  T(-0.505, -2.838, { guard: true }); T(-0.505, -2.808, { guard: true });
  T(-0.505, -2.778, { guard: true }); T(-0.505, -2.748, { guard: true });
  T(-0.395, -2.832); T(-0.395, -2.800); T(-0.395, -2.768);
  P(-0.450, -2.750, 0x224a30);
  // FUEL: 3 toggles + ENG FEED rotary
  T(-0.505, -2.712); T(-0.455, -2.712); T(-0.405, -2.712); K(-0.358, -2.712);
  // AUX COMM: IFF master rotary + code + CNI, second row reply/monitor
  K(-0.505, -2.655); K(-0.450, -2.655); T(-0.400, -2.655);
  T(-0.505, -2.605); T(-0.455, -2.605); K(-0.405, -2.605);
  // EXT LIGHTING: two short rows + pots
  T(-0.510, -2.555); T(-0.462, -2.555); T(-0.414, -2.555); K(-0.366, -2.555);
  T(-0.510, -2.512); T(-0.462, -2.512); K(-0.366, -2.512);
  // EPU / ELEC
  T(-0.505, -2.460, { guard: true }); T(-0.395, -2.460);
  P(-0.450, -2.460, 0x224a30); P(-0.450, -2.430, 0xc8a33a);
  // AUDIO 1 + AUDIO 2 pots
  for (let i = 0; i < 6; i++) K(-0.505 + (i % 3) * 0.050, -2.390 + Math.floor(i / 3) * 0.038);
  K(-0.505, -2.322); K(-0.455, -2.322); K(-0.405, -2.322); T(-0.358, -2.322);
  // MANUAL TRIM: row of four rotaries (one with a safety frame)
  for (let i = 0; i < 4; i++) K(-0.508 + i * 0.047, -2.252);
  // UHF: frequency stack left, function + volume right
  K(-0.505, -2.170); K(-0.505, -2.136); K(-0.505, -2.102);
  P(-0.445, -2.150, 0x2c4a5a); K(-0.390, -2.170); K(-0.390, -2.130);
  // ECM: 4 × 2 button matrix with status lamps
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 4; c++) P(-0.505 + c * 0.043, -2.045 + r * 0.033, c === 0 ? 0x8a2f24 : 0x2b2f2c);
  }
  // AVTR: toggle + rotary + push
  T(-0.505, -1.972); K(-0.448, -1.972); P(-0.395, -1.972, 0xc8a33a);

  // RIGHT console
  // SNSR PWR: four rockers
  for (let i = 0; i < 4; i++) T(0.505 - i * 0.043, -3.082);
  // HUD remote control: 2 rows × 4 three-way
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 4; c++) T(0.505 - c * 0.043, -3.045 + r * 0.040);
  }
  // AVIONICS POWER: 3 rows, MFD row uppermost
  for (let i = 0; i < 3; i++) T(0.505 - i * 0.043, -2.975);
  T(0.365, -2.975); K(0.320, -2.975);
  for (let i = 0; i < 3; i++) T(0.505 - i * 0.043, -2.940);
  K(0.320, -2.940);
  for (let i = 0; i < 4; i++) T(0.505 - i * 0.034, -2.905);
  // ANTI-ICE: three 3-way selectors
  for (let i = 0; i < 3; i++) T(0.505 - i * 0.048, -2.870);
  // AIR COND: temp pot + air-source rotary
  K(0.505, -2.822); K(0.450, -2.822);
  // INTERIOR LIGHTING: 3 primary pots then 2 flood pots (outboard of the stick)
  K(0.522, -2.700); K(0.522, -2.665); K(0.522, -2.630);
  K(0.522, -2.600); K(0.522, -2.570); T(0.470, -2.570);
  // DTU: cartridge bin + two status lamps
  P(0.470, -2.535, 0x2b2f2c); P(0.415, -2.515, 0x224a30); P(0.415, -2.500, 0xc8a33a);
  // NUCLEAR CONSENT: single guarded 3-way
  T(0.470, -2.470, { guard: true });
  // KY-58: MODE / VOLUME / FILL rotaries + two 2-way
  K(0.505, -2.410); K(0.455, -2.410); K(0.405, -2.410);
  T(0.505, -2.375); T(0.455, -2.375);
  K(0.405, -2.375);
  // ZEROIZE / VOICE INHIBIT: two, vertically
  T(0.470, -2.285, { guard: true }); T(0.470, -2.245);

  // Forward LEFT aux panels: landing gear + CMDS, bolted flat on the inner
  // sidewall fairing (face at |x| 0.485). The toggles are listed here so they
  // bake into the shared console InstancedMesh; stems point inboard (+x), out
  // of the panel faces.
  for (let i = 0; i < 5; i++) {
    T(-0.4836, -2.9484, { y: 0.6454 - i * 0.0203, rz: -Math.PI / 2, s: 0.85 });
  }
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      T(-0.4836, -2.8795 + c * 0.0345, { y: 0.6642 - r * 0.0307, rz: -Math.PI / 2, s: 0.85 });
    }
  }

  {
    // bat-handle toggle geometry — realistic F-16C hardware (~1.5 cm tall)
    const tg = new GeoBatch(matSwitch);
    tg.cyl(0.0045, 0.005, 0.003, 8, 0, 0.0015, 0);
    tg.cyl(0.0013, 0.0016, 0.011, 6, 0, 0.0085, 0);
    tg.sphere(0.0022, 0, 0.0145, 0, 6, 4);
    const toggleGeo = mergeGeoms(tg.parts);
    tg.parts = [];

    // rotary knob geometry (black anodised with a knurl ridge + pointer)
    const kg = new GeoBatch(matAnod);
    kg.cyl(0.0085, 0.0092, 0.011, 12, 0, 0.0055, 0);
    kg.cyl(0.0092, 0.0092, 0.0025, 12, 0, 0.0123, 0);
    kg.box(0.0035, 0.0035, 0.006, 0, 0.0135, 0.0065);
    const knobGeo = mergeGeoms(kg.parts);
    kg.parts = [];

    // pushbutton / guard-bar geometry
    const pg = new GeoBatch(matLight);
    pg.box(0.009, 0.005, 0.009, 0, 0.0025, 0);
    const pushGeo = mergeGeoms(pg.parts);
    pg.parts = [];

    const toggles = new THREE.InstancedMesh(toggleGeo, matSwitch, swToggles.length);
    toggles.name = 'consoleToggles';
    toggles.frustumCulled = false;
    group.add(toggles);
    for (let i = 0; i < swToggles.length; i++) setInstance(toggles, i, ...swToggles[i]);
    toggles.instanceMatrix.needsUpdate = true;

    const knobs = new THREE.InstancedMesh(knobGeo, matAnod, swKnobs.length);
    knobs.name = 'consoleKnobs';
    knobs.frustumCulled = false;
    group.add(knobs);
    for (let i = 0; i < swKnobs.length; i++) setInstance(knobs, i, ...swKnobs[i]);
    knobs.instanceMatrix.needsUpdate = true;

    const pushes = new THREE.InstancedMesh(pushGeo, matLight, swPush.length);
    pushes.name = 'consoleButtons';
    pushes.frustumCulled = false;
    group.add(pushes);
    const col = new THREE.Color();
    for (let i = 0; i < swPush.length; i++) {
      const [x, y, z, rx, ry, rz, sx, sy, sz, hex] = swPush[i];
      setInstance(pushes, i, x, y, z, rx, ry, rz, sx, sy, sz);
      col.setHex(hex);
      pushes.setColorAt(i, col);
    }
    pushes.instanceMatrix.needsUpdate = true;
    if (pushes.instanceColor) pushes.instanceColor.needsUpdate = true;
  }

  // ---- engine-start panel under the throttle (left console inboard wall) --
  {
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(0.076, 0.200),
      screenMaterial(canvasTex(96, 240, drawEngineStart), 0x121513),
    );
    face.name = 'engineStartPanel';
    face.position.set(-0.3455, 0.470, -2.560);
    face.rotation.y = Math.PI / 2;
    group.add(face);
    bAnod.box(0.014, 0.212, 0.084, -0.3545, 0.470, -2.560);
    // vertical column of four switches, stems pointing inboard (+x)
    const bES = new GeoBatch(matSwitch);
    for (let i = 0; i < 4; i++) {
      const y = 0.518 - i * 0.038;
      bES.add(new THREE.CylinderGeometry(0.0045, 0.005, 0.003, 8), -0.3425, y, -2.560, 0, 0, -Math.PI / 2);
      bES.add(new THREE.CylinderGeometry(0.0013, 0.0016, 0.011, 6), -0.3375, y, -2.560, 0, 0, -Math.PI / 2);
    }
    bES.build(group, 'engineStartSwitches');
  }

  // ---- landing gear handle + gear panel + CMDS on the left aux console ---
  // The handle lives on the forward console top, ahead of the LG panel, so it
  // never stands in front of the panel legends. Wheel grip tops out at y ≈ 0.605.
  const gearHandle = new THREE.Group();
  gearHandle.name = 'gearHandle';
  gearHandle.position.set(-0.465, 0.532, -3.05);
  group.add(gearHandle);
  {
    const bGH = new GeoBatch(matMetal);
    // stem + mounting bracket, wheel grip at the top (y ≈ 0.605)
    bGH.box(0.040, 0.018, 0.045, 0, 0, 0);
    bGH.cyl(0.0065, 0.0065, 0.060, 8, 0, 0.039, 0);
    bGH.build(gearHandle, 'gearStem');
    // wheel-shaped grip (0.070 dia) + red in-transit lamp in the handle top
    bWhite.cyl(0.035, 0.035, 0.016, 14, -0.465, 0.605, -3.05, 0, 0, Math.PI / 2);
    bWhite.box(0.022, 0.070, 0.010, -0.465, 0.605, -3.05);
    bWhite.box(0.022, 0.010, 0.060, -0.465, 0.605, -3.05);
    const red = new THREE.Mesh(
      new THREE.CircleGeometry(0.009, 12),
      new THREE.MeshStandardMaterial({ color: 0x3a0d0a, emissive: 0xff3322, emissiveIntensity: 0.15, roughness: 0.4 }),
    );
    red.name = 'gearWarningLamp';
    red.position.set(-0.465, 0.6412, -3.05);
    red.rotation.x = -Math.PI / 2;
    group.add(red);
  }
  {
    // LG panel bolted flat onto the inner sidewall fairing: 1.4 mm proud of the
    // face at |x| 0.485, rotated +π/2 about y so it looks straight inboard —
    // zero standoff, no daylight behind it.
    const gearPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(0.130, 0.130),
      screenMaterial(canvasTex(256, 256, drawGearPanel), 0x121513),
    );
    gearPanel.name = 'gearPanel';
    gearPanel.position.set(-(FAIRING_FACE - 0.0014), 0.618, -2.990);
    gearPanel.rotation.y = Math.PI / 2;
    group.add(gearPanel);
  }
  {
    const cmds = new THREE.Mesh(
      new THREE.PlaneGeometry(0.130, 0.090),
      screenMaterial(canvasTex(256, 176, drawCmds), 0x121513),
    );
    cmds.name = 'cmdsPanel';
    cmds.position.set(-(FAIRING_FACE - 0.0014), 0.655, -2.845);
    cmds.rotation.y = Math.PI / 2;
    group.add(cmds);
    // Toggle matrix instances are queued in the console switch list above so
    // they sit flush on the panel face.
  }
  // Emergency jettison button, protected, on the console top
  {
    bAnod.torus(0.020, 0.005, 6, 18, -0.400, 0.524, -2.480, -Math.PI / 2, 0, 0);
    bWhite.cyl(0.014, 0.014, 0.010, 12, -0.400, 0.527, -2.480);
    const jettTex = canvasTex(128, 48, drawJettison);
    const jett = new THREE.Mesh(new THREE.PlaneGeometry(0.070, 0.026), screenMaterial(jettTex));
    jett.name = 'emergencyJettison';
    jett.position.set(-0.400, 0.5215, -2.440);
    jett.rotation.x = -Math.PI / 2;
    group.add(jett);
  }

  // ---- throttle ------------------------------------------------------------
  const throttle = new THREE.Group();
  throttle.name = 'throttle';
  throttle.position.set(-0.440, 0.545, -2.720);
  throttle.rotation.x = 0.55;
  group.add(throttle);
  {
    // static pivot housing (the TQS grip rotates inside it)
    bDark.box(0.075, 0.045, 0.14, -0.440, 0.566, -2.720);
    bDark.box(0.045, 0.020, 0.05, -0.440, 0.554, -2.775);
    // contoured TQS handle — charcoal capsule grip leaning aft (~0.055 × 0.085
    // × 0.055, not a green cube) with a palm swell and a rounded top.
    const bM = new GeoBatch(matBlack);
    bM.add(new THREE.CapsuleGeometry(0.0225, 0.046, 4, 12), 0, 0.070, -0.008, 0.22, 0, 0);
    bM.box(0.028, 0.038, 0.020, 0, 0.060, 0.016, 0.30, 0, 0);
    bM.cyl(0.019, 0.021, 0.012, 12, 0, 0.114, -0.018, 0.22, 0, 0);
    bM.build(throttle, 'throttleGrip');
    // thumb hat, cursor hat and pinky switch
    const bTM = new GeoBatch(matSwitch);
    bTM.box(0.012, 0.008, 0.014, -0.021, 0.086, -0.010, 0.22, 0, 0.1);
    bTM.box(0.014, 0.007, 0.017, 0, 0.118, -0.026, 0.22, 0, 0);
    bTM.box(0.008, 0.012, 0.010, 0.020, 0.040, -0.002, 0.22, 0, 0);
    bTM.build(throttle, 'throttleSwitches');
  }
  // curved pivot guide (the real TQS pivots — no straight rail)
  {
    const bG = new GeoBatch(matMetal);
    for (let i = 0; i <= 10; i++) {
      const s = i / 10;
      const z = -2.860 + s * 0.250;
      const y = 0.5225 + Math.sin(Math.PI * s) * 0.010;
      const slope = (Math.cos(Math.PI * s) * Math.PI * 0.010) / 0.250;
      bG.box(0.014, 0.008, 0.030, -0.440, y, z, Math.atan(slope), 0, 0);
    }
    bG.build(group, 'throttleGuide');
  }

  // ---- side-stick + armrest -------------------------------------------------
  const stick = new THREE.Group();
  stick.name = 'sidestick';
  stick.position.set(0.440, 0.545, -2.660);
  group.add(stick);
  {
    // rubber boot flaring out of the pedestal
    const bS = new GeoBatch(matBlack);
    bS.cyl(0.026, 0.052, 0.048, 14, 0, 0.004, 0);
    bS.build(stick, 'stickBoot');
    // slim shaft + the TMS / DMS / CMS trim hats (anodised, one batch)
    const bSM = new GeoBatch(matSwitch);
    bSM.cyl(0.014, 0.017, 0.072, 10, 0, 0.058, 0);
    bSM.box(0.011, 0.007, 0.013, 0, 0.190, -0.010, 0.25, 0, 0);
    bSM.box(0.009, 0.006, 0.012, -0.015, 0.164, 0.008, 0, 0, 0.4);
    bSM.box(0.008, 0.006, 0.010, 0.015, 0.148, 0.008, 0, 0, -0.4);
    bSM.build(stick, 'stickShaft');
    // contoured SSC grip: capsule body with a rounded top head — no stray rod
    const bSG = new GeoBatch(matBlack);
    bSG.add(new THREE.CapsuleGeometry(0.0235, 0.040, 4, 12), 0, 0.138, 0, 0.06, 0, 0.03);
    bSG.sphere(0.0230, 0, 0.180, -0.004, 12, 8);
    bSG.build(stick, 'stickGrip');
    const pickle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.009, 0.009, 0.008, 10),
      new THREE.MeshStandardMaterial({ color: 0xc0342a, roughness: 0.5, metalness: 0.2 }),
    );
    pickle.name = 'stickPickle';
    pickle.position.set(0, 0.174, -0.024);
    pickle.rotation.x = Math.PI / 2;
    stick.add(pickle);
  }
  // padded wrist rest running aft from the stick base
  bPanel.box(0.090, 0.050, 0.420, 0.455, 0.560, -2.300);
  bDark.box(0.086, 0.014, 0.400, 0.455, 0.588, -2.300);

  // ---- rudder pedals --------------------------------------------------------
  // both pedals ride one pivot group (they deflect together with yaw)
  const pedals = new THREE.Group();
  pedals.name = 'rudderPedals';
  pedals.position.set(0, 0.300, -2.970);
  group.add(pedals);
  {
    const bP = new GeoBatch(matMetal);
    for (const side of [-1, 1]) {
      const x = side * 0.160;
      bP.box(0.115, 0.032, 0.200, x, 0, 0, -0.5);
      bP.box(0.100, 0.020, 0.090, x, -0.030, 0.060);
    }
    bP.build(pedals, 'pedalFaces');
  }
  bMetal.cyl(0.014, 0.014, 0.34, 8, 0, 0.255, -2.870, 0, 0, Math.PI / 2);

  // ---- ACES II ejection seat (30° recline, anchored to the pilot) ----------
  const seat = new THREE.Group();
  seat.name = 'ejectionSeat';
  seat.position.set(0, 0.280, -2.360);
  group.add(seat);
  bSeat.box(0.480, 0.110, 0.560, 0, 0, 0);
  bSeat.box(0.460, 0.860, 0.110, 0, 0.360, 0.175, 0.524);
  bSeat.box(0.240, 0.220, 0.120, 0, 0.700, 0.350, 0.524);
  for (const side of [-1, 1]) {
    bSeat.box(0.060, 0.460, 0.150, side * 0.205, 0.260, 0.105, 0.524, 0, side * -0.05);
  }
  bSeat.box(0.400, 0.070, 0.360, 0, 0.095, 0.030);
  // cushions
  bSeat.box(0.420, 0.045, 0.400, 0, 0.070, 0.010);
  bSeat.box(0.400, 0.620, 0.045, 0, 0.360, 0.230, 0.524);
  // harness risers over the shoulders
  bHarness.box(0.055, 0.550, 0.025, -0.130, 0.440, 0.115, 0.524);
  bHarness.box(0.055, 0.550, 0.025, 0.130, 0.440, 0.115, 0.524);
  bHarness.box(0.300, 0.045, 0.030, 0, 0.170, -0.100, 0.1);
  bHarness.box(0.340, 0.060, 0.055, 0, 0.760, 0.290, 0.524);
  // drogue-chute container on top of the headbox (no canopy breakers)
  bSeat.box(0.200, 0.090, 0.180, 0, 0.800, 0.425, 0.524);
  bSeat.build(seat, 'seatShell');
  bHarness.build(seat, 'seatHarness');
  // yellow/black ejection handle loop between the knees
  {
    const ejHandle = new THREE.Mesh(
      new THREE.TorusGeometry(0.055, 0.012, 6, 14, Math.PI),
      new THREE.MeshStandardMaterial({ color: 0xd8c24a, roughness: 0.6 }),
    );
    ejHandle.name = 'ejectionHandle';
    ejHandle.rotation.x = Math.PI / 2;
    ejHandle.position.set(0, 0.020, -0.280);
    seat.add(ejHandle);
    bDark.box(0.200, 0.100, 0.030, 0, 0.470, -2.340);
    // yellow/black striping on the loop
    const stripe = new GeoBatch(matStripe);
    stripe.add(new THREE.PlaneGeometry(0.030, 0.012), 0, 0.024, -0.245, -Math.PI / 2, 0, 0);
    stripe.build(seat, 'ejectionHandleStripes');
  }

  // ---- first-person pilot legs, kneeboard, forearms, gloves ----------------
  const firstPersonBody = new THREE.Group();
  firstPersonBody.name = 'firstPersonBody';
  firstPersonBody.visible = false;
  group.add(firstPersonBody);

  const bLegs = new GeoBatch(matSuit);
  for (const side of [-1, 1]) {
    const x = side * 0.160;
    // thigh (hip -> knee, knee below the console forward edge)
    bLegs.box(0.155, 0.135, 0.400, x, 0.430, -2.560, -0.16, side * -0.03, 0);
    // knee + shin down to the rudder pedals
    bLegs.box(0.145, 0.145, 0.160, x, 0.395, -2.700, -0.3);
    bLegs.box(0.130, 0.220, 0.150, x, 0.330, -2.800, -0.18);
    bLegs.box(0.140, 0.090, 0.230, x, 0.285, -2.930, -0.05);
    // G-suit compression bladders + straps
    bLegs.box(0.165, 0.055, 0.100, x, 0.385, -2.620, -0.2);
    bLegs.box(0.035, 0.140, 0.300, x + side * 0.085, 0.440, -2.560, -0.16);
    bLegs.box(0.160, 0.020, 0.045, x, 0.500, -2.450, -0.16);
    bLegs.box(0.160, 0.020, 0.045, x, 0.490, -2.660, -0.16);
  }
  bLegs.build(firstPersonBody, 'pilotLegs');

  const bKB = new GeoBatch(matBlack);
  bKB.box(0.115, 0.012, 0.155, -0.165, 0.500, -2.520, -0.16, 0, -0.06);
  bKB.build(firstPersonBody, 'kneeboard');

  // left forearm reaches the TQS throttle; right forearm reaches the stick
  // (both arms share one merged mesh)
  const Y_UP = new THREE.Vector3(0, 1, 0);
  {
    const bArms = new GeoBatch(matSuit);
    const arms = [
      [new THREE.Vector3(-0.300, 0.560, -2.330), new THREE.Vector3(-0.440, 0.640, -2.690), 0.048],
      [new THREE.Vector3(0.300, 0.560, -2.330), new THREE.Vector3(0.440, 0.700, -2.655), 0.046],
    ];
    for (const [from, to, radius] of arms) {
      const dir = new THREE.Vector3().subVectors(to, from);
      const len = dir.length();
      const g = new THREE.CylinderGeometry(radius * 0.82, radius, len, 8);
      const q = new THREE.Quaternion().setFromUnitVectors(Y_UP, dir.clone().normalize());
      const mid = from.clone().addScaledVector(dir, 0.5);
      g.applyMatrix4(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
      bArms.parts.push(g);
    }
    bArms.build(firstPersonBody, 'pilotArms');
  }

  // Nomex gloved hands: children of the control groups so they ride the
  // throttle and the force-sensing stick exactly.
  function makeGlove(gripX, gripY, gripZ, yaw) {
    const b = new GeoBatch(matGlove);
    b.box(0.072, 0.075, 0.085, 0, 0, 0);
    for (let i = 0; i < 4; i++) {
      b.box(0.016, 0.056, 0.020, -0.027 + i * 0.018, -0.012, -0.046, -0.25);
    }
    b.box(0.022, 0.040, 0.055, 0.036, -0.012, -0.012, 0, 0, 0.5);
    const glove = new THREE.Mesh(mergeGeoms(b.parts), matGlove);
    b.parts = [];
    glove.position.set(gripX, gripY, gripZ);
    glove.rotation.y = yaw;
    return glove;
  }
  const leftGlove = makeGlove(0.0, 0.112, -0.012, 0.15);
  throttle.add(leftGlove);
  const rightGlove = makeGlove(0.0, 0.170, 0.008, -0.1);
  stick.add(rightGlove);
  leftGlove.visible = false;
  rightGlove.visible = false;

  // ---- canopy rain overlay ------------------------------------------------
  const rainTex = canvasTex(256, 256, drawRainStreaks);
  const rainMat = new THREE.MeshBasicMaterial({
    map: rainTex ? rainTex.tex : null, transparent: true, opacity: 0,
    depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    color: rainTex ? 0xffffff : 0x9fc9d8,
  });
  if (rainTex) {
    rainTex.tex.wrapS = THREE.RepeatWrapping;
    rainTex.tex.wrapT = THREE.RepeatWrapping;
  }
  const canopyRain = new THREE.Mesh(new THREE.PlaneGeometry(0.88, 0.54), rainMat);
  canopyRain.name = 'canopyRain';
  canopyRain.position.set(0, 0.97, -3.02);
  canopyRain.rotation.x = -0.34;
  canopyRain.visible = false;
  canopyRain.renderOrder = 4;
  group.add(canopyRain);

  // ---- interior flood lights ---------------------------------------------
  const light = new THREE.PointLight(0xcfffe0, 2.2, 5.0, 2);
  light.position.set(0, 1.02, -2.55);
  group.add(light);
  const fill = new THREE.PointLight(0x9fc9ff, 0.9, 3.4, 2);
  fill.position.set(0, 0.85, -3.15);
  group.add(fill);

  // ---- cockpit-only high-res sun shadow ---------------------------------
  // 1024^2 over the ~2.5 m cockpit cone ≈ 2.4 mm per shadow texel: the glare
  // shield overhang, HUD pylons, sills, ICP, switches, sticks and the pilot's
  // knees all throw razor-sharp moving shadows across the interior.
  const cockpitSun = new THREE.SpotLight(0xfff3de, 0, 7.5, 0.68, 0.22, 1.4);
  cockpitSun.name = 'cockpitSun';
  cockpitSun.castShadow = true;
  cockpitSun.shadow.mapSize.set(1024, 1024);
  // Focus the shadow camera on the ~2.4 m cockpit cone (instead of the full
  // 78° light cone) so 1024² really lands at ≈2.4 mm per shadow texel.
  cockpitSun.shadow.focus = 0.5;
  cockpitSun.shadow.camera.near = 1.2;
  cockpitSun.shadow.camera.far = 7.5;
  cockpitSun.shadow.bias = -0.0006;
  cockpitSun.shadow.normalBias = 0.009;
  cockpitSun.shadow.camera.updateProjectionMatrix();
  cockpitSun.target.position.copy(_sunTarget);
  cockpitSun.position.copy(_sunTarget).add(new THREE.Vector3(0, 3.4, 0));
  cockpitSun.visible = false;
  group.add(cockpitSun, cockpitSun.target);

  // ---- build the static geometry batches --------------------------------
  bGlare.build(group, 'glareShield');
  bPanel.build(group, 'cockpitPanels');
  bDark.build(group, 'cockpitDark');
  bLight.build(group, 'cockpitLit');
  bMetal.build(group, 'cockpitMetal');
  bAnod.build(group, 'cockpitAnodised');
  bBlack.build(group, 'cockpitBlack');
  bWhite.build(group, 'gearHandleGrip');
  bLabels.build(group, 'consoleSubPanels');

  // ---- shadow flags: opaque, lit geometry casts and receives -------------
  group.traverse((o) => {
    if (!o.isMesh) return;
    if (o.name === 'canopyRain') return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (!mats.length) return;
    const skip = mats.some((m) => !m
      || m.transparent
      || m.blending === THREE.AdditiveBlending
      || m.isMeshBasicMaterial);
    if (skip) return;
    o.castShadow = true;
    o.receiveShadow = true;
  });

  // ---------------------------------------------------------------------
  let acc = 0;
  let screenAcc = 0;
  const tmpAirport = { name: '', code: '', bearing: 0, dist: 0 };
  const tmpTelemetry = {
    roll: 0, pitch: 0, kts: 0, altFt: 0, g: 1, aoa: 0, vs: 0, gear: true,
    stall: false, heading: 0, airport: null, windDir: 0, windKts: 0,
  };

  const indEnv = {
    night: 0, rain: 0, lowFuel: false, rwrThreat: false, flameout: false, time: 0,
  };

  function update(dt, flight, env) {
    acc += dt;
    const f = flight || {};
    const thr = f.throttle ?? 0.5;
    const yaw = f.controls?.yaw || 0;

    // animate throttle / stick / pedals / gear handle every frame
    throttle.rotation.x = 0.55 - thr * 0.60;
    stick.rotation.x = (f.controls?.pitch || 0) * 0.18;
    stick.rotation.z = -(f.controls?.roll || 0) * 0.14;
    pedals.rotation.x = yaw * 0.06;
    pedals.position.z = -2.970 + yaw * 0.015;
    // lever throws forward/down to extend, up to retract
    gearHandle.rotation.x = 0.45 * (1 - clamp01(f.gearPos ?? 0));

    // ---- live pilot feedback (per frame, never throttled) -----------------
    const e = env || {};
    indEnv.night = e.night ?? 0;
    indEnv.rain = e.rain ?? 0;
    indEnv.lowFuel = !!(e.lowFuel ?? f.lowFuel);
    indEnv.rwrThreat = !!(e.rwrThreat ?? f.rwrThreat);
    indEnv.flameout = !!(e.flameout ?? f.flameout);
    indEnv.time = e.time ?? acc;
    const ind = computeCockpitIndicators(f, indEnv);

    // AoA indexer lamps (amber up / green donut / red down)
    const lampOn = 2.6;
    const lampOff = 0.05;
    aoaUp.material.emissiveIntensity = ind.aoaState === 'slow' ? lampOn : lampOff;
    aoaMid.material.emissiveIntensity = ind.aoaState === 'onspeed' ? lampOn : lampOff;
    aoaDown.material.emissiveIntensity = ind.aoaState === 'fast' ? lampOn : lampOff;

    // master caution (bright amber while flashing, dim glow when active)
    cautionMat.emissiveIntensity = ind.cautionFlash ? 3.2 : (ind.cautionActive ? 0.4 : 0.05);

    // night backlighting + NVG-friendly interior flood
    matPanel.emissiveIntensity = ind.panelEmissive;
    matDark.emissiveIntensity = ind.panelEmissive * 0.85;
    matLight.emissiveIntensity = ind.panelEmissive * 0.9;
    matGlare.emissiveIntensity = ind.panelEmissive * 0.55;
    light.intensity = ind.floodIntensity;
    // Intensity 0 is not free: three.js keeps both PointLights in the lit
    // shader loops (NUM_POINT_LIGHTS stays 3). Hide them outside the cockpit.
    light.visible = fill.visible = !!e.cockpitView;

    // The first-person body never doubles up with the external pilot figure.
    const fpVisible = !!e.cockpitView;
    firstPersonBody.visible = fpVisible;
    leftGlove.visible = fpVisible;
    rightGlove.visible = fpVisible;

    // ---- cockpit sun: 2.4 mm/texel dynamic self-shadowing ----------------
    const dayT = clamp01(1 - (e.night || 0));
    const ov = clamp01(e.overcast || 0);
    cockpitSun.visible = !!e.cockpitView && dayT > 0.08 && ov < 0.88;
    if (cockpitSun.visible) {
      // World sun direction -> aircraft local space (zero allocations).
      const sd = e.sunDir;
      if (sd && typeof sd.x === 'number' && typeof sd.y === 'number' && typeof sd.z === 'number') {
        _sunWorld.set(sd.x, sd.y, sd.z);
      } else {
        _sunWorld.set(0.45, 0.78, 0.42);
      }
      if (_sunWorld.lengthSq() < 1e-6) _sunWorld.set(0.45, 0.78, 0.42);
      _sunWorld.normalize();
      const q = f.quaternion;
      if (q && typeof q.x === 'number' && typeof q.y === 'number') _invQ.copy(q).invert();
      else _invQ.identity();
      _sunLocal.copy(_sunWorld).applyQuaternion(_invQ).normalize();
      // Keep a shallow rake even when the jet is inverted so the glare shield,
      // HUD struts, sills, ICP and the pilot's knees all catch a hard edge:
      // clamp the *elevation* (not just the raw y) to -0.15 while preserving
      // the azimuth, so the spot is never placed under the cockpit floor.
      if (_sunLocal.y < -0.15) {
        const h = Math.hypot(_sunLocal.x, _sunLocal.z) || 1;
        const horiz = Math.sqrt(1 - 0.15 * 0.15);
        _sunLocal.x = (_sunLocal.x / h) * horiz;
        _sunLocal.z = (_sunLocal.z / h) * horiz;
        _sunLocal.y = -0.15;
      }
      cockpitSun.position.copy(_sunTarget).addScaledVector(_sunLocal, 3.4);
      cockpitSun.intensity = 3.6 * dayT * (1 - ov * 0.62) * smoothstep(-0.15, 0.25, _sunLocal.y);
      const sc = e.sunColor;
      if (sc && sc.isColor) cockpitSun.color.copy(sc);
      else if (typeof sc === 'string') cockpitSun.color.set(sc);
    } else {
      cockpitSun.intensity = 0;
    }

    // canopy raindrop streaks
    canopyRain.visible = ind.rainOpacity > 0.01;
    if (canopyRain.visible) {
      rainMat.opacity = ind.rainOpacity;
      if (rainTex) {
        rainTex.tex.offset.y = (((rainTex.tex.offset.y - ind.rainScrollSpeed * dt) % 1) + 1) % 1;
      }
    }

    screenAcc += dt;
    // The MFDs, ADI/HSI and standby gauges are unreadable through the canopy in
    // external views: only redraw them in the cockpit, and force one redraw on
    // the frame the view switches back so the screens are never stale.
    // Lamps/stick above stay per-frame.
    const cockpitView = !!e.cockpitView;
    const enteredCockpit = cockpitView && !cockpit._wasCockpitView;
    cockpit._wasCockpitView = cockpitView;
    if (!cockpitView) {
      screenAcc = Math.min(screenAcc, 0.1);
      return;
    }
    if (screenAcc < 0.1 && !enteredCockpit) return;
    screenAcc = 0;
    if (!env || !flight) return;

    tmpTelemetry.roll = flight.rollDeg ?? 0;
    tmpTelemetry.pitch = flight.pitchDeg ?? 0;
    tmpTelemetry.kts = (flight.speed ?? 0) * 1.94384;
    tmpTelemetry.altFt = (flight.position?.y ?? 0) * 3.28084;
    tmpTelemetry.g = flight.gForce ?? 1;
    tmpTelemetry.aoa = flight.aoa ?? 0;
    tmpTelemetry.vs = (flight.verticalSpeed ?? 0) * 196.85;
    tmpTelemetry.gear = (flight.gearPos ?? 0) > 0.5;
    tmpTelemetry.stall = !!flight.stall;
    tmpTelemetry.heading = flight.heading ?? 0;
    tmpTelemetry.airport = env.airport ? env.airport : null;
    tmpTelemetry.windDir = env.windDir != null ? env.windDir : ((Math.atan2(-env.windX, env.windZ) * 180) / Math.PI + 360) % 360;
    tmpTelemetry.windKts = env.windKts != null ? env.windKts : Math.hypot(env.windX, env.windZ) * 1.94384;

    repaint(mfdL, (ctx) => drawADI(ctx, 256, 256, tmpTelemetry));
    repaint(mfdR, (ctx) => drawHSI(ctx, 256, 256, tmpTelemetry));
    repaint(adiTex, (ctx) => drawADI(ctx, 128, 128, tmpTelemetry));
    repaint(hsiTex, (ctx) => drawHSI(ctx, 128, 128, tmpTelemetry));
    repaint(aoaTex, (ctx) => drawAoaTape(ctx, 90, 166, (flight.aoa || 0) * 57.2958));

    const thrPct = flight.throttle ?? 0.5;
    const kts = tmpTelemetry.kts;
    const altFt = tmpTelemetry.altFt;
    const vs = tmpTelemetry.vs;
    // index order matches GAUGE_LAYOUT
    const gaugeVals = [
      kts, altFt, vs,
      thrPct * 100, 420 + thrPct * 520, thrPct * 100, thrPct * 9000,
      35 + thrPct * 25, 2900 + thrPct * 100,
    ];
    repaint(gaugeTex, (ctx) => drawGaugeAtlas(ctx, 192, 192, gaugeVals));
  }

  // Returned as one object so update() can remember the previous view mode
  // (`cockpit._wasCockpitView`) without a `this` binding.
  const cockpit = {
    group, update, hudGlass: group.getObjectByName('hudGlass'), mfdL, mfdR, screenL, screenR,
    aoaIndexer, aoaUp, aoaMid, aoaDown,
    masterCaution: cautionLamp, canopyRain, cockpitSun,
    _wasCockpitView: false,
  };
  return cockpit;
}