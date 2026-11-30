// Render-layer registry for Free Cam diagnostics.
//
// Each layer hides or disables one family of render objects (clouds, bloom,
// shadows, fog, buildings, ...) so a screen can be compared with and without
// it. Layers are enforced every frame by apply(), which the flight loop calls
// after the world/sky/cloud updates and before the render. Subsystems that
// re-assert their own visibility each frame therefore cannot undo a hidden
// layer. Switching a layer back on restores the value it had before it was
// hidden.
//
// Freeze stops the simulation clock: the loop skips update(), so animated
// shader time, weather drift and the free-cam position stay put. Rendering
// continues, so a frozen frame can be captured repeatedly and compared.
//
// This module touches no DOM, so it can be imported in Node tests.

/**
 * A handle is one controllable value: get/set read and write it, and `off`
 * is the value that hides it.
 */
function visibleHandle(obj) {
  return { get: () => obj.visible, set: (v) => { obj.visible = v; }, off: false };
}

function flagHandle(holder, key, off = false) {
  return { get: () => holder[key], set: (v) => { holder[key] = v; }, off };
}

/** Each def: id, label, group, and handles(app) -> handle[] (may be empty). */
export const LAYER_DEFS = [
  {
    id: 'clouds', label: 'CLOUDS', group: 'SKY',
    handles: (app) => {
      const c = app.clouds;
      if (!c) return [];
      const out = [];
      if (c.group) out.push(visibleHandle(c.group));
      if (c.pass) out.push(flagHandle(c.pass, 'active'));
      if (c.rain?.points) out.push(visibleHandle(c.rain.points));
      if (c.windStreaks?.points) out.push(visibleHandle(c.windStreaks.points));
      return out;
    },
  },
  {
    id: 'fog', label: 'FOG', group: 'SKY',
    handles: (app) => (app.scene ? [{
      get: () => app.scene.fog,
      set: (v) => { app.scene.fog = v; },
      off: null,
    }] : []),
  },
  {
    id: 'bloom', label: 'BLOOM', group: 'POST',
    handles: (app) => (app.postfx?.bloomPass ? [flagHandle(app.postfx.bloomPass, 'enabled')] : []),
  },
  {
    id: 'shadows', label: 'SHADOWS', group: 'POST',
    handles: (app) => (app.renderer?.shadowMap ? [flagHandle(app.renderer.shadowMap, 'enabled')] : []),
  },
  {
    id: 'terrain', label: 'TERRAIN', group: 'WORLD',
    handles: (app) => (app.world?.terrain?.group ? [visibleHandle(app.world.terrain.group)] : []),
  },
  {
    id: 'buildings', label: 'BUILDINGS', group: 'WORLD',
    handles: (app) => {
      const b = app.world?.buildings;
      if (!b) return [];
      const names = ['mesh', 'plinthMesh', 'gableRoofMesh', 'hipRoofMesh', 'ruinMesh',
        'collapseMesh', 'roadMesh', 'customRoadMesh', 'customGravelMesh', 'craterMesh'];
      const out = names.filter((n) => b[n]).map((n) => visibleHandle(b[n]));
      if (b.footprintCity?.root) out.push(visibleHandle(b.footprintCity.root));
      if (b.footprintCity?.farRoot) out.push(visibleHandle(b.footprintCity.farRoot));
      return out;
    },
  },
  {
    id: 'city_lights', label: 'CITY LIGHTS', group: 'WORLD',
    handles: (app) => {
      const b = app.world?.buildings;
      if (!b) return [];
      return ['lightMesh', 'streetLampMesh'].filter((n) => b[n]).map((n) => visibleHandle(b[n]));
    },
  },
  {
    id: 'roads', label: 'ROADS / BRIDGES', group: 'WORLD',
    handles: (app) => (app.world?.roads?.mesh ? [visibleHandle(app.world.roads.mesh)] : []),
  },
  {
    id: 'vegetation', label: 'TREES / VEG', group: 'WORLD',
    handles: (app) => (app.world?.vegetation?.group ? [visibleHandle(app.world.vegetation.group)] : []),
  },
  {
    id: 'landmarks', label: 'LANDMARKS', group: 'WORLD',
    handles: (app) => (app.world?.landmarks?.group ? [visibleHandle(app.world.landmarks.group)] : []),
  },
  {
    id: 'airports', label: 'AIRPORTS', group: 'WORLD',
    handles: (app) => (app.world?.airports?.group ? [visibleHandle(app.world.airports.group)] : []),
  },
  {
    id: 'carrier', label: 'CARRIER', group: 'WORLD',
    handles: (app) => (app.carrier?.group ? [visibleHandle(app.carrier.group)] : []),
  },
  {
    id: 'aircraft', label: 'AIRCRAFT', group: 'OBJECTS',
    handles: (app) => (app.aircraft?.model ? [visibleHandle(app.aircraft.model)] : []),
  },
  {
    // Terrain orthophoto blend: uOrthoFlags.w is the shader's enable bit
    // (all ortho sampling is gated on w > 0.5), so 0 falls back to the
    // procedural ground textures.
    id: 'ortho', label: 'ORTHO PHOTO', group: 'WORLD',
    handles: (app) => {
      const u = app.world?.terrain?.detailUniforms?.uOrthoFlags;
      if (!u?.value) return [];
      return [{ get: () => u.value.w, set: (v) => { u.value.w = v; }, off: 0 }];
    },
  },
  {
    // Inland water is baked into the terrain SDK in the Vipava theater and
    // builds no 3D water mesh, so there is nothing to hide here.
    id: 'water', label: 'WATER (3D)', group: 'WORLD',
    handles: (app) => (app.world?.inlandWater?.mesh ? [visibleHandle(app.world.inlandWater.mesh)] : []),
  },
];

/** Shader/sim time (seconds) a freeze pins to when no fixedTime is given. */
export const FREEZE_TIME_S = 600;

/** Temporal cloud frames marched after a freeze before the result is held. */
export const FREEZE_CLOUD_FRAMES = 16;

function setU(u, t) {
  if (u && typeof u === 'object' && 'value' in u && typeof u.value === 'number') u.value = t;
}

/**
 * Put every animated time source on fixed state for a frozen frame:
 * sim hour, weather wind/gust/flash clocks, cloud time + temporal sequence,
 * storm cell, sky/stars/terrain/sea/river/building shader time and the
 * post-FX optics clock. Everything here is a function of (hour, t) and the
 * current camera, never of how long the session has been running.
 */
export function freezeAt(app, opts = {}) {
  if (!app) return;
  const t = Number.isFinite(opts.fixedTime) ? opts.fixedTime : FREEZE_TIME_S;
  const { time, weather, sky, world, clouds, camera } = app;
  // No hour given: snap the current one to the minute so the sub-minute
  // drift of a running clock does not leak into the frozen frame.
  const hour = Number.isFinite(opts.hour)
    ? opts.hour
    : (Number.isFinite(time?.hour) ? Math.round(time.hour * 60) / 60 : null);
  if (hour !== null && typeof time?.setHour === 'function') time.setHour(hour);
  weather?.pinTime?.(t);
  // Stars read fixedTime inside sky.update, so pin it before the sky settles.
  if (sky?.stars) sky.stars.fixedTime = t;
  setU(sky?.uniforms?.uTime, t);
  const flash = 0;
  if (sky?.update && time && weather && camera) sky.update(0, time, weather, camera, flash);
  if (world?.update && camera && sky && weather) world.update(0, camera, sky, weather);
  clouds?.pinTime?.(t, camera, weather, sky);
  // Sky sun/fog may depend on the cloud state just pinned; settle once more.
  if (sky?.update && time && weather && camera) sky.update(0, time, weather, camera, flash);

  setU(sky?.uniforms?.uTime, t);
  const du = world?.terrain?.detailUniforms;
  setU(du?.uTerrTime, t);
  setU(du?.uTime, t);
  const b = world?.buildings;
  setU(b?.material?.uniforms?.uTime, t);
  setU(b?.footprintCity?.material?.uniforms?.uTime, t);
  setU(b?.footprintCity?.farMaterial?.uniforms?.uTime, t);
  setU(world?.inlandWater?.material?.uniforms?.uTime, t);
  app.postfx?.pinTime?.(t);
  clouds?.pass?.setHold?.(FREEZE_CLOUD_FRAMES);
}

/** Undo the pins that would otherwise outlive the freeze. */
export function releaseFreeze(app) {
  if (!app) return;
  if (app.sky?.stars) app.sky.stars.fixedTime = null;
  app.postfx?.pinTime?.(null);
  app.clouds?.pass?.setHold?.(null);
}

export class RenderLayers {
  /**
   * @param {object} app the live game app (scene, renderer, clouds, postfx, world, ...)
   * @param {{defs?: typeof LAYER_DEFS}} [options]
   */
  constructor(app, options = {}) {
    this.app = app;
    this.defs = options.defs || LAYER_DEFS;
    this.on = new Map(this.defs.map((d) => [d.id, true]));
    this.frozen = false;
    // layer id -> handle values saved before the layer forced them off
    this._saved = new Map();
    // layer id -> true while the layer is forcing values off
    this._forced = new Set();
  }

  /** Layers that exist for this app right now (handles resolved fresh). */
  _resolve(def) {
    try {
      return def.handles(this.app) || [];
    } catch {
      return [];
    }
  }

  /** Enforce every layer. Call once per frame after subsystem updates. */
  apply() {
    for (const def of this.defs) {
      const on = this.on.get(def.id);
      const handles = this._resolve(def);
      if (!on) {
        // Save each handle's value once, when the layer first goes off.
        if (!this._saved.has(def.id)) this._saved.set(def.id, handles.map((h) => h.get()));
        handles.forEach((h) => h.set(h.off));
        this._forced.add(def.id);
      } else if (this._forced.has(def.id)) {
        const saved = this._saved.get(def.id) || [];
        handles.forEach((h, i) => { if (i < saved.length) h.set(saved[i]); });
        this._saved.delete(def.id);
        this._forced.delete(def.id);
      }
    }
  }

  /** Set one layer. Returns the new state, or throws for an unknown id. */
  set(id, on) {
    if (!this.on.has(id)) throw new Error('Unknown layer: ' + id);
    this.on.set(id, !!on);
    this.apply();
    return !!on;
  }

  /** Set several layers from an object map { id: bool }. */
  setMany(map) {
    for (const [id, v] of Object.entries(map || {})) {
      if (!this.on.has(id)) throw new Error('Unknown layer: ' + id);
      this.on.set(id, !!v);
    }
    this.apply();
    return this.get();
  }

  /**
   * Freeze / unfreeze. Freezing does not just stop the clocks where they
   * happen to be: every animated time source is put on a FIXED value derived
   * only from the options (hour, fixedTime), so two frozen captures of the
   * same view are identical. opts: { hour?: number, fixedTime?: seconds }.
   */
  setFrozen(on, opts = {}) {
    const next = !!on;
    if (next) {
      try {
        freezeAt(this.app, opts);
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('layers: freeze pin failed', err);
      }
    } else if (this.frozen) {
      releaseFreeze(this.app);
    }
    this.frozen = next;
    return this.frozen;
  }

  /** Put every layer back on and unfreeze. */
  reset() {
    for (const id of this.on.keys()) this.on.set(id, true);
    if (this.frozen) releaseFreeze(this.app);
    this.frozen = false;
    this.apply();
    return this.get();
  }

  /** Compact state: { layers: {id: bool}, frozen }. */
  get() {
    return {
      layers: Object.fromEntries(this.on),
      frozen: this.frozen,
    };
  }

  /** Full list for UI and tools: id, label, group, on, available. */
  list() {
    return this.defs.map((d) => ({
      id: d.id,
      label: d.label,
      group: d.group,
      on: this.on.get(d.id),
      available: this._resolve(d).length > 0,
    }));
  }
}
