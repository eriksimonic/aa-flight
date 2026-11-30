// Terrain-hugging street ribbon mesh data builder
// (split from buildings.js; pure move).

import { ROAD_SAMPLE_STEP } from './constants.js';

/**
 * Build one continuous terrain-hugging ribbon for every street.
 *
 * `streets` is `[{ x1, z1, x2, z2, width }]` (the Road shape from
 * settlements.js); `heightAt(x, z)` is the ground height sampler.
 *
 * Each street is sampled every `step` metres. Per sample four vertices are
 * emitted: left/right road edges at `heightAt + lift` and the two curb skirts
 * `skirt` metres below them, so no gap can open under the asphalt on a
 * cross-slope. Returns typed arrays ready for a THREE.BufferGeometry plus the
 * number of segments generated.
 */
export function buildStreetRibbonData(streets, heightAt, options = {}) {
  const step = options.step ?? ROAD_SAMPLE_STEP;
  const lane = options.lane ?? 12; // texture repeats per 12 m of road
  const lift = options.lift ?? 0.32;
  const skirt = options.skirt ?? 1.2;

  // options.taper (metres): width tapers linearly to ~0 over this length at
  // every segment END that no other segment shares, so a way that stops in a
  // field fades out instead of ending in a blunt cut. Shared vertices (the
  // polyline joints inside one way, and junctions) are never tapered.
  const taperLen = options.taper ?? 0;
  // Endpoint key -> every segment end that touches it. Used for the taper
  // (ends nobody else shares) and for the joint mitre below.
  const ends = new Map();
  const addEnd = (k, e) => {
    const list = ends.get(k);
    if (list) list.push(e);
    else ends.set(k, [e]);
  };

  const prep = [];
  let quads = 0;
  for (const r of streets) {
    if (!r) continue;
    const dx = r.x2 - r.x1;
    const dz = r.z2 - r.z1;
    const l = Math.hypot(dx, dz);
    if (!(l > 0.5) || !(r.width > 0)) continue;
    const n = Math.max(1, Math.ceil(l / step));
    const p = {
      r, dx, dz, l, n, tx: dx / l, tz: dz / l,
      keyA: `${r.x1},${r.z1}`, keyB: `${r.x2},${r.z2}`,
      freeA: false, freeB: false, mitreA: null, mitreB: null,
    };
    addEnd(p.keyA, { p, atEnd: false });
    addEnd(p.keyB, { p, atEnd: true });
    prep.push(p);
    quads += n;
  }

  // Joint mitre. Two segments meeting at a polyline joint each used to end in
  // their own perpendicular cross-section, so the outer side of every bend
  // opened a triangular wedge (and the inner side overlapped). Where exactly
  // two segments share an endpoint, both now end on the SAME cross-section
  // along the bisector, offset by half/cos(halfAngle) so the perpendicular
  // deck width of each segment is unchanged; only the outer edge lengthens.
  // The offset is clamped (cos >= MITRE_MIN_COS) so hairpins cannot spike.
  // Junctions of 3+ segments keep the plain perpendicular end.
  const MITRE_MIN_COS = 0.5;
  for (const list of ends.values()) {
    if (list.length === 1) {
      if (taperLen > 0) {
        const e = list[0];
        if (e.atEnd) e.p.freeB = true;
        else e.p.freeA = true;
      }
      continue;
    }
    if (list.length !== 2) continue;
    const [e1, e2] = list;
    // direction of travel INTO the joint along each segment
    const i1x = e1.atEnd ? e1.p.tx : -e1.p.tx;
    const i1z = e1.atEnd ? e1.p.tz : -e1.p.tz;
    const i2x = e2.atEnd ? e2.p.tx : -e2.p.tx;
    const i2z = e2.atEnd ? e2.p.tz : -e2.p.tz;
    // through-direction: arrive along seg 1, leave along seg 2
    let dX = i1x - i2x;
    let dZ = i1z - i2z;
    const dl = Math.hypot(dX, dZ);
    if (!(dl > 1e-6)) continue; // U-turn: leave perpendicular
    dX /= dl;
    dZ /= dl;
    const mx = -dZ; // bisector perpendicular
    const mz = dX;
    for (const e of list) {
      const rx = -e.p.tz;
      const rz = e.p.tx;
      let c = mx * rx + mz * rz;
      const sgn = c < 0 ? -1 : 1;
      c = Math.abs(c);
      const scale = 1 / Math.max(c, MITRE_MIN_COS);
      const m = { x: mx * sgn * scale, z: mz * sgn * scale };
      if (e.atEnd) e.p.mitreB = m;
      else e.p.mitreA = m;
    }
  }

  const vertexCount = (quads + prep.length) * 4;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  // Per-vertex street-lighting flag (segment `lit`, default 0): town streets
  // that get night lamp pools in the town-street material.
  const lits = new Float32Array(vertexCount);
  const indices = new Uint32Array(quads * 18);

  let vp = 0; // vertex cursor
  let ip = 0; // index cursor
  let segments = 0;

  for (const p of prep) {
    const { r, dx, dz, l, n, tx, tz, freeA, freeB, mitreA, mitreB } = p;
    const rx = -tz; // right-hand perpendicular
    const rz = tx;
    const half = r.width * 0.5;
    const base = vp;

    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const cx = r.x1 + dx * t;
      const cz = r.z1 + dz * t;
      // Taper factor for free (unshared) ends; 1 everywhere else. Floored at
      // 2% so the cross-section never collapses to a zero-length normal.
      let fT = 1;
      if (taperLen > 0) {
        if (freeA) fT = Math.min(fT, (t * l) / taperLen);
        if (freeB) fT = Math.min(fT, ((1 - t) * l) / taperLen);
        fT = Math.max(0.02, Math.min(1, fT));
      }
      const h = half * fT;
      // interior samples: plain perpendicular; shared 2-way joints: mitre
      // (already scaled by 1/cos so the perpendicular half-width stays `h`)
      const m = i === 0 ? mitreA : i === n ? mitreB : null;
      const ox = m ? m.x : rx;
      const oz = m ? m.z : rz;
      const lx = cx + ox * h;
      const lz = cz + oz * h;
      const qx = cx - ox * h;
      const qz = cz - oz * h;
      const ly = heightAt(lx, lz) + lift;
      const qy = heightAt(qx, qz) + lift;
      // `s0` = distance along the way at the segment start, so the texture and
      // the night lamp pools run on continuously across polyline joints.
      const v = ((r.s0 || 0) + t * l) / lane;
      const litV = r.lit ? 1 : 0;
      lits[vp] = litV; lits[vp + 1] = litV; lits[vp + 2] = litV; lits[vp + 3] = litV;

      // 0 top-left, 1 top-right, 2 skirt-left, 3 skirt-right
      positions[vp * 3 + 0] = lx;
      positions[vp * 3 + 1] = ly;
      positions[vp * 3 + 2] = lz;
      positions[vp * 3 + 3] = qx;
      positions[vp * 3 + 4] = qy;
      positions[vp * 3 + 5] = qz;
      positions[vp * 3 + 6] = lx;
      positions[vp * 3 + 7] = ly - skirt;
      positions[vp * 3 + 8] = lz;
      positions[vp * 3 + 9] = qx;
      positions[vp * 3 + 10] = qy - skirt;
      positions[vp * 3 + 11] = qz;
      uvs[vp * 2 + 0] = 0;
      uvs[vp * 2 + 1] = v;
      uvs[vp * 2 + 2] = 1;
      uvs[vp * 2 + 3] = v;
      uvs[vp * 2 + 4] = 0;
      uvs[vp * 2 + 5] = v;
      uvs[vp * 2 + 6] = 1;
      uvs[vp * 2 + 7] = v;
      vp += 4;
    }

    // Normals are analytic: central difference of the sampled edge heights for
    // the asphalt, the plain outward horizontal for each curb skirt. This is
    // far cheaper than a full computeVertexNormals pass on ~100k vertices.
    for (let i = 0; i <= n; i++) {
      const i0 = i > 0 ? i - 1 : 0;
      const i1 = i < n ? i + 1 : n;
      const al = (base + i0 * 4) * 3;
      const ar = (base + i1 * 4) * 3;
      const cl = (base + i * 4) * 3;
      const cr = cl + 3;
      // tangent of the centre line between the neighbouring samples
      const tX = (positions[ar] - positions[al]) * 0.5;
      const tY = (positions[ar + 1] - positions[al + 1]) * 0.5;
      const tZ = (positions[ar + 2] - positions[al + 2]) * 0.5;
      // full width vector, left edge -> right edge
      const wX = positions[cr] - positions[cl];
      const wY = positions[cr + 1] - positions[cl + 1];
      const wZ = positions[cr + 2] - positions[cl + 2];
      // cross(tangent, width) points up for this winding order
      let nX = tY * wZ - tZ * wY;
      let nY = tZ * wX - tX * wZ;
      let nZ = tX * wY - tY * wX;
      if (nY < 0) {
        nX = -nX;
        nY = -nY;
        nZ = -nZ;
      }
      let inv = 1 / (Math.hypot(nX, nY, nZ) || 1);
      normals[cl] = nX * inv;
      normals[cl + 1] = nY * inv;
      normals[cl + 2] = nZ * inv;
      normals[cl + 3] = nX * inv;
      normals[cl + 4] = nY * inv;
      normals[cl + 5] = nZ * inv;
      // curb skirts face straight out of the road
      normals[cl + 6] = rx;
      normals[cl + 7] = 0;
      normals[cl + 8] = rz;
      normals[cl + 9] = -rx;
      normals[cl + 10] = 0;
      normals[cl + 11] = -rz;
    }

    for (let i = 0; i < n; i++) {
      const a = base + i * 4;
      const b = a + 4;
      // asphalt surface (+Y)
      indices[ip++] = a;
      indices[ip++] = b + 1;
      indices[ip++] = a + 1;
      indices[ip++] = a;
      indices[ip++] = b;
      indices[ip++] = b + 1;
      // left curb skirt, facing out of the road
      indices[ip++] = a;
      indices[ip++] = b + 2;
      indices[ip++] = b;
      indices[ip++] = a;
      indices[ip++] = a + 2;
      indices[ip++] = b + 2;
      // right curb skirt
      indices[ip++] = a + 1;
      indices[ip++] = b + 1;
      indices[ip++] = b + 3;
      indices[ip++] = a + 1;
      indices[ip++] = b + 3;
      indices[ip++] = a + 3;
      segments++;
    }
  }

  return {
    positions,
    normals,
    uvs,
    lits,
    indices,
    segmentCount: segments,
    roadCount: prep.length,
    vertexCount,
  };
}
