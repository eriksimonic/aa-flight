// Shared exterior materials for the F-16C (one instance per finish).
import * as THREE from 'three';
import { createAirframeTexture, createWingTexture } from './textures.js';

export function createF16Materials() {
  const bodyTex = createAirframeTexture();
  const wingTexR = createWingTexture(false);
  const wingTexL = createWingTexture(true);

  const bodyMat = new THREE.MeshStandardMaterial({
    map: bodyTex, color: 0xffffff, roughness: 0.56, metalness: 0.18,
  });
  const wingMatR = new THREE.MeshStandardMaterial({
    map: wingTexR, color: 0xffffff, roughness: 0.58, metalness: 0.18,
  });
  const wingMatL = new THREE.MeshStandardMaterial({
    map: wingTexL, color: 0xffffff, roughness: 0.58, metalness: 0.18,
  });
  const spineMat = new THREE.MeshStandardMaterial({
    color: 0x646e77, roughness: 0.55, metalness: 0.2,
  });
  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x3b4147, roughness: 0.52, metalness: 0.42,
  });
  const radomeMat = new THREE.MeshStandardMaterial({
    color: 0x565d63, roughness: 0.74, metalness: 0.08,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x9aa2a8, roughness: 0.32, metalness: 0.82,
  });
  const titaniumMat = new THREE.MeshStandardMaterial({
    color: 0x7d848c, roughness: 0.38, metalness: 0.78,
  });
  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x2a2d33, roughness: 0.64, metalness: 0.35,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x1b1d1f, roughness: 0.92, metalness: 0.05,
  });
  // Dark S-duct interior: rendered from the inside of the throat.
  const intakeInnerMat = new THREE.MeshBasicMaterial({
    color: 0x090b0d, side: THREE.BackSide,
  });
  const intakeThroatMat = new THREE.MeshBasicMaterial({ color: 0x090b0d });

  // Gold-tinted ITO polycarbonate canopy (adjusted for cockpit vs external).
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xc29e58,
    emissive: 0x1b1508,
    emissiveIntensity: 0.35,
    roughness: 0.08,
    metalness: 0.35,
    transparent: true,
    opacity: 0.52,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x2f3539, roughness: 0.48, metalness: 0.45,
  });
  return { bodyMat, wingMatR, wingMatL, spineMat, darkTrimMat, radomeMat, metalMat, titaniumMat, carbonMat, tireMat, intakeInnerMat, intakeThroatMat, glassMat, frameMat };
}
