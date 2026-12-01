// Pilot-selected stores (menu ARMAMENT panel, I-C42). Pure data, headless-safe.
//
// A loadout is { aim9, mk82, bffg, tanks }:
//   aim9  0 | 2 | 4   AIM-9X (2 = wingtip rails, 4 = + outboard underwing)
//   mk82  0 | 2 | 6   Mk-82 on the TER-9A racks (2 = one per side, 6 = full racks)
//   bffg  0 | 1 | 2   BFFG-9000 on the centreline adapter
//   tanks boolean     two 370-gal drop tanks on stations 4/6
// The gun (510 rounds) and flares (30) are always carried.
//
// The default is CLEAN: nothing external, no tanks (user decision 2026-12-01).

export const DEFAULT_LOADOUT = Object.freeze({ aim9: 0, mk82: 0, bffg: 0, tanks: false });

/** Menu choices per store, in display order. `v` is the count (or boolean for tanks). */
export const LOADOUT_OPTIONS = Object.freeze({
  aim9: [
    { v: 0, label: 'NONE' },
    { v: 2, label: '2 × AIM-9X' },
    { v: 4, label: '4 × AIM-9X' },
  ],
  mk82: [
    { v: 0, label: 'NONE' },
    { v: 2, label: '2 × MK-82' },
    { v: 6, label: '6 × MK-82' },
  ],
  bffg: [
    { v: 0, label: 'NONE' },
    { v: 1, label: '1 × BFFG-9000' },
    { v: 2, label: '2 × BFFG-9000' },
  ],
  tanks: [
    { v: false, label: 'NO TANKS' },
    { v: true, label: '2 × 370 GAL' },
  ],
});

/** Quick presets shown above the per-store choices. */
export const LOADOUT_PRESETS = Object.freeze({
  clean: { label: 'CLEAN', loadout: { aim9: 0, mk82: 0, bffg: 0, tanks: false } },
  ferry: { label: 'FERRY', loadout: { aim9: 2, mk82: 0, bffg: 0, tanks: true } },
  air: { label: 'AIR-TO-AIR', loadout: { aim9: 4, mk82: 0, bffg: 0, tanks: true } },
  strike: { label: 'STRIKE', loadout: { aim9: 2, mk82: 6, bffg: 0, tanks: true } },
  full: { label: 'FULL LOAD', loadout: { aim9: 4, mk82: 6, bffg: 2, tanks: true } },
});

const MAX = { aim9: 4, mk82: 6, bffg: 2 };

/** Clamp anything (saved settings, bridge input) to a valid loadout. */
export function normalizeLoadout(lo) {
  const src = lo && typeof lo === 'object' ? lo : {};
  const count = (k) => {
    const n = Math.round(Number(src[k]));
    return Number.isFinite(n) ? Math.max(0, Math.min(MAX[k], n)) : DEFAULT_LOADOUT[k];
  };
  return { aim9: count('aim9'), mk82: count('mk82'), bffg: count('bffg'), tanks: src.tanks === true };
}

/** Ammo table for the weapon system (combat/weapons.js DEFAULT_AMMO shape). */
export function loadoutAmmo(lo) {
  const l = normalizeLoadout(lo);
  return { GUN: 510, AIM9: l.aim9, MK82: l.mk82, BFFG: l.bffg, FLARE: 30 };
}

/** Preset id whose loadout equals `lo`, or null (custom). */
export function matchPreset(lo) {
  const l = normalizeLoadout(lo);
  for (const [id, p] of Object.entries(LOADOUT_PRESETS)) {
    const q = p.loadout;
    if (q.aim9 === l.aim9 && q.mk82 === l.mk82 && q.bffg === l.bffg && q.tanks === l.tanks) return id;
  }
  return null;
}
