// Village and hamlet settlement layouts (small layers).
// Split from src/world/settlements.js (pure move; no behaviour change).
import { addRoad, makeFrame, pushBuilding } from './layout_common.js';
import { len } from './sites.js';
import { pickColor } from './tables.js';

// ---------------------------------------------------------------------------
// Village: two roads, houses and sheds packed along the frontage
// ---------------------------------------------------------------------------
export function layoutVillage(x, z, R, rng, heightAt) {
  const rot = rng() * Math.PI;
  const frame = makeFrame(x, z, rot);
  const mainW = 6 + rng() * 3;
  const roads = [];
  const mainHalf = R * 0.9;
  addRoad(roads, frame, -mainHalf, 0, mainHalf, 0, mainW);

  const lanes = [{ axis: 'u', pos: 0, w: mainW, half: mainHalf }];

  if (rng() < 0.62) {
    const u = (rng() - 0.5) * R * 0.35;
    const half = Math.sqrt(Math.max(1, R * R - u * u)) * 0.9;
    const w = 5 + rng() * 2;
    addRoad(roads, frame, u, -half, u, half, w);
    lanes.push({ axis: 'v', pos: u, w, half });
  }
  if (rng() < 0.55) {
    const v = (rng() < 0.5 ? 1 : -1) * (26 + rng() * 18);
    if (Math.abs(v) < R * 0.75) {
      const half = Math.sqrt(R * R - v * v) * 0.9;
      const w = 4.5 + rng() * 2;
      addRoad(roads, frame, -half, v, half, v, w);
      lanes.push({ axis: 'u', pos: v, w, half });
    }
  }

  const cands = [];
  for (const lane of lanes) {
    for (let t = -lane.half + 7; t <= lane.half - 7; ) {
      const step = 15 + rng() * 11;
      for (const side of [-1, 1]) {
        const setback = 2.5 + rng() * 3;
        const depth = 7 + rng() * 5;
        const barn = rng() < 0.12;
        const kind = barn ? 'shed' : rng() < 0.86 ? 'house' : 'shop';
        const w = barn ? 14 + rng() * 10 : 8 + rng() * 8;
        const d = barn ? 9 + rng() * 6 : depth;
        const h = barn ? 5 + rng() * 3 : 4 + rng() * 5;
        const rotOff = (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.06;
        const rotated = Math.abs(Math.cos(rotOff)) < 0.5; // quarter turn: extents swap
        const eu = rotated ? d * 0.5 : w * 0.5;
        const ev = rotated ? w * 0.5 : d * 0.5;
        const off = lane.axis === 'u' ? ev : eu;
        const u = lane.axis === 'u' ? t : lane.pos + side * (lane.w * 0.5 + setback + off);
        const v = lane.axis === 'u' ? lane.pos + side * (lane.w * 0.5 + setback + off) : t;
        if (len(u, v) > R * 0.9) continue;
        // Do not build over any road in the village.
        let onRoad = false;
        for (const L of lanes) {
          if (L.axis === 'u') {
            if (Math.abs(v - L.pos) < L.w * 0.5 + ev + 1 && Math.abs(u) <= L.half) onRoad = true;
          } else if (Math.abs(u - L.pos) < L.w * 0.5 + eu + 1 && Math.abs(v) <= L.half) {
            onRoad = true;
          }
        }
        if (onRoad) continue;
        cands.push({
          u,
          v,
          w,
          d,
          h,
          kind,
          rotOff,
          color: pickColor(rng, kind),
          priority: len(u, v) / R + rng() * 0.6,
        });
      }
      t += step;
    }
  }

  const target = 18 + ((rng() * 38) | 0); // 18..55
  cands.sort((a, b) => a.priority - b.priority);
  const buildings = [];
  for (const c of cands) {
    if (buildings.length >= target) break;
    if (len(c.u, c.v) > R * 0.9) continue;
    const p = frame.toWorld(c.u, c.v);
    const relief = 1.2 + Math.hypot(c.w, c.d) * 0.12;
    if (pushBuilding(buildings, heightAt, p.x, p.z, c.w, c.d, c.h, -rot + c.rotOff, c.color, c.kind, relief)) {
      c.used = true;
    }
  }
  if (buildings.length < 18) {
    for (const c of cands) {
      if (buildings.length >= 18) break;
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
// Hamlet: one dirt lane, a handful of farm buildings
// ---------------------------------------------------------------------------
export function layoutHamlet(x, z, R, rng, heightAt) {
  const rot = rng() * Math.PI;
  const frame = makeFrame(x, z, rot);
  const roads = [];
  const half = R * 0.88;
  const laneW = 3.2 + rng() * 1.4;
  addRoad(roads, frame, -half, 0, half, 0, laneW);
  if (rng() < 0.5) addRoad(roads, frame, 0, 0, 0, half * 0.75, laneW * 0.9);

  const n = 3 + ((rng() * 7) | 0); // 3..9
  const buildings = [];
  const spread = R * 0.8;
  let attempts = 0;
  while (buildings.length < n && attempts < n * 5) {
    const slot = attempts % n;
    attempts++;
    const t = -spread + (slot / Math.max(1, n - 1)) * (2 * spread) + (rng() - 0.5) * 6;
    const side = ((slot + (attempts >= n ? 1 : 0)) % 2 === 0) ? 1 : -1;
    const barn = rng() < 0.34;
    const w = barn ? 16 + rng() * 10 : 10 + rng() * 7;
    const d = barn ? 10 + rng() * 6 : 7 + rng() * 4;
    const h = barn ? 5 + rng() * 4 : 3.5 + rng() * 3;
    const setback = 2.5 + rng() * 3.5;
    const rotOff = (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.05;
    const ev = Math.abs(Math.cos(rotOff)) < 0.5 ? w * 0.5 : d * 0.5;
    const v = side * (laneW * 0.5 + setback + ev);
    const u = t + (rng() - 0.5) * 5;
    const kind = barn ? 'shed' : 'house';
    // keep the T-junction spur clear
    if (roads.length > 1 && Math.abs(u) < laneW * 0.5 + w * 0.5 + 1 && Math.abs(v) < half * 0.8) continue;
    const p = frame.toWorld(u, v);
    pushBuilding(
      buildings, heightAt, p.x, p.z, w, d, h, -rot + rotOff,
      pickColor(rng, kind), kind,
    );
  }
  // Shoreline sites can reject a few slots; guarantee the 3-building contract
  // by tightening the last few farm buildings around the lane centre.
  let guard = 0;
  while (buildings.length < 3 && guard < 16) {
    const a = (guard * 2.399) % (Math.PI * 2);
    const r = 8 + (guard % 4) * 10;
    const p = frame.toWorld(Math.cos(a) * r, Math.sin(a) * r);
    pushBuilding(
      buildings, heightAt, p.x, p.z, 9, 7, 4.5, -rot + (a % 1.5),
      pickColor(rng, 'house'), 'house',
    );
    guard++;
  }
  return { buildings, roads };
}
