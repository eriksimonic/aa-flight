// Vertical fin, rudder, parabrake fairing, tail booms, ventral fins, hook and
// split speedbrakes.
import * as THREE from 'three';
import { createAirfoilSurface, loftRings } from './geometry.js';

export function buildTail(group, M, navLights) {
  const { bodyMat, darkTrimMat, metalMat } = M;
  // -------------------------------------------------------------------------
  // 6. Vertical tail fin (5.09 m total height), dorsal fillet, parabrake
  //    Both fin LE (~47°) and TE (~10°) sweep AFT.
  // -------------------------------------------------------------------------
  const fin = new THREE.Mesh(
    createAirfoilSurface({
      rootLE: [0, 0.56, 2.05],
      rootTE: [0, 0.56, 5.95],
      tipLE:  [0, 3.50, 4.85],
      tipTE:  [0, 3.50, 6.15],
      rootThick: 0.18,
      tipThick: 0.06,
      normalAxis: 'x',
      camber: 0,
    }),
    bodyMat,
  );
  fin.name = 'tailFin';
  group.add(fin);

  // RWR / ECM tip cap reaching the published 5.09 m height (y = +3.53).
  const finCap = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.06, 1.10), darkTrimMat);
  finCap.position.set(0, 3.50, 5.50);
  group.add(finCap);
  const finCapTip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.028, 0.42), metalMat);
  finCapTip.position.set(0, 3.516, 5.02);
  group.add(finCapTip);

  // Iconic extended dorsal fin-root fillet blending into the spine.
  const dorsalFillet = new THREE.Mesh(
    createAirfoilSurface({
      rootLE: [0, 0.585, 1.42],
      rootTE: [0, 0.585, 3.55],
      tipLE:  [0, 0.985, 2.42],
      tipTE:  [0, 0.985, 3.55],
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

  // Aft-swept pivoting rudder, flush with the fin's +10° TE slope.
  const rudderPivot = new THREE.Group();
  rudderPivot.position.set(0, 0, 5.66);
  const rudderMesh = new THREE.Mesh(
    createAirfoilSurface({
      rootLE: [0, 0.86, -0.20],
      rootTE: [0, 0.86,  0.30],
      tipLE:  [0, 3.32, -0.10],
      tipTE:  [0, 3.32,  0.46],
      rootThick: 0.075,
      tipThick: 0.045,
      normalAxis: 'x',
      camber: 0,
    }),
    bodyMat,
  );
  rudderPivot.add(rudderMesh);
  group.add(rudderPivot);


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
    vfPivot.position.set(side * 0.500, -0.340, 5.15);
    vfPivot.rotation.z = side * 0.279; // 16° outward cant
    const vf = new THREE.Mesh(
      createAirfoilSurface({
        rootLE: [0,  0.00, -0.86],
        rootTE: [0,  0.00,  0.72],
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
      const petal = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.30, 0.78), darkTrimMat);
      petal.position.set(side * 0.03, vert * 0.10, 0.24);
      sbPivot.add(petal);
      group.add(sbPivot);
      speedbrakes.push({ side, vert, pivot: sbPivot });
    }
  }
  return { rudderPivot, speedbrakes };
}
