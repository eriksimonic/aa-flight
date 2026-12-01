// F-16C forward cockpit hood (reference: Block 50 front-office photos).
//
// The glare shield is a black, faceted shroud no wider than the panel it
// frames: a level deck under the HUD (|x| < 0.215), long cheek facets down
// to the shoulders (|x| 0.345, y 0.885) and vertical skirts from there — the
// angular "∩" outline around the main instrument panel. Either side of it the
// pilot looks out over a sill-level black coaming that runs to the canopy
// base and forward under the windscreen. Below the coaming, outboard of each
// skirt, a small aux panel: switches on the left (IFF IDENT, LASER ARM,
// MASTER ARM, ALT REL), the fuel quantity and EPU fuel dials on the right.
// Below the MFD row the panel is open: the knees sit in the arches either
// side of the centre pedestal (cockpit.js).
import * as THREE from 'three';

/**
 * Solid prism: the polygon `poly` ([[x, y], ...] in the XY plane, any winding)
 * extruded between zAft (pilot side) and zFore.
 */
export function prism(poly, zAft, zFore) {
  const s = new THREE.Shape();
  poly.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: zAft - zFore, bevelEnabled: false });
  g.translate(0, 0, zFore);
  return g;
}

/**
 * Flat slab: the polygon `pts` ([[x, z], ...] in the XZ plane) between y0 and y1.
 */
export function slabXZ(pts, y0, y1) {
  const s = new THREE.Shape();
  pts.forEach(([x, z], i) => (i ? s.lineTo(x, -z) : s.moveTo(x, -z)));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: y1 - y0, bevelEnabled: false });
  g.rotateX(-Math.PI / 2); // shape (x, -z), depth -> world (x, depth, z)
  g.translate(0, y0, 0);
  return g;
}

// Ref 12 / 16: the real shroud is only about as wide as the panel it frames
// (~0.43 m at the deck, ~0.69 m at the shoulders, measured against the MFD
// bezels in the photos), and the outside world
// is visible either side of it down to a sill-level coaming. It used to span
// the whole tub (1.04 m), which made the cockpit read twice as wide.
export const HOOD = {
  deckHalf: 0.215, // level deck half-width
  deckY: 1.045, // deck top
  // Shoulder: the cheek facet ends here and the skirt drops straight down.
  shoulderX: 0.345,
  shoulderY: 0.885,
  // Sill-level coaming either side of / ahead of the shroud.
  coamY: 0.840,
  zAft: -3.13,
  zFore: -3.50,
};

/**
 * @param {object} b  { glare, dark, black, light, metal, switches } GeoBatches
 */
export function buildHood(b) {
  const { deckHalf: dh, deckY, shoulderX: sx, shoulderY: sy, coamY, zAft, zFore } = HOOD;

  // ---- sill-level coaming --------------------------------------------------
  // One black U-shaped shelf: beside the shroud it runs from the skirt out to
  // the canopy base (forward coaming cheek closing the gap between the
  // glare-shield edge and the canopy sill), ahead of it it is the deck under
  // the windscreen. The outline stays ~1 cm inside the canopy shell at y 0.84.
  b.glare.add(slabXZ([
    [sx - 0.010, -3.105], [0.555, -3.105], [0.530, zFore], [0.495, -3.72], [0.415, -3.95], [0.300, -4.10],
    [-0.300, -4.10], [-0.415, -3.95], [-0.495, -3.72], [-0.530, zFore], [-0.555, -3.105], [-(sx - 0.010), -3.105],
    [-(sx - 0.010), -3.30], [sx - 0.010, -3.30],
  ], 0.700, coamY)); // solid down to the forebody deck (y 0.697): no floating shelf seen from outside
  // Front wall closing the shroud above the coaming.
  b.glare.add(new THREE.BoxGeometry(2 * sx, deckY - coamY - 0.03, 0.03), 0, (deckY + coamY) / 2 - 0.03, zFore + 0.015);

  for (const s of [-1, 1]) {
    // ---- cheek facet + vertical skirt (22 mm thick) -------------------------
    b.glare.add(prism([
      [s * dh, deckY], [s * sx, sy], [s * sx, 0.47],
      [s * (sx - 0.022), 0.47], [s * (sx - 0.022), sy - 0.012], [s * dh, deckY - 0.048],
    ], zAft, zFore));
    // Rolled aft lip along the cheek edge (catches the light like the real
    // shroud's edge radius).
    const len = Math.hypot(sx - dh, deckY - sy);
    const ang = Math.atan2(deckY - sy, sx - dh);
    b.metal.add(new THREE.CylinderGeometry(0.007, 0.007, len, 8),
      s * (dh + sx) / 2, (deckY + sy) / 2 - 0.004, zAft + 0.002, 0, 0, s * (Math.PI / 2 - ang));
    // Annunciator strip set into the cheek facet (two lamp windows).
    for (const t of [0.30, 0.70]) {
      const x = dh + (sx - dh) * t;
      const y = deckY + (sy - deckY) * t - 0.026;
      b.black.add(new THREE.BoxGeometry(0.034, 0.018, 0.012), s * x, y, zAft + 0.004, 0, 0, -s * ang);
    }

    // ---- dark closure behind the shroud edge --------------------------------
    // Fills MIP edge (|x| 0.326) -> skirt, and below the coaming it carries on
    // outboard to the tub wall as the forward aux panel.
    b.dark.add(prism([
      [s * 0.326, 0.470], [s * 0.326, sy - 0.012], [s * sx, sy - 0.012],
      [s * sx, coamY - 0.02], [s * 0.510, coamY - 0.02], [s * 0.510, 0.470],
    ], -3.105, -3.235));
    // Dzus-fastened aux plate outboard of the skirt, under the coaming.
    const ax = 0.389;
    b.light.add(new THREE.BoxGeometry(0.078, 0.270, 0.006), s * ax, 0.655, -3.102);

    if (s < 0) {
      // Left: IFF IDENT button, LASER ARM / MASTER ARM / ALT REL switches.
      b.light.add(new THREE.CylinderGeometry(0.011, 0.011, 0.012, 14), -ax, 0.760, -3.095, Math.PI / 2, 0, 0);
      for (const [y, x] of [[0.715, -ax - 0.018], [0.670, -ax - 0.018], [0.625, -ax + 0.018]]) {
        b.metal.add(new THREE.CylinderGeometry(0.008, 0.008, 0.008, 10), x, y, -3.096, Math.PI / 2, 0, 0);
        b.switches.add(new THREE.CylinderGeometry(0.0022, 0.003, 0.026, 6), x, y + 0.006, -3.084, Math.PI / 2 - 0.5, 0, 0);
      }
      b.black.add(new THREE.CylinderGeometry(0.010, 0.010, 0.010, 14), -ax + 0.018, 0.715, -3.095, Math.PI / 2, 0, 0);
      for (const y of [0.580, 0.550]) {
        b.switches.add(new THREE.BoxGeometry(0.012, 0.012, 0.014), -ax - 0.017, y, -3.094);
        b.switches.add(new THREE.BoxGeometry(0.012, 0.012, 0.014), -ax + 0.017, y, -3.094);
      }
    } else {
      // Right: fuel quantity (big) and EPU fuel dials (engine stack is on the MIP).
      for (const [y, r] of [[0.725, 0.034], [0.610, 0.027]]) {
        b.black.add(new THREE.CylinderGeometry(r, r, 0.010, 20), ax, y, -3.094, Math.PI / 2, 0, 0);
        b.metal.add(new THREE.TorusGeometry(r, 0.0035, 5, 20), ax, y, -3.088);
        b.light.add(new THREE.BoxGeometry(0.003, r * 0.8, 0.003), ax, y + r * 0.3, -3.086, 0, 0, -0.6 - y);
      }
    }
  }
}
