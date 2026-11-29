// Node-only test for the shared building appearance and box <-> footprint matching
// (src/world/footprint_city/appearance.js, box_match.js).
// Run: node tests/footprint_appearance_test.mjs
//
// 1. footprintAppearance: finite linear colours, glass only for tall (kind 3),
//    roof shape follows the OSM roof code, height is the footprint height.
// 2. linearToSrgbHex round-trips the box palette colours (within 1 step).
// 3. matchBox: a footprint centroid inside / near the box OBB matches; a far
//    footprint, a footprint 25 m outside the OBB and an area mismatch do not.
// 4. applyFootprintMatch sets OBB, height, colours, roof code and glazing from
//    the footprint; resetFootprintMatch restores the box exactly.

import { footprintAppearance, linearToSrgbHex, analyseFootprint } from '../src/world/footprint_city/appearance.js';
import { applyFootprintMatch, buildFootprintIndex, matchBox, resetFootprintMatch } from '../src/world/footprint_city/box_match.js';
import { CUSTOM_PALETTE } from '../src/world/buildings/constants.js';

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}

function square(cx, cz, half, extra = {}) {
  const pts = new Float32Array([cx - half, cz - half, cx + half, cz - half, cx + half, cz + half, cx - half, cz + half]);
  return { cx, cz, h: 9, minH: 0, kind: 0, roof: 0, levels: 3, colorSeed: 7, flags: 0, nVerts: 4, pts, ...extra };
}
const fakeData = (recs) => ({ tiles: [{}], buildingsInTile: () => recs });

// 1. Appearance -----------------------------------------------------------
{
  const house = square(100, 200, 5);
  const a = footprintAppearance(house, analyseFootprint(house.pts));
  const finite3 = (c) => c.length === 3 && c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  check(finite3(a.wallLinear), 'wall linear colour finite and in 0..1');
  check(finite3(a.roofLinear), 'roof linear colour finite and in 0..1');
  check(a.isGlass === false, 'house is not glazed');
  check(['flat', 'gable', 'hip'].includes(a.roofType), 'roof type is flat/gable/hip');
  check(a.heightM === 9, `height is the footprint height (got ${a.heightM})`);
  const b = footprintAppearance(house, analyseFootprint(house.pts));
  check(JSON.stringify(a) === JSON.stringify(b), 'appearance is deterministic');

  const tall = square(100, 200, 8, { kind: 3, h: 30 });
  check(footprintAppearance(tall).isGlass === true, 'tall (kind 3) is glazed');
  const apt = square(100, 200, 8, { kind: 1, h: 20 });
  check(footprintAppearance(apt).isGlass === false, 'apartment is not glazed');

  const gabled = square(100, 200, 5, { roof: 2 });
  check(footprintAppearance(gabled).roofType === 'gable', 'OSM gabled -> gable');
  const hipped = square(100, 200, 5, { roof: 3 });
  check(footprintAppearance(hipped).roofType === 'hip', 'OSM hipped -> hip');
  const flatRoof = square(100, 200, 5, { roof: 1 });
  check(footprintAppearance(flatRoof).roofType === 'flat', 'OSM flat -> flat');
  check(footprintAppearance(house, analyseFootprint(house.pts)).heightM >= 2.5, 'height floor 2.5 m');
}

// 2. Hex round-trip --------------------------------------------------------
{
  const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  for (const hex of [...CUSTOM_PALETTE.house, ...CUSTOM_PALETTE.apartment, ...CUSTOM_PALETTE.church]) {
    const lin = [16, 8, 0].map((s) => srgbToLin(((hex >> s) & 255) / 255));
    const back = linearToSrgbHex(lin);
    let ok = true;
    for (const s of [16, 8, 0]) {
      if (Math.abs(((back >> s) & 255) - ((hex >> s) & 255)) > 1) ok = false;
    }
    check(ok, `linearToSrgbHex round-trip for 0x${hex.toString(16)}`);
  }
}

// 3. Matching -------------------------------------------------------------
{
  const fp = square(100, 200, 5);
  const idx = buildFootprintIndex(fakeData([fp]));
  check(idx.entries.length === 1, 'index holds the footprint');

  const boxAt = (x, z, w = 12, d = 12, rot = 0) => ({ x, z, w, d, rot, h: 9, kind: 'house', roofCode: 0 });
  check(matchBox(idx, boxAt(103, 200)) !== null, 'footprint inside the box OBB matches');
  check(matchBox(idx, boxAt(112, 200, 20, 20)) !== null, 'centroid 2 m outside a 20 m OBB matches');
  check(matchBox(idx, boxAt(500, 500)) === null, 'far box has no footprint');
  check(matchBox(idx, boxAt(100 + 40, 200, 2, 2)) === null, 'footprint 35 m away does not match');
  check(matchBox(idx, boxAt(100, 200, 1000, 1000)) === null, 'area mismatch (box 1 km2) rejected');

  const empty = buildFootprintIndex(null);
  check(matchBox(empty, boxAt(100, 200)) === null, 'empty index never matches');
}

// 4. Apply / reset --------------------------------------------------------
{
  const fp = square(100, 200, 5, { kind: 3, h: 30 });
  const idx = buildFootprintIndex(fakeData([fp]));
  const b = { x: 102, z: 201, w: 16, d: 9, rot: 0.3, h: 12, color: 0x123456, kind: 'tower', roofCode: 0, colorSeed: 7 };
  const before = { ...b };
  check(applyFootprintMatch(b, idx) === true, 'match applied');
  check(Math.abs(b.w - 10) < 1e-6 && Math.abs(b.d - 10) < 1e-6, `OBB from footprint (w ${b.w}, d ${b.d})`);
  check(b.h === 30, `height from footprint (h ${b.h})`);
  check(b.glass === 1, 'tall footprint glazes the box');
  check(b.color !== before.color, 'body colour from shared appearance');
  check(b.fpMatched === true, 'fpMatched set');
  check(b.x === before.x && b.z === before.z, 'box centre unchanged');
  resetFootprintMatch(b);
  check(b.w === before.w && b.d === before.d && b.rot === before.rot && b.h === before.h, 'reset restores geometry');
  check(b.color === before.color && b.glass === before.glass, 'reset restores colour and glazing');
  check(b.fpMatched === false, 'reset clears fpMatched');

  const lone = { x: 900, z: 900, w: 8, d: 8, rot: 0, h: 6, color: 0xabcdef, kind: 'house', roofCode: 0 };
  check(applyFootprintMatch(lone, idx) === false, 'unmatched box reports false');
  check(lone.glass === 0 && lone.color === 0xabcdef, 'unmatched box keeps its palette, no glass');
}

if (failures.length) {
  console.error(`FOOTPRINT APPEARANCE CHECKS FAILED (${failures.length}/${checks}):`);
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
console.log(`ALL FOOTPRINT APPEARANCE CHECKS PASSED (${checks} checks)`);
