// Canvas-texture helpers for cockpit screens and surface textures.
import * as THREE from 'three';
import { HAS_DOM } from './shared.js';

export function canvasTex(w, h, draw) {
  if (!HAS_DOM) return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  // Panel screens are read at about 1:1 from the seat: a mip chain costs a
  // full generateMipmaps() pass per 10 Hz redraw and buys nothing.
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return { canvas: c, ctx, tex: t };
}

export function repaint(tex, draw) {
  if (!tex) return;
  draw(tex.ctx);
  tex.tex.needsUpdate = true;
}

export function screenMaterial(tex, fallback = 0x061009) {
  return tex
    ? new THREE.MeshBasicMaterial({ map: tex.tex, toneMapped: false })
    : new THREE.MeshBasicMaterial({ color: fallback, toneMapped: false });
}

export function seeded(seedIn) {
  let seed = seedIn >>> 0;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Deterministic matte pebble/wrinkle finish for the glare shield and sill
// rails. Returns null in headless Node (no DOM, no canvas).
export function createGlareTexture() {
  if (!HAS_DOM) return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#c6cac3';
  ctx.fillRect(0, 0, 256, 256);
  const rnd = seeded(0x1f123bb5);
  for (let i = 0; i < 5400; i++) {
    const x = rnd() * 256;
    const y = rnd() * 256;
    const r = 0.4 + rnd() * 1.9;
    const v = 150 + Math.floor(rnd() * 92);
    ctx.fillStyle = `rgba(${v},${v + 4},${v - 3},${(0.08 + rnd() * 0.24).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Weathered machined edge scuffs.
  ctx.lineWidth = 0.9;
  for (let i = 0; i < 110; i++) {
    const x = rnd() * 256;
    const y = rnd() * 256;
    ctx.strokeStyle = `rgba(214,218,210,${(0.04 + rnd() * 0.10).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 30, y + (rnd() - 0.5) * 7);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 2);
  t.anisotropy = 4;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return t;
}

// ---------------------------------------------------------------------------
// Geometry batching (keeps the draw-call budget tiny without addons)
