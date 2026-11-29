// Metro and town settlement layouts (large layers).
// Split from src/world/settlements.js (pure move; no behaviour change).
import { addRoad, makeFrame, pushBuilding } from './layout_common.js';
import { len } from './sites.js';
import { pickColor } from './tables.js';

// ---------------------------------------------------------------------------
// Metro: orthogonal street grid with clipped street ends and block infill
// ---------------------------------------------------------------------------
export function layoutMetro(x, z, R, rng, heightAt) {
  const rot = rng() * Math.PI;
  const frame = makeFrame(x, z, rot);
  const pitch = 86 + rng() * 46; // street centre spacing, 86..132 m
  const streetW = 9 + rng() * 4;
  const avenueW = 19 + rng() * 7; // boulevards are wide enough for a median
  const avenueEvery = 3 + ((rng() * 3) | 0);
  const lineW = (i) => (i % avenueEvery === 0 ? avenueW : streetW);
  const n = Math.ceil(R / pitch) + 1;

  const roads = [];
  for (let i = -n; i <= n; i++) {
    const u = i * pitch;
    if (Math.abs(u) >= R * 0.99) continue;
    const half = Math.sqrt(R * R - u * u) * 0.995;
    const w = lineW(i);
    addRoad(roads, frame, u, -half, u, half, w);
    addRoad(roads, frame, -half, u, half, u, w);
  }

  // Beltway: a 16-sided perimeter ring outside the mid-rise ring. It ties the
  // outer blocks together and gives the city a definite edge instead of a
  // ragged fade-out of grid streets.
  const ringR = R * (0.74 + rng() * 0.07);
  const ringW = 15 + rng() * 7;
  const ringSides = 16;
  const ring = [];
  for (let k = 0; k < ringSides; k++) {
    const a = (k / ringSides) * Math.PI * 2;
    ring.push({ u: Math.cos(a) * ringR, v: Math.sin(a) * ringR });
  }
  for (let k = 0; k < ringSides; k++) {
    const p0 = ring[k];
    const p1 = ring[(k + 1) % ringSides];
    addRoad(roads, frame, p0.u, p0.v, p1.u, p1.v, ringW);
  }
  const ringClear = ringW * 0.5 + pitch * 0.36;

  const target = 380 + ((rng() * 121) | 0); // 380..500, inside the 260..520 contract
  const indAng = rng() * Math.PI * 2; // bearing of the industrial sector
  const cbdR = R * 0.3; // downtown core
  const midR = R * 0.64; // mid-rise ring
  const cands = [];
  for (let i = -n; i < n; i++) {
    for (let j = -n; j < n; j++) {
      const cu = (i + 0.5) * pitch;
      const cv = (j + 0.5) * pitch;
      const dist = len(cu, cv);
      if (dist > R * 0.93) continue;
      // Nothing is built on the beltway corridor.
      if (Math.abs(dist - ringR) < ringClear) continue;

      // Some blocks stay parks / open ground: the street grid keeps its shape
      // but no buildings fill the block.
      const parkChance = dist < cbdR ? 0.015 : dist < midR ? 0.05 : 0.085;
      if (rng() < parkChance) continue;

      const bw = pitch - (lineW(i) + lineW(i + 1)) * 0.5;
      const bd = pitch - (lineW(j) + lineW(j + 1)) * 0.5;
      const margin = 3.5 + rng() * 3.5;
      const innerW = bw - 2 * margin;
      const innerD = bd - 2 * margin;
      if (innerW < 12 || innerD < 12) continue;

      const core = dist < cbdR;
      const mid = !core && dist < midR;
      let dAng = Math.abs(Math.atan2(cv, cu) - indAng);
      if (dAng > Math.PI) dAng = Math.PI * 2 - dAng;
      // One outer wedge is zoned industrial, the rest of the fringe stays
      // residential: warehouses only ever appear downwind of the houses.
      const industrial = !core && dist > R * 0.52 && dAng < 0.62;

      const cols = core ? 2 + (rng() < 0.6 ? 1 : 0)
        : industrial ? 1
          : mid ? 2
            : 1 + (rng() < 0.5 ? 1 : 0);
      const rows = core ? 2 + (rng() < 0.5 ? 1 : 0)
        : industrial ? 1 + (rng() < 0.55 ? 1 : 0)
          : mid ? 2
            : 1;

      for (let a = 0; a < cols; a++) {
        for (let b = 0; b < rows; b++) {
          const lotW = innerW / cols;
          const lotD = innerD / rows;
          const u = cu - innerW / 2 + (a + 0.5) * lotW + (rng() - 0.5) * 1.6;
          const v = cv - innerD / 2 + (b + 0.5) * lotD + (rng() - 0.5) * 1.6;

          let w = lotW * (0.52 + rng() * 0.3);
          let d = lotD * (0.52 + rng() * 0.3);
          let h;
          let kind;

          if (core) {
            const t = Math.max(0.06, 1 - dist / cbdR);
            h = 26 + 122 * Math.pow(t, 1.15) * (0.55 + rng() * 0.8);
            h = Math.min(165, h);
            kind = h > 56 ? 'tower' : h > 22 ? 'apartment' : 'shop';
            w = Math.min(lotW * 0.9, Math.max(w, 19 + rng() * 15));
            d = Math.min(lotD * 0.9, Math.max(d, 17 + rng() * 13));
          } else if (industrial) {
            w = Math.min(lotW * 0.95, 22 + rng() * 22);
            d = Math.min(lotD * 0.95, 15 + rng() * 18);
            h = 6 + rng() * 8;
            kind = rng() < 0.62 ? 'industrial' : 'shed';
          } else if (mid) {
            h = 9 + rng() * 20;
            kind = h > 21 ? 'apartment' : rng() < 0.6 ? 'shop' : 'house';
          } else {
            h = 4 + rng() * 6.5;
            kind = rng() < 0.78 ? 'house' : rng() < 0.5 ? 'shop' : 'shed';
          }

          // 90 degree variety, with a few degrees of natural slop.
          const rotOff = (rng() < 0.55 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.07;
          // A quarter-turned footprint swaps its extents; keep it inside the lot
          // so nothing can overhang into the street.
          if (Math.abs(Math.cos(rotOff)) < 0.5) {
            w = Math.min(w, lotD * 0.9);
            d = Math.min(d, lotW * 0.9);
          }
          cands.push({
            u,
            v,
            w,
            d,
            h,
            kind,
            rotOff,
            color: pickColor(rng, kind),
            priority: (dist / R) * 0.65 + rng() * 0.5,
          });
        }
      }
    }
  }

  // Landmarks: three signature towers inside the CBD. They are ordinary lots
  // with a forced height, so the skyline always has a recognisable peak.
  const corePool = [];
  for (let k = 0; k < cands.length; k++) {
    const c = cands[k];
    if (len(c.u, c.v) < R * 0.24 && c.w > 18 && c.d > 16) corePool.push(k);
  }
  const marks = Math.min(3, corePool.length);
  for (let k = 0; k < marks; k++) {
    const c = cands[corePool[Math.floor((k * (corePool.length - 1)) / Math.max(1, marks))]];
    c.h = Math.max(c.h, 108 + rng() * 52);
    c.kind = 'tower';
    c.color = pickColor(rng, 'tower');
    c.priority = -1.5 + rng() * 0.4;
  }

  cands.sort((a, b) => a.priority - b.priority);
  const buildings = [];
  for (const c of cands) {
    if (buildings.length >= target) break;
    if (len(c.u, c.v) > R * 0.93) continue;
    const p = frame.toWorld(c.u, c.v);
    const relief = 1.6 + Math.hypot(c.w, c.d) * 0.11;
    if (pushBuilding(buildings, heightAt, p.x, p.z, c.w, c.d, c.h, -rot + c.rotOff, c.color, c.kind, relief)) {
      c.used = true;
    }
  }
  // Contract floor: if slope rejection cost us too many lots, fill the rest
  // from the slopes we normally refuse so the 260-building minimum holds.
  if (buildings.length < 260) {
    for (const c of cands) {
      if (buildings.length >= 260) break;
      if (c.used) continue;
      const p = frame.toWorld(c.u, c.v);
      if (pushBuilding(buildings, heightAt, p.x, p.z, c.w, c.d, c.h, -rot + c.rotOff, c.color, c.kind, Infinity)) {
        c.used = true;
      }
    }
  }
  return { buildings, roads };
}

// ---------------------------------------------------------------------------
// Town: main street, plaza, side and cross streets, industrial edge
// ---------------------------------------------------------------------------
export function layoutTown(x, z, R, rng, heightAt) {
  const rot = rng() * Math.PI;
  const frame = makeFrame(x, z, rot);
  const mainW = 12 + rng() * 6;
  const roads = [];
  const mainHalf = R * 0.92;
  addRoad(roads, frame, -mainHalf, 0, mainHalf, 0, mainW);

  // Side streets parallel to the main street.
  const sideV = [];
  const laneCount = R > 380 ? 2 : 1;
  for (let k = 0; k < laneCount; k++) {
    const v = (k + 1) * (48 + rng() * 26) * (rng() < 0.5 ? 1 : -1);
    if (Math.abs(v) > R * 0.72) continue;
    const half = Math.sqrt(R * R - v * v) * 0.94;
    const w = 9 + rng() * 4;
    addRoad(roads, frame, -half, v, half, v, w);
    sideV.push({ v, w, half });
  }

  // Cross streets.
  const crossU = [];
  const crossCount = 1 + (rng() < 0.5 ? 1 : 0);
  for (let k = 0; k < crossCount; k++) {
    const u = (k === 0 ? 1 : -1) * (62 + rng() * 70);
    if (Math.abs(u) > R * 0.7) continue;
    const half = Math.sqrt(R * R - u * u) * 0.94;
    const w = 9 + rng() * 3;
    addRoad(roads, frame, u, -half, u, half, w);
    crossU.push({ u, w, half });
  }

  const plazaR = 30 + rng() * 16;
  const cands = [];

  const makeTownBuilding = (dist) => {
    let h = 4 + rng() * 10;
    let kind = rng() < 0.72 ? 'house' : rng() < 0.55 ? 'shop' : 'shed';
    if (dist < R * 0.42 && rng() < 0.22) {
      h = 16 + rng() * 10;
      kind = rng() < 0.6 ? 'apartment' : 'shop';
    } else if (dist < R * 0.42 && rng() < 0.3) {
      h = 9 + rng() * 5;
      kind = 'shop';
    }
    return {
      w: 9 + rng() * 13,
      d: 8 + rng() * 10,
      h,
      kind,
      rotOff: (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.06,
    };
  };

  const addFrontage = (laneV, laneW, lo, hi, alongU) => {
    for (let t = lo + 8; t <= hi - 8; ) {
      const step = 15 + rng() * 12;
      for (const side of [-1, 1]) {
        const dist = len(alongU ? t : laneV, alongU ? laneV : t);
        if (dist < plazaR) continue;
        const b = makeTownBuilding(dist);
        const rotated = Math.abs(Math.cos(b.rotOff)) < 0.5;
        const eu = rotated ? b.d * 0.5 : b.w * 0.5; // half extent along u
        const ev = rotated ? b.w * 0.5 : b.d * 0.5; // half extent along v
        const setback = 3 + rng() * 4;
        let bu;
        let bv;
        if (alongU) {
          // Lane runs along u; keep the mouth of every cross street clear.
          let blocked = false;
          for (const c of crossU) {
            if (Math.abs(t - c.u) < c.w * 0.5 + eu + 2) blocked = true;
          }
          if (blocked) continue;
          bu = t;
          bv = laneV + side * (laneW * 0.5 + setback + ev);
        } else {
          // Lane runs along v; keep the main street and side streets clear.
          if (Math.abs(t) < mainW * 0.5 + ev + 1) continue;
          let blocked = false;
          for (const sv of sideV) {
            if (Math.abs(t - sv.v) < sv.w * 0.5 + ev + 2) blocked = true;
          }
          if (blocked) continue;
          bu = laneV + side * (laneW * 0.5 + setback + eu);
          bv = t;
        }
        if (len(bu, bv) > R * 0.88) continue;
        cands.push({
          u: bu,
          v: bv,
          w: b.w,
          d: b.d,
          h: b.h,
          kind: b.kind,
          rotOff: b.rotOff,
          color: pickColor(rng, b.kind),
          priority: len(bu, bv) / R + rng() * 0.5,
        });
      }
      t += step;
    }
  };

  addFrontage(0, mainW, -mainHalf, mainHalf, true);
  for (const s of sideV) addFrontage(s.v, s.w, -s.half, s.half, true);
  for (const c of crossU) addFrontage(c.u, c.w, -c.half, c.half, false);

  // Industrial edge: a couple of large sheds / works on one side of town.
  const nInd = 2 + ((rng() * 4) | 0);
  const indAng = rng() * Math.PI * 2;
  for (let i = 0; i < nInd; i++) {
    const a = indAng + (i - (nInd - 1) / 2) * 0.2;
    const dist = R * (0.7 + rng() * 0.12);
    const u = Math.cos(a) * dist;
    const v = Math.sin(a) * dist;
    const kind = rng() < 0.6 ? 'industrial' : 'shed';
    const w = 22 + rng() * 18;
    const d = 13 + rng() * 12;
    const rb = Math.hypot(w, d) * 0.5 + 1;
    let onLane = Math.abs(v) < mainW * 0.5 + rb;
    for (const s2 of sideV) if (Math.abs(v - s2.v) < s2.w * 0.5 + rb) onLane = true;
    for (const c of crossU) if (Math.abs(u - c.u) < c.w * 0.5 + rb) onLane = true;
    if (onLane) continue;
    cands.push({
      u,
      v,
      w,
      d,
      h: 6 + rng() * 6,
      kind,
      rotOff: 0,
      color: pickColor(rng, kind),
      priority: -0.5 + rng() * 0.1,
    });
  }

  const target = 70 + ((rng() * 111) | 0); // 70..180
  cands.sort((a, b) => a.priority - b.priority);
  const buildings = [];
  for (const c of cands) {
    if (buildings.length >= target) break;
    const p = frame.toWorld(c.u, c.v);
    const relief = 1.6 + Math.hypot(c.w, c.d) * 0.11;
    if (pushBuilding(buildings, heightAt, p.x, p.z, c.w, c.d, c.h, -rot + c.rotOff, c.color, c.kind, relief)) {
      c.used = true;
    }
  }
  if (buildings.length < 70) {
    for (const c of cands) {
      if (buildings.length >= 70) break;
      if (c.used) continue;
      const p = frame.toWorld(c.u, c.v);
      if (pushBuilding(buildings, heightAt, p.x, p.z, c.w, c.d, c.h, -rot + c.rotOff, c.color, c.kind, Infinity)) {
        c.used = true;
      }
    }
  }
  return { buildings, roads };
}
