// External stores on the F-16C (station layout in ./stations.js):
//   1/9 + 2/8  AIM-9X Sidewinder on LAU-129 rails (wingtip + outboard pylon)
//   3/7        TER-9A racks, 3 × Mk-82 LDGP each
//   4/6        370-gal drop tanks on swept pylons
//   5          twin-rail centreline adapter carrying 2 × BFFG-9000
//   5L / 5R    AN/ASQ-213 HTS (left) and AN/AAQ-33 Sniper ATP (right)
//
// Every expendable store is ONE mesh (multi-material groups) so it can be
// hidden the moment the round leaves the jet: updateStores() maps the live
// ammo counts (flight.loadout = { aim9, mk82, bffg, tanks }) onto the stations
// in the same order combat/weapons.js releases them. Tanks show only when
// loadout.tanks === true. Without a loadout (wingman) the counts show the full
// combat load and no tanks.
import * as THREE from 'three';
import { createAirfoilSurface, loftRings, mergeParts, part } from './geometry.js';
import { STATIONS, TER_SLOTS, MK82_Z, BFFG_Y, BFFG_Z, BFFG_PYLON_Z, WING_DZ, AIM2_DZ } from './stations.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// Primitive builders (all along +Z, nose at z = 0)
// ---------------------------------------------------------------------------

/** Lathe a radius profile [[z, r], ...] (z increasing) into a body of revolution along +Z. */
function latheZ(profile, segments = 20) {
  const pts = profile.map(([z, r]) => new THREE.Vector2(Math.max(r, 1e-4), z));
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.rotateX(Math.PI / 2); // lathe axis +Y -> +Z
  geo.computeVertexNormals();
  return geo;
}

/** Thin ring band (short cylinder) of radius r from z0 to z1. */
function band(r, z0, z1, segments = 20) {
  return latheZ([[z0, r], [z1, r]], segments);
}

/**
 * Trapezoidal fin in the XZ plane (span along +X from radius r0), thickness t.
 * Root runs rootLE..rootTE in z, tip tipLE..tipTE at radius r0 + span.
 */
function finGeo(r0, span, rootLE, rootTE, tipLE, tipTE, t) {
  const s = new THREE.Shape();
  s.moveTo(r0, rootLE);
  s.lineTo(r0 + span, tipLE);
  s.lineTo(r0 + span, tipTE);
  s.lineTo(r0, rootTE);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false });
  g.translate(0, 0, -t / 2);
  g.rotateX(Math.PI / 2); // shape Y (axial) -> +Z, thickness -> Y
  // rotateX(+90°): (x, y, z) -> (x, -z, y), so shape y (axial) becomes +Z.
  g.computeVertexNormals();
  return g;
}

/** Four fins around the axis, starting at angle a0. */
function finCross(parts, geo, mat, a0 = Math.PI / 4) {
  for (let k = 0; k < 4; k++) parts.push(part(geo, mat, 0, 0, 0, 0, 0, a0 + k * (Math.PI / 2)));
}

// ---------------------------------------------------------------------------
// Store meshes
// ---------------------------------------------------------------------------

/** AIM-9X Block II: 3.02 m, Ø 127 mm, tiny fixed forward fins, clipped-tip tail fins. */
function buildAim9x(S) {
  const parts = [];
  const r = 0.0635;
  const dome = new THREE.SphereGeometry(r * 0.98, 16, 8, 0, TAU, 0, Math.PI / 2);
  dome.rotateX(-Math.PI / 2); // pole -> -Z
  parts.push(part(dome, S.seeker, 0, 0, r));
  parts.push({ geo: latheZ([[r, r * 0.97], [r + 0.04, r], [2.96, r], [3.02, r * 0.86]], 18), mat: S.missile });
  // Closed tail: dark motor-nozzle recess + end cap (same approach as the MK-82),
  // so the aft end is never an open tube (I-C61 zl9).
  parts.push({
    geo: latheZ([[3.02, r * 0.86], [3.02, r * 0.62], [2.95, r * 0.5], [2.95, 0.0]], 18),
    mat: S.nozzle,
  });
  parts.push({ geo: band(r * 1.012, 0.58, 0.66, 18), mat: S.yellow }); // live warhead
  parts.push({ geo: band(r * 1.012, 1.02, 1.10, 18), mat: S.brown }); // live rocket motor
  parts.push({ geo: band(r * 1.004, 2.96, 3.02, 18), mat: S.nozzle });
  // Canards and tail fins use the double-sided fin material so they read solid
  // from every angle (I-C61: single-sided fins vanished when seen from behind).
  finCross(parts, finGeo(r * 0.9, 0.05, 0.30, 0.62, 0.50, 0.62, 0.006), S.missileFin);
  finCross(parts, finGeo(r * 0.9, 0.162, 2.66, 3.00, 2.84, 2.98, 0.007), S.missileFin);
  // Launch hangers on the top (toward the rail).
  const lug = new THREE.BoxGeometry(0.03, 0.03, 0.08);
  for (const z of [0.9, 1.7, 2.5]) parts.push(part(lug, S.missile, 0, r + 0.01, z));
  return mergeParts(parts, '');
}

/** Mk-82 LDGP 500 lb: 2.21 m, Ø 273 mm, conical fin assembly. */
function buildMk82(S) {
  const parts = [];
  const r = 0.1365;
  // Closed body of revolution: the profile starts and ends on the axis (r = 0),
  // so the nose and tail are capped rather than open tubes.
  parts.push({
    geo: latheZ([
      [0.0, 0.0], [0.012, 0.03], [0.03, 0.05], [0.12, 0.062], [0.30, 0.103], [0.50, 0.128], [0.72, r],
      [1.55, r], [1.75, 0.118], [1.95, 0.088], [2.08, 0.078], [2.21, 0.072], [2.21, 0.0],
    ], 18),
    mat: S.olive,
  });
  parts.push({ geo: latheZ([[0.0, 0.0], [0.012, 0.016], [0.05, 0.03]], 10), mat: S.fuze });
  parts.push({ geo: band(0.110, 0.36, 0.42, 18), mat: S.yellow }); // HE band
  parts.push({ geo: band(0.1375, 0.90, 0.93, 18), mat: S.yellow });
  // Fins root deep inside the tail cone (r0 0.04) so they are welded to the body.
  finCross(parts, finGeo(0.04, 0.165, 1.78, 2.20, 2.02, 2.21, 0.006), S.olive);
  // Suspension lugs (14 in spacing).
  const lug = new THREE.BoxGeometry(0.035, 0.03, 0.06);
  parts.push(part(lug, S.fuze, 0, r + 0.012, 0.95));
  parts.push(part(lug, S.fuze, 0, r + 0.012, 1.31));
  return mergeParts(parts, '');
}

/**
 * BFFG-9000 "Big Falcon Gun" mega-ordnance (fictional): gunmetal body with a
 * plasma emitter lens, three cyan containment rings, hazard band and a ring
 * tail. 3.3 m, Ø 340 mm.
 */
function buildBffg(S) {
  const parts = [];
  const r = 0.17;
  parts.push({
    geo: latheZ([
      [0.06, 0.05], [0.14, 0.085], [0.35, 0.128], [0.62, 0.158], [0.90, r],
      [2.70, r], [2.95, 0.14], [3.12, 0.118],
    ], 24),
    mat: S.gun,
  });
  const lens = new THREE.SphereGeometry(0.052, 14, 8, 0, TAU, 0, Math.PI / 2);
  lens.rotateX(-Math.PI / 2);
  parts.push(part(lens, S.glow, 0, 0, 0.065));
  parts.push({ geo: band(0.088, 0.13, 0.17, 20), mat: S.glow }); // emitter collar
  for (const z of [1.02, 1.32, 1.62]) parts.push({ geo: band(r * 1.015, z, z + 0.05, 24), mat: S.glow });
  for (const [z0, z1, m] of [[2.02, 2.09, S.yellow], [2.09, 2.16, S.black], [2.16, 2.23, S.yellow], [2.23, 2.30, S.black]]) {
    parts.push({ geo: band(r * 1.012, z0, z1, 24), mat: m });
  }
  // Exhaust bell + glowing throat.
  parts.push({ geo: latheZ([[3.10, 0.118], [3.30, 0.098]], 20), mat: S.black });
  const throat = new THREE.CircleGeometry(0.085, 18);
  parts.push(part(throat, S.glow, 0, 0, 3.24));
  // Strakes along the body.
  finCross(parts, finGeo(r * 0.95, 0.045, 1.80, 2.65, 2.0, 2.65, 0.008), S.gun);
  // Ring tail: 4 swept fins carrying a short shroud.
  finCross(parts, finGeo(0.13, 0.115, 2.80, 3.12, 2.92, 3.10, 0.010), S.gun);
  parts.push({ geo: latheZ([[2.90, 0.236], [3.12, 0.236]], 28), mat: S.gun });
  parts.push({ geo: latheZ([[2.90, 0.244], [3.12, 0.244]], 28), mat: S.gun });
  parts.push({ geo: band(0.246, 3.00, 3.03, 28), mat: S.glow });
  return mergeParts(parts, '');
}

/** AN/AAQ-33 Sniper ATP (2.39 m, Ø 300 mm) with segmented articulating head. */
function buildSniper(S) {
  const parts = [];
  const r = 0.15;
  parts.push({ geo: latheZ([[0.42, r * 0.96], [0.48, r], [2.18, r], [2.32, 0.11], [2.39, 0.05]], 22), mat: S.pod });
  const head = new THREE.SphereGeometry(r * 0.97, 22, 12, 0, TAU, 0, Math.PI / 2);
  head.rotateX(-Math.PI / 2);
  parts.push(part(head, S.podDark, 0, 0, 0.42, 0, 0, 0, 1, 1, 2.3));
  parts.push({ geo: band(r * 1.01, 0.40, 0.46, 22), mat: S.podDark });
  // Faceted sensor window looking forward-down.
  const win = new THREE.CircleGeometry(0.075, 16);
  parts.push(part(win, S.podGlass, 0, -0.07, 0.12, Math.PI * 0.80, 0, 0));
  parts.push({ geo: band(r * 1.008, 1.30, 1.33, 22), mat: S.podDark });
  return mergeParts(parts, 'sniperPod');
}

/** AN/ASQ-213 HARM Targeting System pod (1.45 m, Ø 200 mm). */
function buildHts(S) {
  const parts = [];
  const r = 0.10;
  parts.push({ geo: latheZ([[0.0, 0.02], [0.08, 0.06], [0.25, 0.092], [0.40, r], [1.32, r], [1.45, 0.06]], 18), mat: S.pod });
  parts.push({ geo: latheZ([[0.0, 0.0], [0.02, 0.026], [0.10, 0.068], [0.24, 0.093]], 18), mat: S.podDark });
  parts.push({ geo: band(r * 1.01, 0.80, 0.83, 18), mat: S.podDark });
  return mergeParts(parts, 'htsPod');
}

// ---------------------------------------------------------------------------

function storeMaterials() {
  const std = (color, roughness, metalness, extra = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  return {
    missile: std(0xc3c8cc, 0.42, 0.25),
    missileFin: std(0xc3c8cc, 0.42, 0.25, { side: THREE.DoubleSide }),
    seeker: std(0x1a2230, 0.05, 0.9, { emissive: 0x05080c }),
    yellow: std(0xd6a22c, 0.55, 0.1),
    brown: std(0x6b4a2a, 0.6, 0.1),
    nozzle: std(0x2a2c2e, 0.5, 0.7),
    olive: std(0x55603f, 0.72, 0.12),
    fuze: std(0x9aa0a4, 0.35, 0.85),
    gun: std(0x30363c, 0.32, 0.85, { side: THREE.DoubleSide }),
    black: std(0x141618, 0.6, 0.3),
    glow: new THREE.MeshStandardMaterial({
      color: 0x0c2a30, emissive: 0x5cf6ff, emissiveIntensity: 2.6, roughness: 0.2, metalness: 0.1,
    }),
    pod: std(0x8e979e, 0.5, 0.25),
    podDark: std(0x3a4046, 0.45, 0.35),
    podGlass: std(0x2b2410, 0.04, 0.95, { emissive: 0x0a0702 }),
  };
}

export function buildStores(group, M) {
  const { bodyMat, wingMatR, darkTrimMat, metalMat } = M;
  const S = storeMaterials();
  const aim9 = []; // index i is visible while ammo.AIM9 > i (wingtips first)
  const mk82 = [];
  const bffg = [];
  // Racks and tanks are grouped so a whole pylon+hardware set shows or hides
  // together. The holders carry no transform; updateStores() drives them.
  const tanks = [];     // per side: 370-gal tank + swept pylon + fins
  const terRacks = [];  // per side: TER-9A rack + pylon + braces
  const aim9Racks = []; // outboard underwing LAU-129 pylons/rails (2/8)
  const bffgRack = [];  // per side: inboard underwing BFFG pylon (L, R)
  const holder = (parent) => {
    const g = new THREE.Group();
    parent.add(g);
    return g;
  };

  const aim9Geo = buildAim9x(S);
  const mk82Geo = buildMk82(S);
  const bffgGeo = buildBffg(S);
  const place = (src, x, y, z, roll = 0) => {
    const m = new THREE.Mesh(src.geometry, src.material);
    m.position.set(x, y, z);
    m.rotation.z = roll;
    group.add(m);
    return m;
  };

  // ---- 1/9 wingtip AIM-9X (fired first: right, then left) ----------------
  const tip = { R: null, L: null };
  for (const side of [-1, 1]) {
    const sfx = side > 0 ? 'R' : 'L';
    tip[sfx] = place(aim9Geo, side * (STATIONS.tipX + 0.02), -0.105, 0.55 + WING_DZ);
    tip[sfx].name = 'aim9_wingtip_' + sfx; // part name for the hangar annotator
  }

  // ---- 2/8 outboard pylon + LAU-129 + AIM-9X ------------------------------
  const mid = { R: null, L: null };
  const aim9Rack = holder(group);
  aim9Racks.push(aim9Rack);
  for (const side of [-1, 1]) {
    const x = side * STATIONS.aim2X;
    const pylon = new THREE.Mesh(createAirfoilSurface({
      rootLE: [0, 0.0, 1.40], rootTE: [0, 0.0, 2.75],
      tipLE: [0, -0.30, 1.52], tipTE: [0, -0.30, 2.62],
      rootThick: 0.07, tipThick: 0.06, normalAxis: 'x', camber: 0,
    }), bodyMat);
    pylon.position.set(x, 0, AIM2_DZ);
    pylon.name = 'pylon_aim9_' + (side > 0 ? 'R' : 'L');
    aim9Rack.add(pylon);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.07, 1.72), darkTrimMat);
    rail.position.set(x, -0.335, 2.10 + AIM2_DZ);
    aim9Rack.add(rail);
    const railNose = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.16, 8), metalMat);
    railNose.rotation.x = -Math.PI / 2;
    railNose.position.set(x, -0.335, 1.16 + AIM2_DZ);
    aim9Rack.add(railNose);
    const sfx = side > 0 ? 'R' : 'L';
    mid[sfx] = place(aim9Geo, x, -0.44, 0.55 + AIM2_DZ);
    mid[sfx].name = 'aim9_outboard_' + sfx;
  }
  // Fire order (sides alternate R, L, … from a full load): 4th round = right
  // outboard, 3rd = left outboard, 2nd = right wingtip, 1st = left wingtip.
  // So a 2 × AIM-9 load shows the two wingtip rounds (see stations.js).
  aim9.push(tip.L, tip.R, mid.L, mid.R);

  // ---- 3/7 TER-9A with 3 × Mk-82 ----------------------------------------
  const ter = { R: {}, L: {} };
  for (const side of [-1, 1]) {
    const x = side * STATIONS.terX;
    const rackSet = holder(group);
    terRacks.push(rackSet);
    const pylon = new THREE.Mesh(createAirfoilSurface({
      rootLE: [0, 0.0, 0.85], rootTE: [0, 0.0, 2.55],
      tipLE: [0, -0.30, 0.98], tipTE: [0, -0.30, 2.40],
      rootThick: 0.10, tipThick: 0.085, normalAxis: 'x', camber: 0,
    }), bodyMat);
    pylon.position.set(x, 0, WING_DZ);
    pylon.name = 'pylon_ter_' + (side > 0 ? 'R' : 'L');
    rackSet.add(pylon);
    const rack = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.13, 1.42), darkTrimMat);
    rack.position.set(x, -0.37, 1.66 + WING_DZ);
    rack.name = 'ter_rack_' + (side > 0 ? 'R' : 'L');
    rackSet.add(rack);
    const rackNose = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.12, 0.22, 4, 1), darkTrimMat);
    rackNose.rotation.set(-Math.PI / 2, Math.PI / 4, 0);
    rackNose.scale.set(1, 1, 0.55);
    rackNose.position.set(x, -0.37, 0.84 + WING_DZ);
    rackSet.add(rackNose);
    // Sway-brace pads.
    for (const dz of [-0.42, 0.42]) {
      const brace = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.03, 0.05), metalMat);
      brace.position.set(x, -0.44, MK82_Z - 0.2 + dz * 0.5);
      rackSet.add(brace);
    }
    const k = side > 0 ? 'R' : 'L';
    for (const [slot, s] of Object.entries(TER_SLOTS)) {
      ter[k][slot] = place(mk82Geo, x + side * s.dx, s.y, MK82_Z - 1.105, side * s.roll);
    }
  }
  // weapons.js: R/L outboard, R/L inboard, R/L bottom — hide in that order.
  mk82.push(ter.L.bottom, ter.R.bottom, ter.L.inboard, ter.R.inboard, ter.L.outboard, ter.R.outboard);

  // ---- 4/6 370-gal tanks on sculpted swept pylons -------------------------
  for (const side of [-1, 1]) {
    const tankSet = holder(group);
    tanks.push(tankSet);
    const pylon = new THREE.Mesh(createAirfoilSurface({
      rootLE: [0, 0.03, -0.90], rootTE: [0, 0.03, 0.92],
      tipLE: [0, -0.46, -0.74], tipTE: [0, -0.46, 0.80],
      rootThick: 0.105, tipThick: 0.075, normalAxis: 'x', camber: 0,
    }), bodyMat);
    const TANK_Z = 0.95 + WING_DZ;
    pylon.position.set(side * STATIONS.tankX, 0.0, TANK_Z + 0.35);
    pylon.name = 'pylon_tank_' + (side > 0 ? 'R' : 'L');
    tankSet.add(pylon);
    const tankRings = [
      { z: -2.15, rx: 0.015, ry: 0.015, y: 0 },
      { z: -2.02, rx: 0.065, ry: 0.065, y: 0 },
      { z: -1.86, rx: 0.120, ry: 0.120, y: 0 },
      { z: -1.66, rx: 0.172, ry: 0.172, y: 0 },
      { z: -1.45, rx: 0.215, ry: 0.215, y: 0 },
      { z: -1.20, rx: 0.244, ry: 0.244, y: 0 },
      { z: -1.00, rx: 0.258, ry: 0.258, y: 0 },
      { z: 1.55, rx: 0.258, ry: 0.258, y: 0 },
      { z: 1.85, rx: 0.236, ry: 0.236, y: 0 },
      { z: 2.10, rx: 0.196, ry: 0.196, y: 0 },
      { z: 2.38, rx: 0.070, ry: 0.070, y: 0 },
      { z: 2.50, rx: 0.016, ry: 0.016, y: 0 },
    ];
    const tank = new THREE.Mesh(loftRings(tankRings, 24, { capStart: true, capEnd: true }), wingMatR);
    tank.position.set(side * STATIONS.tankX, -0.700, TANK_Z);
    tank.name = 'tank_' + (side > 0 ? 'R' : 'L');
    tankSet.add(tank);
    for (const vert of [0, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(vert ? 0.022 : 0.62, vert ? 0.30 : 0.022, 0.34), wingMatR);
      fin.position.set(side * STATIONS.tankX, -0.700, TANK_Z + 2.02);
      tankSet.add(fin);
    }
  }

  // ---- 5 one BFFG-9000 per wing on an inboard underwing pylon -------------
  // Pylon top meets the wing (y 0.02) and its tip runs down into the round's
  // top (BFFG_Y + 0.17 = -0.31) by 0.09, so there is no gap. Each pylon and its
  // round share one rack holder: rack i shows with bffg[i] (L first, then R).
  // The pylon is FIXED at its wing station (root z 0.40..2.60, foot z
  // 0.75..2.30); only the round slides 0.66 m forward on it (I-C59 8qj), so its
  // nose (z -0.06) leads the pylon foot by 0.81 m.
  for (const side of [-1, 1]) {
    const sfx = side > 0 ? 'R' : 'L';
    const rack = holder(group);
    bffgRack.push(rack);
    const pylon = new THREE.Mesh(createAirfoilSurface({
      rootLE: [0, 0.0, 0.10], rootTE: [0, 0.0, 2.30],
      tipLE: [0, -0.40, 0.45], tipTE: [0, -0.40, 2.00],
      rootThick: 0.09, tipThick: 0.08, normalAxis: 'x', camber: 0,
    }), bodyMat);
    pylon.position.set(side * STATIONS.bffgX, 0, BFFG_PYLON_Z);
    pylon.name = 'pylon_bffg_' + sfx;
    rack.add(pylon);
    const round = place(bffgGeo, side * STATIONS.bffgX, BFFG_Y, BFFG_Z);
    round.name = 'bffg_' + sfx;
    bffg.push(round);
  }
  // bffg[0] = left, bffg[1] = right: a 1 × BFFG load shows the left round.

  // ---- 5L HTS / 5R Sniper on the intake shoulders --------------------------
  {
    const sniper = buildSniper(S);
    sniper.position.set(0.60, -0.80, -2.72);
    sniper.name = 'sniper_pod_R';
    group.add(sniper);
    const hts = buildHts(S);
    hts.position.set(-0.56, -0.76, -2.62);
    hts.name = 'hts_pod_L';
    group.add(hts);
    for (const [x, y, z, len] of [[0.50, -0.70, -1.55, 1.1], [-0.48, -0.68, -1.90, 0.8]]) {
      const adapter = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.12, len), darkTrimMat);
      adapter.position.set(x, y, z);
      adapter.rotation.z = x > 0 ? 0.6 : -0.6;
      group.add(adapter);
    }
  }

  return {
    stores: { aim9, mk82, bffg, tanks, terRacks, aim9Racks, bffgRack },
    storeMaterials: S,
  };
}

/**
 * Show exactly the stores still on the jet. Missing counts = full combat load
 * (wingman / menu without telemetry); a missing `tanks` flag = no tanks.
 * Racks/pylons hide when nothing hangs on them; the wingtip AIM-9 rails are
 * part of the airframe and never hide. Allocation-free (runs every frame).
 */
export function updateStores(ud, loadout) {
  const st = ud.stores;
  if (!st) return;
  const n = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : max);
  const a = n(loadout?.aim9, 4);
  const m = n(loadout?.mk82, 6);
  const b = n(loadout?.bffg, 2);
  const tanks = loadout?.tanks === true;
  for (let i = 0; i < st.aim9.length; i++) st.aim9[i].visible = i < a;
  for (let i = 0; i < st.mk82.length; i++) st.mk82[i].visible = i < m;
  for (let i = 0; i < st.bffg.length; i++) st.bffg[i].visible = i < b;
  for (let i = 0; i < st.tanks.length; i++) st.tanks[i].visible = tanks;
  for (let i = 0; i < st.terRacks.length; i++) st.terRacks[i].visible = m > 0;
  for (let i = 0; i < st.aim9Racks.length; i++) st.aim9Racks[i].visible = a > 2;
  for (let i = 0; i < st.bffgRack.length; i++) st.bffgRack[i].visible = b > i;
}

const ROUND_LENGTH = { AIM9: 3.02, MK82: 2.21, BFFG: 3.30 };

/**
 * Free-flight mesh for a released round, identical to the store on the jet.
 * Nose points +Z (combat/weapons.js aligns +Z with the velocity) and the
 * round is centred on its origin. Fresh materials/geometry per call because
 * the weapon system disposes them when the round dies.
 */
export function createRoundMesh(type) {
  const build = type === 'AIM9' ? buildAim9x : type === 'MK82' ? buildMk82 : type === 'BFFG' ? buildBffg : null;
  if (!build) return null;
  const mesh = build(storeMaterials());
  mesh.rotation.y = Math.PI; // nose -Z -> +Z
  mesh.position.z = ROUND_LENGTH[type] / 2;
  mesh.castShadow = true;
  const group = new THREE.Group();
  group.name = `round-${type}`;
  group.add(mesh);
  return group;
}
