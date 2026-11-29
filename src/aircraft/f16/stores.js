// External stores: 370-gal tanks on swept pylons.
import * as THREE from 'three';
import { createAirfoilSurface, loftRings } from './geometry.js';

export function buildStores(group, M) {
  const { bodyMat, wingMatR } = M;
  // -------------------------------------------------------------------------
  // 11. 370-gal underwing drop tanks on sculpted swept pylons
  // -------------------------------------------------------------------------
  for (const side of [-1, 1]) {
    const pylon = new THREE.Mesh(
      createAirfoilSurface({
        rootLE: [0,  0.03, -0.90],
        rootTE: [0,  0.03,  0.92],
        tipLE:  [0, -0.46, -0.74],
        tipTE:  [0, -0.46,  0.80],
        rootThick: 0.105,
        tipThick: 0.075,
        normalAxis: 'x',
        camber: 0,
      }),
      bodyMat,
    );
    pylon.position.set(side * 2.28, 0.0, 1.30);
    group.add(pylon);

    const tank = new THREE.Group();
    const tankRings = [
      { z: -2.15, rx: 0.015, ry: 0.015, y: 0 },
      { z: -1.86, rx: 0.120, ry: 0.120, y: 0 },
      { z: -1.45, rx: 0.215, ry: 0.215, y: 0 },
      { z: -1.00, rx: 0.258, ry: 0.258, y: 0 },
      { z:  1.55, rx: 0.258, ry: 0.258, y: 0 },
      { z:  2.10, rx: 0.196, ry: 0.196, y: 0 },
      { z:  2.38, rx: 0.070, ry: 0.070, y: 0 },
      { z:  2.50, rx: 0.016, ry: 0.016, y: 0 },
    ];
    tank.add(new THREE.Mesh(loftRings(tankRings, 16, { capStart: true, capEnd: true }), wingMatR));
    // Cruciform tail fins.
    const finH = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.022, 0.34), wingMatR);
    finH.position.set(0, 0, 2.02);
    tank.add(finH);
    const finV = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.30, 0.34), wingMatR);
    finV.position.set(0, 0, 2.02);
    tank.add(finV);
    tank.position.set(side * 2.28, -0.700, 0.95);
    group.add(tank);
  }
  return {};
}
