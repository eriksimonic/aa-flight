// GE F110-GE-129 nozzle and afterburner plume.
import * as THREE from 'three';
import { nozzleRingGeometry } from './geometry.js';

export function buildEngine(group, M) {
  const { metalMat, titaniumMat, carbonMat, intakeThroatMat } = M;
  // -------------------------------------------------------------------------
  // 9. GE F110-GE-129 convergent-divergent nozzle (exit plane z = +7.20)
  // -------------------------------------------------------------------------
  const nozzleGroup = new THREE.Group();
  nozzleGroup.position.set(0, 0.120, 6.55);
  group.add(nozzleGroup);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.505, 0.525, 0.30, 24), metalMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.z = 0.14;
  nozzleGroup.add(collar);

  // 16 dark carbon-composite outer primary flaps: convergent-divergent ring.
  const outerPetals = new THREE.Mesh(
    nozzleRingGeometry({
      stations: [[0.24, 0.500], [0.52, 0.405], [0.65, 0.435]],
      count: 16,
      feather: 0.014,
    }),
    carbonMat,
  );
  outerPetals.name = 'nozzlePetalsOuter';
  nozzleGroup.add(outerPetals);

  // Lighter titanium-alloy inner divergent leaves.
  const innerPetals = new THREE.Mesh(
    nozzleRingGeometry({
      stations: [[0.34, 0.438], [0.56, 0.372], [0.65, 0.400]],
      count: 16,
      feather: 0.010,
    }),
    titaniumMat,
  );
  innerPetals.name = 'nozzlePetalsInner';
  nozzleGroup.add(innerPetals);
  const nozzlePetals = [outerPetals, innerPetals];

  // Dark inner exhaust recess & glowing flameholder ring, aligned to the exit.
  const exhaustRecess = new THREE.Mesh(new THREE.CircleGeometry(0.345, 20), intakeThroatMat);
  exhaustRecess.position.z = 0.60;
  nozzleGroup.add(exhaustRecess);

  const flameHolder = new THREE.Mesh(
    new THREE.TorusGeometry(0.235, 0.030, 6, 18),
    new THREE.MeshBasicMaterial({ color: 0xff6a24, transparent: true, opacity: 0.08, toneMapped: false }),
  );
  flameHolder.position.z = 0.585;
  nozzleGroup.add(flameHolder);

  // Afterburner plume. The group is pinned to the nozzle exit and squashed to
  // zero length while the burner is off so the airframe measures 15.06 m.
  const burnerGroup = new THREE.Group();
  burnerGroup.position.set(0, 0.120, 7.20);
  burnerGroup.scale.set(1, 1, 0.001);
  group.add(burnerGroup);

  const burnerGlow = new THREE.Mesh(
    new THREE.CylinderGeometry(0.14, 0.40, 2.60, 16, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xff7b29, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    }),
  );
  burnerGlow.rotation.x = Math.PI / 2;
  burnerGlow.position.z = 1.30;
  burnerGroup.add(burnerGlow);

  const burnerCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.24, 1.85, 14, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xb6e0ff, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    }),
  );
  burnerCore.rotation.x = Math.PI / 2;
  burnerCore.position.z = 0.92;
  burnerGroup.add(burnerCore);

  const shockDiamonds = [];
  for (let i = 0; i < 3; i++) {
    const d = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.16 - i * 0.03, 0),
      new THREE.MeshBasicMaterial({
        color: 0xffe4b8, transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false,
      }),
    );
    d.scale.set(0.85, 0.85, 2.2);
    d.position.z = 0.45 + i * 0.62;
    burnerGroup.add(d);
    shockDiamonds.push(d);
  }
  return { burnerGroup, burnerGlow, burnerCore, shockDiamonds, flameHolder, nozzlePetals };
}
