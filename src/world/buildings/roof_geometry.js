// Procedural gable and hip roof BufferGeometry builders
// (split from buildings.js; pure move).

import * as THREE from 'three';

// Pure procedural triangular prism: width 1 (X), height 1 (Y in [0..1]),
// depth 1 (Z), ridge along Z. Used for Primorska gable roofs & industrial halls.
export function makeGableRoofGeometry() {
  const sn = 1 / Math.hypot(1, 0.5);
  const nx = 1 * sn;
  const ny = 0.5 * sn;
  const positions = new Float32Array([
    // Left slope (-X facing)
    -0.5, 0, -0.5,  -0.5, 0,  0.5,   0.0, 1,  0.5,
    -0.5, 0, -0.5,   0.0, 1,  0.5,   0.0, 1, -0.5,
    // Right slope (+X facing)
     0.5, 0, -0.5,   0.0, 1, -0.5,   0.0, 1,  0.5,
     0.5, 0, -0.5,   0.0, 1,  0.5,   0.5, 0,  0.5,
    // Front gable (+Z)
    -0.5, 0,  0.5,   0.5, 0,  0.5,   0.0, 1,  0.5,
    // Back gable (-Z)
     0.5, 0, -0.5,  -0.5, 0, -0.5,   0.0, 1, -0.5,
    // Bottom cap (-Y)
    -0.5, 0, -0.5,   0.5, 0, -0.5,   0.5, 0,  0.5,
    -0.5, 0, -0.5,   0.5, 0,  0.5,  -0.5, 0,  0.5,
  ]);
  const normals = new Float32Array([
    -nx, ny, 0,  -nx, ny, 0,  -nx, ny, 0,
    -nx, ny, 0,  -nx, ny, 0,  -nx, ny, 0,
     nx, ny, 0,   nx, ny, 0,   nx, ny, 0,
     nx, ny, 0,   nx, ny, 0,   nx, ny, 0,
      0,  0, 1,    0,  0, 1,    0,  0, 1,
      0,  0, -1,   0,  0, -1,   0,  0, -1,
      0, -1, 0,    0, -1, 0,    0, -1, 0,
      0, -1, 0,    0, -1, 0,    0, -1, 0,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

// Pure procedural 4-sided pyramid / hipped roof: width 1, height 1 [0..1], depth 1.
export function makeHipRoofGeometry() {
  const sn = 1 / Math.hypot(1, 0.5);
  const nh = 1 * sn;
  const ny = 0.5 * sn;
  const positions = new Float32Array([
    // Front (+Z)
    -0.5, 0,  0.5,   0.5, 0,  0.5,   0.0, 1,  0.0,
    // Right (+X)
     0.5, 0,  0.5,   0.5, 0, -0.5,   0.0, 1,  0.0,
    // Back (-Z)
     0.5, 0, -0.5,  -0.5, 0, -0.5,   0.0, 1,  0.0,
    // Left (-X)
    -0.5, 0, -0.5,  -0.5, 0,  0.5,   0.0, 1,  0.0,
    // Bottom (-Y)
    -0.5, 0, -0.5,   0.5, 0, -0.5,   0.5, 0,  0.5,
    -0.5, 0, -0.5,   0.5, 0,  0.5,  -0.5, 0,  0.5,
  ]);
  const normals = new Float32Array([
      0, ny,  nh,    0, ny,  nh,    0, ny,  nh,
     nh, ny,   0,   nh, ny,   0,   nh, ny,   0,
      0, ny, -nh,    0, ny, -nh,    0, ny, -nh,
    -nh, ny,   0,  -nh, ny,   0,  -nh, ny,   0,
      0, -1,   0,    0, -1,   0,    0, -1,   0,
      0, -1,   0,    0, -1,   0,    0, -1,   0,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}
