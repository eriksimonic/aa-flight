// ALPE-ADRIA / FLIGHT — world probe: screen point -> world point -> human-readable
// position / distance facts. Shared by the agent dev bridge (probe_screen,
// get_position, measure) and the F8 annotator.
//
// Pure math, no THREE import and no DOM, so it loads in Node tests. Cameras are
// passed as plain snapshots (see snapshotCamera) so a frozen annotation frame
// keeps probing the pose it was captured with even after the live camera moved.
//
// World convention: metres, +Y up, +X east, +Z south (north = -Z).
// Bearings are degrees clockwise from north.

import { worldToLatLon } from '../world/dem/geo.js';

const RAD = 180 / Math.PI;

function finite(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function round(v, dp = 1) {
  const m = 10 ** dp;
  return Math.round(v * m) / m;
}

export function norm360(deg) {
  const d = deg % 360;
  return d < 0 ? d + 360 : d;
}

/** Bearing (deg clockwise from north) and horizontal range from a to b. */
export function bearingRange(a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  return {
    bearingDeg: round(norm360(Math.atan2(dx, -dz) * RAD), 1),
    rangeM: round(Math.hypot(dx, dz), 1),
  };
}

/**
 * Plain, JSON-safe snapshot of a THREE.PerspectiveCamera (or anything with
 * position / quaternion / fov / aspect / zoom). Call updateMatrixWorld first if
 * the camera is parented; we read the world pose when getWorldPosition exists.
 */
export function snapshotCamera(camera) {
  if (!camera) return null;
  let pos = camera.position;
  let q = camera.quaternion;
  if (typeof camera.getWorldPosition === 'function' && camera.position && camera.position.clone) {
    try {
      pos = camera.getWorldPosition(camera.position.clone());
      q = camera.getWorldQuaternion(camera.quaternion.clone());
    } catch {
      /* fall back to local pose */
    }
  }
  if (!pos || !q) return null;
  return {
    position: { x: pos.x, y: pos.y, z: pos.z },
    quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
    fov: finite(camera.fov, 60),
    aspect: finite(camera.aspect, 16 / 9),
    zoom: finite(camera.zoom, 1),
    near: finite(camera.near, 0.1),
  };
}

function rotate(q, v) {
  // v' = q * v * q^-1 (unit quaternion)
  const { x: qx, y: qy, z: qz, w: qw } = q;
  const ix = qw * v.x + qy * v.z - qz * v.y;
  const iy = qw * v.y + qz * v.x - qx * v.z;
  const iz = qw * v.z + qx * v.y - qy * v.x;
  const iw = -qx * v.x - qy * v.y - qz * v.z;
  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx,
  };
}

/**
 * World-space ray through a screen point. u, v are normalised viewport
 * coordinates: (0, 0) = top-left, (1, 1) = bottom-right.
 */
export function screenRay(cam, u, v) {
  const tanY = Math.tan((cam.fov * Math.PI) / 360) / (cam.zoom || 1);
  const local = { x: (2 * u - 1) * tanY * cam.aspect, y: (1 - 2 * v) * tanY, z: -1 };
  const d = rotate(cam.quaternion, local);
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  return {
    origin: { ...cam.position },
    dir: { x: d.x / len, y: d.y / len, z: d.z / len },
  };
}

/**
 * March a ray against a terrain height function. Returns { point, distM } or
 * null when nothing is hit within maxDist (sky). Adaptive step + bisection.
 */
export function raycastHeight(heightAt, origin, dir, opts = {}) {
  const maxDist = finite(opts.maxDist, 250000);
  const at = (t) => ({ x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t });
  const gapAt = (t) => {
    const p = at(t);
    const h = finite(heightAt(p.x, p.z), 0);
    return p.y - h;
  };
  let t0 = 0;
  let g0 = gapAt(0);
  if (g0 <= 0) return { point: at(0), distM: 0, underground: true };
  let t = 0;
  for (let i = 0; i < 6000 && t < maxDist; i++) {
    const step = Math.min(400, Math.max(1, g0 * 0.4));
    t = Math.min(maxDist, t0 + step);
    const g = gapAt(t);
    if (g <= 0) {
      let lo = t0;
      let hi = t;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        if (gapAt(mid) > 0) lo = mid;
        else hi = mid;
      }
      return { point: at(hi), distM: hi };
    }
    t0 = t;
    g0 = g;
  }
  return null;
}

/** Nearest named places to a world point (vipava place list or similar). */
export function nearestPlaces(places, p, count = 2) {
  if (!Array.isArray(places) || !places.length) return [];
  return places
    .filter((pl) => pl && Number.isFinite(pl.x) && Number.isFinite(pl.z))
    .map((pl) => ({ name: pl.name, kind: pl.kind || null, ...bearingRange(pl, p) }))
    .sort((a, b) => a.rangeM - b.rangeM)
    .slice(0, count)
    // bearing/range here = FROM the place TO the point ("1.2 km NE of X").
    .map((r) => ({ name: r.name, kind: r.kind, rangeM: r.rangeM, bearingFromPlaceDeg: r.bearingDeg }));
}

/**
 * Human-readable facts about a world point.
 * ctx: { heightAt(x,z), places?, from?: {x,y,z} (camera), jet?: {x,y,z}, geo?: boolean }
 */
export function describePoint(ctx, p) {
  const out = { x: round(p.x, 1), y: round(p.y, 1), z: round(p.z, 1) };
  if (typeof ctx.heightAt === 'function') {
    const g = finite(ctx.heightAt(p.x, p.z), null);
    if (g !== null) {
      out.groundM = round(g, 1);
      out.aglM = round(p.y - g, 1);
    }
  }
  if (ctx.geo) {
    const ll = worldToLatLon(p.x, p.z);
    out.lat = round(ll.lat, 6);
    out.lon = round(ll.lon, 6);
  }
  for (const [key, ref] of [['fromCamera', ctx.from], ['fromJet', ctx.jet]]) {
    if (!ref) continue;
    const br = bearingRange(ref, p);
    out[key] = {
      distM: round(Math.hypot(p.x - ref.x, p.y - ref.y, p.z - ref.z), 1),
      rangeM: br.rangeM,
      bearingDeg: br.bearingDeg,
      dyM: round(p.y - ref.y, 1),
    };
  }
  const near = nearestPlaces(ctx.places, p);
  if (near.length) out.nearest = near;
  return out;
}

/** Probe context from the live app (window.__falcon). */
export function probeContextOf(app, cam) {
  const world = app && app.world;
  const jet = app && app.aircraft && app.aircraft.flight && app.aircraft.flight.position;
  return {
    heightAt: world && typeof world.heightAt === 'function' ? (x, z) => world.heightAt(x, z) : null,
    places: app && Array.isArray(app._vipavaPlaces) ? app._vipavaPlaces : null,
    from: cam ? cam.position : null,
    jet: jet ? { x: jet.x, y: jet.y, z: jet.z } : null,
    geo: !!(app && app._activeTheater === 'vipava'),
  };
}

/**
 * Probe a normalised screen point with a camera snapshot. Returns
 * { u, v, hit: false } for sky, else { u, v, hit: true, ...describePoint }.
 */
export function probeScreen(app, cam, u, v) {
  const ctx = probeContextOf(app, cam);
  const base = { u: round(u, 4), v: round(v, 4) };
  // Hangar showroom (no terrain): the adapter ray-casts the jet model instead.
  // Returns { point, part, local } or null. The game never sets meshProbe.
  if (cam && app && typeof app.meshProbe === 'function') {
    const mh = app.meshProbe(cam, u, v);
    if (!mh || !mh.point) return { ...base, hit: false, reason: 'no model part under the cursor' };
    const out = { ...base, hit: true, ...describePoint(ctx, mh.point) };
    if (mh.part) out.part = String(mh.part);
    if (mh.local) out.local = { x: round(mh.local.x, 2), y: round(mh.local.y, 2), z: round(mh.local.z, 2) };
    return out;
  }
  if (!cam || !ctx.heightAt) return { ...base, hit: false, reason: 'no camera or terrain' };
  const ray = screenRay(cam, u, v);
  const hit = raycastHeight(ctx.heightAt, ray.origin, ray.dir);
  if (!hit) return { ...base, hit: false, reason: 'sky / beyond range' };
  return { ...base, hit: true, ...describePoint(ctx, hit.point) };
}
