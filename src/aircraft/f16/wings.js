// Cropped-delta wings with LEFs/flaperons/LAU-129 rails and the all-moving
// horizontal stabilators.
import * as THREE from 'three';
import { createAirfoilSurface, loftRings } from './geometry.js';
import { glowTexture } from './textures.js';
import { LEF_HINGE_Z0 } from './constants.js';

export function buildWings(group, M, navLights) {
  const { bodyMat, wingMatR, wingMatL } = M;
  // -------------------------------------------------------------------------
  // 5. Razor-thin cropped-delta wings (40° LE, 0° TE, 4% t/c) + LERX blend
  // -------------------------------------------------------------------------
  // Geometry: root LE z = -1.27 at x = ±0.85, TE dead straight at z = +3.10.
  // root chord 4.37 m, tip chord 1.12 m at ±4.725 -> LE sweep exactly 40.0°.
  const flaperons = [];
  const leFlaps = [];

  for (const side of [-1, 1]) {
    const wingMat = side < 0 ? wingMatL : wingMatR;

    // Wing-root blended fillet fairing.
    const fillet = new THREE.Mesh(
      createAirfoilSurface({
        // LE lies on the wing's own 40° leading-edge line (z = -1.27 + 0.839·(|x|-0.85)),
        // so the blend never runs ahead of the wing LE as a loose triangle.
        rootLE: [side * 0.60, 0.02, -1.48],
        rootTE: [side * 0.60, 0.02, 2.45],
        tipLE:  [side * 1.22, 0.02, -0.96],
        tipTE:  [side * 1.22, 0.02, 2.92],
        rootThick: 0.10,
        tipThick: 0.10,
        normalAxis: 'y',
        camber: 0.02,
      }),
      bodyMat,
    );
    group.add(fillet);

    // Main wing: root chord 4.37, tip chord 1.12, 4% thickness.
    const wing = new THREE.Mesh(
      createAirfoilSurface({
        rootLE: [side * 0.85, 0.02, -1.27],
        rootTE: [side * 0.85, 0.02,  3.10],
        tipLE:  [side * 4.725, 0.02,  1.98],
        tipTE:  [side * 4.725, 0.02,  3.10],
        rootThick: 0.170,
        tipThick: 0.050,
        normalAxis: 'y',
        camber: 0.02,
      }),
      wingMat,
    );
    wing.name = side < 0 ? 'wingL' : 'wingR';
    group.add(wing);

    // Articulated leading-edge flap, built in wing coordinates and hinged about
    // the swept (40°) hinge line so it droops without opening a gap.
    const lefPivot = new THREE.Group();
    lefPivot.name = side < 0 ? 'lefL' : 'lefR';
    lefPivot.position.set(0, 0.02, LEF_HINGE_Z0);
    const lef = new THREE.Mesh(
      createAirfoilSurface({
        // Local Z is shifted so the hinge line passes through the pivot origin.
        // Root runs inboard into the LERX/fillet so its inboard edge is buried
        // in the airframe (was x 0.88, a loose open edge past the wing root).
        rootLE: [side * 0.62, 0, -1.24 - LEF_HINGE_Z0],
        rootTE: [side * 0.62, 0, -0.72 - LEF_HINGE_Z0],
        tipLE:  [side * 4.70, 0,  1.99 - LEF_HINGE_Z0],
        tipTE:  [side * 4.70, 0,  2.51 - LEF_HINGE_Z0],
        rootThick: 0.055,
        tipThick: 0.026,
        normalAxis: 'y',
        camber: 0.01,
      }),
      wingMat,
    );
    lefPivot.add(lef);
    group.add(lefPivot);
    leFlaps.push({ side, pivot: lefPivot, mesh: lef });

    // Flush single-piece trailing-edge flaperon on the dead-straight TE.
    const flapPivot = new THREE.Group();
    flapPivot.position.set(side * 2.85, 0.02, 2.74);
    const flapMesh = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.048, 0.36), wingMat);
    flapMesh.position.set(0, 0, 0.18);
    flapPivot.add(flapMesh);
    group.add(flapPivot);
    flaperons.push({ side, pivot: flapPivot });

    // Wingtip LAU-129 launch rail: a slim airframe-grey lofted rail spanning
    // x = ±4.72 .. ±4.98 (9.96 m span with the rails, AIM-9 lug width kept).
    // Its centreline sits at the wing's mid-thickness so it is half-embedded in
    // the tip, and the ends taper into nose/tail fairings.
    const railRings = [
      { z: 1.54, rx: 0.040, ry: 0.022, y: 0.02, flatBottom: 0.5 },
      { z: 1.66, rx: 0.125, ry: 0.046, y: 0.02, flatBottom: 0.5 },
      { z: 3.26, rx: 0.125, ry: 0.046, y: 0.02, flatBottom: 0.5 },
      { z: 3.40, rx: 0.050, ry: 0.024, y: 0.02, flatBottom: 0.5 },
    ];
    const rail = new THREE.Mesh(loftRings(railRings, 16, { capStart: true, capEnd: true }), bodyMat);
    rail.name = side < 0 ? 'railL' : 'railR';
    rail.position.set(side * 4.85, 0, 0);
    group.add(rail);

    // Wingtip navigation light: port red, starboard green.
    const lightColor = side < 0 ? 0xff2b2b : 0x2bff6a;
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.042, 8, 6),
      new THREE.MeshBasicMaterial({ color: lightColor, toneMapped: false }),
    );
    bulb.position.set(side * 4.93, 0.04, 1.72);
    group.add(bulb);
    navLights.bulbs.push(bulb);

    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: lightColor, transparent: true, opacity: 0.72,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    halo.scale.set(0.22, 0.22, 1);
    halo.position.set(side * 4.870, 0.04, 1.72);
    group.add(halo);
    navLights.halos.push(halo);
  }

  // -------------------------------------------------------------------------
  // 7. Big-tail all-moving horizontal stabilators (5.57 m span, 10° anhedral)
  // -------------------------------------------------------------------------
  const stabPivotL = new THREE.Group();
  const stabPivotR = new THREE.Group();
  stabPivotL.position.set(-0.64, 0.02, 5.45);
  stabPivotR.position.set( 0.64, 0.02, 5.45);

  for (const side of [-1, 1]) {
    // Half-span 2.145 m, LE 40° sweep, tip drops 0.38 m (10° anhedral).
    const stab = new THREE.Mesh(
      createAirfoilSurface({
        rootLE: [0, 0, -1.05],
        rootTE: [0, 0,  0.95],
        tipLE:  [side * 2.145, -0.38,  0.75],
        tipTE:  [side * 2.145, -0.38,  1.35],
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
