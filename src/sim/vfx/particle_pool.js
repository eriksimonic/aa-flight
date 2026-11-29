// Soft round billboard particle pool (puffs/sparks): one preallocated pool per blend mode.
// Split from src/sim/vfx.js.

import * as THREE from 'three';
import { clamp, smoothstep } from '../../world/noise.js';

// ---------------------------------------------------------------- particles
// Soft round billboard puffs/sparks. One pool per blending mode, all state in
// flat typed arrays so update() never allocates.
export class ParticlePool {
  constructor(capacity, blending, drag, gravity, renderOrder) {
    this.capacity = capacity;
    this.drag = drag;
    this.gravity = gravity;
    this.count = 0;
    this.cursor = 0;
    // Highest slot that has been used at least once. update() only walks and
    // uploads the prefix [0, _hi]; -1 means the pool has never spawned.
    this._hi = -1;

    this.pos = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.alpha = new Float32Array(capacity);
    this.size = new Float32Array(capacity);
    this.baseSize = new Float32Array(capacity);
    this.grow = new Float32Array(capacity);
    this.opacity = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.vz = new Float32Array(capacity);
    this.buoy = new Float32Array(capacity);
    this.windF = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.active = new Uint8Array(capacity);

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.pos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.col, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(this.alpha, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(this.size, 1);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('aColor', colAttr);
    geo.setAttribute('aAlpha', alphaAttr);
    geo.setAttribute('aSize', sizeAttr);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending,
      vertexShader: /* glsl */`
        attribute float aAlpha;
        attribute float aSize;
        attribute vec3 aColor;
        varying float vA;
        varying vec3 vC;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vA = aAlpha;
          vC = aColor;
          gl_PointSize = clamp(aSize * 420.0 / max(6.0, -mv.z), 1.5, 240.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */`
        precision mediump float;
        varying float vA;
        varying vec3 vC;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d);
          float a = smoothstep(0.5, 0.06, r) * vA;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vC, a);
        }
      `,
    });

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = renderOrder;
    points.visible = false;

    this.geo = geo;
    this.points = points;
    this.posAttr = posAttr;
    this.colAttr = colAttr;
    this.alphaAttr = alphaAttr;
    this.sizeAttr = sizeAttr;
  }

  spawn(x, y, z, vx, vy, vz, life, size, r, g, b, opacity, buoy, windF, grow) {
    let i = this.cursor;
    let guard = 0;
    while (this.active[i] && guard < this.capacity) {
      i = (i + 1) % this.capacity;
      guard++;
    }
    if (!this.active[i]) this.count++;

    this.active[i] = 1;
    const p = i * 3;
    this.pos[p] = x;
    this.pos[p + 1] = y;
    this.pos[p + 2] = z;
    this.col[p] = r;
    this.col[p + 1] = g;
    this.col[p + 2] = b;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.buoy[i] = buoy;
    this.windF[i] = windF;
    this.grow[i] = grow;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.baseSize[i] = size;
    this.size[i] = size;
    this.opacity[i] = opacity;
    this.alpha[i] = opacity * 0.2;

    this.colAttr.needsUpdate = true;
    if (i > this._hi) this._hi = i;
    this.cursor = (i + 1) % this.capacity;
    return i;
  }

  update(dt, windX, windZ) {
    if (this.count <= 0) {
      this.points.visible = false;
      return 0;
    }
    // Walk only the slots that have ever been touched, not the full capacity.
    const hi = this._hi;
    const drag = Math.exp(-this.drag * dt);
    for (let i = 0; i <= hi; i++) {
      if (!this.active[i]) continue;

      const life = this.life[i] - dt;
      this.life[i] = life;
      if (life <= 0) {
        this.active[i] = 0;
        this.alpha[i] = 0;
        this.size[i] = 0;
        this.count--;
        continue;
      }

      const p = i * 3;
      this.pos[p] += (this.vx[i] + windX * this.windF[i]) * dt;
      this.pos[p + 1] += (this.vy[i] + this.buoy[i]) * dt;
      this.pos[p + 2] += (this.vz[i] + windZ * this.windF[i]) * dt;

      this.vy[i] += this.gravity * dt;
      this.vx[i] *= drag;
      this.vy[i] *= drag;
      this.vz[i] *= drag;

      const t = 1 - life / this.maxLife[i];
      this.size[i] = Math.max(0.05, this.baseSize[i] * (1 + this.grow[i] * t));
      const fadeIn = t < 0.05 ? t / 0.05 : 1;
      this.alpha[i] = this.opacity[i] * fadeIn * Math.pow(1 - t, 1.35);
    }

    // Compact the high-water mark down to the last slot still alive, so a
    // short burst does not keep the loop and the uploads at full width.
    let newHi = hi;
    while (newHi >= 0 && !this.active[newHi]) newHi--;
    this._hi = newHi;

    // Upload only the live prefix. `hi` (this frame's highest slot) is used as
    // the end marker, because slots that expired during this update must still
    // push their zeroed alpha/size, or they would linger on the GPU.
    const uploadCount = hi + 1;
    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, uploadCount * 3);
    this.posAttr.needsUpdate = true;
    this.alphaAttr.clearUpdateRanges();
    this.alphaAttr.addUpdateRange(0, uploadCount);
    this.alphaAttr.needsUpdate = true;
    this.sizeAttr.clearUpdateRanges();
    this.sizeAttr.addUpdateRange(0, uploadCount);
    this.sizeAttr.needsUpdate = true;
    this.points.visible = this.count > 0;
    return this.count;
  }

  clear() {
    this.active.fill(0);
    this.alpha.fill(0);
    this.size.fill(0);
    this.count = 0;
    this.cursor = 0;
    this._hi = -1;
    this.points.visible = false;
    this.alphaAttr.clearUpdateRanges();
    this.sizeAttr.clearUpdateRanges();
    this.alphaAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
  }
}
