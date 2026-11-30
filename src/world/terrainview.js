// Quadtree LOD terrain renderer. The sea is part of the terrain mesh (pinned at SEA_LEVEL).
import * as THREE from 'three';
import { smoothstep } from './noise.js';
import { PALETTES } from './terrain/palettes.js';
import { neutralOrthoArrayTexture } from './terrain/ortho_tiles.js';
import { ORTHO_META_URL, WATER_META_URL, LAND_META_URL, LANDUSE_META_URL, neutralOrthoTexture, neutralEditColorTexture, neutralSeaTexture, neutralRiverTexture, neutralCoastTexture, neutralRoadTexture, neutralCityTexture, neutralLanduseTexture } from './terrain/textures.js';
import { createDetailUniforms, createDetailMaterial } from './terrain/detail_material.js';
import { TerrainShadow } from './terrain/terrain_shadow.js';
import { terrainHeight } from './terrain.js';
import { applyMixin } from '../core/mixin.js';
import { TerrainTextureMethods } from './terrain/view_textures.js';
import { TerrainTileMethods } from './terrain/view_tiles.js';
export { buildUrbanNightLights } from './terrain/night_lights.js';

const _cam = new THREE.Vector3();


// Coastal mesh jitter removed: sea vertices now sit exactly on SEA_LEVEL and
// the shoreline shape comes from the baked EMODnet mask + shader-side noise, so
// there are no jitter-driven ledges or horizontal tearing bands any more.

export class TerrainView {
  constructor(scene, preset) {
    this.scene = scene;
    this.preset = preset;
    this.group = new THREE.Group();
    this.group.name = 'terrain';
    this.scene.add(this.group);

    // Uniforms shared with the shader patch below. They outlive onBeforeCompile
    // so retuning a theater only rewrites values, never recompiles the program.
    this._neutralOrtho = neutralOrthoTexture();
    this._neutralEditColor = neutralEditColorTexture();
    this._neutralSea = neutralSeaTexture();
    this._neutralRiver = neutralRiverTexture();
    this._neutralCoast = neutralCoastTexture();
    this._neutralRoad = neutralRoadTexture();
    this._neutralCity = neutralCityTexture();
    this._neutralLanduse = neutralLanduseTexture();
    this._orthoState = 'idle';   // idle | loading | ready | failed
    this._orthoMetaUrl = ORTHO_META_URL;
    this._orthoBind = null;      // last bound { tiles, regional, macro, meta }
    // Streamed HD ortho tiles (ortho_tiles.js): resident window side in 8 km
    // tiles. main.js sets it (desktop 5, phones 3); 0 keeps the HD tier off.
    this.orthoTileWindow = 0;
    this._orthoTiles = null;
    this._neutralOrthoArray = neutralOrthoArrayTexture();
    this._waterState = 'idle';   // idle | loading | ready | failed
    this._waterMetaUrl = WATER_META_URL;
    this._waterBind = null;      // last bound { sea, hd, reg, meta }
    this._landState = 'idle';    // idle | loading | ready | failed
    this._landMetaUrl = LAND_META_URL;
    this._landBind = null;       // last bound { roadsHd, roadsReg, cityNight, meta }
    this._landuseState = 'idle'; // idle | loading | ready | failed
    this._landuseMetaUrl = LANDUSE_META_URL;
    this._landuseBind = null;    // last bound { hd, reg, meta }
    this._nightLights = null;    // single THREE.Points urban glow cloud
    this._glowVol = null;        // volumetric glow over the bright towns (town_glow_volume.js)
    this.detailUniforms = createDetailUniforms(this);
    this.material = createDetailMaterial(this.detailUniforms);
    // Mountain self-shadows (CPU horizon sweep). Always constructed, but the
    // preset gate in update() keeps it off (no work, no GPU texture) on 'low'.
    this.terrainShadow = new TerrainShadow({ heightAt: (x, z) => terrainHeight(x, z) });
    this._terrShadowFailed = false;

    this.tiles = new Map();       // key -> mesh
    this._stale = new Set();      // keys kept alive until LOD replacements build
    // Invalidated meshes stay in the scene until the re-sampled replacement is
    // swapped in, so a live DEM patch never opens a rectangular hole.
    this._staleTiles = new Map(); // key -> mesh (still drawn, not streamed)
    // Index arrays depend only on `segs`, so one BufferAttribute is shared by
    // every tile of a level band instead of ~10k floats allocated per tile.
    this._indexCache = new Map(); // segs -> THREE.BufferAttribute
    this.pending = [];            // nodes waiting for geometry
    this.leaves = [];
    this.lastBuildX = Infinity;
    this.lastBuildZ = Infinity;
    this.timeSinceRebuild = 0;
    this.tilesBuilt = 0;
    this._lastUpdate = 0;

    this._leafPool = [];
    this.theater = 'temperate';
    this._applyDetailPalette();
  }

  setTheater(name) {
    const next = PALETTES[name] ? name : 'temperate';
    if (next === this.theater) return;
    this.theater = next;
    this._applyDetailPalette();
    // Satellite imagery belongs to the baked Vipava height field only: any
    // other theater must stay fully procedural.
    if (next === 'vipava') {
      if (this._orthoState === 'ready' && this._orthoBind) this.setOrthoTextures(this._orthoBind);
      else this._ensureOrthoTextures();
      // Single-surface Adriatic + river SDFs belong to the baked Vipava field.
      if (this._waterState === 'ready' && this._waterBind) this.setWaterTextures(this._waterBind);
      else this._ensureWaterTextures();
      // Baked road SDFs + city/night map belong to the baked Vipava field too.
      if (this._landState === 'ready' && this._landBind) this.setLandscapeTextures(this._landBind);
      else this._ensureLandscapeTextures();
      // OSM land-use / cultivation fabric is part of the Vipava bake.
      if (this._landuseState === 'ready' && this._landuseBind) this.setLanduseTextures(this._landuseBind);
      else this._ensureLanduseTextures();
    } else {
      this.clearOrthoTextures();
      this.clearWaterTextures();
      this.clearLandscapeTextures();
      this.clearLanduseTextures();
      this.clearNightLightSources();
    }
    // Drop every cached tile so terrain repaints cleanly in the new palette:
    // no old-LOD geometry survives to overlap the rebuilt quadtree.
    this._clearTiles();
    this.lastBuildX = Infinity;
    this.lastBuildZ = Infinity;
  }

  update(dt, camera) {
    _cam.copy(camera.position);
    if (this._orthoTiles && this.theater === 'vipava') this._orthoTiles.update(dt, _cam.x, _cam.z);
    this.detailUniforms.uTerrTime.value += dt;
    // Drives the single-surface sea waves, beach foam and river flow.
    this.detailUniforms.uTime.value += dt;
    this._updateTerrainShadow(camera);
    this.timeSinceRebuild += dt;
    const moved = Math.hypot(_cam.x - this.lastBuildX, _cam.z - this.lastBuildZ);

    if (moved > 96 || this.lastBuildX === Infinity) {
      this._rebuild(_cam);
    }
    if (this.pending.length) {
      // A wider ring needs more tiles while at altitude; the time budget in
      // _buildPending still caps the frame cost.
      const budget = _cam.y > 3000 ? 10 : 6;
      this._buildPending(budget);
    }
    if (!this.pending.length && this._stale.size) {
      for (const key of this._stale) {
        const mesh = this.tiles.get(key);
        if (!mesh) continue;
        this.tiles.delete(key);
        this._releaseMesh(mesh);
      }
      this._stale.clear();
    }
    // Perspective point-size scale: the urban night sprites must shrink with
    // distance exactly like world-space geometry (real parallax, not a HUD).
    if (this._nightLights) {
      const proj = camera && camera.projectionMatrix;
      if (proj && proj.elements) {
        this._nightLights.material.uniforms.uSizeScale.value = 900 * proj.elements[5];
      }
    }
  }

  // Mountain self-shadow: budgeted CPU work, then bind the uniforms. The
  // preset is read every frame so a live switch to 'low' turns it off.
  _updateTerrainShadow(camera) {
    const ts = this.terrainShadow;
    if (!ts || !camera) return;
    ts.enabled = !this._terrShadowFailed && !(this.preset && this.preset.name === 'low');
    if (ts.enabled) {
      try {
        // 1.5 ms/frame: a full window fill spreads over ~2 s instead of spiking frames.
        ts.update(camera.position, this.detailUniforms.uTerrSunDir.value, 1.5);
      } catch (err) {
        this._terrShadowFailed = true;
        ts.enabled = false;
        console.warn('Mountain shadows disabled after a terrain height error:', err);
      }
    }
    const u = this.detailUniforms;
    u.uTerrShadowTex.value = ts.ready && ts.texture ? ts.texture : this._neutralTerrShadow;
    u.uTerrShadowBounds.value = ts.bounds;
    u.uTerrShadowOn.value = ts.ready && ts.enabled ? 1 : 0;
  }

  /**
   * Radius (m) inside which the baked town streets are drawn as 3D ribbons.
   * The paved road SDF paint fades out across it so the two never overlap.
   * Pass 0 (or null) to restore the paint everywhere.
   */
  setStreetMeshRange(rangeM) {
    const r = Number.isFinite(rangeM) && rangeM > 0 ? rangeM : 0;
    this.detailUniforms.uStreetMeshRange.value = r;
  }

  setAtmosphere(sunDir, sunColor, skyColor, lightLevel = null) {
    // Keep the terrain sheen in step with the sun used by sky + water.
    if (sunDir) this.detailUniforms.uTerrSunDir.value.copy(sunDir);
    if (sunColor) this.detailUniforms.uTerrSunColor.value.copy(sunColor);
    // Aerial perspective haze tint follows the live sky.
    if (skyColor) this.detailUniforms.uTerrSkyColor.value.copy(skyColor);
    // Distant urban sprites, town glow and the baked night lights share the
    // sky's lightLevel curve (sky.js), so they switch off with the street
    // lamps at dawn. Falls back to the same formula when no value is passed.
    if (sunDir) {
      const lit = Number.isFinite(lightLevel)
        ? lightLevel
        : 1 - smoothstep(-0.08, 0.10, sunDir.y);
      this.detailUniforms.uTerrLightOn.value = lit;
      if (this._nightLights) {
        this._nightLights.material.uniforms.uNight.value = lit;
        this._nightLights.visible = lit > 0.01;
      }
      if (this._glowVol) this._glowVol.setNight(lit);
    }
  }

  dispose() {
    this._glowVol?.dispose();
    for (const mesh of this.tiles.values()) this._releaseMesh(mesh);
    this.tiles.clear();
    for (const mesh of this._staleTiles.values()) this._releaseMesh(mesh);
    this._staleTiles.clear();
    this._stale.clear();
    // Shared index attributes were detached from every geometry before its
    // dispose, so just drop the cache handles.
    this._indexCache.clear();
    if (this._orthoBind) {
      for (const tex of [this._orthoBind.hd, this._orthoBind.regional, this._orthoBind.macro]) {
        if (tex && tex !== this._neutralOrtho) tex.dispose();
      }
      this._orthoBind = null;
    }
    if (this._waterBind) {
      for (const tex of [this._waterBind.sea, this._waterBind.hd, this._waterBind.reg, this._waterBind.coast]) {
        if (tex && tex !== this._neutralSea && tex !== this._neutralRiver && tex !== this._neutralCoast) tex.dispose();
      }
      this._waterBind = null;
    }
    if (this._landBind) {
      for (const tex of [this._landBind.roadsHd, this._landBind.roadsReg,
        this._landBind.cityNight, this._landBind.cityNightHd]) {
        if (tex && tex !== this._neutralRoad && tex !== this._neutralCity) tex.dispose();
      }
      this._landBind = null;
    }
    if (this._landuseBind) {
      for (const tex of [this._landuseBind.hd, this._landuseBind.reg]) {
        if (tex && tex !== this._neutralLanduse) tex.dispose();
      }
      this._landuseBind = null;
    }
    this.clearNightLightSources();
    if (this._neutralOrtho) this._neutralOrtho.dispose();
    if (this._neutralSea) this._neutralSea.dispose();
    if (this._neutralRiver) this._neutralRiver.dispose();
    if (this._neutralCoast) this._neutralCoast.dispose();
    if (this._neutralRoad) this._neutralRoad.dispose();
    if (this._neutralCity) this._neutralCity.dispose();
    if (this._neutralLanduse) this._neutralLanduse.dispose();
    this.group.removeFromParent();
    this.material.dispose();
  }
}

applyMixin(TerrainView, TerrainTextureMethods);
applyMixin(TerrainView, TerrainTileMethods);
