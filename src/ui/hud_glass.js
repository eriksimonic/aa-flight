// Screen-space footprint of the WAR HUD combiner glass, so the cockpit HUD
// symbology is drawn only where you can actually see through the glass (like a
// real collimated HUD) instead of floating over the whole screen.
//
// Every frame: the four corners of the combiner (cockpit.js `hudGlass`) and the
// aircraft boresight are projected through the live camera and the post-FX
// fisheye (sim/lens.js, camera.userData.fisheye), giving the clip polygon,
// the glass centre/size and the conformal scale (pixels per degree at the
// boresight) for the pitch ladder and flight-path marker.
import * as THREE from 'three';
import { lensForward } from '../sim/lens.js';

const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _lens = { x: 0, y: 0 };

function toScreen(world, camera, w, h, out) {
  _v.copy(world).applyMatrix4(camera.matrixWorldInverse);
  const behind = _v.z > -0.01;
  _v.copy(world).project(camera);
  let x = _v.x;
  let y = _v.y;
  const fe = camera.userData?.fisheye || 0;
  if (fe > 0 && camera.isPerspectiveCamera) {
    lensForward(x, y, Math.tan((camera.fov * Math.PI) / 360), camera.aspect, fe, _lens);
    x = _lens.x;
    y = _lens.y;
  }
  out.x = (x * 0.5 + 0.5) * w;
  out.y = (-y * 0.5 + 0.5) * h;
  return !behind;
}

/**
 * @param {THREE.Camera} camera  live cockpit camera (matrices up to date)
 * @param {THREE.Mesh} glass     cockpit.hudGlass (ExtrudeGeometry, local XY)
 * @param {number} w,h           HUD canvas size in CSS pixels
 * @param {object} out           reused result object
 */
export function projectHudGlass(camera, glass, w, h, out = {}) {
  out.visible = false;
  if (!camera || !glass || !glass.geometry) return out;
  glass.updateWorldMatrix(true, false);
  const bb = glass.geometry.boundingBox || (glass.geometry.computeBoundingBox(), glass.geometry.boundingBox);
  if (!out.poly) out.poly = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
  const corners = [[bb.min.x, bb.min.y], [bb.max.x, bb.min.y], [bb.max.x, bb.max.y], [bb.min.x, bb.max.y]];
  let ok = true;
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (let i = 0; i < 4; i++) {
    const p = _dir.set(corners[i][0], corners[i][1], 0).applyMatrix4(glass.matrixWorld);
    ok = toScreen(p, camera, w, h, out.poly[i]) && ok;
    minX = Math.min(minX, out.poly[i].x); maxX = Math.max(maxX, out.poly[i].x);
    minY = Math.min(minY, out.poly[i].y); maxY = Math.max(maxY, out.poly[i].y);
  }
  if (!ok) return out;
  out.cx = (minX + maxX) / 2;
  out.cy = (minY + maxY) / 2;
  out.w = maxX - minX;
  out.h = maxY - minY;

  // Boresight: the aircraft's longitudinal axis (cockpit group -Z) at infinity.
  const cockpit = glass.parent?.parent || glass.parent;
  cockpit.getWorldQuaternion(_q);
  _dir.set(0, 0, -1).applyQuaternion(_q);
  _right.set(1, 0, 0).applyQuaternion(_q);
  const eye = camera.getWorldPosition(new THREE.Vector3());
  const bore = { x: 0, y: 0 };
  const far = 3000;
  if (!toScreen(_v.copy(eye).addScaledVector(_dir, far), camera, w, h, bore)) return out;
  // One degree nose-up from the boresight -> conformal pixels per degree.
  const up = { x: 0, y: 0 };
  _dir.applyAxisAngle(_right, Math.PI / 180);
  toScreen(_v.copy(eye).addScaledVector(_dir, far), camera, w, h, up);
  out.boreX = bore.x;
  out.boreY = bore.y;
  out.pxPerDeg = Math.max(0.5, Math.hypot(up.x - bore.x, up.y - bore.y));
  out.visible = out.w > 8 && out.h > 8;
  return out;
}
