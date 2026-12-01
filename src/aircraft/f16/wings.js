// Cropped-delta wings with LEFs/flaperons/LAU-129 rails and the all-moving
// horizontal stabilators.
import * as THREE from 'three';
import { createAirfoilSurface, createAirfoilPanels, hingeStripGeometry, loftRings } from './geometry.js';
import { glowTexture } from './textures.js';
import { LEF_HINGE_Z0, LEF_HINGE_SLOPE, WING, WING_FILLET, STAB } from './constants.js';

// Flaperon hinge line (straight, parallel to the TE) and span, at the user's
// outline (7n0): 0.46 m ahead of the TE, from the root fillet out to ~75% semi-span.
// Wing planform (I-C64, refs 02/03 + the published reference wing): straight
// TE at z 3.40 (was 3.10), 40° LE, structural tip at x ±4.572 (30 ft span),
// centreline chord 4.966 m, tip chord 1.13 m -> 27.87 m² (300 ft²).
// The numbers live in constants.js (shared with the skin layout in textures.js).
const WING_TE_Z = WING.TE_Z;
const WING_ROOT_LE_Z = WING.ROOT_LE_Z; // at x 0.85 (root chord 4.253 m)
const WING_TIP_LE_Z = WING.TIP_LE_Z;   // at x 4.572 (tip chord 1.13 m)
const FLAP_HINGE_Z = WING.FLAP_HINGE_Z;
const FLAP_X0 = WING.FLAP_X0;
const FLAP_X1 = WING.FLAP_X1;

export function buildWings(group, M, navLights) {
  const { bodyMat, darkTrimMat, wingMatR, wingMatL } = M;
  // -------------------------------------------------------------------------
  // 5. Razor-thin cropped-delta wings (40° LE, 0° TE, 4% t/c) + LERX blend
  // -------------------------------------------------------------------------
  // Geometry: root LE z = -0.853 at x = ±0.85, TE dead straight at z = +3.40.
  // root chord 4.253 m, tip chord 1.13 m at ±4.572 -> LE sweep exactly 40.0°.
  const flaperons = [];
  const leFlaps = [];

  for (const side of [-1, 1]) {
    const wingMat = side < 0 ? wingMatL : wingMatR;

    // Wing-root blended fillet fairing.
    const fillet = new THREE.Mesh(
      createAirfoilSurface({
        // LE lies on the wing's own 40° leading-edge line (z = -0.853 + 0.839·(|x|-0.85)),
        // so the blend never runs ahead of the wing LE as a loose triangle.
        rootLE: [side * WING_FILLET.X0, 0.02, WING_FILLET.ROOT_LE_Z],
        rootTE: [side * WING_FILLET.X0, 0.02, WING_FILLET.ROOT_TE_Z],
        tipLE:  [side * WING_FILLET.X1, 0.02, WING_FILLET.TIP_LE_Z],
        tipTE:  [side * WING_FILLET.X1, 0.02, WING_FILLET.TIP_TE_Z],
        rootThick: 0.10,
        tipThick: 0.10,
        normalAxis: 'y',
        camber: 0.02,
      }),
      bodyMat,
    );
    group.add(fillet);

    // Main wing: root chord 4.253, tip chord 1.13, 4% thickness. The leading-edge
    // flap and the flaperon are CARVED out of this one aerofoil surface
    // (I-C63): each is the wing's own section between its hinge line and the
    // edge, flush with the skin, with an 8 mm hinge gap and a dark filler strip.
    const X0 = WING.X0;
    const X1 = WING.X1;
    const wingSurface = {
      rootLE: [side * X0, 0.02, WING_ROOT_LE_Z],
      rootTE: [side * X0, 0.02, WING_TE_Z],
      tipLE:  [side * X1, 0.02, WING_TIP_LE_Z],
      tipTE:  [side * X1, 0.02, WING_TE_Z],
      rootThick: 0.170,
      tipThick: 0.050,
      normalAxis: 'y',
      camber: 0.02,
    };
    const sAt = (x) => (x - X0) / (X1 - X0);
    const leZ = (s) => WING_ROOT_LE_Z + (WING_TIP_LE_Z - WING_ROOT_LE_Z) * s;
    const chordAt = (s) => WING_TE_Z - leZ(s);
    const cOfZ = (s, z) => (z - leZ(s)) / chordAt(s);
    // LEF hinge: swept line z = LEF_HINGE_Z0 + LEF_HINGE_SLOPE * |x| (13% chord
    // at the root, 34% at the tip). Flaperon hinge: z = FLAP_HINGE_Z, from just
    // outboard of the root fillet to 70% semi-span.
    const lefC = (s) => cOfZ(s, LEF_HINGE_Z0 + LEF_HINGE_SLOPE * (X0 + (X1 - X0) * s));
    const flapC = (s) => cOfZ(s, FLAP_HINGE_Z);
    const sL0 = 0.02;
    const sL1 = 0.98;
    const sF0 = sAt(FLAP_X0);
    const sF1 = sAt(FLAP_X1);
    const wing = new THREE.Mesh(
      createAirfoilPanels(wingSurface, [
        // Full-chord slivers at the root and tip keep the LE inside the wing mesh.
        { s0: 0, s1: sL0, cA: [0, 1], cB: [0, 1] },
        { s0: sL0, s1: sF0, cA: [lefC(sL0), 1], cB: [lefC(sF0), 1] },
        { s0: sF0, s1: sF1, cA: [lefC(sF0), flapC(sF0)], cB: [lefC(sF1), flapC(sF1)] },
        { s0: sF1, s1: sL1, cA: [lefC(sF1), 1], cB: [lefC(sL1), 1] },
        { s0: sL1, s1: 1, cA: [0, 1], cB: [0, 1] },
      ]),
      wingMat,
    );
    wing.name = side < 0 ? 'wingL' : 'wingR';
    group.add(wing);
    const GAP = 0.008;
    const hingeStrip = (xa, za, xb, zb) => new THREE.Mesh(
      hingeStripGeometry([side * xa, 0.02, za], [side * xb, 0.02, zb], [0, 0, 1], 0.03), darkTrimMat,
    );
    const xOf = (s) => X0 + (X1 - X0) * s;
    group.add(hingeStrip(xOf(sL0), LEF_HINGE_Z0 + LEF_HINGE_SLOPE * xOf(sL0), xOf(sL1), LEF_HINGE_Z0 + LEF_HINGE_SLOPE * xOf(sL1)));
    group.add(hingeStrip(FLAP_X0, FLAP_HINGE_Z, FLAP_X1, FLAP_HINGE_Z));

    // Leading-edge flap: the wing's own nose section, hinged about the swept
    // hinge line (the pivot origin lies on that line at x = 0).
    const lefPivot = new THREE.Group();
    lefPivot.name = side < 0 ? 'lefL' : 'lefR';
    lefPivot.position.set(0, 0.02, LEF_HINGE_Z0);
    const lS0 = sL0 + 0.002;
    const lS1 = sL1 - 0.002;
    const lef = new THREE.Mesh(
      createAirfoilPanels({ ...wingSurface, origin: [0, 0.02, LEF_HINGE_Z0] }, [
        { s0: lS0, s1: lS1, cA: [0, lefC(lS0) - GAP / chordAt(lS0)], cB: [0, lefC(lS1) - GAP / chordAt(lS1)] },
      ]),
      wingMat,
    );
    lefPivot.add(lef);
    group.add(lefPivot);
    leFlaps.push({ side, pivot: lefPivot, mesh: lef });

    // Flaperon: the wing's own trailing-edge section aft of the hinge line.
    const flapPivot = new THREE.Group();
    flapPivot.name = side < 0 ? 'flaperonL' : 'flaperonR';
    const flapOrigin = [side * (FLAP_X0 + FLAP_X1) / 2, 0.02, FLAP_HINGE_Z];
    flapPivot.position.set(...flapOrigin);
    const fS0 = sF0 + 0.0015;
    const fS1 = sF1 - 0.0015;
    const flapMesh = new THREE.Mesh(
      createAirfoilPanels({ ...wingSurface, origin: flapOrigin }, [
        { s0: fS0, s1: fS1, cA: [flapC(fS0) + GAP / chordAt(fS0), 1], cB: [flapC(fS1) + GAP / chordAt(fS1), 1] },
      ]),
      wingMat,
    );
    flapMesh.name = side < 0 ? 'flaperonMeshL' : 'flaperonMeshR';
    flapPivot.add(flapMesh);
    group.add(flapPivot);
    flaperons.push({ side, pivot: flapPivot, mesh: flapMesh });

    // Wingtip LAU-129 launch rail: a slim airframe-grey lofted rail spanning
    // x = ±4.555 .. ±4.805 (9.61 m over the rails; 9.83 m with the wingtip
    // AIM-9X fins). Its centreline sits at the wing's mid-thickness and its
    // inner edge is sunk 17 mm into the tip; the ends taper into fairings.
    const railRings = [
      { z: 1.84, rx: 0.040, ry: 0.022, y: 0.02, flatBottom: 0.5 },
      { z: 1.96, rx: 0.125, ry: 0.046, y: 0.02, flatBottom: 0.5 },
      { z: 3.56, rx: 0.125, ry: 0.046, y: 0.02, flatBottom: 0.5 },
      { z: 3.70, rx: 0.050, ry: 0.024, y: 0.02, flatBottom: 0.5 },
    ];
    const rail = new THREE.Mesh(loftRings(railRings, 16, { capStart: true, capEnd: true }), bodyMat);
    rail.name = side < 0 ? 'railL' : 'railR';
    rail.position.set(side * 4.68, 0, 0);
    group.add(rail);

    // Wingtip navigation light: port red, starboard green.
    const lightColor = side < 0 ? 0xff2b2b : 0x2bff6a;
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.042, 8, 6),
      new THREE.MeshBasicMaterial({ color: lightColor, toneMapped: false }),
    );
    bulb.position.set(side * 4.76, 0.04, 2.02);
    group.add(bulb);
    navLights.bulbs.push(bulb);

    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: lightColor, transparent: true, opacity: 0.72,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    halo.scale.set(0.22, 0.22, 1);
    halo.position.set(side * 4.700, 0.04, 2.02);
    group.add(halo);
    navLights.halos.push(halo);
  }

  // -------------------------------------------------------------------------
  // 7. Big-tail all-moving horizontal stabilators (5.57 m span, 10° anhedral)
  // -------------------------------------------------------------------------
  const stabPivotL = new THREE.Group();
  const stabPivotR = new THREE.Group();
  stabPivotL.position.set(-STAB.PIVOT_X, STAB.PIVOT_Y, STAB.PIVOT_Z);
  stabPivotR.position.set( STAB.PIVOT_X, STAB.PIVOT_Y, STAB.PIVOT_Z);

  for (const side of [-1, 1]) {
    // Half-span 2.145 m, LE 40° sweep, tip drops 0.38 m (10° anhedral).
    // Planform to refs 02/03 (I-C64): tip chord 0.95 m (was 0.60), tip TE just
    // ahead of the nozzle exit plane (z 7.12), TE swept aft ~7° (was 10.6°).
    // Root LE z 4.37, root TE z 6.85 (pivot unchanged at z 5.45).
    const stab = new THREE.Mesh(
      createAirfoilSurface({
        rootLE: [0, 0, STAB.ROOT_LE_Z],
        rootTE: [0, 0, STAB.ROOT_TE_Z],
        tipLE:  [side * STAB.HALF_SPAN, -STAB.TIP_DROP, STAB.TIP_LE_Z],
        tipTE:  [side * STAB.HALF_SPAN, -STAB.TIP_DROP, STAB.TIP_TE_Z],
        rootThick: 0.115,
        tipThick: 0.045,
        normalAxis: 'y',
        camber: 0,
      }),
      side < 0 ? wingMatL : wingMatR,
    );
    stab.name = side < 0 ? 'stabL' : 'stabR';
    (side < 0 ? stabPivotL : stabPivotR).add(stab);
  }
  group.add(stabPivotL, stabPivotR);
  return { flaperons, leFlaps, stabPivotL, stabPivotR };
}
