// CombatVFX methods: burning wreck smoke plumes, tire smoke and missile/flare trail puffs.
// Split from src/sim/vfx.js; mixed into CombatVFX via applyMixin.

import { clamp } from '../../world/noise.js';
import { MAX_PLUMES } from './common.js';

export class SmokeTrailMethods {
  spawnSmokePlume(pos, duration = 60) {
    let slot = null;
    for (let n = 0; n < MAX_PLUMES; n++) {
      const idx = (this._plumeCursor + n) % MAX_PLUMES;
      if (!this.plumes[idx].active) {
        slot = this.plumes[idx];
        this._plumeCursor = (idx + 1) % MAX_PLUMES;
        break;
      }
    }
    if (!slot) {
      slot = this.plumes[this._plumeCursor];
      this._plumeCursor = (this._plumeCursor + 1) % MAX_PLUMES;
    }

    const d = Math.max(0.1, duration);
    slot.active = true;
    slot.pos.set(pos.x || 0, pos.y || 0, pos.z || 0);
    slot.remaining = d;
    slot.duration = d;
    slot.emitTimer = 0;
    slot.seed = this.rng() * 1000;
    // Fat column at first, thinner once the fire is fully involved.
    slot.rate = 4.2;
    return slot;
  }

  /**
   * Tire touchdown / catapult steam puffs: 6-10 expanding off-white puffs
   * sprayed outward from the contact point. Headless-safe and allocation-free
   * (only writes into the preallocated puff pool).
   */
  spawnTireSmoke(position, intensity = 1) {
    const p = position || { x: 0, y: 0, z: 0 };
    const amt = clamp(Number.isFinite(intensity) ? intensity : 1, 0.15, 2.5);
    const count = 6 + Math.floor(this.rng() * 5); // 6..10 puffs
    const px = p.x || 0;
    const py = p.y || 0;
    const pz = p.z || 0;

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + (this.rng() - 0.5) * 0.9;
      const rad = 0.25 + this.rng() * 0.95;
      const spd = (1.1 + this.rng() * 2.6) * amt;
      // 0xd8dde2 scaled by a little per-puff shading variation.
      const shade = 0.82 + this.rng() * 0.08;
      this.puffs.spawn(
        px + Math.cos(ang) * rad,
        py + this.rng() * 0.4,
        pz + Math.sin(ang) * rad,
        Math.cos(ang) * spd,
        0.5 + this.rng() * 1.5,
        Math.sin(ang) * spd,
        0.9 + this.rng() * 0.6,
        (0.55 + this.rng() * 0.55) * (0.7 + amt * 0.4),
        shade * 0.945, shade * 0.965, shade,
        0.5, 0.6, 0.75, 2.4,
      );
    }
    return count;
  }

  spawnTrail(pos, color = 0xe8eef2, size = 1.6) {
    const r = ((color >> 16) & 255) / 255;
    const g = ((color >> 8) & 255) / 255;
    const b = (color & 255) / 255;
    const jitter = 0.35;
    this.puffs.spawn(
      (pos.x || 0) + (this.rng() - 0.5) * jitter,
      (pos.y || 0) + (this.rng() - 0.5) * jitter,
      (pos.z || 0) + (this.rng() - 0.5) * jitter,
      (this.rng() - 0.5) * 1.2,
      (this.rng() - 0.2) * 1.0,
      (this.rng() - 0.5) * 1.2,
      1.4 + this.rng() * 1.1,
      size * (0.8 + this.rng() * 0.4),
      r, g, b,
      0.52, 0.25, 0.85, 1.1,
    );
  }

  _emitPlumeSmoke(p) {
    const scale = clamp(p.duration / 60, 0.35, 1.4);
    const ang = this.rng() * Math.PI * 2;
    const rad = this.rng() * 2.2 * scale;
    const shade = 0.07 + this.rng() * 0.07;
    this.puffs.spawn(
      p.pos.x + Math.cos(ang) * rad,
      p.pos.y + this.rng() * 2.5 * scale,
      p.pos.z + Math.sin(ang) * rad,
      Math.cos(ang) * (0.4 + this.rng() * 1.1),
      3.0 + this.rng() * 3.2,
      Math.sin(ang) * (0.4 + this.rng() * 1.1),
      6.5 + this.rng() * 4.5,
      (3.5 + this.rng() * 3.0) * scale,
      shade, shade * 0.96, shade * 0.94,
      0.6, 1.8, 0.8, 2.0,
    );
  }
}
