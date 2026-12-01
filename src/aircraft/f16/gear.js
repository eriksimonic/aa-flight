// Narrow-track landing gear (wheel bottoms y = -1.56, track 2.36 m).
import * as THREE from 'three';


export function buildGear(group, M) {
  const { bodyMat, darkTrimMat, metalMat, tireMat } = M;
  // -------------------------------------------------------------------------
  // 12. Narrow-track landing gear (wheel bottoms y = -1.56, track 2.36 m)
  // -------------------------------------------------------------------------
  const gearGroup = new THREE.Group();
  gearGroup.name = 'gear';
  group.add(gearGroup);

  const wheels = [];

  // Gear stations (I-C64, refs 01/06): the nose gear sits ~1 m behind the
  // intake lip (it was right at the lip, z -3.10) and the main gear under the
  // mid wing root at ~52% MAC (it was at z 1.15); wheelbase 4.00 m as published.
  const NOSE_GEAR_Z = -2.25;
  const MAIN_GEAR_Z = 1.75;
  // Forward-raked nose gear tucked under the MCID intake.
  const noseGearPivot = new THREE.Group();
  noseGearPivot.position.set(0, -0.62, NOSE_GEAR_Z);
  {
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.068, 0.72, 10), metalMat);
    strut.position.y = -0.36;
    noseGearPivot.add(strut);
    const fork = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.08), metalMat);
    fork.position.set(0, -0.68, 0.02);
    noseGearPivot.add(fork);
    const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.62, 8), darkTrimMat);
    brace.position.set(0, -0.32, 0.22);
    brace.rotation.x = 0.56;
    noseGearPivot.add(brace);
    const taxiLamp = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.05, 0.05, 8),
      new THREE.MeshBasicMaterial({ color: 0xfff3d4, toneMapped: false }),
    );
    taxiLamp.rotation.x = Math.PI / 2;
    taxiLamp.position.set(0, -0.45, -0.08);
    noseGearPivot.add(taxiLamp);
    // Nose wheel: radius 0.23, bottom at -0.62 - 0.71 - 0.23 = -1.56.
    // The spin axis lives on a parent group so the tyre never tumbles.
    const wheelSpin = new THREE.Group();
    wheelSpin.position.set(0, -0.71, 0);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.23, 0.16, 16), tireMat);
    wheel.rotation.z = Math.PI / 2;
    wheelSpin.add(wheel);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.175, 12), metalMat);
    rim.rotation.z = Math.PI / 2;
    wheelSpin.add(rim);
    noseGearPivot.add(wheelSpin);
    wheels.push(wheelSpin);
  }
  gearGroup.add(noseGearPivot);

  const noseDoorPivot = new THREE.Group();
  noseDoorPivot.position.set(0.24, -0.92, NOSE_GEAR_Z);
  const noseDoor = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.40, 0.94), bodyMat);
  noseDoor.position.set(0, -0.20, 0);
  noseDoorPivot.add(noseDoor);
  gearGroup.add(noseDoorPivot);

  // Main gear: aft-raked struts folding into belly bays, narrow 2.36 m track.
  const mainGearPivots = [];
  const mainDoorPivots = [];
  for (const side of [-1, 1]) {
    const mgPivot = new THREE.Group();
    mgPivot.position.set(side * 0.70, -0.36, MAIN_GEAR_Z);

    const upperStrut = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.078, 0.98, 10), metalMat);
    upperStrut.position.set(side * 0.20, -0.40, 0);
    upperStrut.rotation.z = side * 0.45;
    mgPivot.add(upperStrut);

    const lowerStrut = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.062, 0.40, 10), metalMat);
    lowerStrut.position.set(side * 0.42, -0.80, 0);
    mgPivot.add(lowerStrut);

    const dragBrace = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.88, 8), darkTrimMat);
    dragBrace.position.set(side * 0.22, -0.44, -0.26);
    dragBrace.rotation.x = -0.48;
    dragBrace.rotation.z = side * 0.40;
    mgPivot.add(dragBrace);

    // Main wheel: centre (±1.18, -1.25, 1.75), radius 0.31 -> bottom -1.56.
    const wheelSpin = new THREE.Group();
    wheelSpin.position.set(side * 0.48, -0.89, 0);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.21, 18), tireMat);
    wheel.rotation.z = Math.PI / 2;
    wheelSpin.add(wheel);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.225, 12), metalMat);
    rim.rotation.z = Math.PI / 2;
    wheelSpin.add(rim);
    mgPivot.add(wheelSpin);
    wheels.push(wheelSpin);

    gearGroup.add(mgPivot);
    mainGearPivots.push({ side, pivot: mgPivot });

    const doorPivot = new THREE.Group();
    doorPivot.position.set(side * 0.74, -0.30, MAIN_GEAR_Z);
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.52, 1.18), bodyMat);
    door.position.set(0, -0.26, 0);
    doorPivot.add(door);
    gearGroup.add(doorPivot);
    mainDoorPivots.push({ side, pivot: doorPivot });
  }
  return { gearGroup, noseGearPivot, noseDoorPivot, mainGearPivots, mainDoorPivots, wheels };
}
