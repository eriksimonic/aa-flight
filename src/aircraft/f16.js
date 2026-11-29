// Detailed procedural F-16C Block 50 exterior. Nose points -Z, up +Y, right +X.
//
// Published Lockheed Martin F-16C Block 50 3-view dimensions reproduced here:
//   • overall length incl. pitot probe          15.06 m  (z = -7.86 .. +7.20)
//   • structural length (radome tip .. nozzle)  14.56 m  (z = -7.36 .. +7.20)
//   • bare cropped-delta wing span               9.45 m  (x = ±4.725)
//   • span over wingtip LAU-129 rails            9.96 m  (x = ±4.98)
//   • overall height, gear down                  5.09 m  (y = -1.56 .. +3.53)
//   • horizontal stabilator span                 5.57 m  (x = ±2.785)
//   • main landing gear track                    2.36 m  (x = ±1.18)
//
// Cockpit interior contract (src/aircraft/cockpit.js): HUD combiner at
// y = 1.13 / z = -3.38, canopy rails at x = ±0.56 / y = 0.80 / z = -2.35, rear
// bow z = -1.00. The bubble therefore stays at y >= 1.38 over z = -3.48..-2.00
// so the combiner is never clipped, and the fuselage top is cut away for
// y > 0.62, z ∈ (-3.68, -1.00), |x| < 0.59.
//
// The airframe is assembled from small modules in ./f16/: textures (Compass
// Ghost FS 36118 / FS 36270 / FS 36375 livery, a.k.a. Compass Ghost), geometry builders, forebody
// (radome, MCID intake, canopy), wings (LEFs, flaperons, LAU-129 rails), tail,
// engine (F110 nozzle + afterburner), stores and landing gear.
import * as THREE from 'three';
import { createF16Materials } from './f16/materials.js';
import { createExternalPilot } from './f16/pilot.js';
import { buildForebody } from './f16/forebody.js';
import { buildWings } from './f16/wings.js';
import { buildTail } from './f16/tail.js';
import { buildEngine } from './f16/engine.js';
import { buildStores } from './f16/stores.js';
import { buildGear } from './f16/gear.js';
import { LEF_HINGE_SLOPE, clamp } from './f16/constants.js';


export function createF16() {
  const group = new THREE.Group();
  group.name = 'F-16C';
  const M = createF16Materials();
  const navLights = { bulbs: [], halos: [] };

  const fore = buildForebody(group, M, navLights);
  const wings = buildWings(group, M, navLights);
  const tail = buildTail(group, M, navLights);
  const engine = buildEngine(group, M);
  const pilotGroup = createExternalPilot();
  group.add(pilotGroup);
  const stores = buildStores(group, M);
  const gear = buildGear(group, M);

  group.userData = {
    ...gear,
    ...engine,
    ...stores,
    canopy: fore.canopy,
    glassMat: M.glassMat,
    pilotGroup,
    navLights,
    stabPivotL: wings.stabPivotL,
    stabPivotR: wings.stabPivotR,
    flaperons: wings.flaperons,
    leFlaps: wings.leFlaps,
    rudderPivot: tail.rudderPivot,
    speedbrakes: tail.speedbrakes,
    _time: 0,
    _sb: 0,
    _lef: 0,
  };

  // Real-time shadows: the opaque airframe casts onto terrain and itself, while
  // glass, additive afterburner glow and the nav-light sprites are skipped (a
  // transparent shadow would blacken the terrain under the canopy).
  group.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.some((m) => !m || m.transparent || m.blending === THREE.AdditiveBlending)) return;
    o.castShadow = true;
    o.receiveShadow = true;
  });

  return group;
}

/** Animate the exterior details from flight telemetry and camera mode. */
export function updateF16Visual(model, flight, dt, mode = 'chase', started = true) {
  const ud = model.userData;
  ud._time = (ud._time || 0) + dt;

  // Toggle cockpit vs external appearance (canopy tint & pilot visibility)
  const inCockpit = started && mode === 'cockpit';
  if (ud.pilotGroup) ud.pilotGroup.visible = !inCockpit;
  if (ud.glassMat) {
    const targetOpacity = inCockpit ? 0.08 : 0.54;
    if (Math.abs(ud.glassMat.opacity - targetOpacity) > 0.005) {
      ud.glassMat.opacity = targetOpacity;
      ud.glassMat.color.setHex(inCockpit ? 0x9ab8b4 : 0xc6a055);
      ud.glassMat.roughness = inCockpit ? 0.14 : 0.07;
      ud.glassMat.needsUpdate = true;
    }
  }

  // Landing gear: fold cleanly into belly bays (never poke through wings!)
  const gp = flight.gearPos ?? 1;
  const retract = 1 - gp;
  ud.gearGroup.visible = gp > 0.02;
  if (ud.gearGroup.visible) {
    // Nose gear folds aft into the fuselage bay.
    ud.noseGearPivot.rotation.x = retract * 1.48;
    ud.noseGearPivot.scale.setScalar(0.35 + 0.65 * gp);
    ud.noseDoorPivot.rotation.z = -retract * 1.45;
    // Main gear folds inward/upward beneath the belly.
    for (const mg of ud.mainGearPivots) {
      mg.pivot.rotation.z = -mg.side * retract * 1.35;
      mg.pivot.rotation.x = retract * 0.45;
      mg.pivot.scale.setScalar(0.3 + 0.7 * gp);
    }
    for (const md of ud.mainDoorPivots) {
      md.pivot.rotation.z = -md.side * retract * 1.48;
    }
    // NOTE: the procedural tyres are smooth (treadless) cylinders, so a spin
    // about their axle produces no visible motion; skipping it also keeps every
    // conservative geometry AABB tight for culling and the 3-view dimension
    // measurement.
  }

  // Afterburner, nozzle iris and plume glow.
  const ab = flight.afterburner ? 1 : 0;
  const glow = clamp(((flight.throttle ?? 0) - 0.50) / 0.50, 0, 1);
  const flicker = 0.92 + 0.08 * Math.sin(ud._time * 65);
  ud.flameHolder.material.opacity = 0.08 + glow * 0.55 + ab * 0.35;
  ud.burnerGlow.material.opacity = (glow * 0.38 + ab * 0.52) * flicker;
  ud.burnerGlow.scale.set(0.85 + ab * 0.22, 0.85 + ab * 0.22, 0.55 + glow * 0.45 + ab * 0.55 * flicker);
  ud.burnerCore.material.opacity = ab * 0.82 * flicker;
  ud.burnerCore.scale.set(0.85 + ab * 0.2, 0.85 + ab * 0.2, 0.65 + ab * 0.5 * flicker);
  for (let i = 0; i < ud.shockDiamonds.length; i++) {
    const d = ud.shockDiamonds[i];
    d.material.opacity = ab * (0.72 - i * 0.18) * flicker;
    d.position.z = 0.42 + i * (0.58 + 0.06 * flicker);
  }
  // Collapse the additive plume while the burner is off so it never inflates
  // the airframe's measured length (and never renders needlessly).
  ud.burnerGroup.scale.z = 0.001 + ab * 0.999;

  // GE F110-GE-129 iris: constricted in dry cruise, flared wide in afterburner.
  const nozzleScale = 0.90 + glow * 0.04 + ab * 0.16;
  for (const petal of ud.nozzlePetals) petal.scale.set(nozzleScale, nozzleScale, 1);

  // Leading-edge flaps: flight.lefDeg when the sim provides it, else AoA-driven.
  const aoaDeg = Number.isFinite(flight.aoa) ? flight.aoa * (180 / Math.PI) : 0;
  const lefTargetDeg = Number.isFinite(flight.lefDeg)
    ? clamp(flight.lefDeg, 0, 25)
    : clamp(aoaDeg * 1.2, 0, 22);
  const lefRate = Math.min(1, dt * 6);
  ud._lef += (lefTargetDeg - ud._lef) * lefRate;
  const lefRad = (ud._lef * Math.PI) / 180;
  // Rotate each LEF about its own swept hinge line (root -> tip along the 40°
  // leading edge) so the panel droops without opening a hinge gap.
  const tiltAxis = new THREE.Vector3(1, 0, LEF_HINGE_SLOPE);
  for (const lef of ud.leFlaps) {
    tiltAxis.set(lef.side, 0, LEF_HINGE_SLOPE).normalize();
    lef.pivot.quaternion.setFromAxisAngle(tiltAxis, -lef.side * lefRad);
  }

  // Control surfaces: stabilators, flaperons, rudder, speedbrakes.
  const pitch = flight.controls?.pitch || 0;
  const roll = flight.controls?.roll || 0;
  const yaw = flight.controls?.yaw || 0;
  const flap = flight.flapPos || 0;

  ud.stabPivotL.rotation.x = -pitch * 0.32 + roll * 0.09;
  ud.stabPivotR.rotation.x = -pitch * 0.32 - roll * 0.09;
  for (const fl of ud.flaperons) {
    fl.pivot.rotation.x = flap * 0.28 + fl.side * roll * 0.22;
  }
  ud.rudderPivot.rotation.y = -yaw * 0.32;

  const sbTarget = flight.brake && !flight.onGround ? 1 : 0;
  ud._sb = (ud._sb || 0) + (sbTarget - (ud._sb || 0)) * Math.min(1, dt * 8);
  for (const sb of ud.speedbrakes) {
    sb.pivot.rotation.y = sb.side * ud._sb * 0.58;
    sb.pivot.rotation.x = sb.vert * ud._sb * 0.24;
  }
}
