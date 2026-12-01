// F-16C forward cockpit hood (reference: Block 50 front-office photos).
//
// The glare shield is a black, faceted shroud: a level deck over the UFC/ICP
// (|x| < 0.47) whose side cheeks drop diagonally outward and down onto the
// canopy sill rails (|x| 0.565, y 0.80) — the angular "∩" outline that frames
// the main instrument panel. Under each cheek a dark side panel closes the
// gap between the MIP edge (|x| 0.35) and the tub wall: switches and placards
// on the left (IFF IDENT, LASER ARM, MASTER ARM, ALT REL), the fuel quantity
// and EPU fuel dials on the right. Below the MIP, black louvered knee-
// well grilles sit either side of the centre pedestal.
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

export const HOOD = {
  deckHalf: 0.47, // level deck half-width
  deckY: 1.045, // deck top
  // Cheek foot sits on the sill rail top, inside the rail outer face (0.565)
  // and the canopy base, so the glare-shield edge no longer pokes through.
  cheekOuterX: 0.520,
  cheekOuterY: 0.800,
  zAft: -3.13,
  zFore: -3.50,
};

/**
 * @param {object} b  { glare, dark, black, light, metal, switches } GeoBatches
 */
export function buildHood(b) {
  const { deckHalf: dh, deckY, cheekOuterX: ox, cheekOuterY: oy, zAft, zFore } = HOOD;
  for (const s of [-1, 1]) {
    // ---- diagonal hood cheek (40 mm thick facet) ---------------------------
    b.glare.add(prism([
      [s * dh, deckY], [s * dh, deckY - 0.048],
      [s * (ox - 0.022), oy - 0.035], [s * ox, oy],
    ], zAft, zFore));
    // Rolled aft lip along the cheek edge (catches the light like the real
    // shroud's edge radius).
    const len = Math.hypot(ox - dh, deckY - oy);
    const ang = Math.atan2(deckY - oy, ox - dh);
    b.metal.add(new THREE.CylinderGeometry(0.009, 0.009, len, 8),
      s * (dh + ox) / 2, (deckY + oy) / 2 - 0.004, zAft + 0.002, 0, 0, s * (Math.PI / 2 - ang));
    // Annunciator strip set into the cheek facet (four lamp windows).
    for (let i = 0; i < 4; i++) {
      const t = 0.18 + i * 0.2;
      const x = dh + (ox - dh) * t;
      const y = deckY + (oy - deckY) * t - 0.03;
      b.black.add(new THREE.BoxGeometry(0.040, 0.022, 0.012), s * x, y, zAft + 0.004, 0, 0, -s * ang);
    }

    // ---- dark side panel under the cheek -----------------------------------
    // Polygon follows the MIP edge, the cheek underside and the tub wall.
    b.dark.add(prism([
      [s * 0.350, 0.470], [s * 0.350, 0.930], [s * dh, deckY - 0.048],
      [s * (ox - 0.022), oy - 0.035], [s * 0.510, 0.470],
    ], -3.105, -3.235));
    // Dzus-fastened sub-panel plates.
    b.light.add(new THREE.BoxGeometry(0.150, 0.180, 0.006), s * 0.440, 0.720, -3.102);
    b.light.add(new THREE.BoxGeometry(0.150, 0.150, 0.006), s * 0.440, 0.540, -3.102);

    if (s < 0) {
      // Left: IFF IDENT button, LASER ARM / MASTER ARM / ALT REL switches.
      b.light.add(new THREE.CylinderGeometry(0.011, 0.011, 0.012, 14), -0.440, 0.785, -3.095, Math.PI / 2, 0, 0);
      for (const [y, x] of [[0.735, -0.465], [0.690, -0.465], [0.640, -0.415]]) {
        b.metal.add(new THREE.CylinderGeometry(0.008, 0.008, 0.008, 10), x, y, -3.096, Math.PI / 2, 0, 0);
        b.switches.add(new THREE.CylinderGeometry(0.0022, 0.003, 0.026, 6), x, y + 0.006, -3.084, Math.PI / 2 - 0.5, 0, 0);
      }
      b.black.add(new THREE.CylinderGeometry(0.010, 0.010, 0.010, 14), -0.405, 0.735, -3.095, Math.PI / 2, 0, 0);
      for (const y of [0.585, 0.545, 0.505]) {
        b.switches.add(new THREE.BoxGeometry(0.012, 0.012, 0.014), -0.460, y, -3.094);
        b.switches.add(new THREE.BoxGeometry(0.012, 0.012, 0.014), -0.420, y, -3.094);
      }
    } else {
      // Right: fuel quantity (big) and EPU fuel dials (engine stack is on the MIP).
      for (const [y, r] of [[0.735, 0.042], [0.585, 0.030]]) {
        b.black.add(new THREE.CylinderGeometry(r, r, 0.010, 20), 0.440, y, -3.094, Math.PI / 2, 0, 0);
        b.metal.add(new THREE.TorusGeometry(r, 0.0035, 5, 20), 0.440, y, -3.088);
        b.light.add(new THREE.BoxGeometry(0.003, r * 0.8, 0.003), 0.440, y + r * 0.3, -3.086, 0, 0, -0.6 - y);
      }
    }

    // ---- black louvered knee-well grilles below the MIP --------------------
    const gx = s * 0.200;
    // Deep black pocket behind a lighter divider web (2 columns x 3 rows).
    const T = -0.262;
    const ct = Math.cos(T);
    const st = Math.sin(T);
    // Offsets along the tilted face: dy up the face -> (y, z).
    const at = (dy, dz) => [0.395 + dy * ct - dz * st, -3.118 + dy * st + dz * ct];
    let [y, z] = at(0, 0);
    b.black.add(new THREE.BoxGeometry(0.180, 0.150, 0.016), gx, y, z, T, 0, 0);
    for (const dy of [-0.075, -0.025, 0.025, 0.075]) {
      [y, z] = at(dy, 0.012);
      b.dark.add(new THREE.BoxGeometry(0.180, 0.008, 0.010), gx, y, z, T, 0, 0);
    }
    for (const dx of [-0.090, 0, 0.090]) {
      [y, z] = at(0, 0.012);
      b.dark.add(new THREE.BoxGeometry(0.008, 0.150, 0.010), gx + dx, y, z, T, 0, 0);
    }
  }
}
