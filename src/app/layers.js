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
    // Inland water is baked into the terrain SDK in the Vipava theater and
    // builds no 3D water mesh, so there is nothing to hide here.
    id: 'water', label: 'WATER (3D)', group: 'WORLD',
    handles: (app) => (app.world?.inlandWater?.mesh ? [visibleHandle(app.world.inlandWater.mesh)] : []),
  },
];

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

  setFrozen(on) {
    this.frozen = !!on;
    return this.frozen;
  }

  /** Put every layer back on and unfreeze. */
  reset() {
    for (const id of this.on.keys()) this.on.set(id, true);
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
