// Flyable aircraft offered by the menu's plane selector (I-C39 annotation ih9).
// Only the F-16C exists today; the selector, hangar preview and persistence are
// built for more entries. Pure data, headless-safe.
//
// To add an aircraft later: add an entry here, give it a model builder, a flight
// model config and a cockpit, and make App.setPlane(id) switch to them.

export const AIRCRAFT = Object.freeze([
  {
    id: 'f16c',
    label: 'F-16C BLOCK 50',
    name: 'Fighting Falcon',
    role: 'Multirole fighter',
    stats: { maxMach: 2.0, ceilingFt: 50000, thrustLbf: 29000 },
    loadout: true, // supports the ARMAMENT panel (src/aircraft/loadout.js)
  },
]);

export const DEFAULT_AIRCRAFT = 'f16c';

export function aircraftById(id) {
  return AIRCRAFT.find((a) => a.id === id) || AIRCRAFT[0];
}

/** Neighbour in the selector ring; dir = -1 (left) or +1 (right). Wraps. */
export function stepAircraft(id, dir) {
  const i = Math.max(0, AIRCRAFT.findIndex((a) => a.id === id));
  const n = AIRCRAFT.length;
  return AIRCRAFT[(((i + (dir < 0 ? -1 : 1)) % n) + n) % n].id;
}
