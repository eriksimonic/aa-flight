// Node-only acceptance test for Feature 19: terrain-conforming road ribbons.
// Run: node tests/roadnet_test.mjs
//
// 1. Imports src/world/roadnet.js headlessly (no DOM).
// 2. Steep hill: every deck vertex sits DECK_LIFT (0.38 m) above heightAt.
// 3. Water: deck is bridged to >= 2.5 m and bridgeCount > 0.
// 4. Finite attributes, in-bounds indices, skirts below the deck.
// 5. Exits 0 and prints ALL ROADNET CHECKS PASSED.

import { Vector3 } from 'three';
import { RoadNetwork, buildRoadRibbonData } from '../src/world/roadnet.js';

const DECK_LIFT = 0.38;
const SKIRT_DEPTH = 1.6;
const failures = [];
let checks = 0;

function check(cond, msg) {
  checks++;
  if (!cond) failures.push(msg);
}

const fmt = (n) => (Math.round(n * 1000) / 1000).toFixed(3);

// ---------------------------------------------------------------- 1. import
check(typeof buildRoadRibbonData === 'function', 'buildRoadRibbonData must be exported as a function');
check(typeof RoadNetwork === 'function', 'RoadNetwork must be exported as a class');
check(typeof globalThis.document === 'undefined', 'test must run without a DOM');

// Shared helpers ------------------------------------------------------------
function topVertexCount(positions) {
  return positions.length / 3;
}

function polyline(points, width) {
  return { width, points };
}

// A deterministic winding road over a steep slope.
function hillPoints(count, ox = 0, oz = 0) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    pts.push({
      x: ox + t * 900 + Math.sin(t * Math.PI * 2.2) * 60,
      z: oz + Math.sin(t * Math.PI * 1.7) * 140 + t * 260,
    });
  }
  return pts;
}

const hillHeight = (x, z) => 10 + 0.25 * x + 0.1 * z;

// ---------------------------------------------------- 2. hill conformance
{
  const data = buildRoadRibbonData(
    [polyline(hillPoints(24), 12), polyline(hillPoints(18, 200, 400), 9)],
    hillHeight,
  );
  check(data.segmentCount > 0, 'hill: segmentCount must be > 0');
  check(data.positions.length > 0, 'hill: positions must not be empty');
  check(data.positions.length === data.normals.length, 'hill: normals must match positions');
  check(data.positions.length / 3 * 2 === data.uvs.length, 'hill: one uv per vertex');

  let worst = 0;
  let minH = Infinity;
  const verts = data.positions.length / 3;
  for (let i = 0; i < verts; i++) {
    const kind = i % 4;
    if (kind >= 2) continue; // skirts are below the deck by design
    const x = data.positions[i * 3];
    const y = data.positions[i * 3 + 1];
    const z = data.positions[i * 3 + 2];
    const h = hillHeight(x, z);
    minH = Math.min(minH, h);
    worst = Math.max(worst, Math.abs(y - (h + DECK_LIFT)));
  }
  check(minH > 0.8, `hill: fixture heights must stay above water (min ${fmt(minH)} m)`);
  check(worst <= 0.05, `hill: deck must hug terrain within 0.05 m (worst ${fmt(worst)} m)`);
  check(data.bridgeCount === 0, `hill: dry hill must not create bridges (got ${data.bridgeCount})`);
  // Sampling density: no segment may exceed ~22 m horizontally.
  const single = buildRoadRibbonData([polyline(hillPoints(24), 12)], hillHeight);
  let maxStep = 0;
  for (let i = 4; i < single.positions.length / 3; i += 4) {
    const dx = single.positions[i * 3] - single.positions[(i - 4) * 3];
    const dz = single.positions[i * 3 + 2] - single.positions[(i - 4) * 3 + 2];
    maxStep = Math.max(maxStep, Math.hypot(dx, dz));
  }
  check(maxStep <= 22.5, `hill: sample spacing must stay <= ~22 m (max ${fmt(maxStep)} m)`);
  check(maxStep >= 10, `hill: samples must not be denser than needed (min spacing ${fmt(maxStep)} m)`);
}

// ---------------------------------------------------------- 3. water bridges
{
  const water = () => -5;
  const data = buildRoadRibbonData([polyline(hillPoints(12, -400, -300), 15)], water);
  check(data.segmentCount > 0, 'water: segmentCount must be > 0');
  check(data.bridgeCount > 0, `water: bridgeCount must be > 0 (got ${data.bridgeCount})`);
  let minDeck = Infinity;
  for (let i = 0; i < data.positions.length / 3; i++) {
    if (i % 4 >= 2) continue;
    minDeck = Math.min(minDeck, data.positions[i * 3 + 1]);
  }
  check(minDeck >= 2.5, `water: bridge deck must be >= 2.5 m (min ${fmt(minDeck)} m)`);
  check(data.bridgeCount === 1, `water: one contiguous crossing must count once (got ${data.bridgeCount})`);
}

// ------------------------------------------- 4. finiteness / structure / skirts
{
  const datasets = [
    buildRoadRibbonData([polyline(hillPoints(20), 11)], hillHeight),
    buildRoadRibbonData([polyline(hillPoints(10, 50, 50), 9)], () => -5),
    buildRoadRibbonData([polyline([{ x: 0, z: 0 }, { x: 0.4, z: 0.1 }], 3)], () => 4),
    buildRoadRibbonData([], hillHeight),
    buildRoadRibbonData([polyline([{ x: NaN, z: 1 }, { x: 2, z: 2 }, { x: Infinity, z: 3 }], 6)], () => 5),
  ];
  for (let d = 0; d < datasets.length; d++) {
    const data = datasets[d];
    const verts = data.positions.length / 3;
    check(data.indices.length % 3 === 0, `data ${d}: indices length must be a multiple of 3`);
    check(data.indices.length / 3 === data.segmentCount * 6, `data ${d}: 6 triangles per segment`);
    let finite = true;
    for (let i = 0; i < data.positions.length; i++) if (!Number.isFinite(data.positions[i])) { finite = false; break; }
    check(finite, `data ${d}: positions must all be finite`);
    finite = true;
    for (let i = 0; i < data.normals.length; i++) if (!Number.isFinite(data.normals[i])) { finite = false; break; }
    check(finite, `data ${d}: normals must all be finite`);
    finite = true;
    for (let i = 0; i < data.uvs.length; i++) if (!Number.isFinite(data.uvs[i])) { finite = false; break; }
    check(finite, `data ${d}: uvs must all be finite`);
    let inBounds = true;
    for (let i = 0; i < data.indices.length; i++) {
      const v = data.indices[i];
      if (!Number.isInteger(v) || v < 0 || v >= verts) { inBounds = false; break; }
    }
    check(inBounds, `data ${d}: indices must be integers inside the vertex buffer`);
    // skirts sit exactly SKIRT_DEPTH below their deck edge, normals are unit-ish
    let skirtOk = true;
    let normalsOk = true;
    let deckNormalsUp = true;
    for (let i = 0; i < verts; i += 4) {
      if (i + 3 >= verts) { skirtOk = false; break; }
      const deckL = data.positions[i * 3 + 1];
      const deckR = data.positions[(i + 1) * 3 + 1];
      const skirtL = data.positions[(i + 2) * 3 + 1];
      const skirtR = data.positions[(i + 3) * 3 + 1];
      if (Math.abs((deckL - SKIRT_DEPTH) - skirtL) > 1e-3) skirtOk = false;
      if (Math.abs((deckR - SKIRT_DEPTH) - skirtR) > 1e-3) skirtOk = false;
      for (const vi of [i, i + 1]) {
        const nx = data.normals[vi * 3], ny = data.normals[vi * 3 + 1], nz = data.normals[vi * 3 + 2];
        const l = Math.hypot(nx, ny, nz);
        if (Math.abs(l - 1) > 2e-3) normalsOk = false;
        if (ny <= 0) deckNormalsUp = false;
      }
    }
    check(skirtOk, `data ${d}: skirt vertices must extend ${SKIRT_DEPTH} m below the deck`);
    check(normalsOk, `data ${d}: normals must be unit length`);
    check(deckNormalsUp, `data ${d}: deck normals must point up`);
    // u spans the road, v advances along it
    let uvOk = true;
    for (let i = 0; i < verts; i += 4) {
      if (data.uvs[i * 2] !== 0 || data.uvs[(i + 1) * 2] !== 1) uvOk = false;
      if (data.uvs[i * 2 + 1] !== data.uvs[(i + 1) * 2 + 1]) uvOk = false;
      if (i > 0 && data.uvs[i * 2 + 1] < data.uvs[(i - 4) * 2 + 1] - 1e-6) uvOk = false;
    }
    check(uvOk, `data ${d}: uvs must span the road and advance monotonically`);
  }
  // road width is honoured
  const line = polyline(hillPoints(8), 13);
  const data = buildRoadRibbonData([line], hillHeight);
  let widthOk = true;
  for (let i = 0; i < data.positions.length / 3; i += 4) {
    const dx = data.positions[(i + 1) * 3] - data.positions[i * 3];
    const dz = data.positions[(i + 1) * 3 + 2] - data.positions[i * 3 + 2];
    if (Math.abs(Math.hypot(dx, dz) - 13) > 1e-2) widthOk = false;
  }
  check(widthOk, 'ribbon: deck width must equal the polyline width');
}

// --------------------------------------------- 5. headless RoadNetwork rebuild
{
  const added = [];
  const scene = { add: (o) => added.push(o), remove: (o) => { const i = added.indexOf(o); if (i >= 0) added.splice(i, 1); } };
  const preset = { name: 'medium', roadDetail: true };
  const net = new RoadNetwork(scene, preset);
  check(net.mesh && net.mesh.name === 'highways', 'RoadNetwork mesh must be named highways');
  check(net.mesh.isMesh === true && net.mesh.isInstancedMesh !== true, 'highways must be a merged Mesh, not an InstancedMesh');
  check(added.length === 1 && added[0] === net.mesh, 'RoadNetwork must add its mesh to the scene');
  check(net.stats && typeof net.stats.roads === 'number', 'stats must expose roads');
  check(net.preset === preset, 'preset must be retained');

  const camera = { position: new Vector3(0, 300, 0) };
  net.update(camera);
  check(net.stats.segments > 0, `headless rebuild must create segments (got ${net.stats.segments})`);
  check(net.stats.roads > 0, `headless rebuild must create links (got ${net.stats.roads})`);
  const geo = net.mesh.geometry;
  const posAttr = geo.getAttribute('position');
  check(!!posAttr && posAttr.count > 0, 'rebuilt geometry must have a position attribute');
  check(geo.getAttribute('normal')?.count === posAttr.count, 'geometry normals must match vertex count');
  check(geo.getAttribute('uv')?.count === posAttr.count, 'geometry uvs must match vertex count');
  check((geo.getIndex()?.count ?? 0) % 3 === 0, 'geometry index count must be a multiple of 3');
  let finite = true;
  for (let i = 0; i < posAttr.array.length; i++) if (!Number.isFinite(posAttr.array[i])) { finite = false; break; }
  check(finite, 'rebuilt geometry positions must all be finite');
  check(!Number.isNaN(net.mesh.geometry.boundingSphere?.radius ?? 1), 'geometry bounds must be finite');

  const builtCount = net.stats.segments;
  const firstGeo = net.mesh.geometry;
  net.update(camera); // no camera movement -> no rebuild
  check(net.mesh.geometry === firstGeo && net.stats.segments === builtCount, 'no rebuild within 2000 m');

  const far = { position: new Vector3(2400, 300, 0) };
  net.update(far);
  check(net.mesh.geometry !== firstGeo, 'rebuild must replace the geometry after moving > 2000 m');
  check(net.stats.segments > 0, 'rebuild far away must still create segments');

  net.preset = { name: 'medium', roadDetail: false };
  net.update(far);
  check(net.mesh.visible === false, 'roads must be hidden when roadDetail is off');
  check(net.stats.segments === 0, 'roads must clear when roadDetail is off');

  net.preset = preset;
  net.update(far);
  check(net.stats.segments > 0, 'roads must rebuild when roadDetail is re-enabled');

  net.dispose();
  check(added.length === 0, 'dispose must remove the mesh from the scene');
}

// --------------------------------------------- 6. Feature 40 bridged canyon
{
  // Deep canyon: 120 m at both ends (x = 0 and x = 300), dipping to 70 m at x = 150.
  const canyon = (x) => {
    const u = (x - 150) / 150;
    return 70 + 50 * u * u;
  };
  const bridgeLine = {
    width: 10.5,
    bridge: true,
    points: [{ x: 0, z: 0 }, { x: 150, z: 0 }, { x: 300, z: 0 }],
  };
  const data = buildRoadRibbonData([bridgeLine], canyon);
  check(data.bridgeCount >= 1, `canyon bridge: expected bridgeCount >= 1, got ${data.bridgeCount}`);
  check(Array.isArray(data.piers) && data.piers.length >= 3,
    `canyon bridge: expected >= 3 grounded piers, got ${data.piers?.length}`);

  // Every deck vertex must stay smoothly elevated well above the canyon floor.
  let minDeckY = Infinity;
  let buried = 0;
  for (let i = 0; i < data.positions.length / 3; i++) {
    if (i % 4 >= 2) continue;
    const x = data.positions[i * 3];
    const y = data.positions[i * 3 + 1];
    if (y < minDeckY) minDeckY = y;
    if (y < canyon(x) + 0.3) buried++;
  }
  check(minDeckY >= 119.5, `canyon bridge deck sagged into canyon (minY=${fmt(minDeckY)} m)`);
  check(buried === 0, `canyon bridge had ${buried} buried deck vertices`);

  // Every pier must reach >= 4 m below the canyon floor and meet the deck underside.
  for (const pr of data.piers) {
    const g = canyon(pr.x);
    check(pr.bottomY <= g - 4.0, `canyon pier at x=${fmt(pr.x)} floats above canyon floor`);
    check(pr.topY >= 119.0, `canyon pier at x=${fmt(pr.x)} does not reach bridge deck`);
  }

  // RoadNetwork must preserve `b: 1` in setCustomRoads and attach pierMesh as child of mesh.
  const added = [];
  const scene = { add: (o) => added.push(o), remove: (o) => { const i = added.indexOf(o); if (i >= 0) added.splice(i, 1); } };
  const net = new RoadNetwork(scene, { name: 'medium', roadDetail: true });
  check(added.length === 1 && added[0] === net.mesh, 'RoadNetwork must still add only 1 root mesh');
  check(net.pierMesh && net.pierMesh.parent === net.mesh, 'pierMesh must be a child of net.mesh');
  const parsed = net.setCustomRoads([{ w: 12, b: 1, pts: [[0, 0], [150, 0], [300, 0]] }]);
  check(!!parsed && parsed[0].bridge === true, 'setCustomRoads did not preserve b === 1 bridge flag');
  net.dispose();
}

// ------------------------------------------------ 7. bridges-only 3D ribbons
{
  // Baked road SDFs paint every ground road, so the live renderer builds 3D
  // ribbons for bridges/viaducts only. `bridgesOnly` must drop ground-only
  // custom roads while keeping default callers (and the tests above) intact.
  const bridged = [];
  const scene = {
    add: (o) => bridged.push(o),
    remove: (o) => { const i = bridged.indexOf(o); if (i >= 0) bridged.splice(i, 1); },
  };
  const net = new RoadNetwork(scene, { name: 'medium', roadDetail: true }, { bridgesOnly: true });
  check(net.bridgesOnly === true, 'bridgesOnly option was not retained');
  check(bridged.length === 1 && bridged[0] === net.mesh,
    'bridgesOnly must still add exactly one root mesh');
  check(net.pierMesh && net.pierMesh.parent === net.mesh,
    'bridgesOnly pierMesh must stay a child of net.mesh');

  // One ground-only road far west, two bridges leaving from z = 0 and z = 8000.
  const ground = { w: 9, pts: [[-9000, 20000], [-8000, 20000]] };
  const bridgeA = { w: 12, b: 1, pts: [[3000, 0], [3600, 0]] };
  const bridgeB = { w: 8, bridge: true, points: [{ x: 0, z: 8000 }, { x: 600, z: 8000 }] };
  const parsed = net.setCustomRoads([ground, bridgeA, bridgeB]);
  check(Array.isArray(parsed) && parsed.length === 2,
    `bridgesOnly kept ${parsed && parsed.length} roads, expected the 2 bridges`);
  check(parsed.every((r) => r.bridge === true), 'bridgesOnly kept a non-bridge road');

  const camera = { position: new Vector3(1200, 300, 0) };
  net.update(camera);
  check(net.stats.segments > 0, 'bridgesOnly built no bridge spans');
  check(net.stats.bridges === 2, `bridgesOnly counted ${net.stats.bridges} bridges, expected 2`);

  const pos = net.mesh.geometry.getAttribute('position');
  check(pos.count > 0, 'bridgesOnly bridge geometry is empty');
  let deckVerts = 0;
  let allOnBridges = true;
  let minX = Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (i % 4 >= 2) continue; // skirts
    deckVerts++;
    const x = pos.getX(i);
    const z = pos.getZ(i);
    minX = Math.min(minX, x);
    const onA = z > -7 && z < 7 && x > -1 && x < 3601;
    const onB = z > 7993 && z < 8007 && x > -1 && x < 601;
    if (!onA && !onB) allOnBridges = false;
  }
  check(deckVerts > 0, 'bridgesOnly emitted no deck vertices');
  check(allOnBridges, 'bridgesOnly deck vertices escaped the bridge polylines');
  check(minX > -10, `bridgesOnly built a ground ribbon at x=${minX} (ground road was not dropped)`);

  // A ground-only OSM list must still suppress the procedural fallback and
  // produce zero ribbon triangles.
  const onlyGround = net.setCustomRoads([ground]);
  check(Array.isArray(onlyGround) && onlyGround.length === 0,
    'bridgesOnly did not report an empty bridge list');
  check(net.customRoads !== null, 'bridgesOnly re-enabled the procedural ground network');
  net.update(camera);
  check(net.stats.segments === 0, `ground-only list still built ${net.stats.segments} segments`);
  check(net.mesh.visible === false, 'ground-only list left the ribbon mesh visible');

  // Control: the same roads WITHOUT bridgesOnly keep the ground ribbon, so the
  // regression only affects the opted-in renderer.
  const control = new RoadNetwork(scene, { name: 'medium', roadDetail: true });
  check(control.bridgesOnly === false, 'default RoadNetwork must not be bridges-only');
  const controlRoads = control.setCustomRoads([ground, bridgeA, bridgeB]);
  check(controlRoads.length === 3, 'default setCustomRoads dropped a ground road');
  control.update(camera);
  const cPos = control.mesh.geometry.getAttribute('position');
  let controlMinX = Infinity;
  let sawGroundZ = false;
  for (let i = 0; i < cPos.count; i++) {
    if (i % 4 >= 2) continue;
    controlMinX = Math.min(controlMinX, cPos.getX(i));
    if (Math.abs(cPos.getZ(i) - 20000) < 7) sawGroundZ = true;
  }
  check(controlMinX < -8000, 'control build did not include the ground road');
  check(sawGroundZ, 'control build did not keep the ground road at z = 20000');

  // Null still reverts to the procedural network.
  check(net.setCustomRoads(null) === null, 'setCustomRoads(null) did not reset');
  net.dispose();
  control.dispose();
}

// ------------------------------------------- 9. motorway / trunk carriageways
{
  const scene = { add: () => {}, remove: () => {} };
  const net = new RoadNetwork(scene, { name: 'medium', roadDetail: true }, { bridgesOnly: true });

  // Trunk, one way, OSM w 16 (below the dual threshold): one 9.0 m carriageway.
  const trunk = net.setCustomRoads([{ w: 16, hw: 'trunk', b: 1, pts: [[0, 0], [400, 0]] }]);
  check(trunk.length === 1, `single trunk way made ${trunk.length} roads, expected 1`);
  check(trunk[0].width === 9.0, `trunk carriageway width ${trunk[0]?.width}, expected 9.0`);
  check(Array.isArray(trunk[0].tint) && trunk[0].tint[0] > 1.3 && trunk[0].tint[0] < 1.5,
    'trunk carriageway must carry the arterial albedo tint');

  // Motorway, one way, OSM w 22 (dual): two 11.0 m carriageways, 14 m apart centre to centre.
  const dual = net.setCustomRoads([{ w: 22, hw: 'motorway', b: 1, pts: [[0, 0], [400, 0]] }]);
  check(dual.length === 2, `dual motorway made ${dual.length} roads, expected 2`);
  check(dual.every((r) => r.width === 11.0), 'dual motorway carriageways must be 11.0 m wide');
  const zs = dual.map((r) => r.points[1].z).sort((a, b) => a - b);
  check(Math.abs((zs[1] - zs[0]) - 14) < 1e-6,
    `dual motorway carriageways ${(zs[1] - zs[0]).toFixed(3)} m apart, expected 14 m`);
  check(dual.every((r) => r.bridge === true), 'dual motorway halves must keep the bridge flag');

  // Two parallel trunk ways 9.5 m apart (the H4 pattern): each stays one 9.0 m carriageway.
  // (Uses a non-bridges-only network so the ground partner is kept in the list.)
  const groundNet = new RoadNetwork(scene, { name: 'medium', roadDetail: true });
  const pair = groundNet.setCustomRoads([
    { w: 22, hw: 'motorway', b: 1, pts: [[0, 0], [400, 0]] },
    { w: 22, hw: 'motorway', pts: [[0, 9.5], [400, 9.5]] },
  ]);
  check(pair.length === 2 && pair.every((r) => r.width === 11.0),
    `parallel motorway pair must not be doubled again (got ${pair.length} roads)`);
  groundNet.dispose();

  // Primary/secondary keep the old 10.5 m cap and get no tint.
  const town = net.setCustomRoads([{ w: 14, hw: 'primary', b: 1, pts: [[0, 0], [400, 0]] }]);
  check(town[0].width === 10.5 && town[0].tint === null, 'non-arterial bridge must keep the 10.5 m cap, no tint');

  // Ribbon data carries a per-vertex colour, tinted on arterial ribbons only.
  const data = buildRoadRibbonData([{ width: 9, points: [{ x: 0, z: 0 }, { x: 200, z: 0 }], tint: [1.4, 1.4, 1.5] }], () => 10);
  check(data.colors instanceof Float32Array && data.colors.length === data.positions.length,
    'ribbon data must carry one RGB colour per vertex');
  check(Math.abs(data.colors[0] - 1.4) < 1e-6 && Math.abs(data.colors[2] - 1.5) < 1e-6,
    'arterial ribbon vertices must carry the tint');
  const plain = buildRoadRibbonData([{ width: 9, points: [{ x: 0, z: 0 }, { x: 200, z: 0 }] }], () => 10);
  check(plain.colors.every((c) => c === 1), 'untinted ribbons must keep colour factor 1');

  // Material wiring: arterial vertex tint reaches the shader, asphalt colour unchanged.
  check(net.material.vertexColors === true, 'asphalt material must use vertex colours');
  net.dispose();
}

// ------------------------------------------------ 10. bridge approach ramps
{
  // Land-based span: abutments at 5 m, a 35 m plateau under the middle. Without
  // the ramp the deck jumps from ~5.4 m to ~36 m within one 20 m sample.
  const plateau = (x) => (x <= 20 || x >= 180 ? 5 : 35);
  const deckSamples = (data) => {
    const out = [];
    const pos = data.positions;
    for (let v = 0; v + 1 < pos.length / 3; v += 4) {
      out.push({ x: pos[v * 3], y: pos[v * 3 + 1] });
    }
    return out;
  };
  const span = deckSamples(buildRoadRibbonData(
    [{ width: 10, bridge: true, points: [{ x: 0, z: 0 }, { x: 200, z: 0 }] }],
    plateau,
  ));
  check(span.length >= 4, `ramp: expected several deck samples (got ${span.length})`);
  const first = span[0];
  const last = span[span.length - 1];
  check(Math.abs(first.y - (5 + DECK_LIFT)) < 0.01,
    `ramp: start deck must sit on the abutment (y=${fmt(first.y)} m)`);
  check(Math.abs(last.y - (5 + DECK_LIFT)) < 0.01,
    `ramp: end deck must sit on the abutment (y=${fmt(last.y)} m)`);

  const approach = span.filter((s) => s.x < 25);
  let monotonic = true;
  for (let i = 1; i < approach.length; i++) {
    if (approach[i].y < approach[i - 1].y - 1e-6) monotonic = false;
  }
  check(monotonic, 'ramp: deck must rise monotonically over the approach');
  // This plateau is the terrain under the span, so the deck clears it by only
  // ~1.2 m (< BRIDGE_FLUSH_CLEAR): the span is drawn flush, not raised. Assert
  // that outcome instead of a raised ramp: no step, deck hugs the ground.
  const mid = span.filter((s) => s.x >= 40 && s.x <= 160);
  check(mid.length > 0 && mid.every((s) => Math.abs(s.y - 35) < 0.5),
    'ramp: low-clearance plateau span must be flush with the ground (no raised step)');

  // Short span: ramp = 20% of span (12 m), so the 25 m cap is not reached.
  const short = deckSamples(buildRoadRibbonData(
    [{ width: 10, bridge: true, points: [{ x: 0, z: 0 }, { x: 60, z: 0 }] }],
    (x) => (x <= 5 || x >= 55 ? 5 : 35),
  ));
  check(Math.abs(short[0].y - (5 + DECK_LIFT)) < 0.01 && Math.abs(short[short.length - 1].y - (5 + DECK_LIFT)) < 0.01,
    'ramp: short span must still land on the abutments');

  // Terrain at the bridge ends: the first/last deck samples must sit within
  // 0.5 m of the ground under them (abutments meet terrain, no hovering ends).
  // Longitudinal slope only (no cross-slope, so the deck edges stay on the
  // centreline's ground); the ends must then sit DECK_LIFT above it.
  const sloped = (x, z) => 20 + 0.02 * z;
  const endData = buildRoadRibbonData(
    [{ width: 12, bridge: true, points: [{ x: 0, z: 0 }, { x: 0, z: 240 }] }],
    sloped,
  );
  const endPos = endData.positions;
  // Deck-top vertices: the first and last 4-vertex sample (fascia follows each deck pair).
  const nv = endPos.length / 3;
  const deckEnds = [0, 1, nv - 4, nv - 3].map((i) => ({
    x: endPos[i * 3], y: endPos[i * 3 + 1], z: endPos[i * 3 + 2],
  }));
  for (const e of deckEnds) {
    const gap = Math.abs(e.y - sloped(e.x, e.z));
    check(gap < 0.5, `ramp: bridge end at z=${fmt(e.z)} must meet terrain within 0.5 m (gap ${fmt(gap)} m)`);
  }
}

// ------------------------------------------------ 11. b2: flush spans + approach stubs
{
  // (a) Low-clearance span: the raised deck would ride ~1.2 m over the ground
  // (below the 3 m BRIDGE_FLUSH_CLEAR), so it must be drawn flush: no piers and
  // the deck within 0.5 m of the terrain at every sample.
  const bumpy = (_x, z) => 20 + 0.02 * z + 1.5 * Math.sin(z / 30);
  const flushData = buildRoadRibbonData(
    [{ width: 10, bridge: true, points: [{ x: 0, z: 0 }, { x: 0, z: 300 }] }],
    bumpy,
  );
  check(flushData.piers.length === 0,
    `flush: low-clearance bridge must have no piers (got ${flushData.piers.length})`);
  const fp = flushData.positions;
  const nvFlush = fp.length / 3;
  let worstFlush = 0;
  for (let v = 0; v + 1 < nvFlush; v += 4) {
    for (const k of [v, v + 1]) { // left/right deck tops of this sample
      const gap = Math.abs(fp[k * 3 + 1] - bumpy(fp[k * 3], fp[k * 3 + 2]));
      if (gap > worstFlush) worstFlush = gap;
    }
  }
  check(worstFlush < 0.5,
    `flush: deck must sit within 0.5 m of terrain at every sample (worst ${fmt(worstFlush)} m)`);

  // (b) Bridges-only: a ground way that meets a kept bridge end gets a stub
  // starting at that end, clipped to 40 m, keeping its width and no bridge flag.
  // A way that does not meet a bridge end gets none.
  const stubScene = { add() {}, remove() {} };
  const stubNet = new RoadNetwork(stubScene, { name: 'medium', roadDetail: true }, { bridgesOnly: true });
  const approach = { w: 9, hw: 'secondary', pts: [[-500, 0], [-100, 0]] };
  const farWay = { w: 9, hw: 'secondary', pts: [[-900, 500], [-600, 500]] };
  const span = { w: 12, b: 1, pts: [[-100, 0], [400, 0]] };
  const kept = stubNet.setCustomRoads([approach, farWay, span]);
  check(Array.isArray(kept) && kept.length === 2,
    `approach: expected the bridge plus one stub (got ${kept && kept.length} roads)`);
  const stub = kept ? kept.find((r) => r.bridge !== true) : null;
  check(!!stub, 'approach: no ground stub was generated for a way meeting a bridge end');
  if (stub) {
    let len = 0;
    for (let i = 1; i < stub.points.length; i++) {
      len += Math.hypot(stub.points[i].x - stub.points[i - 1].x, stub.points[i].z - stub.points[i - 1].z);
    }
    check(len <= 40 + 1e-6 && len > 39.9, `approach: stub must be clipped to 40 m (got ${fmt(len)} m)`);
    const s0 = stub.points[0];
    check(Math.hypot(s0.x + 100, s0.z) < 1e-6, 'approach: stub must start at the bridge end');
    check(stub.width === 9, `approach: stub width must match the road class (got ${stub.width} m)`);
  }
}

// -------------------------------------------------------------------- report
if (failures.length) {
  console.error(`ROADNET CHECKS FAILED (${failures.length}/${checks}):`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`roadnet: ${checks} checks passed`);
console.log('ALL ROADNET CHECKS PASSED');
process.exit(0);