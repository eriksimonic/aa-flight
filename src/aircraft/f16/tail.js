// Vertical fin, rudder, parabrake fairing, tail booms, ventral fins, hook and
// split speedbrakes.
import * as THREE from 'three';
import { createAirfoilSurface, createAirfoilPanels, hingeStripGeometry, loftRings } from './geometry.js';
import { FIN, DORSAL_FILLET } from './constants.js';

/**
 * One speedbrake paddle: a 2 cm crescent (radius 0.17..0.19 about the boom
 * axis) spanning the outboard quadrant above (vert = 1) or below (-1) the
 * boom, extruded 0.82 m aft and tapering with the boom.
 */
function speedbrakeGeometry(side, vert) {
  const a0 = vert > 0 ? -0.15 : -1.75;
  const a1 = vert > 0 ? 1.75 : 0.15;
  const s = new THREE.Shape();
  const N = 10;
  for (let i = 0; i <= N; i++) {
    const a = a0 + (a1 - a0) * (i / N);
    const x = Math.cos(a) * 0.195 * side;
    const y = Math.sin(a) * 0.235;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  for (let i = N; i >= 0; i--) {
    const a = a0 + (a1 - a0) * (i / N);
    s.lineTo(Math.cos(a) * 0.172 * side, Math.sin(a) * 0.212);
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.82, bevelEnabled: false, curveSegments: 1 });
  // Taper toward the trailing edge like the boom.
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const t = p.getZ(i) / 0.82;
    const k = 1 - 0.28 * t;
    p.setX(i, p.getX(i) * k);
    p.setY(i, p.getY(i) * k);
  }
  g.computeVertexNormals();
  return g;
}

export function buildTail(group, M, navLights) {
  const { bodyMat, darkTrimMat, metalMat } = M;
  // -------------------------------------------------------------------------
  // 6. Vertical tail fin (5.09 m total height), dorsal fillet, parabrake
  //    Both fin LE (~47°) and TE (~10°) sweep AFT.
  // -------------------------------------------------------------------------
  // Planform from the published tail (area 5.09 m2, AR 1.29, taper 0.44, LE
  // sweep 47.5 deg): above the fin-base fairing (y 0.95) the chord is 2.75 m,
  // the tip chord 1.17 m, and the tip trailing edge overhangs to z = 7.00.
  // The rudder is CARVED out of this surface (aft 30% of the chord between 13%
  // and 90% of the height): it is the fin's own aerofoil section, flush with
  // the skin, split from the fin by an 8 mm hinge gap with a dark filler strip.
  // The numbers live in constants.js (shared with the skin layout in textures.js).
  const FIN_HINGE_C = FIN.HINGE_C;
  const RUD_S0 = FIN.RUD_S0;
  const RUD_S1 = FIN.RUD_S1;
  const finRoot = { LE: [0, FIN.ROOT_Y, FIN.ROOT_LE_Z], TE: [0, FIN.ROOT_Y, FIN.ROOT_TE_Z] };
  const finTip = { LE: [0, FIN.TIP_Y, FIN.TIP_LE_Z], TE: [0, FIN.TIP_Y, FIN.TIP_TE_Z] };
  const finSurface = {
    rootLE: finRoot.LE, rootTE: finRoot.TE, tipLE: finTip.LE, tipTE: finTip.TE,
    rootThick: 0.18, tipThick: 0.06, normalAxis: 'x', camber: 0,
  };
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const finAt = (sp, c) => lerp3(lerp3(finRoot.LE, finTip.LE, sp), lerp3(finRoot.TE, finTip.TE, sp), c);
  const hingeRoot = finAt(RUD_S0, FIN_HINGE_C);
  const hingeTip = finAt(RUD_S1, FIN_HINGE_C);
  const fin = new THREE.Mesh(
    createAirfoilPanels(finSurface, [
      { s0: 0, s1: RUD_S0, cA: [0, 1], cB: [0, 1] },
      { s0: RUD_S0, s1: RUD_S1, cA: [0, FIN_HINGE_C], cB: [0, FIN_HINGE_C] },
      { s0: RUD_S1, s1: 1, cA: [0, 1], cB: [0, 1] },
    ]),
    bodyMat,
  );
  fin.name = 'tailFin';
  group.add(fin);
  // Dark filler in the hinge gap (fin centre plane) so the seam reads as a thin
  // line and never shows daylight.
  group.add(new THREE.Mesh(hingeStripGeometry(hingeRoot, hingeTip, [0, 0, 1], 0.03), darkTrimMat));

  // RWR / ECM tip cap reaching the published 5.09 m height (y = +3.53).
  const finCap = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.06, 1.17), darkTrimMat);
  finCap.position.set(0, 3.50, 6.415);
  group.add(finCap);
  const finCapTip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.028, 0.42), metalMat);
  finCapTip.position.set(0, 3.516, 5.98);
  group.add(finCapTip);

  // Iconic extended dorsal fin-root fillet blending into the spine.
  const dorsalFillet = new THREE.Mesh(
    createAirfoilSurface({
      rootLE: [0, DORSAL_FILLET.ROOT_Y, DORSAL_FILLET.ROOT_LE_Z],
      rootTE: [0, DORSAL_FILLET.ROOT_Y, DORSAL_FILLET.TE_Z],
      tipLE:  [0, DORSAL_FILLET.TIP_Y, DORSAL_FILLET.TIP_LE_Z],
      tipTE:  [0, DORSAL_FILLET.TIP_Y, DORSAL_FILLET.TE_Z],
      rootThick: 0.16,
      tipThick: 0.04,
      normalAxis: 'x',
      camber: 0,
    }),
    bodyMat,
  );
  group.add(dorsalFillet);

  // Block 50 tail-base / parabrake fairing with aft white nav light.
  const parabrake = new THREE.Mesh(
    loftRings([
      { z: 5.75, rx: 0.115, ry: 0.150, y: 0.700 },
      { z: 6.15, rx: 0.122, ry: 0.155, y: 0.700 },
      { z: 6.55, rx: 0.104, ry: 0.132, y: 0.700 },
      { z: 6.85, rx: 0.070, ry: 0.090, y: 0.700 },
    ], 14, { capStart: true, capEnd: true }),
    bodyMat,
  );
  group.add(parabrake);

  const tailBulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.035, 6, 5),
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
  );
  tailBulb.position.set(0, 0.700, 6.86);
  group.add(tailBulb);
  navLights.bulbs.push(tailBulb);

  // Top red anti-collision beacon on the tail base.
  const tailBeacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.036, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xff2418, toneMapped: false }),
  );
  tailBeacon.position.set(0, 0.858, 6.30);
  group.add(tailBeacon);
  navLights.bulbs.push(tailBeacon);

  // Rudder: the aft 30% of the fin's own aerofoil, carved out of the fin (see
  // above). Its pivot sits on the hinge line; the hinge axis is the line
  // itself, so yaw rotates the rudder about the seam with no gap opening.
  const rudderPivot = new THREE.Group();
  rudderPivot.name = 'rudder';
  rudderPivot.position.set(hingeRoot[0], hingeRoot[1], hingeRoot[2]);
  const rel = (p) => [p[0] - hingeRoot[0], p[1] - hingeRoot[1], p[2] - hingeRoot[2]];
  // 8 mm chordwise hinge gap and a few mm of clearance at the rudder's ends.
  const gapC = (sp) => FIN_HINGE_C + 0.008 / (finAt(sp, 1)[2] - finAt(sp, 0)[2]);
  const rs0 = RUD_S0 + 0.002;
  const rs1 = RUD_S1 - 0.002;
  const rudderMesh = new THREE.Mesh(
    createAirfoilPanels({ ...finSurface, origin: hingeRoot }, [
      { s0: rs0, s1: rs1, cA: [gapC(rs0), 1], cB: [gapC(rs1), 1] },
    ]),
    bodyMat,
  );
  rudderMesh.name = 'rudder';
  rudderPivot.add(rudderMesh);
  group.add(rudderPivot);
  // Unit hinge axis (root -> tip) in the group's local frame, used by f16.js.
  const hingeAxis = new THREE.Vector3(...rel(hingeTip)).normalize();
  rudderPivot.userData.hingeAxis = hingeAxis;


  // Twin sculpted aft tail-boom fairings flanking the engine bay.
  for (const side of [-1, 1]) {
    const boom = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), bodyMat);
    boom.scale.set(0.165, 0.300, 1.38);
    boom.position.set(side * 0.640, 0.120, 4.85);
    group.add(boom);
  }

  // -------------------------------------------------------------------------
  // 8. Canted ventral fins, split clam-shell speedbrakes and arrestor hook
  // -------------------------------------------------------------------------
  for (const side of [-1, 1]) {
    const vfPivot = new THREE.Group();
    // Pivot back at the original y -0.34 (tip depth restored, I-C51); the gap
    // to the belly is closed by running the ROOT up into the boom instead.
    vfPivot.position.set(side * 0.500, -0.340, 5.15);
    vfPivot.rotation.z = side * 0.279; // 16° outward cant
    vfPivot.name = 'ventral_fin_' + (side > 0 ? 'R' : 'L');
    const vf = new THREE.Mesh(
      createAirfoilSurface({
        rootLE: [0,  0.46, -1.10],
        rootTE: [0,  0.46,  0.77],
        tipLE:  [0, -0.50, -0.34],
        tipTE:  [0, -0.46,  0.62],
        rootThick: 0.055,
        tipThick: 0.025,
        normalAxis: 'x',
        camber: 0,
      }),
      bodyMat,
    );
    vfPivot.add(vf);
    group.add(vfPivot);
  }

  // Tucked centerline arrestor hook between the ventral fins.
  {
    const hookShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.032, 0.62, 8), metalMat);
    hookShaft.rotation.x = Math.PI / 2 - 0.30;
    hookShaft.position.set(0, -0.430, 5.72);
    group.add(hookShaft);
    const hookClaw = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.020, 6, 10, Math.PI), darkTrimMat);
    hookClaw.rotation.x = Math.PI / 2;
    hookClaw.position.set(0, -0.500, 6.03);
    group.add(hookClaw);
  }

  // Split clam-shell speedbrakes on the aft tail booms (top & bottom paddles).
  const speedbrakes = [];
  for (const side of [-1, 1]) {
    for (const vert of [-1, 1]) {
      const sbPivot = new THREE.Group();
      sbPivot.position.set(side * 0.600, 0.120 + vert * 0.18, 5.72);
      // Curved clam-shell paddle conforming to the boom (arc around its axis).
      const petal = new THREE.Mesh(speedbrakeGeometry(side, vert), bodyMat);
      petal.position.set(side * 0.04, -vert * 0.18, -0.30);
      sbPivot.add(petal);
      group.add(sbPivot);
      speedbrakes.push({ side, vert, pivot: sbPivot });
    }
  }
  return { rudderPivot, speedbrakes };
}
