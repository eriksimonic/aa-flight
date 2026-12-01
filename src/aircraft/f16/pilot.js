// External pilot figure (shown in external camera views, hidden in cockpit).
import * as THREE from 'three';

export function createExternalPilot() {
  const pilot = new THREE.Group();
  pilot.name = 'externalPilot';

  const suitMat = new THREE.MeshStandardMaterial({ color: 0x4b5643, roughness: 0.85, metalness: 0.05 });
  const vestMat = new THREE.MeshStandardMaterial({ color: 0x383e36, roughness: 0.8, metalness: 0.1 });
  const helmetMat = new THREE.MeshStandardMaterial({ color: 0x767e82, roughness: 0.32, metalness: 0.25 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x101418, roughness: 0.12, metalness: 0.85 });
  const maskMat = new THREE.MeshStandardMaterial({ color: 0x262a2c, roughness: 0.7, metalness: 0.1 });

  // Reclined torso (ACES II seat has ~30° recline, seated under the bubble).
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.40, 0.22), suitMat);
  torso.position.set(0, 0.56, -2.32);
  torso.rotation.x = 0.34;
  pilot.add(torso);

  const shoulders = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.22, 6, 10), vestMat);
  shoulders.rotation.z = Math.PI / 2;
  shoulders.position.set(0, 0.72, -2.26);
  pilot.add(shoulders);

  // HGU-55/P Flight Helmet.
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 12), helmetMat);
  helmet.scale.set(0.95, 1.04, 1.08);
  helmet.position.set(0, 0.95, -2.24);
  pilot.add(helmet);

  const visor = new THREE.Mesh(
    new THREE.SphereGeometry(0.143, 14, 10, -Math.PI * 0.42, Math.PI * 0.84, Math.PI * 0.26, Math.PI * 0.34),
    visorMat,
  );
  visor.rotation.y = Math.PI; // face -Z
  visor.position.set(0, 0.95, -2.245);
  pilot.add(visor);

  const mask = new THREE.Mesh(new THREE.ConeGeometry(0.052, 0.10, 8), maskMat);
  mask.rotation.x = -Math.PI * 0.42;
  mask.position.set(0, 0.87, -2.36);
  pilot.add(mask);

  // Seated on the cockpit.js ACES II seat: the helmet sits at the design eye
  // (CONFIG.camera cockpitEyeY/Z defaults 1.26 / -2.58), right ahead of the headrest.
  pilot.position.set(0, 0.285, -0.250);

  return pilot;
}
