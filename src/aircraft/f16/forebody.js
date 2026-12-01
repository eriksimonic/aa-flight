// F-16C forebody: radome + probes, blended fuselage with the cockpit cutout,
// dorsal spine, MCID intake and the frameless bubble canopy.
import * as THREE from 'three';
import { loftRings, loftArch } from './geometry.js';

/** Cockpit-side canopy glass: faint gold-grey tint + smooth Fresnel sheen. */
function canopyInnerMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTint: { value: new THREE.Color(0xb8b090) },
      uSheen: { value: new THREE.Color(0xdde8f0) },
      uBase: { value: 0.035 },
      uFresnel: { value: 0.22 },
    },
    vertexShader: /* glsl */`
      varying vec3 vN;
      varying vec3 vV;
      varying float vUp;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        vUp = position.y;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uTint;
      uniform vec3 uSheen;
      uniform float uBase;
      uniform float uFresnel;
      varying vec3 vN;
      varying vec3 vV;
      varying float vUp;
      void main() {
        float ndv = abs(dot(normalize(vN), normalize(vV)));
        float fres = pow(1.0 - ndv, 4.0);
        // Slightly more sky sheen on the upper bubble than near the sills.
        float up = smoothstep(0.75, 1.35, vUp);
        vec3 col = mix(uTint, uSheen, fres);
        float a = uBase + fres * uFresnel * (0.6 + 0.4 * up);
        gl_FragColor = vec4(col, clamp(a, 0.0, 0.45));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
  });
}

/**
 * Swept, tapered thin blade antenna (UHF / IFF). Chord runs along +Z, height
 * along +Y from the spine seat, thickness along X. Root chord is wide, the
 * tip narrow, and the leading edge sweeps aft toward the tip.
 */
function bladeAntennaGeometry(rootChord, tipChord, height, sweep, thick) {
  const h = rootChord / 2;
  const t = tipChord / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-h, 0);
  shape.lineTo(-t + sweep, height);
  shape.lineTo(t + sweep, height);
  shape.lineTo(h, 0);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
  // Shape X -> world Z (chord), shape Y -> world Y (height), extrude -> world X.
  geo.rotateY(Math.PI / 2);
  geo.translate(-thick / 2, 0, 0);
  geo.computeVertexNormals();
  return geo;
}

/** Linear interpolation of a ring list (sorted by z) at z. */
function ringAt(rings, z) {
  if (z <= rings[0].z) return rings[0];
  for (let i = 1; i < rings.length; i++) {
    const b = rings[i];
    if (z <= b.z) {
      const a = rings[i - 1];
      const t = (z - a.z) / (b.z - a.z);
      const o = {};
      for (const k of ['rx', 'ry', 'y']) o[k] = a[k] + (b[k] - a[k]) * t;
      return o;
    }
  }
  return rings[rings.length - 1];
}

/**
 * Canopy sill fairing for one side. 'skin' runs from just inside the fuselage
 * flank (y = 0.42) out and up to the canopy base; 'frame' is a slim strip
 * hugging the bubble's lower edge. Built as a strip loft with outward normals.
 */
function sillGeometry(side, fuselageRings, canopyRings, kind, Z0 = -4.74, Z1 = -0.99, NZ = 40) {
  const prof = [];
  const sat = (v) => Math.min(1, Math.max(0, v));
  for (let k = 0; k <= NZ; k++) {
    const z = Z0 + (Z1 - Z0) * (k / NZ);
    const c = ringAt(canopyRings, z);
    const f = ringAt(fuselageRings, z);
    const st = Math.min(0.995, (0.42 - f.y) / f.ry);
    const xf = f.rx * Math.sqrt(1 - st * st);
    // Broad cockpit shoulders: over the tub the fairing bulges to x >= 0.575
    // so the interior side consoles never poke through the skin. The bulge
    // fades out behind the rear bow.
    const w = sat((z + 4.1) / 0.5) * (1 - sat((z + 1.0) / 1.0));
    const xc = c.rx;
    const yc = c.y;
    let pts;
    if (kind === 'frame') {
      pts = [[xc - 0.004, yc + 0.028], [xc + 0.018, yc + 0.020], [xc + 0.026, yc - 0.004], [xc + 0.014, yc - 0.016]];
    } else {
      // Quadratic Bezier: canopy / spine edge -> bulge -> fuselage flank.
      const p0 = [xc + 0.010, yc - 0.010];
      const xb = Math.max(xc, xf) * (1 - w) + Math.max(xc, xf, 0.575) * w;
      const p1 = [xb + 0.035, 0.56];
      // Ahead of the cockpit (windscreen nose) the fairing is a tight fillet
      // under the glass edge; along the spine it settles onto the fuselage
      // skin, so both ends die into the body instead of ending as a step.
      const wf = 1 - sat((z + 4.7) / 0.6);
      const wa = sat((z + 0.9) / 2.2);
      const s56 = Math.min(0.995, (0.56 - f.y) / f.ry);
      const xSkin = f.rx * Math.sqrt(1 - s56 * s56);
      p1[0] += (xc + 0.05 - p1[0]) * wf + (xSkin - 0.01 - p1[0]) * wa;
      p1[1] += (yc - 0.06 - p1[1]) * wf;
      // Foot sunk below the cut edge (y 0.45) into the flank so no sky shows.
      const p2 = [xf - 0.030, 0.36];
      pts = [];
      for (let i = 0; i <= 6; i++) {
        const t = i / 6;
        const u = 1 - t;
        pts.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
      }
    }
    prof.push({ z, pts });
  }
  const n = prof[0].pts.length;
  const pos = [];
  const uv = [];
  for (let k = 0; k < prof.length; k++) {
    for (let i = 0; i < n; i++) {
      const [x, y] = prof[k].pts[i];
      pos.push(side * x, y, prof[k].z);
      uv.push(side > 0 ? 0.06 + 0.04 * (i / (n - 1)) : 0.44 - 0.04 * (i / (n - 1)), 0.08 + 0.22 * (k / NZ));
    }
  }
  const idx = [];
  for (let k = 0; k < prof.length - 1; k++) {
    for (let i = 0; i < n - 1; i++) {
      const a = k * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      // Points run top -> bottom; for the right side (+x) this winding faces outward.
      if (side > 0) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

export function buildForebody(group, M, navLights) {
  const { bodyMat, spineMat, darkTrimMat, radomeMat, metalMat, titaniumMat, intakeInnerMat, intakeThroatMat, glassMat, frameMat } = M;
  // -------------------------------------------------------------------------
  // 1. Tangent-ogive radome, pitot probe, AoA vanes & TAT probes
  //    Structural tip z = -7.36, base z = -5.15, slightly downturned axis.
  // -------------------------------------------------------------------------
  // The base ring is IDENTICAL to the first fuselage ring (same radii, same
  // flatBottom, same 32 segments), so radome and forebody skin share every
  // vertex along the joint: one closed surface, no step or crack under the
  // nose (I-C55; the old 0.85 flatBottom / 28-segment base left a 4 cm open
  // crescent below the radome).
  const radomeRings = [
    { z: -7.36, rx: 0.018, ry: 0.016, y: 0.055 },
    { z: -7.20, rx: 0.085, ry: 0.074, y: 0.058 },
    { z: -6.98, rx: 0.155, ry: 0.136, y: 0.062 },
    { z: -6.70, rx: 0.235, ry: 0.205, y: 0.070 },
    { z: -6.36, rx: 0.315, ry: 0.275, y: 0.080 },
    { z: -6.00, rx: 0.380, ry: 0.332, y: 0.092 },
    { z: -5.62, rx: 0.424, ry: 0.382, y: 0.104 },
    { z: -5.35, rx: 0.445, ry: 0.408, y: 0.112 },
    { z: -5.15, rx: 0.452, ry: 0.422, y: 0.118 },
  ].map((r) => ({ ...r, flatBottom: 0.94 }));
  const radome = new THREE.Mesh(loftRings(radomeRings, 32, { capStart: true }), radomeMat);
  radome.name = 'radome';
  group.add(radome);

  // Four metallic lightning-diverter strips laid along the radome ogive.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Follow a cone generator from the nose (r 0.135) to the radome base.
    const p0 = new THREE.Vector3(ca * 0.150, 0.066 + sa * 0.130, -7.02);
    const p1 = new THREE.Vector3(ca * 0.372, 0.106 + sa * 0.322, -5.52);
    const fixed = new THREE.Vector3(ca * 0.020, sa * 0.020, 0);
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(0.024, 0.012, p0.distanceTo(p1) + 0.02),
      metalMat,
    );
    strip.position.copy(p0).add(p1).multiplyScalar(0.5).addScaledVector(fixed, 0.55);
    strip.lookAt(p1.clone().addScaledVector(fixed, 0.55));
    group.add(strip);
  }

  // Needle pitot probe: 0.50 m ahead of the radome tip (z = -7.86).
  const pitot = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.016, 0.50, 8), metalMat);
  pitot.rotation.x = Math.PI / 2;
  pitot.position.set(0, 0.055, -7.61);
  group.add(pitot);

  // Twin side AoA vanes and dual TAT probes on the forward fuselage.
  for (const side of [-1, 1]) {
    const vane = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.016, 0.075), darkTrimMat);
    vane.position.set(side * 0.415, 0.085, -5.90);
    group.add(vane);
    const tat = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.16, 6), metalMat);
    tat.rotation.z = Math.PI / 2;
    tat.position.set(side * 0.395, -0.06, -6.35);
    group.add(tat);
  }

  // -------------------------------------------------------------------------
  // 2. Slender wasp-waisted blended wing-body fuselage with LERX chines
  //    z = -5.15 .. +6.55, ry ≈ 0.54..0.58, flat belly, subtle gun bulge.
  // -------------------------------------------------------------------------
  const fuselageRings = [
    { z: -5.15, rx: 0.452, ry: 0.422, y: 0.118, flatBottom: 0.94, chine: 0.00 },
    { z: -4.70, rx: 0.500, ry: 0.480, y: 0.150, flatBottom: 0.90, chine: 0.05 },
    { z: -4.20, rx: 0.540, ry: 0.510, y: 0.170, flatBottom: 0.88, chine: 0.12 },
    { z: -3.60, rx: 0.570, ry: 0.530, y: 0.185, flatBottom: 0.87, chine: 0.19 },
    { z: -3.00, rx: 0.592, ry: 0.545, y: 0.195, flatBottom: 0.87, chine: 0.26 },
    { z: -2.40, rx: 0.605, ry: 0.552, y: 0.200, flatBottom: 0.88, chine: 0.32 },
    { z: -1.80, rx: 0.612, ry: 0.558, y: 0.200, flatBottom: 0.88, chine: 0.34 },
    { z: -1.20, rx: 0.612, ry: 0.560, y: 0.198, flatBottom: 0.88, chine: 0.31 },
    { z: -0.60, rx: 0.618, ry: 0.556, y: 0.192, flatBottom: 0.89, chine: 0.24 },
    { z:  0.20, rx: 0.625, ry: 0.548, y: 0.185, flatBottom: 0.90, chine: 0.16 },
    { z:  1.20, rx: 0.622, ry: 0.548, y: 0.178, flatBottom: 0.92, chine: 0.10 },
    { z:  2.20, rx: 0.615, ry: 0.552, y: 0.172, flatBottom: 0.94, chine: 0.06 },
    { z:  3.20, rx: 0.600, ry: 0.552, y: 0.166, flatBottom: 0.96, chine: 0.03 },
    { z:  4.20, rx: 0.572, ry: 0.540, y: 0.160, flatBottom: 0.98, chine: 0.01 },
    { z:  5.10, rx: 0.535, ry: 0.515, y: 0.156, flatBottom: 1.00, chine: 0.00 },
    { z:  5.85, rx: 0.500, ry: 0.490, y: 0.152, flatBottom: 1.00, chine: 0.00 },
    // Aft end concentric with the nozzle collar (engine.js: y 0.120, r 0.470).
    { z:  6.55, rx: 0.468, ry: 0.468, y: 0.120, flatBottom: 1.00, chine: 0.00 },
  ];
  // Flat belly with fuller lower corners over the chin intake (ref 01 FS150..
  // FS250 sections): the keel line is unchanged, only the corners fill out.
  {
    const boxAt = [[-5.15, 2.0], [-4.70, 2.3], [-4.20, 2.8], [-3.60, 3.2], [-0.60, 3.2], [0.20, 2.8], [1.20, 2.4], [2.20, 2.0]];
    for (const r of fuselageRings) {
      for (let i = 1; i < boxAt.length; i++) {
        if (r.z >= boxAt[i - 1][0] && r.z <= boxAt[i][0]) {
          const t = (r.z - boxAt[i - 1][0]) / (boxAt[i][0] - boxAt[i - 1][0]);
          r.boxB = boxAt[i - 1][1] + (boxAt[i][1] - boxAt[i - 1][1]) * t;
        }
      }
    }
  }
  // Extra rings exactly on the cockpit cutout's fore and aft edges, so the cut
  // follows ring lines (the old cut ran through the middle of 0.6 m quads and
  // left a sawtooth of half-quads with daylight between them, I-C50).
  const CUT_Z0 = -3.68;
  const CUT_Z1 = -1.00;
  for (const zc of [CUT_Z0, CUT_Z1]) {
    const i = fuselageRings.findIndex((r) => r.z > zc);
    const a = fuselageRings[i - 1];
    const b = fuselageRings[i];
    const t = (zc - a.z) / (b.z - a.z);
    const r = { z: zc };
    for (const k of ['rx', 'ry', 'y', 'flatBottom', 'chine', 'boxB']) r[k] = (a[k] ?? 2) + ((b[k] ?? 2) - (a[k] ?? 2)) * t;
    fuselageRings.splice(i, 0, r);
  }
  const FUS_SEG = 32;
  const fuselageGeo = loftRings(fuselageRings, FUS_SEG, { capEnd: true });
  // Open only the cockpit cutout so cockpit.js's interior stays unobstructed.
  {
    const pos = fuselageGeo.attributes.position;
    const idx = fuselageGeo.index.array;
    const keep = [];
    const inTub = (a, b, c) => {
      const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
      const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
      const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      // Cut from y 0.45: the tub is wider than the skin at the panel, and the
      // lofted sill fairing covers the flank from y 0.42 up on the outside.
      return cy > 0.45 && cz > -3.68 && cz < -1.00 && Math.abs(cx) < 0.59;
    };
    // Whole quads only (two triangles each), then the end-cap fan.
    const quadEnd = (fuselageRings.length - 1) * FUS_SEG * 6;
    for (let i = 0; i < quadEnd; i += 6) {
      const q = idx.slice(i, i + 6);
      if (inTub(q[0], q[1], q[2]) || inTub(q[3], q[4], q[5])) continue;
      keep.push(...q);
    }
    for (let i = quadEnd; i < idx.length; i++) keep.push(idx[i]);
    fuselageGeo.setIndex(keep);
    fuselageGeo.computeVertexNormals();
  }
  const fuselage = new THREE.Mesh(fuselageGeo, bodyMat);
  fuselage.name = 'fuselage';
  group.add(fuselage);

  // M61A1 Vulcan gun fairing bulge on the port (left) upper LERX root, with a
  // dark recessed muzzle louver — an unmistakable F-16 signature.
  {
    const bulge = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), bodyMat);
    bulge.scale.set(0.90, 1.15, 6.4);
    bulge.position.set(-0.615, 0.315, -2.95);
    group.add(bulge);
    const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.062, 0.34, 12), darkTrimMat);
    muzzle.rotation.x = Math.PI / 2;
    muzzle.position.set(-0.675, 0.275, -2.42);
    group.add(muzzle);
    const muzzleFace = new THREE.Mesh(new THREE.CircleGeometry(0.048, 12), intakeThroatMat);
    muzzleFace.rotation.y = Math.PI;
    muzzleFace.position.set(-0.675, 0.275, -2.60);
    group.add(muzzleFace);
  }


  // Anti-glare shield shelf: the raised frost panel the forward windscreen
  // seats on (the slim forebody deck is narrower than the canopy base).
  {
    const deck = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.02, 0.44), darkTrimMat);
    deck.position.set(0, 0.697, -3.89);
    group.add(deck);
    // Its narrow forward tongue under the windscreen nose, lying on the crown.
    const tongue = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.02, 0.50), darkTrimMat);
    tongue.position.set(0, 0.672, -4.34);
    tongue.rotation.x = -0.09;
    group.add(tongue);
  }

  // -------------------------------------------------------------------------
  // 3. Sloping dorsal spine (rear canopy bow -> fin root) + refuelling slipway
  // -------------------------------------------------------------------------
  // The first ring is the canopy's own aft section (rx 0.50, ry 0.24, y 0.712),
  // so the glass runs into the spine with no step; the sill fairing below
  // carries on aft along the spine's lower edge and closes it onto the body.
  const spineRings = [
    { z: -0.96, rx: 0.500, ry: 0.240, y: 0.712 },
    { z: -0.20, rx: 0.430, ry: 0.205, y: 0.710 },
    { z:  0.70, rx: 0.370, ry: 0.170, y: 0.690 },
    { z:  1.70, rx: 0.320, ry: 0.145, y: 0.660 },
    { z:  2.70, rx: 0.270, ry: 0.115, y: 0.630 },
    { z:  3.70, rx: 0.210, ry: 0.080, y: 0.600 },
    { z:  4.70, rx: 0.140, ry: 0.050, y: 0.575 },
    { z:  5.60, rx: 0.080, ry: 0.025, y: 0.560 },
  ];
  const spine = new THREE.Mesh(loftArch(spineRings, 14, 0, Math.PI), spineMat);
  group.add(spine);

  // Forward bulkhead closing the spine arch.
  const spineCap = new THREE.Mesh(new THREE.CircleGeometry(0.50, 20, 0, Math.PI), darkTrimMat);
  spineCap.scale.set(1, 0.48, 1);
  spineCap.rotation.y = Math.PI; // face forward (-Z)
  spineCap.position.set(0, 0.712, -0.965);
  group.add(spineCap);
  // Aft cockpit bulkhead below it: closes the fuselage section where the
  // cockpit cutout ends (z -1.00), inside the sill fairings.
  {
    const s = new THREE.Shape();
    s.moveTo(-0.50, 0.712);
    s.lineTo(-0.552, 0.60);
    s.lineTo(-0.552, 0.40);
    s.lineTo(0.552, 0.40);
    s.lineTo(0.552, 0.60);
    s.lineTo(0.50, 0.712);
    s.closePath();
    const wall = new THREE.Mesh(new THREE.ShapeGeometry(s), darkTrimMat);
    wall.rotation.y = Math.PI;
    wall.position.set(0, 0, -0.985);
    group.add(wall);
  }

  // Aft avionics deck: closed dark shelf behind the seat, from the aft
  // bulkhead forward, spanning sill to sill, so nothing below shows through the
  // canopy glass (I-C50 b5o).
  {
    const aftDeck = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.03, 1.30), darkTrimMat);
    aftDeck.position.set(0, 0.46, -1.64);
    group.add(aftDeck);
  }

  // Aerial-refuelling slipway door behind the cockpit.
  {
    const slipway = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.014, 0.50), darkTrimMat);
    slipway.position.set(0, 0.890, 0.42);
    slipway.rotation.x = 0.055;
    group.add(slipway);
    const slipFrame = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.008, 0.54), metalMat);
    slipFrame.position.set(0, 0.884, 0.42);
    slipFrame.rotation.x = 0.055;
    group.add(slipFrame);
  }

  // Swept IFF/UHF blade antennas on the spine + dorsal anti-collision strobe.
  // Each blade is seated on the spine arch with a small dark root fairing.
  {
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.55, metalness: 0.3, side: THREE.DoubleSide });
    const addBlade = (z, baseY, rootChord, tipChord, height, sweep) => {
      const blade = new THREE.Mesh(bladeAntennaGeometry(rootChord, tipChord, height, sweep, 0.008), bladeMat);
      blade.position.set(0, baseY, z);
      group.add(blade);
      const fairing = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 6), bladeMat);
      fairing.scale.set(0.022, 0.030, rootChord * 0.62);
      fairing.position.set(0, baseY - 0.005, z);
      group.add(fairing);
    };
    // UHF: ~25 cm tall, ~26 cm root chord, ~7 cm at the tip, swept aft.
    addBlade(1.55, 0.790, 0.26, 0.07, 0.25, 0.07);
    // IFF: ~20 cm tall, ~20 cm root chord, ~6 cm at the tip, swept aft.
    addBlade(3.05, 0.735, 0.20, 0.06, 0.20, 0.05);
    // Row of four small IFF "bird-slicer" blades across the nose top, just
    // ahead of the windscreen (ref 15). Seated on the forebody crown.
    for (const x of [-0.165, -0.055, 0.055, 0.165]) {
      const f = ringAt(fuselageRings, -4.98);
      const y = f.y + f.ry * Math.sqrt(1 - (x / f.rx) ** 2);
      const blade = new THREE.Mesh(bladeAntennaGeometry(0.10, 0.04, 0.075, 0.035, 0.006), bladeMat);
      blade.position.set(x, y - 0.006, -4.98);
      group.add(blade);
    }
    const strobe = new THREE.Mesh(
      new THREE.SphereGeometry(0.032, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xff3326, toneMapped: false }),
    );
    strobe.position.set(0, 0.955, -0.80);
    group.add(strobe);
  }

  // -------------------------------------------------------------------------
  // 4. MCID "Big Mouth" raked chin intake
  //    Upper splitter lip z = -3.65, lower lip z = -3.30 (35 cm side rake).
  // -------------------------------------------------------------------------
  const intakeRings = [
    { z: -3.30, rx: 0.470, ry: 0.310, y: -0.640, flatBottom: 0.95, rake: 0.35 },
    { z: -3.18, rx: 0.472, ry: 0.312, y: -0.640, flatBottom: 0.95, rake: 0.28 },
    { z: -2.80, rx: 0.474, ry: 0.318, y: -0.632, flatBottom: 0.94, rake: 0.14 },
    { z: -2.10, rx: 0.470, ry: 0.318, y: -0.614, flatBottom: 0.93, rake: 0.05 },
    { z: -1.30, rx: 0.452, ry: 0.300, y: -0.585, flatBottom: 0.92 },
    { z: -0.30, rx: 0.418, ry: 0.262, y: -0.530, flatBottom: 0.92 },
    { z:  0.70, rx: 0.360, ry: 0.210, y: -0.450, flatBottom: 0.92 },
    { z:  1.30, rx: 0.300, ry: 0.158, y: -0.372, flatBottom: 0.92 },
  ];
  // Capped at the aft end (z 1.30): the open loft edge showed as a see-through
  // curved shell from below / the left belly (I-C51 mark 2).
  const intakeBody = new THREE.Mesh(loftRings(intakeRings, 26, { capEnd: true }), bodyMat);
  group.add(intakeBody);

  // Dark raked lip band following the mouth.
  const intakeLipRings = [
    { z: -3.302, rx: 0.478, ry: 0.318, y: -0.640, flatBottom: 0.95, rake: 0.352 },
    { z: -3.212, rx: 0.478, ry: 0.318, y: -0.640, flatBottom: 0.95, rake: 0.322 },
  ];
  const intakeLip = new THREE.Mesh(loftRings(intakeLipRings, 26), darkTrimMat);
  group.add(intakeLip);

  // Deep dark S-duct throat (seen from the front as a receding duct).
  const throatRings = [
    { z: -3.285, rx: 0.452, ry: 0.296, y: -0.640, flatBottom: 0.95, rake: 0.345 },
    { z: -2.72, rx: 0.432, ry: 0.280, y: -0.626, flatBottom: 0.94 },
    { z: -2.10, rx: 0.392, ry: 0.252, y: -0.606, flatBottom: 0.94 },
  ];
  const intakeThroat = new THREE.Mesh(loftRings(throatRings, 22), intakeInnerMat);
  group.add(intakeThroat);

  // Dark cap closing the far end of the S-duct (no see-through intake).
  const throatCap = new THREE.Mesh(new THREE.CircleGeometry(1, 20), intakeThroatMat);
  throatCap.rotation.y = Math.PI; // faces forward, into the duct
  throatCap.scale.set(0.392, 0.252, 1);
  throatCap.position.set(0, -0.606, -2.105);
  group.add(throatCap);

  // Boundary-layer diverter (I-C62): a narrow recessed slot, not a slab. A dark
  // wedge pylon stands in the gap between the belly and the intake roof behind
  // the splitter lip (dark only inside the slot), and from z -2.7 aft a
  // skin-grey fairing a little narrower than the intake blends the roof into
  // the belly. Aft of z -2.1 the intake roof is already buried in the belly.
  {
    const wedge = new THREE.Mesh(loftRings([
      { z: -3.30, rx: 0.020, ry: 0.050, y: -0.306, flatBottom: 1 },
      { z: -3.00, rx: 0.160, ry: 0.055, y: -0.300, flatBottom: 1 },
      { z: -2.65, rx: 0.330, ry: 0.060, y: -0.296, flatBottom: 1 },
      { z: -2.40, rx: 0.400, ry: 0.060, y: -0.292, flatBottom: 1 },
    ], 16, { capStart: true }), darkTrimMat);
    group.add(wedge);
    const blend = new THREE.Mesh(loftRings([
      { z: -2.75, rx: 0.300, ry: 0.050, y: -0.296, flatBottom: 1 },
      { z: -2.50, rx: 0.440, ry: 0.072, y: -0.292, flatBottom: 1 },
      { z: -2.10, rx: 0.462, ry: 0.078, y: -0.290, flatBottom: 1 },
      { z: -1.30, rx: 0.448, ry: 0.070, y: -0.290, flatBottom: 1 },
    ], 16, { capStart: true }), bodyMat);
    group.add(blend);
  }

  // Iconic single vertical intake structural strut just inside the upper mouth.
  {
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.26, 0.12), titaniumMat);
    strut.position.set(0, -0.400, -3.235);
    group.add(strut);
    const strutFoot = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.045, 0.10, 8), titaniumMat);
    strutFoot.position.set(0, -0.520, -3.235);
    group.add(strutFoot);
  }

  // The splitter plate is the intake's own raked upper lip (z -3.65); the old
  // 0.92 m dark box here cut into the belly skin and read as a slab (I-C55/62).

  // ECS / chin light housings and slim navigation formation lights.
  for (const side of [-1, 1]) {
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.13, 0.30), darkTrimMat);
    housing.position.set(side * 0.478, -0.640, -3.10);
    group.add(housing);
    const lamp = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.075, 0.10),
      new THREE.MeshBasicMaterial({ color: 0xfff2cc, toneMapped: false }),
    );
    lamp.position.set(side * 0.530, -0.640, -3.14);
    group.add(lamp);
    const form = new THREE.Mesh(
      new THREE.BoxGeometry(0.02, 0.05, 0.30),
      new THREE.MeshBasicMaterial({ color: 0x6fe6a0, toneMapped: false }),
    );
    form.position.set(side * 0.505, -0.145, -0.10);
    group.add(form);
  }

  // -------------------------------------------------------------------------
  // 10. Frameless teardrop ITO bubble canopy (clears the HUD at y = 1.38+)
  // -------------------------------------------------------------------------
  const canopyRings = [
    // Long raked windscreen nose (ref 01/02/05: the glass starts ~2.6 m behind
    // the radome tip, z -4.78; it used to start at z -4.30).
    { z: -4.78, rx: 0.100, ry: 0.008, y: 0.628 },
    { z: -4.60, rx: 0.215, ry: 0.105, y: 0.650 },
    { z: -4.35, rx: 0.325, ry: 0.260, y: 0.682 },
    { z: -4.12, rx: 0.395, ry: 0.385, y: 0.700 },
    { z: -3.95, rx: 0.440, ry: 0.455, y: 0.712 },
    { z: -3.72, rx: 0.510, ry: 0.600, y: 0.722 },
    { z: -3.50, rx: 0.545, ry: 0.660, y: 0.728 },
    { z: -3.20, rx: 0.570, ry: 0.675, y: 0.732 },
    { z: -2.70, rx: 0.585, ry: 0.675, y: 0.735 },
    { z: -2.20, rx: 0.580, ry: 0.660, y: 0.732 },
    { z: -2.00, rx: 0.578, ry: 0.655, y: 0.732 },
    { z: -1.80, rx: 0.565, ry: 0.600, y: 0.728 },
    { z: -1.40, rx: 0.545, ry: 0.460, y: 0.722 },
    { z: -1.10, rx: 0.520, ry: 0.330, y: 0.716 },
    { z: -0.96, rx: 0.500, ry: 0.240, y: 0.712 },
  ];
  const canopy = new THREE.Mesh(loftArch(canopyRings, 28, 0, Math.PI), glassMat);
  canopy.name = 'canopy';
  canopy.renderOrder = 4;
  group.add(canopy);

  // Interior canopy: a CLOSED glass shell seen only from the cockpit. Every
  // view ray from the pilot crosses it exactly once, so the faint tint is
  // uniform across the whole wide fisheye frame (no seam where the open
  // exterior arch ends), and a Fresnel term brightens it smoothly toward
  // grazing angles like real polycarbonate.
  const canopyInner = new THREE.Mesh(
    loftRings(canopyRings.map((r) => ({ ...r, flatBottom: 1.0 })), 40, { capStart: true, capEnd: true }),
    canopyInnerMaterial(),
  );
  canopyInner.name = 'canopyInner';
  canopyInner.renderOrder = 4;
  canopyInner.visible = false;
  group.add(canopyInner);

  // Aft turtle deck under the glass (I-C50 q1j): a closed dark hump filling the
  // bay between the cockpit's rear bulkhead (z -1.52) and the aft wall
  // (z -0.99), 3.5-4 cm inside the bubble, with skirts down to the aft deck.
  // Without it a view from above-right crossed the bay and left through the
  // far side: either through the far glass above the sill, or through the far
  // sill fairing's culled back face (z -1.10..-0.99, behind the cockpit side
  // panels), showing the wing, pylon and apron as a light patch in the glass.
  {
    const zs = [-1.52, -1.40, -1.25, -1.10, -0.99];
    const NA = 20;
    const n = NA + 3;
    const pos = [];
    for (const z of zs) {
      const c = ringAt(canopyRings, z);
      const rx = c.rx - 0.035;
      const ry = c.ry - 0.040;
      pos.push(rx, 0.44, z);
      for (let i = 0; i <= NA; i++) {
        const a = (i / NA) * Math.PI;
        pos.push(rx * Math.cos(a), c.y + ry * Math.sin(a), z);
      }
      pos.push(-rx, 0.44, z);
    }
    const idx = [];
    for (let k = 0; k < zs.length - 1; k++) {
      for (let i = 0; i < n - 1; i++) {
        const a = k * n + i;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        idx.push(a, b, c, b, d, c); // outward (+Y on the crown)
      }
    }
    // Flat forward face (own vertices so its normals stay -Z).
    const base = pos.length / 3;
    for (let i = 0; i < n; i++) pos.push(pos[i * 3], pos[i * 3 + 1], zs[0]);
    for (let i = 1; i < n - 1; i++) idx.push(base, base + i + 1, base + i);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const turtleDeck = new THREE.Mesh(geo, darkTrimMat);
    turtleDeck.name = 'aftTurtleDeck';    group.add(turtleDeck);
  }

  // Lofted canopy sill fairings: a smooth, outward-bulging skin from the
  // fuselage flank (y = 0.42) up under the bubble's base, plus a slim dark
  // canopy frame strip along the edge (the windscreen itself is frameless).
  // The skin fairing follows the canopy edge and then the spine's lower edge
  // aft to z 1.9, where the spine has sunk into the fuselage crown: one closed,
  // smooth canopy -> spine shoulder on both sides (I-C50).
  const edgeRings = [...canopyRings, ...spineRings.slice(1)];
  for (const side of [-1, 1]) {
    group.add(new THREE.Mesh(sillGeometry(side, fuselageRings, edgeRings, 'skin', -4.74, 1.90, 72), bodyMat));
    group.add(new THREE.Mesh(sillGeometry(side, fuselageRings, canopyRings, 'frame'), frameMat));
  }
  // Single sculpted rear canopy hinge bow.
  const aftArch = new THREE.Mesh(new THREE.TorusGeometry(0.505, 0.026, 8, 22, Math.PI), frameMat);
  aftArch.scale.set(1, 0.48, 1);
  aftArch.position.set(0, 0.712, -0.98);
  group.add(aftArch);
  return { canopy, canopyInner };
}
