// Small pure helpers for crater sizing and roof-cap colour shading
// (split from buildings.js; pure move).

import { clamp } from '../noise.js';

// Permanent crater size per weapon class (metres of visible scorched ground).
export function craterRadiusFor(damage, splash) {
  if (splash >= 200 || damage >= 2000) return 160; // BFFG ground zero
  if (damage >= 160) return 38; // Mk-82
  if (damage >= 100) return 18; // AIM-9
  if (damage >= 40) return 10; // heavy fragments
  // 20 mm strafing: a 4..6 m bullet scorch, ramping with impact energy.
  return 4 + clamp((damage - 15) / 25, 0, 1) * 2;
}

// Multiply an sRGB hex towards black for roof caps.
export function shade(hex, k) {
  const r = clamp(Math.round(((hex >> 16) & 0xff) * k), 0, 255);
  const g = clamp(Math.round(((hex >> 8) & 0xff) * k), 0, 255);
  const b = clamp(Math.round((hex & 0xff) * k), 0, 255);
  return (r << 16) | (g << 8) | b;
}
