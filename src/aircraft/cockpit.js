// F-16C Block 50 (Viper) cockpit interior — placement-accurate rebuild.
//
// Geometry follows docs/findings/f16_cockpit_reference.md §7 (recommended
// layout in the cockpit.js group-local frame: metres, +X = pilot's right,
// +Y = up, −Z = nose, pilot eye = CONFIG.camera cockpitEyeY/Z, default (0, 1.30, −2.58),
// 0.57 m from the HUD combiner):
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

import { HAS_DOM, C, clamp01, smoothstep, computeCockpitIndicators } from './cockpit/shared.js';
import { canvasTex, repaint, screenMaterial, createGlareTexture } from './cockpit/canvas.js';
import { mergeGeoms, GeoBatch, setInstance, atlasQuad, circleQuad } from './cockpit/geo.js';
import { buildHood, HOOD } from './cockpit/hood.js';
import { canopyGlassEnv } from './f16/materials.js';
import {
  drawADI, drawStandbyADI, drawHSI, drawDED, drawRWR, drawAoaTape, drawEyebrowLeft, drawEyebrowRight, drawInstrMode, drawArNws, ICP_W, ICP_H, ICP_KEYS, drawICPFront, drawGearPanel, drawCmds, drawEngineStart, CONSOLE_PANELS, ATLAS_COLS, ATLAS_ROWS, drawConsoleAtlas, GAUGE_LAYOUT, drawGaugeAtlas, drawJettison, drawRainStreaks,
} from './cockpit/displays.js';

export { computeCockpitIndicators };

const _sunLocal = new THREE.Vector3();
const _sunWorld = new THREE.Vector3();
const _invQ = new THREE.Quaternion();
// Cockpit interior centre of interest for the shadow spotlight (MIP + ICP +
// stick/throttle/seat, not the old 1.00 m-away panel).
const _sunTarget = new THREE.Vector3(0, 0.70, -2.84);
// Tight tub (refs 12/16): the canopy sill rails overhang inboard to
// |x| SILL_IN beside the shoulders (was 0.485).
const SILL_IN = 0.415;
const SILL_OUT = 0.565;
// Reference layout (refs 12/16, ci2). Tub wall inner face, console Dzus field
// (a standard 5.75 in rail panel between the thigh and the wall) and the
// controls standing on it.
const WALL_IN = 0.43;
const CON_IN = 0.27;
const CON_X = (CON_IN + WALL_IN) / 2;
const THR_Z = -2.92;
const STICK_Z = -2.98;
const PEDAL_Z = -3.50;
// Eyebrow panels: 0.6 scale, hung under the shroud cheeks above each MFD.
const EYEBROW_X = 0.187;
const EYEBROW_Y = 0.915;
const EYEBROW_S = 0.6;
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
    // (inner-skin envelope: outer faces kept inside the fuselage/sill flank)
    bPanel.box(0.12, 0.30, 2.40, side * (WALL_IN + 0.06), 0.66, -2.30);
    // angled side coaming rising to the canopy sill
    bPanel.box(0.055, 0.24, 2.15, side * (WALL_IN + 0.025), 0.700, -2.45, 0, 0, side * -0.06);
    // kick panels closing the forward corners (outer face <= 0.50 m; the
    // forward fuselage flank is only ~0.51 m half-width at y 0.43)
    bDark.box(0.10, 0.48, 0.55, side * (WALL_IN + 0.05), 0.48, -3.40);
  }
  // rear bulkhead 0.35 m behind the seat back, canopy actuator above it
  bDark.box(1.02, 0.72, 0.07, 0, 0.600, -1.550);
  bAnod.box(0.24, 0.16, 0.10, 0, 0.86, -1.560);
  // front lower dash shelf closing the tub under the windshield
  // Leg wells run forward under the panel to the rudder pedals (the knees sit
  // just under the MFDs, refs 12/16); a full bulkhead closes them at the front.
  bDark.box(0.98, 0.52, 0.06, 0, 0.490, -3.650);
  // aft canopy arch behind the headrest (no forward bow on the F-16)
  bPanel.add(new THREE.TorusGeometry(0.54, 0.02, 6, 22, Math.PI), 0, 0.780, -1.620, 0, 0, 0, 1, 0.66, 1);
  bAnod.box(0.06, 0.10, 0.05, -0.54, 0.735, -1.620);
  bAnod.box(0.06, 0.10, 0.05, 0.54, 0.735, -1.620);

  // ---- heavy machined canopy sill rails ----------------------------------
  for (const side of [-1, 1]) {
    // Wide flat sill shelf (ref 16): outer face at 0.565 m, inside the canopy
    // base + sill skin; inner edge overhangs the tub wall to SILL_IN so the
    // sill sits close beside the pilot's shoulders and forearms.
    const sillW = SILL_OUT - SILL_IN;
    const x = side * (SILL_OUT + SILL_IN) / 2;
    const xin = side * (SILL_IN + 0.03);
    bAnod.box(sillW, 0.062, 2.44, x, 0.792, -2.28);
    bPanel.box(sillW + 0.012, 0.016, 2.44, x, 0.826, -2.28); // painted, not polished
    bAnod.box(0.06, 0.03, 2.44, xin, 0.758, -2.28);
    // rail tube
    bAnod.cyl(0.021, 0.021, 2.44, 8, xin, 0.742, -2.28, Math.PI / 2, 0, 0);
    // canopy locking hooks
    for (let i = 0; i < 4; i++) {
      bMetal.box(0.028, 0.05, 0.045, xin - side * 0.03, 0.762, -3.16 + i * 0.62);
    }
    // grab handle
    bMetal.torus(0.042, 0.008, 5, 10, side * (SILL_IN + 0.045), 0.845, -2.02, 0, Math.PI / 2, 0);
    // yellow/black jettison striping on the outer sill face
    bMetal.box(0.006, 0.04, 0.17, side * 0.568, 0.79, -1.62);
  }
  {
    const stripes = new GeoBatch(matStripe);
    for (const side of [-1, 1]) {
      stripes.add(new THREE.PlaneGeometry(0.165, 0.036), side * 0.5685, 0.79, -1.62, 0, side * Math.PI / 2, 0);
    }
    stripes.build(group, 'sillJettisonStripes');
  }

  // ---- glare shield -------------------------------------------------------
  // Top plate leaning back over the MIP, front lip down to the windshield.
  // The plate is as wide as the shroud deck (cockpit/hood.js, ±0.31): the real
  // glare shield is barely wider than the panel, with the sill-level coaming
  // either side of it.
  // The aft edge stops at z −3.15 so the eyebrow annunciator faces (mounted on
  // its aft face) and the HUD-flanking indexers stay clear of the overhang.
  bGlare.box(2 * HOOD.deckHalf, 0.040, 0.29, 0, 1.025, -3.295, 0.06, 0, 0);
  bGlare.box(2 * HOOD.deckHalf, 0.035, 0.14, 0, 0.985, -3.460, 0.50, 0, 0);
  for (const side of [-1, 1]) {
    // block the eyebrow panels bolt onto, under the shroud cheek
    bDark.box(0.190, 0.070, 0.090, side * EYEBROW_X, EYEBROW_Y, -3.215, -0.30, 0, 0);
  }
  // Faceted hood (cockpit/hood.js): the diagonal side cheeks drop from the
  // deck onto the sill rails — this is also the forward coaming cheek that
  // closes the sky gap between the glare-shield edge and the canopy sill —
  // with dark side panels beneath and knee-well grilles below the MIP.
  buildHood({ glare: bGlare, dark: bDark, black: bBlack, light: bLight, metal: bMetal, switches: bMetal });

  // ---- Main Instrument Panel ---------------------------------------------
  // Plate 0.70 × 0.42 × 0.06, tilt −0.262 rad, centre (0, 0.726, −3.22).
  // The plate is trimmed to the instrument field (AOA tape top -> VVI bottom)
  // so there is no blank slab below ADI/HSI.
  const MIP_HALF = 0.325; // panel half-width
  const PED_HALF = 0.106; // centre pedestal half-width
  const MIP_ARCH_Y = 0.678; // top of the knee arches (bottom of the MFD row)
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

  // Refs 12/16: the panel is a 0.65 m wide upper field (MFDs, eyebrow panels,
  // engine stack) over two knee arches, with the centre pedestal (ASI/ALT, ADI,
  // HSI) running down between the knees and a narrow strip outboard of each.
  const plate = (y0, y1, x, w, d = 0.06, z = 0) => mipDark.box(w, (y1 - y0) / MIP_COS, d, x, mipDy((y0 + y1) / 2), z);
  plate(MIP_ARCH_Y, 0.936, 0, 2 * MIP_HALF);
  plate(0.440, MIP_ARCH_Y + 0.002, 0, 2 * PED_HALF, 0.20, -0.07);
  mipAnod.box(2 * MIP_HALF + 0.02, 0.018, 0.072, 0, mipDy(0.936), 0.004);
  for (const side of [-1, 1]) {
    plate(0.545, MIP_ARCH_Y + 0.002, side * (MIP_HALF - 0.032), 0.064);
    // rolled edge over each knee arch
    mipAnod.box(MIP_HALF - 0.064 - PED_HALF, 0.014, 0.068, side * (MIP_HALF - 0.064 + PED_HALF) / 2, mipDy(MIP_ARCH_Y), 0.004);
  }

  // ---- MFDs: 141 mm bezel, 100 mm raster, 20 OSBs each -------------------
  // Block 50 layout (reference photo): big MFDs flank the centre instrument
  // column at mid-panel height.
  const MS = 0.91; // 150 mm bezel, 102 mm raster
  const mfdGeo = new THREE.PlaneGeometry(0.112 * MS, 0.112 * MS);
  const mfdL = canvasTex(256, 256, (ctx, w, h) => drawADI(ctx, w, h, {
    roll: 0, pitch: 0, kts: 0, altFt: 0, g: 1, aoa: 0, vs: 0, gear: true, stall: false,
  }));
  const mfdR = canvasTex(256, 256, (ctx, w, h) => drawHSI(ctx, w, h, { heading: 0 }));
  const mfdMatL = screenMaterial(mfdL);
  const mfdMatR = screenMaterial(mfdR);
  const MFD_X = 0.180;
  const MFD_DY = mipDy(0.755);

  const screenL = new THREE.Mesh(mfdGeo, mfdMatL);
  screenL.name = 'mfdScreenL';
  screenL.position.set(-MFD_X, MFD_DY, 0.0455);
  const screenR = new THREE.Mesh(mfdGeo, mfdMatR);
  screenR.name = 'mfdScreenR';
  screenR.position.set(MFD_X, MFD_DY, 0.0455);
  mip.add(screenL, screenR);

  for (const cx0 of [-MFD_X, MFD_X]) {
    // recessed back plate + four raised bezel lips
    mipBlack.box(0.165 * MS, 0.165 * MS, 0.012, cx0, MFD_DY, 0.034);
    mipAnod.box(0.165 * MS, 0.026 * MS, 0.030, cx0, MFD_DY + 0.0695 * MS, 0.045);
    mipAnod.box(0.165 * MS, 0.026 * MS, 0.030, cx0, MFD_DY - 0.0695 * MS, 0.045);
    mipAnod.box(0.026 * MS, 0.113 * MS, 0.030, cx0 - 0.0695 * MS, MFD_DY, 0.045);
    mipAnod.box(0.026 * MS, 0.113 * MS, 0.030, cx0 + 0.0695 * MS, MFD_DY, 0.045);
  }

  // 20 OSB pushbuttons per MFD — 5 per edge, one InstancedMesh for both.
  const osbGeo = new THREE.BoxGeometry(0.015 * MS, 0.015 * MS, 0.010);
  const osb = new THREE.InstancedMesh(osbGeo, matLight, 40);
  osb.name = 'mfdOsb';
  osb.frustumCulled = false;
  mip.add(osb);
  {
    let oi = 0;
    for (const cx0 of [-MFD_X, MFD_X]) {
      for (let i = 0; i < 5; i++) {
        const off = (i - 2) * 0.0225 * MS;
        setInstance(osb, oi++, cx0 + off, MFD_DY + 0.0700 * MS, 0.0615);
        setInstance(osb, oi++, cx0 + off, MFD_DY - 0.0700 * MS, 0.0615);
        setInstance(osb, oi++, cx0 - 0.0700 * MS, MFD_DY + off, 0.0615);
        setInstance(osb, oi++, cx0 + 0.0700 * MS, MFD_DY + off, 0.0615);
      }
    }
    osb.instanceMatrix.needsUpdate = true;
  }

  // ---- ADI + HSI directly under the ICP, INSTR MODE panel ----------------
  const adiTex = canvasTex(128, 128, (ctx, w, h) => drawADI(ctx, w, h, {
    roll: 0, pitch: 0, kts: 0, altFt: 0, g: 1, aoa: 0, vs: 0, gear: true, stall: false,
  }));
  const hsiTex = canvasTex(128, 128, (ctx, w, h) => drawHSI(ctx, w, h, { heading: 0 }));
  // Centre pedestal (top -> bottom): ASI + ALT pair, ADI, HSI.
  const ADI_Y = 0.612;
  const HSI_Y = 0.522;
  for (const [x, y, r, tex, nm] of [[0, ADI_Y, 0.0400, adiTex, 'adiScreen'], [0, HSI_Y, 0.0380, hsiTex, 'hsiScreen']]) {
    const dy = mipDy(y);
    mipBlack.cyl(r + 0.003, r + 0.003, 0.012, 24, x, dy, 0.040, Math.PI / 2, 0, 0);
    mipAnod.torus(r + 0.002, 0.006, 6, 24, x, dy, 0.052);
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(r, 28), screenMaterial(tex));
    mesh.name = nm;
    mesh.position.set(x, dy, 0.047);
    mip.add(mesh);
  }
  // Square instrument cases behind the round faces (the real bezels are
  // square), and the AOA / VVI 'OFF' flag windows beside the ADI.
  mipAnod.box(0.092, 0.090, 0.016, 0, mipDy(ADI_Y), 0.036);
  mipAnod.box(0.088, 0.086, 0.016, 0, mipDy(HSI_Y), 0.036);
  {
    const flagMat = new THREE.MeshStandardMaterial({ color: 0x5a2a08, emissive: 0xff7a1a, emissiveIntensity: 0.35, roughness: 0.6 });
    const bFlags = new GeoBatch(flagMat);
    for (const sx of [-1, 1]) bFlags.box(0.012, 0.022, 0.004, sx * 0.058, mipDy(ADI_Y + 0.020), 0.051);
    bFlags.build(mip, 'adiOffFlags');
  }
  {
    const imDy = mipDy(HSI_Y);
    mipBlack.box(0.050, 0.036, 0.020, -0.078, imDy, 0.040);
    const tex = canvasTex(158, 72, drawInstrMode);
    const im = new THREE.Mesh(new THREE.PlaneGeometry(0.046, 0.026), screenMaterial(tex));
    im.name = 'instrModePanel';
    im.position.set(-0.078, imDy, 0.0505);
    mip.add(im);
    // HSI course / heading knobs on the right of the HSI
    for (const ky of [HSI_Y + 0.022, HSI_Y - 0.022]) mipMetal.cyl(0.008, 0.009, 0.014, 12, 0.068, mipDy(ky), 0.052, Math.PI / 2, 0, 0);
  }

  // ---- left wing: AOA tape, airspeed, altimeter, VVI ---------------------
  // (the 9 round gauges share one atlas texture and one merged mesh)

  // AOA tape: rectangular, 0.045 × 0.078, top of the left wing (sits a little
  // below the reference y so it clears the overhanging eyebrow annunciators).
  const aoaTapeDy = mipDy(ADI_Y);
  mipBlack.box(0.038, 0.086, 0.018, -0.084, aoaTapeDy, 0.040);
  const aoaTex = canvasTex(90, 166, (ctx, w, h) => drawAoaTape(ctx, w, h, 11));
  const aoaTapeMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.032, 0.078), screenMaterial(aoaTex));
  aoaTapeMesh.name = 'aoaTape';
  aoaTapeMesh.position.set(-0.084, aoaTapeDy, 0.0515);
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
  // Refs 12/16: the ICP box stands well proud of the panel right under the HUD
  // (its face is ~0.10 m nearer the pilot than the MFDs), on a neck that runs
  // back to the MIP.
  const icp = new THREE.Group();
  icp.name = 'icp';
  icp.position.set(0, 0.905, -3.095);
  bAnod.box(0.150, 0.100, 0.120, 0, 0.905, -3.170, -0.28, 0, 0);
  icp.rotation.x = -0.28;
  group.add(icp);
  const icpAnod = new GeoBatch(matAnod);
  const icpBlack = new GeoBatch(matBlack);
  icpAnod.box(0.146, 0.128, 0.045, 0, 0, 0);
  icpAnod.box(0.160, 0.030, 0.060, 0, 0.070, -0.006);
  icpAnod.box(0.160, 0.034, 0.070, 0, -0.059, -0.010);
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

  // DED top right of the ICP, under the shroud above the right MFD (refs 12/16:
  // the green data-entry display is the top-right item of the panel).
  const dedTex = canvasTex(256, 96, drawDED);
  const DED_X = 0.160;
  {
    // frame + mounting neck, static, in the root anodised batch (world coords)
    bAnod.box(0.098, 0.042, 0.014, DED_X, 0.969, -3.1725, -0.28, 0, 0);
    bDark.box(0.104, 0.046, 0.080, DED_X, 0.964, -3.215, -0.28, 0, 0);
    const ded = new THREE.Mesh(new THREE.PlaneGeometry(0.0857, 0.0318), screenMaterial(dedTex));
    ded.name = 'ded';
    ded.position.set(DED_X, 0.972, -3.165);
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
  eyebrowL.position.set(-EYEBROW_X, EYEBROW_Y, -3.165);
  eyebrowL.rotation.x = -0.30;
  eyebrowL.scale.set(EYEBROW_S, EYEBROW_S, 1); // keep the plate depth: the face stays proud of the mounting strip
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
  eyebrowR.position.set(EYEBROW_X, EYEBROW_Y, -3.165);
  eyebrowR.rotation.x = -0.30;
  eyebrowR.scale.set(EYEBROW_S, EYEBROW_S, 1); // keep the plate depth: the face stays proud of the mounting strip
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
  // Combiner 0.240 × 0.260 × 0.006 at (0, 1.24, −3.150), rot.x 0.14: tall
  // two-post WAR HUD frame on the deck; ~20° wide from the design eye.
  const hud = new THREE.Group();
  hud.name = 'hud';
  hud.position.set(0, 1.24, -3.150);
  hud.rotation.x = 0.14;
  group.add(hud);
  {
    const hw = 0.120;
    const hh = 0.130;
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
        color: 0x9fe8c0, transparent: true, opacity: 0.028,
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
      // slim posts from the deck up past the combiner, slightly toed in
      bStrut.cyl(0.0065, 0.0075, 0.360, 8, side * 0.137, -0.035, -0.004, 0, 0, side * 0.03);
      // feet on the HUD body
      bStrut.box(0.026, 0.012, 0.034, side * 0.139, -0.2085, -0.004);
      // slim clamp blocks holding the combiner edges to the posts
      for (const y of [-0.105, 0.105]) bStrut.box(0.020, 0.016, 0.012, side * 0.128, y, -0.003);
    }
    // top bow joining the posts
    bStrut.cyl(0.0060, 0.0060, 0.280, 8, 0, 0.144, -0.004, 0, 0, Math.PI / 2);
    bStrut.build(hud, 'hudFrame');
  }
  // HUD body: the dark optics housing standing on the deck under the raised
  // combiner (the ICP sits in front of it, as in the real jet).
  bAnod.box(0.250, 0.085, 0.170, 0, 1.085, -3.215, 0.10, 0, 0);
  bAnod.box(0.200, 0.020, 0.120, 0, 1.135, -3.205, 0.10, 0, 0);
  // collimator base + optical lens dish set into the glare shield
  {
    bAnod.box(0.16, 0.05, 0.16, 0, 0.992, -3.200);
    const lensMat = new THREE.MeshStandardMaterial({
      color: 0x0b2a18, roughness: 0.25, metalness: 0.2,
      emissive: 0x2f7a4a, emissiveIntensity: 0.75,
    });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.026, 20), lensMat);
    lens.name = 'hudLens';
    lens.position.set(0, 1.1470, -3.205);
    lens.rotation.x = -Math.PI / 2;
    group.add(lens);
    bMetal.torus(0.030, 0.004, 4, 14, 0, 1.1460, -3.205, -Math.PI / 2, 0, 0);
  }

  // ---- side consoles ------------------------------------------------------
  for (const side of [-1, 1]) {
    // console body |x| CON_IN..0.55 (its outboard part runs under the tub wall)
    bPanel.box(0.55 - CON_IN, 0.160, 1.40, side * (0.55 + CON_IN) / 2, 0.435, -2.45);
    // console top Dzus field at y = 0.515, CON_IN..WALL_IN
    bDark.box(WALL_IN - CON_IN - 0.006, 0.008, 1.36, side * CON_X, 0.519, -2.45);
  }

  // ---- inner sidewall / knee-bolster fairing ------------------------------
  // Continuous dark-grey wall on BOTH sides tying the console top (y = 0.515)
  // to the canopy sill rail (y = 0.792) and, through an angled cheek, to the
  // side of the MIP (|x| 0.35). Inboard face at |x| = 0.485: the gear and CMDS
  // panels bolt flat onto it, so nothing floats in front of daylight any more.
  const FAIRING_FACE = WALL_IN + 0.01;
  for (const side of [-1, 1]) {
    bDark.box(0.045, 0.300, 0.470, side * (FAIRING_FACE + 0.0225), 0.670, -2.985);
    // (The old pale transition cheek beside the MIP is replaced by the dark
    // hood side panels in cockpit/hood.js.)
  }

  // Right console: the front block of panels sits aft of the stick.
  const zR = (z) => (z < -2.76 ? z + 0.33 : z + 0.27);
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
      bLabels.add(atlasQuad(0.146, len, u0, v0, u1, v1), side * CON_X, 0.5235, (z0 + z1) / 2, -Math.PI / 2, 0, 0);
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
    // The stick stands at the front of the right console (beside the knee):
    // its pad comes first and the switch panels follow aft of it (zR).
    for (const [z0, z1] of rightPanels) {
      if (z0 === -2.79) place(1, -3.07, -2.88);
      else place(1, zR(z0 + 1e-6), zR(z1 - 1e-6));
    }
  }

  // ---- console switches: real rows per sub-panel (§8), not a grid ---------
  // Instance lists are filled first, then baked into three InstancedMeshes.
  const swToggles = [];
  const swKnobs = [];
  const swPush = [];
  const TOP = 0.526;
  // Every console control is remapped onto the console Dzus field (authored
  // |x| 0.355..0.522 -> CON_IN..WALL_IN less a 16 mm margin) so nothing can
  // float inboard of the console edge or inside the tub wall.
  const clampX = (x) => (x < 0 ? -1 : 1)
    * (CON_IN + 0.016 + ((Math.min(0.522, Math.max(0.355, Math.abs(x))) - 0.355) / 0.167) * (WALL_IN - CON_IN - 0.032));
  const T = (x, z, opts = {}) => {
    // wall-mounted toggles (rz set: gear / CMDS panels on the fairing) keep their x
    const px = opts.rz ? x : clampX(x);
    if (!opts.rz && x > 0) z = zR(z);
    swToggles.push([px, opts.y ?? TOP, z, opts.rx ?? 0, opts.ry ?? 0, opts.rz ?? 0, opts.s ?? 1]);
    if (opts.guard) {
      const rx = opts.rx ?? 0;
      swPush.push([px, (opts.y ?? TOP) + (rx ? 0 : 0.004), z + (rx ? 0.004 : 0), rx, 0, opts.rz ?? 0, 2.4, 0.7, 1.6, 0xb3352a]);
    }
  };
  const K = (x, z, cols = 1) => swKnobs.push([clampX(x), TOP - 0.002, x > 0 ? zR(z) : z, 0, 0, 0, cols]);
  const P = (x, z, hex = 0x2b2f2c) => swPush.push([clampX(x), TOP - 0.003, x > 0 ? zR(z) : z, 0, 0, 0, 1, 1, 1, hex]);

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
    T(-(FAIRING_FACE - 0.0014), -2.9484, { y: 0.6454 - i * 0.0203, rz: -Math.PI / 2, s: 0.85 });
  }
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      T(-(FAIRING_FACE - 0.0014), -2.8795 + c * 0.0345, { y: 0.6642 - r * 0.0307, rz: -Math.PI / 2, s: 0.85 });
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
    face.position.set(-(CON_IN - 0.0045), 0.470, -2.560);
    face.rotation.y = Math.PI / 2;
    group.add(face);
    bAnod.box(0.014, 0.212, 0.084, -(CON_IN + 0.0045), 0.470, -2.560);
    // vertical column of four switches, stems pointing inboard (+x)
    const bES = new GeoBatch(matSwitch);
    for (let i = 0; i < 4; i++) {
      const y = 0.518 - i * 0.038;
      bES.add(new THREE.CylinderGeometry(0.0045, 0.005, 0.003, 8), -(CON_IN - 0.0075), y, -2.560, 0, 0, -Math.PI / 2);
      bES.add(new THREE.CylinderGeometry(0.0013, 0.0016, 0.011, 6), -(CON_IN - 0.0125), y, -2.560, 0, 0, -Math.PI / 2);
    }
    bES.build(group, 'engineStartSwitches');
  }

  // ---- landing gear handle + gear panel + CMDS on the left aux console ---
  // The handle lives on the forward console top, ahead of the LG panel, so it
  // never stands in front of the panel legends. Wheel grip tops out at y ≈ 0.605.
  const gearHandle = new THREE.Group();
  gearHandle.name = 'gearHandle';
  gearHandle.position.set(-CON_X, 0.532, -3.05);
  group.add(gearHandle);
  {
    const bGH = new GeoBatch(matMetal);
    // stem + mounting bracket, wheel grip at the top (y ≈ 0.605)
    bGH.box(0.040, 0.018, 0.045, 0, 0, 0);
    bGH.cyl(0.0065, 0.0065, 0.060, 8, 0, 0.039, 0);
    bGH.build(gearHandle, 'gearStem');
    // wheel-shaped grip (0.070 dia) + red in-transit lamp in the handle top
    bWhite.cyl(0.035, 0.035, 0.016, 14, -CON_X, 0.605, -3.05, 0, 0, Math.PI / 2);
    bWhite.box(0.022, 0.070, 0.010, -CON_X, 0.605, -3.05);
    bWhite.box(0.022, 0.010, 0.060, -CON_X, 0.605, -3.05);
    const red = new THREE.Mesh(
      new THREE.CircleGeometry(0.009, 12),
      new THREE.MeshStandardMaterial({ color: 0x3a0d0a, emissive: 0xff3322, emissiveIntensity: 0.15, roughness: 0.4 }),
    );
    red.name = 'gearWarningLamp';
    red.position.set(-CON_X, 0.6412, -3.05);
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
    bAnod.torus(0.020, 0.005, 6, 18, -(CON_X - 0.04), 0.524, -2.480, -Math.PI / 2, 0, 0);
    bWhite.cyl(0.014, 0.014, 0.010, 12, -(CON_X - 0.04), 0.527, -2.480);
    const jettTex = canvasTex(128, 48, drawJettison);
    const jett = new THREE.Mesh(new THREE.PlaneGeometry(0.070, 0.026), screenMaterial(jettTex));
    jett.name = 'emergencyJettison';
    jett.position.set(-(CON_X - 0.04), 0.5215, -2.440);
    jett.rotation.x = -Math.PI / 2;
    group.add(jett);
  }

  // ---- throttle ------------------------------------------------------------
  const throttle = new THREE.Group();
  throttle.name = 'throttle';
  throttle.position.set(-CON_X, 0.545, THR_Z);
  throttle.rotation.x = 0.55;
  group.add(throttle);
  {
    // static pivot housing (the TQS grip rotates inside it)
    bDark.box(0.075, 0.045, 0.14, -CON_X, 0.566, THR_Z);
    bDark.box(0.045, 0.020, 0.05, -CON_X, 0.554, THR_Z - 0.055);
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
      const z = THR_Z - 0.140 + s * 0.250;
      const y = 0.5225 + Math.sin(Math.PI * s) * 0.010;
      const slope = (Math.cos(Math.PI * s) * Math.PI * 0.010) / 0.250;
      bG.box(0.014, 0.008, 0.030, -CON_X, y, z, Math.atan(slope), 0, 0);
    }
    bG.build(group, 'throttleGuide');
  }

  // ---- side-stick + armrest -------------------------------------------------
  const stick = new THREE.Group();
  stick.name = 'sidestick';
  stick.position.set(CON_X, 0.545, STICK_Z);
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
  bPanel.box(0.080, 0.050, 0.180, CON_X + 0.01, 0.560, STICK_Z + 0.150);
  bDark.box(0.076, 0.014, 0.170, CON_X + 0.01, 0.588, STICK_Z + 0.150);

  // ---- rudder pedals --------------------------------------------------------
  // both pedals ride one pivot group (they deflect together with yaw)
  const pedals = new THREE.Group();
  pedals.name = 'rudderPedals';
  pedals.position.set(0, 0.300, PEDAL_Z);
  group.add(pedals);
  {
    const bP = new GeoBatch(matMetal);
    for (const side of [-1, 1]) {
      const x = side * 0.172;
      bP.box(0.115, 0.032, 0.200, x, 0, 0, -0.5);
      bP.box(0.100, 0.020, 0.090, x, -0.030, 0.060);
    }
    bP.build(pedals, 'pedalFaces');
  }
  bMetal.cyl(0.014, 0.014, 0.36, 8, 0, 0.255, PEDAL_Z + 0.100, 0, 0, Math.PI / 2);

  // ---- ACES II ejection seat (30° recline, anchored to the pilot) ----------
  // The seat is placed from the design eye: the headrest pad is 0.28 m behind
  // and just below the eye (helmet + a little slack), the back runs down the
  // 30° recline to the pan, and the pan top is 0.72 m below the eye. That puts
  // the hips 0.10 m ahead of the eye and the knees under the MFDs (refs 12/16).
  const seat = new THREE.Group();
  seat.name = 'ejectionSeat';
  seat.position.set(0, 0.410, -2.810);
  group.add(seat);
  {
    const R = 0.524;
    // point s metres up the back's centre line, n metres proud of it (toward the pilot)
    const onBack = (sUp, n = 0) => [sUp * Math.cos(R) + n * Math.sin(R), 0.160 + sUp * Math.sin(R) - n * Math.cos(R)];
    bSeat.box(0.460, 0.110, 0.460, 0, 0, 0.030);
    let [y, z] = onBack(0.49);
    bSeat.box(0.440, 0.980, 0.110, 0, y, z, R);
    [y, z] = onBack(0.86, 0.03);
    bSeat.box(0.240, 0.220, 0.120, 0, y, z, R); // headrest
    for (const side of [-1, 1]) {
      [y, z] = onBack(0.30, 0.03);
      bSeat.box(0.060, 0.460, 0.150, side * 0.195, y, z, R, 0, side * -0.05);
    }
    // cushions
    bSeat.box(0.400, 0.070, 0.360, 0, 0.095, 0.050);
    bSeat.box(0.420, 0.045, 0.400, 0, 0.070, 0.040);
    [y, z] = onBack(0.40, 0.055);
    bSeat.box(0.380, 0.620, 0.045, 0, y, z, R);
    // harness risers over the shoulders
    [y, z] = onBack(0.52, 0.085);
    bHarness.box(0.055, 0.550, 0.025, -0.130, y, z, R);
    bHarness.box(0.055, 0.550, 0.025, 0.130, y, z, R);
    [y, z] = onBack(0.72, 0.07);
    bHarness.box(0.340, 0.060, 0.055, 0, y, z, R);
    // drogue-chute container on top of the headbox (no canopy breakers)
    [y, z] = onBack(1.01, 0.02);
    bSeat.box(0.200, 0.090, 0.180, 0, y, z, R);
  }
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
    ejHandle.position.set(0, 0.060, -0.215);
    seat.add(ejHandle);
    // yellow/black striping on the loop
    const stripe = new GeoBatch(matStripe);
    stripe.add(new THREE.PlaneGeometry(0.030, 0.012), 0, 0.064, -0.180, -Math.PI / 2, 0, 0);
    stripe.build(seat, 'ejectionHandleStripes');
  }

  // ---- first-person pilot legs, kneeboard, forearms, gloves ----------------
  const firstPersonBody = new THREE.Group();
  firstPersonBody.name = 'firstPersonBody';
  firstPersonBody.visible = false;
  group.add(firstPersonBody);

  const bLegs = new GeoBatch(matSuit);
  const bBoots = new GeoBatch(matBlack);
  // Rounded limb segment (capsule) from point a to point b.
  const limb = (batch, a, b, r, sx = 1) => {
    const A = new THREE.Vector3(...a);
    const B = new THREE.Vector3(...b);
    const dir = new THREE.Vector3().subVectors(B, A);
    const len = Math.max(0.001, dir.length() - 2 * r);
    const g = new THREE.CapsuleGeometry(r, len, 4, 12);
    g.scale(sx, 1, 1);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    g.applyMatrix4(new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
    batch.parts.push(g.index ? g.toNonIndexed() : g);
  };
  // Seated from the eye down: hips on the pan 0.10 m ahead of the eye, thighs
  // level along the pan, knees just under the MFD bezels either side of the
  // centre pedestal, shins dropping forward under the panel to the pedals.
  for (const side of [-1, 1]) {
    const x = side * 0.140;
    const hip = [x, 0.590, -2.660];
    const knee = [side * 0.185, 0.585, -3.070];
    const ankle = [side * 0.172, 0.335, -3.430];
    // thigh (slightly flattened), knee cap, shin
    limb(bLegs, hip, knee, 0.078, 1.12);
    limb(bLegs, knee, ankle, 0.060);
    bLegs.sphere(0.066, knee[0], knee[1] + 0.004, knee[2] - 0.004, 14, 10);
    // CSU-13 G-suit bladders over thigh and calf, with lacing straps
    limb(bLegs, [x + side * 0.012, 0.602, -2.740], [side * 0.182, 0.600, -2.990], 0.084, 1.05);
    limb(bLegs, [side * 0.183, 0.520, -3.150], [side * 0.176, 0.400, -3.350], 0.064);
    for (const t of [0.25, 0.55, 0.85]) {
      const zz = hip[2] + (knee[2] - hip[2]) * t;
      bBoots.torus(0.086, 0.006, 4, 16, x + side * 0.045 * t, 0.594, zz, Math.PI / 2, 0, 0);
    }
    // flight boots on the pedals
    limb(bBoots, [side * 0.172, 0.335, -3.415], [side * 0.172, 0.300, -3.545], 0.048, 1.15);
  }
  // abdomen / lap between the thighs (kept low: 0.30 m clear of the eye)
  limb(bLegs, [0, 0.620, -2.640], [0, 0.840, -2.520], 0.150, 1.15);
  bBoots.build(firstPersonBody, 'pilotBoots');
  bLegs.build(firstPersonBody, 'pilotLegs');

  const bKB = new GeoBatch(matBlack);
  bKB.box(0.115, 0.012, 0.155, -0.170, 0.676, -2.900, 0, 0, -0.06);
  bKB.build(firstPersonBody, 'kneeboard');

  // upper arms from the shoulders to the elbows, left forearm to the TQS
  // throttle, right forearm to the stick (all four share one merged mesh)
  const Y_UP = new THREE.Vector3(0, 1, 0);
  {
    const bArms = new GeoBatch(matSuit);
    const arms = [
      [new THREE.Vector3(-0.235, 0.960, -2.440), new THREE.Vector3(-0.335, 0.690, -2.560), 0.056],
      [new THREE.Vector3(0.235, 0.960, -2.440), new THREE.Vector3(0.335, 0.690, -2.560), 0.056],
      [new THREE.Vector3(-0.335, 0.690, -2.560), new THREE.Vector3(-CON_X, 0.640, THR_Z + 0.030), 0.048],
      [new THREE.Vector3(0.335, 0.690, -2.560), new THREE.Vector3(CON_X, 0.700, STICK_Z + 0.005), 0.046],
    ];
    for (const [from, to, radius] of arms) {
      const dir = new THREE.Vector3().subVectors(to, from);
      const len = dir.length();
      const g = new THREE.CylinderGeometry(radius * 0.82, radius, len, 8);
      const q = new THREE.Quaternion().setFromUnitVectors(Y_UP, dir.clone().normalize());
      const mid = from.clone().addScaledVector(dir, 0.5);
      g.applyMatrix4(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
      bArms.parts.push(g.index ? g.toNonIndexed() : g);
    }
    bArms.build(firstPersonBody, 'pilotArms');
  }

  // Nomex gloved hands: children of the control groups so they ride the
  // throttle and the force-sensing stick exactly.
  function makeGlove(gripX, gripY, gripZ, yaw) {
    const b = new GeoBatch(matGlove);
    // Rounded palm wrapped around the grip, four curled fingers, thumb on top.
    const pc = new THREE.CapsuleGeometry(0.030, 0.030, 4, 10);
    pc.scale(1.15, 1, 1.25);
    b.add(pc, 0, 0, 0.004);
    for (let i = 0; i < 4; i++) {
      b.add(new THREE.CapsuleGeometry(0.0085, 0.030, 3, 8), -0.026 + i * 0.0175, -0.010 - Math.abs(i - 1.5) * 0.004, -0.040, -0.55, 0, 0);
    }
    b.add(new THREE.CapsuleGeometry(0.0095, 0.032, 3, 8), 0.033, 0.016, -0.014, 0.4, 0, 0.9);
    // cuff
    b.add(new THREE.CylinderGeometry(0.036, 0.040, 0.030, 12), 0, -0.006, 0.050, Math.PI / 2 - 0.3, 0, 0);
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
  const light = new THREE.PointLight(0xf2f6ee, 2.2, 5.0, 2);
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
    pedals.position.z = PEDAL_Z + yaw * 0.015;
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
    // Backlighting stays a soft glow: a night cockpit is dark, not grey.
    matPanel.emissiveIntensity = ind.panelEmissive * 0.45;
    matDark.emissiveIntensity = ind.panelEmissive * 0.40;
    matLight.emissiveIntensity = ind.panelEmissive * 0.45;
    matGlare.emissiveIntensity = ind.panelEmissive * 0.55;
    // Flood/fill lights are for night; by day they only lift the shadows a
    // touch (a full-strength point light washed the panel out blue-white).
    light.intensity = ind.floodIntensity * (0.12 + 0.23 * indEnv.night);
    fill.intensity = 0.35 * indEnv.night;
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
    // Canopy glass (f16/materials.js): what the glass adds (sheen, scratches,
    // haze) follows the daylight, and the scratches flare toward the sun.
    canopyGlassEnv.uLight.value = (0.03 + 0.97 * dayT) * (1 - ov * 0.45);
    canopyGlassEnv.uSun.value = dayT * (1 - ov);
    {
      const sd = e.sunDir;
      if (sd && typeof sd.x === 'number' && typeof sd.y === 'number' && typeof sd.z === 'number'
        && sd.x * sd.x + sd.y * sd.y + sd.z * sd.z > 1e-6) {
        canopyGlassEnv.uSunDir.value.set(sd.x, sd.y, sd.z).normalize();
      }
    }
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