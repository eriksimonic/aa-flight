// Quadtree LOD terrain renderer + ocean surface.
import * as THREE from 'three';
import { SEA_LEVEL, terrainHeight } from './terrain.js';
import { smoothstep } from './noise.js';
import { CONFIG } from '../config.js';
import { PALETTES, TERRAIN_DETAILS, vertexColor } from './terrain/palettes.js';
import { distanceToRect, ORTHO_TIERS, ORTHO_META_URL, WATER_META_URL, WATER_TIERS, LAND_META_URL, LAND_TIERS, LANDUSE_META_URL, LANDUSE_TIERS, waterBoundsVec4, neutralOrthoTexture, neutralEditColorTexture, neutralSeaTexture, neutralRiverTexture, neutralRoadTexture, neutralCityTexture, neutralLanduseTexture, orthoBoundsVec4 } from './terrain/textures.js';
import { buildUrbanNightLights } from './terrain/night_lights.js';
import { WaterSurface } from './terrain/water_surface.js';
import { DETAIL_VERTEX_PARS, DETAIL_VERTEX_MAIN, DETAIL_FRAGMENT_PARS, DETAIL_ALBEDO, DETAIL_NORMAL, DETAIL_SHEEN } from './terrain/shaders/index.js';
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
    this._neutralRoad = neutralRoadTexture();
    this._neutralCity = neutralCityTexture();
    this._neutralLanduse = neutralLanduseTexture();
    this._orthoState = 'idle';   // idle | loading | ready | failed
    this._orthoMetaUrl = ORTHO_META_URL;
    this._orthoBind = null;      // last bound { hd, regional, macro, meta }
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
    this.detailUniforms = {
      uTerrRockLight: { value: new THREE.Color(0xffffff) },
      uTerrRockMid: { value: new THREE.Color(0xffffff) },
      uTerrRockDark: { value: new THREE.Color(0xffffff) },
      uTerrScree: { value: new THREE.Color(0xffffff) },
      uTerrFieldA: { value: new THREE.Color(0xffffff) },
      uTerrFieldB: { value: new THREE.Color(0xffffff) },
      uTerrFieldC: { value: new THREE.Color(0xffffff) },
      uTerrFieldD: { value: new THREE.Color(0xffffff) },
      uTerrShape: { value: new THREE.Vector4(1, 0.8, 0.9, 0.4) },
      uTerrStrata: { value: new THREE.Vector2(9.5, 0.9) },
      uTerrSheen: { value: 0.05 },
      uTerrSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
      uTerrSunColor: { value: new THREE.Color(0xfff2d0) },
      uTerrTime: { value: 0 },
      uTerrSkyColor: { value: new THREE.Color(0x8fb4c8) },
      // Satellite ortho tiers: neutral 1x1 fallbacks, disabled until vipava.
      uOrthoHD: { value: this._neutralOrtho },
      uOrthoReg: { value: this._neutralOrtho },
      uOrthoMacro: { value: this._neutralOrtho },
      uOrthoHDBounds: { value: orthoBoundsVec4(ORTHO_TIERS.hd) },
      uOrthoRegBounds: { value: orthoBoundsVec4(ORTHO_TIERS.regional) },
      uOrthoMacroBounds: { value: orthoBoundsVec4(ORTHO_TIERS.macro) },
      uOrthoBlend: {
        value: new THREE.Vector3(
          ORTHO_TIERS.hd.blendM,
          ORTHO_TIERS.regional.blendM,
          ORTHO_TIERS.macro.blendM,
        ),
      },
      uOrthoFlags: { value: new THREE.Vector4(0, 0, 0, 0) },
      // F9 painter: neutral 1x1 edit texture, disabled until vipava.
      uEditColorTex: { value: this._neutralEditColor },
      uEditBounds: { value: new THREE.Vector4(-50000, -50000, 1 / 100000, 1 / 100000) },
      uEditEnabled: { value: 0 },
      // Single-surface sea + baked river SDFs: neutral 1x1 linear fallbacks.
      uSeaMap: { value: this._neutralSea },
      uRiverSdfHd: { value: this._neutralRiver },
      uRiverSdfReg: { value: this._neutralRiver },
      uSeaBounds: { value: waterBoundsVec4(WATER_TIERS.sea) },
      uRiverHdBounds: { value: waterBoundsVec4(WATER_TIERS.riversHd) },
      uRiverRegBounds: { value: waterBoundsVec4(WATER_TIERS.riversReg) },
      uHasSeaMap: { value: 0 },
      uHasRiverMap: { value: 0 },
      // Baked road SDFs + city/night map: neutral 1x1 linear fallbacks.
      uRoadSdfHd: { value: this._neutralRoad },
      uRoadSdfReg: { value: this._neutralRoad },
      uCityNight: { value: this._neutralCity },
      uCityNightHd: { value: this._neutralCity },
      uRoadHdBounds: { value: waterBoundsVec4(LAND_TIERS.roadsHd) },
      uRoadRegBounds: { value: waterBoundsVec4(LAND_TIERS.roadsReg) },
      uCityBounds: { value: waterBoundsVec4(LAND_TIERS.cityNight) },
      uCityHdBounds: { value: waterBoundsVec4(LAND_TIERS.cityNightHd) },
      // Metres per texel for the two city tiers (regional XZ, HD XZ). The
      // shader uses them for the one-texel roof-relief gradient taps.
      uCityPx: { value: new THREE.Vector4(48.852, 48.852, 9.768, 7.334) },
      uHasRoadMap: { value: 0 },
      uRoadSdfRangeM: { value: 60 },
      uRoadMaxWidthM: { value: 32 },
      uHasCityNight: { value: 0 },
      uHasCityHd: { value: 0 },
      // OSM land-use map: neutral 1x1 zero map until the Vipava bake arrives.
      uLanduse: { value: this._neutralLanduse },
      uLanduseBounds: { value: waterBoundsVec4(LANDUSE_TIERS.hd) },
      uHasLanduse: { value: 0 },
      uTime: { value: 0 },
    };

    // Keep the stock Lambert material: fog, directional/hemisphere lights and
    // shadow lookups stay exactly as Three.js computes them, and the detail is
    // layered on top through onBeforeCompile.
    this.material = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      emissive: 0x1e2620,
      emissiveIntensity: 0.42,
    });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.detailUniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + DETAIL_VERTEX_PARS)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + DETAIL_VERTEX_MAIN);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + DETAIL_FRAGMENT_PARS)
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + DETAIL_ALBEDO)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' + DETAIL_NORMAL)
        .replace(
          'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
          'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;\n' + DETAIL_SHEEN,
        );
    };
    this.material.customProgramCacheKey = () => 'terrain-detail-v3';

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
    this.water = new WaterSurface(this.scene);
    this._lastUpdate = 0;

    this._leafPool = [];
    this.theater = 'temperate';
    this._applyDetailPalette();
  }

  setTheater(name) {
    const next = PALETTES[name] ? name : 'temperate';
    if (next === this.theater) return;
    this.theater = next;
    this.water.setPalette(PALETTES[next]);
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

  /**
   * Bind the baked satellite tiers. Any tier may be null (a failed download
   * just disables that level); `meta` is the parsed vipava_ortho_meta.json.
   */
  setOrthoTextures({ hd = null, regional = null, macro = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const tiers = { hd, regional, macro };
    const slots = [
      ['hd', 'uOrthoHD', 'uOrthoHDBounds'],
      ['regional', 'uOrthoReg', 'uOrthoRegBounds'],
      ['macro', 'uOrthoMacro', 'uOrthoMacroBounds'],
    ];
    let any = 0;
    for (const [key, texUniform, boundsUniform] of slots) {
      const tex = tiers[key] || null;
      if (tex) {
        tex.colorSpace = THREE.SRGBColorSpace;
        // flipY = false + uv = (x-xMin)/spanX, (z-zMin)/spanZ: row 0 is zMin.
        tex.flipY = false;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = 8;
        tex.generateMipmaps = true;
        tex.needsUpdate = true;
        any++;
      }
      // Fill any missing bound from the meta entry or the bake defaults.
      const src = ORTHO_TIERS[key];
      const m = (meta && meta[key]) || {};
      const merged = {
        xMin: m.xMin ?? src.xMin,
        xMax: m.xMax ?? src.xMax,
        zMin: m.zMin ?? src.zMin,
        zMax: m.zMax ?? src.zMax,
        blendM: m.blendM ?? src.blendM,
      };
      u[texUniform].value = tex || this._neutralOrtho;
      u[boundsUniform].value.copy(orthoBoundsVec4(merged));
      u.uOrthoBlend.value.setComponent(['hd', 'regional', 'macro'].indexOf(key), merged.blendM);
    }
    u.uOrthoFlags.value.set(hd ? 1 : 0, regional ? 1 : 0, macro ? 1 : 0, any ? 1 : 0);
    this._orthoState = any ? 'ready' : 'failed';
    if (any) this._orthoBind = { hd, regional, macro, meta };
  }

  /** Disable the satellite drape (keeps the textures for a later re-bind). */
  clearOrthoTextures() {
    this.detailUniforms.uOrthoFlags.value.set(0, 0, 0, 0);
  }

  /**
   * Bind the baked single-surface water tiers: the EMODnet sea bathymetry map
   * (depth / shore distance / sediment / mask) and the two river SDF tiers
   * (signed distance / flow direction / width). Any tier may be null; the
   * shader then falls back to its neutral 1x1 map for that slot.
   */
  setWaterTextures({ sea = null, hd = null, reg = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const prep = (tex) => {
      if (!tex) return;
      // Linear data, NOT sRGB: these channels are physical metres / masks.
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
    };
    prep(sea);
    prep(hd);
    prep(reg);

    const boundsFor = (key, texUniform, boundsUniform) => {
      const src = WATER_TIERS[key];
      const m = (meta && meta[key]) || {};
      const merged = {
        xMin: m.xMin ?? src.xMin,
        xMax: m.xMax ?? src.xMax,
        zMin: m.zMin ?? src.zMin,
        zMax: m.zMax ?? src.zMax,
      };
      u[boundsUniform].value.copy(waterBoundsVec4(merged));
    };
    boundsFor('sea', 'uSeaMap', 'uSeaBounds');
    boundsFor('riversHd', 'uRiverSdfHd', 'uRiverHdBounds');
    boundsFor('riversReg', 'uRiverSdfReg', 'uRiverRegBounds');

    u.uSeaMap.value = sea || this._neutralSea;
    u.uRiverSdfHd.value = hd || this._neutralRiver;
    u.uRiverSdfReg.value = reg || this._neutralRiver;
    u.uHasSeaMap.value = sea ? 1 : 0;
    u.uHasRiverMap.value = (hd || reg) ? 1 : 0;

    const any = sea || hd || reg;
    this._waterState = any ? 'ready' : 'failed';
    if (any) this._waterBind = { sea, hd, reg, meta };
  }

  /** Disable the baked water maps (keeps the textures for a later re-bind). */
  clearWaterTextures() {
    const u = this.detailUniforms;
    u.uHasSeaMap.value = 0;
    u.uHasRiverMap.value = 0;
  }

  /**
   * Bind the baked road SDF tiers and the city bump / night-light map. Any tier
   * may be null; the shader then falls back to its neutral 1x1 map for that
   * slot and keeps the corresponding pass disabled.
   */
  setLandscapeTextures({ roadsHd = null, roadsReg = null, cityNight = null,
                         cityNightHd = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const prep = (tex) => {
      if (!tex) return;
      // Linear data, NOT sRGB: these channels are physical metres / masks.
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
    };
    prep(roadsHd);
    prep(roadsReg);
    prep(cityNight);
    prep(cityNightHd);

    const boundsFor = (key, boundsUniform) => {
      const src = LAND_TIERS[key];
      const m = (meta && meta[key]) || {};
      u[boundsUniform].value.copy(waterBoundsVec4({
        xMin: m.xMin ?? src.xMin,
        xMax: m.xMax ?? src.xMax,
        zMin: m.zMin ?? src.zMin,
        zMax: m.zMax ?? src.zMax,
      }));
    };
    boundsFor('roadsHd', 'uRoadHdBounds');
    boundsFor('roadsReg', 'uRoadRegBounds');
    boundsFor('cityNight', 'uCityBounds');
    boundsFor('cityNightHd', 'uCityHdBounds');
    // R/A decoding constants straight from the bake metadata, so a change in
    // sdfRangeM or the width denominator can never silently reshape the roads.
    const roadTierMeta = (meta && (meta.roadsHd || meta.roadsReg)) || {};
    u.uRoadSdfRangeM.value = Number.isFinite(roadTierMeta.sdfRangeM)
      ? roadTierMeta.sdfRangeM : 60;
    u.uRoadMaxWidthM.value = Number.isFinite(roadTierMeta.maxWidthM)
      ? roadTierMeta.maxWidthM : 32;
    // One-texel world size per tier, straight from the bake metadata, so the
    // roof-relief gradient taps always land exactly one texel apart.
    const pxOf = (key) => {
      const src = LAND_TIERS[key];
      const m = (meta && meta[key]) || {};
      const bx = (m.xMax ?? src.xMax) - (m.xMin ?? src.xMin);
      const bz = (m.zMax ?? src.zMax) - (m.zMin ?? src.zMin);
      return [
        Math.abs(m.pxSizeX ?? bx / Math.max(1, (m.width ?? 2048) - 1)),
        Math.abs(m.pxSizeZ ?? bz / Math.max(1, (m.height ?? 2048) - 1)),
      ];
    };
    const [regPxX, regPxZ] = pxOf('cityNight');
    const [hdPxX, hdPxZ] = pxOf('cityNightHd');
    u.uCityPx.value.set(regPxX, regPxZ, hdPxX, hdPxZ);

    u.uRoadSdfHd.value = roadsHd || roadsReg || this._neutralRoad;
    // If only the HD bitmap arrived, the regional slot stays neutral (roads
    // then end at the HD box instead of being smeared across the valley); if
    // only the regional one arrived, the HD slot reuses it AND the HD bounds
    // collapse onto the regional box, so the inset mix is exactly seamless.
    if (roadsReg && !roadsHd) u.uRoadHdBounds.value.copy(u.uRoadRegBounds.value);
    u.uRoadSdfReg.value = roadsReg || this._neutralRoad;
    u.uCityNight.value = cityNight || this._neutralCity;
    // Without an HD city map the shader falls back to the regional one; if only
    // the HD map arrived its bounds collapse onto the regional box so the
    // inset mix is a no-op instead of a hard edge.
    u.uCityNightHd.value = cityNightHd || this._neutralCity;
    if (cityNightHd && !cityNight) u.uCityBounds.value.copy(u.uCityHdBounds.value);
    u.uHasRoadMap.value = (roadsHd || roadsReg) ? 1 : 0;
    u.uHasCityNight.value = cityNight ? 1 : 0;
    u.uHasCityHd.value = cityNightHd ? 1 : 0;

    const any = roadsHd || roadsReg || cityNight || cityNightHd;
    this._landState = any ? 'ready' : 'failed';
    if (any) {
      this._landBind = { roadsHd, roadsReg, cityNight, cityNightHd, meta };
    }
  }

  /** Disable the baked roads + city/night maps (keeps them for a re-bind). */
  clearLandscapeTextures() {
    const u = this.detailUniforms;
    u.uHasRoadMap.value = 0;
    u.uHasCityNight.value = 0;
    u.uHasCityHd.value = 0;
  }

  /**
   * Bind the baked OSM land-use / cultivation map (R cultivation, G forest,
   * B bare rock, A urban). The HD tier is used when it arrives, otherwise the
   * regional bake; either way it occupies the single `uLanduse` sampler so the
   * terrain shader stays at 12 sampler2D uniforms (well under the 16 limit).
   */
  setLanduseTextures({ hd = null, reg = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const tex = hd || reg || null;
    const key = hd ? 'hd' : 'reg';
    if (tex) {
      // Linear data, NOT sRGB: these channels are masks / class ramps.
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      // Mipmaps + anisotropy keep the 19.5 m HD land-use texels from aliasing
      // into confetti on distant fields; the shader also band-limits every
      // procedural row pattern with twNyquist().
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = 8;
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
    }
    const src = LANDUSE_TIERS[key];
    const metaKey = key === 'hd' ? 'landuseHd' : 'landuseReg';
    const m = (meta && (meta[metaKey] || meta[key])) || {};
    u.uLanduseBounds.value.copy(waterBoundsVec4({
      xMin: m.xMin ?? src.xMin,
      xMax: m.xMax ?? src.xMax,
      zMin: m.zMin ?? src.zMin,
      zMax: m.zMax ?? src.zMax,
    }));
    u.uLanduse.value = tex || this._neutralLanduse;
    u.uHasLanduse.value = tex ? 1 : 0;
    this._landuseState = tex ? 'ready' : 'failed';
    if (tex) this._landuseBind = { hd, reg, meta };
  }

  /** Disable the baked land-use map (keeps the texture for a later re-bind). */
  clearLanduseTextures() {
    this.detailUniforms.uHasLanduse.value = 0;
  }

  /**
   * Build the single-draw-call distant urban night-light sprite layer from the
   * baked OSM urban zones, optionally refined with the OSM building records so
   * active towns also get scattered facade/window pinpoints. Lights sit 3-7 m
   * above the terrain, fade in beyond ~800 m (where the 3D houses recede) and
   * are only visible at night. The whole layer is one THREE.Points cloud
   * capped at ~2000 sprites.
   * Returns the number of sprites placed (0 when there is nothing to draw).
   */
  setNightLightSources(zones, buildings = null) {
    this.clearNightLightSources();
    const points = buildUrbanNightLights(zones, 2000, buildings);
    if (!points) return 0;
    this._nightLights = points;
    points.userData.count = points.userData.lightCount;
    this.group.add(points);
    return points.userData.lightCount;
  }

  /** Remove the urban night-light sprite layer from the scene. */
  clearNightLightSources() {
    if (!this._nightLights) return;
    this.group.remove(this._nightLights);
    this._nightLights.geometry.dispose();
    this._nightLights.material.dispose();
    this._nightLights = null;
  }

  /** Lazily load the baked water tiers once the Vipava theater is active. */
  _ensureWaterTextures() {
    if (this._waterState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallbacks.
    if (typeof window === 'undefined' || typeof document === 'undefined'
        || typeof fetch !== 'function') {
      this._waterState = 'failed';
      return;
    }
    this._waterState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._waterMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const urlFor = (key) => (meta && meta[key] && meta[key].url)
          || './media/' + WATER_TIERS[key].f;
        return Promise.all([
          load(urlFor('sea')).catch(() => null),
          load(urlFor('riversHd')).catch(() => null),
          load(urlFor('riversReg')).catch(() => null),
        ]).then(([sea, hd, reg]) => {
          this.setWaterTextures({ sea, hd, reg, meta });
          // A theater switch during the download keeps the bind cached but
          // must not paint Adriatic water over a procedural theater.
          if (this.theater !== 'vipava') this.clearWaterTextures();
          if (!sea) console.warn('VIPAVA · EMODnet sea map unavailable, using height-field sea');
          if (!hd && !reg) console.warn('VIPAVA · river SDF maps unavailable, rivers fall back to meshes');
        });
      })
      .catch((err) => {
        this._waterState = 'failed';
        console.warn('VIPAVA · water map load failed', err);
      });
  }

  /** Lazily load the baked road SDFs + city/night map for the Vipava theater. */
  _ensureLandscapeTextures() {
    if (this._landState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallbacks.
    if (typeof window === 'undefined' || typeof document === 'undefined'
        || typeof fetch !== 'function') {
      this._landState = 'failed';
      return;
    }
    this._landState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._landMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const urlFor = (key) => (meta && meta[key] && meta[key].url)
          || './media/' + LAND_TIERS[key].f;
        return Promise.all([
          load(urlFor('roadsHd')).catch(() => null),
          load(urlFor('roadsReg')).catch(() => null),
          load(urlFor('cityNight')).catch(() => null),
          load(urlFor('cityNightHd')).catch(() => null),
        ]).then(([roadsHd, roadsReg, cityNight, cityNightHd]) => {
          this.setLandscapeTextures({ roadsHd, roadsReg, cityNight, cityNightHd, meta });
          // A theater switch during the download keeps the bind cached but must
          // not paint baked roads or night lights over a procedural theater.
          if (this.theater !== 'vipava') this.clearLandscapeTextures();
          if (!roadsHd && !roadsReg) console.warn('VIPAVA · road SDF maps unavailable, keeping 3D road ribbons');
          if (!cityNight) console.warn('VIPAVA · city/night map unavailable, distant towns stay flat');
        });
      })
      .catch((err) => {
        this._landState = 'failed';
        console.warn('VIPAVA · landscape map load failed', err);
      });
  }

  /** Lazily load the baked OSM land-use / cultivation map for the Vipava theater. */
  _ensureLanduseTextures() {
    if (this._landuseState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallback.
    if (typeof window === 'undefined' || typeof document === 'undefined'
        || typeof fetch !== 'function') {
      this._landuseState = 'failed';
      return;
    }
    this._landuseState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._landuseMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const urlFor = (key, metaKey) => (meta && meta[metaKey] && meta[metaKey].url)
          || './media/' + LANDUSE_TIERS[key].f;
        return Promise.all([
          load(urlFor('hd', 'landuseHd')).catch(() => null),
          load(urlFor('reg', 'landuseReg')).catch(() => null),
        ]).then(([hd, reg]) => {
          this.setLanduseTextures({ hd, reg, meta });
          // A theater switch during the download keeps the bind cached but must
          // not paint OSM cultivation over a procedural theater.
          if (this.theater !== 'vipava') this.clearLanduseTextures();
          if (!hd && !reg) console.warn('VIPAVA · land-use map unavailable, cultivation stays procedural');
        });
      })
      .catch((err) => {
        this._landuseState = 'failed';
        console.warn('VIPAVA · land-use map load failed', err);
      });
  }

  /**
   * Bind the F9 painter's RGBA tint/saturation grid. `bounds` is the painter's
   * world rectangle; omitting it reuses whatever the texture was baked against.
   * Passing null restores the neutral 1x1 texture and disables the overlay.
   */
  setEditColorTexture(tex, bounds = null) {
    const u = this.detailUniforms;
    u.uEditColorTex.value = tex || this._neutralEditColor;
    if (bounds) {
      const spanX = bounds.xMax - bounds.xMin;
      const spanZ = bounds.zMax - bounds.zMin;
      if (spanX > 0 && spanZ > 0) {
        u.uEditBounds.value.set(bounds.xMin, bounds.zMin, 1 / spanX, 1 / spanZ);
      }
    }
    u.uEditEnabled.value = tex ? 1 : 0;
  }

  /** Hide the painted colour overlay (the edit grid itself stays in memory). */
  clearEditColorTexture() {
    const u = this.detailUniforms;
    u.uEditColorTex.value = this._neutralEditColor;
    u.uEditEnabled.value = 0;
  }

  /**
   * Drop every cached tile that overlaps the world rectangle so freshly
   * streamed DEM (live AWS Terrarium tiles) is re-sampled into geometry.
   * Returns the number of tiles invalidated.
   */
  invalidateBounds(xMin, xMax, zMin, zMax) {
    let dropped = 0;
    for (const [key, mesh] of this.tiles) {
      const parts = key.split(':');
      const x = Number(parts[1]);
      const z = Number(parts[2]);
      const size = mesh.userData?.size ?? 0;
      if (x > xMax || x + size < xMin || z > zMax || z + size < zMin) continue;
      // Do not remove the mesh: it keeps drawing until the replacement tile
      // (freshly sampled from the streamed DEM) is built and swapped in.
      this.tiles.delete(key);
      this._stale.delete(key);
      this._staleTiles.set(key, mesh);
      dropped++;
    }
    // Force the next update() to re-queue the missing leaves immediately.
    if (dropped) this.lastBuildX = Infinity;
    return dropped;
  }

  /** Lazily load the baked satellite tiers once the Vipava theater is active. */
  _ensureOrthoTextures() {
    if (this._orthoState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallbacks.
    if (typeof document === 'undefined' || typeof fetch !== 'function') {
      this._orthoState = 'failed';
      return;
    }
    this._orthoState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._orthoMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const resolved = {};
        for (const key of ['hd', 'regional', 'macro']) {
          const m = (meta && meta[key]) || {};
          resolved[key] = m.url || './media/' + ORTHO_TIERS[key].f;
        }
        return Promise.all([
          load(resolved.hd).catch(() => null),
          load(resolved.regional).catch(() => null),
          load(resolved.macro).catch(() => null),
        ]).then(([hd, regional, macro]) => {
          this.setOrthoTextures({ hd, regional, macro, meta });
          // A theater switch during the download leaves the bind cached but
          // must not paint satellite imagery over a procedural theater.
          if (this.theater !== 'vipava') this.clearOrthoTextures();
          if (!hd && !regional && !macro) {
            console.warn('VIPAVA · ortho imagery unavailable, keeping procedural terrain');
          }
        });
      })
      .catch((err) => {
        this._orthoState = 'failed';
        console.warn('VIPAVA · ortho imagery load failed', err);
      });
  }

  /** Copy the active theater's rock/field tuning into the shader uniforms. */
  _applyDetailPalette() {
    const d = TERRAIN_DETAILS[this.theater] || TERRAIN_DETAILS.temperate;
    const u = this.detailUniforms;
    const col = (hex) => new THREE.Color(hex).convertSRGBToLinear();
    u.uTerrRockLight.value.copy(col(d.rockColors[0]));
    u.uTerrRockMid.value.copy(col(d.rockColors[1]));
    u.uTerrRockDark.value.copy(col(d.rockColors[2]));
    u.uTerrScree.value.copy(col(d.rockColors[3]));
    u.uTerrFieldA.value.copy(col(d.fieldColors[0]));
    u.uTerrFieldB.value.copy(col(d.fieldColors[1]));
    u.uTerrFieldC.value.copy(col(d.fieldColors[2]));
    u.uTerrFieldD.value.copy(col(d.fieldColors[3]));
    u.uTerrShape.value.set(d.detailAlbedo, d.bump, d.rock, d.field);
    u.uTerrStrata.value.set(d.strataPeriod, d.strataContrast);
    u.uTerrSheen.value = d.sheen;
  }

  /** Force a rebuild of the visible quadtree (used at boot and on teleport). */
  refresh(center, immediate = 0) {
    // A refresh means the height field under us changed; stale LODs kept for
    // streaming continuity would now overlap the new tiles, so clear first.
    this._clearTiles();
    this._rebuild(center);
    // An explicit sync refresh must fill up to `immediate` tiles in one go, so
    // the frame-time budget is disabled here.
    if (immediate > 0) this._buildPending(immediate, Infinity);
  }

  /** Remove every tile mesh and its GPU geometry, resetting streaming state. */
  _clearTiles() {
    for (const mesh of this.tiles.values()) this._releaseMesh(mesh);
    this.tiles.clear();
    for (const mesh of this._staleTiles.values()) this._releaseMesh(mesh);
    this._staleTiles.clear();
    this._stale.clear();
    this.pending.length = 0;
  }

  /** Remove one tile mesh from the scene and free its per-tile geometry. */
  _releaseMesh(mesh) {
    this.group.remove(mesh);
    const geo = mesh.geometry;
    if (!geo) return;
    // The index attribute is shared by every tile of a `segs` band, so detach
    // it before dispose: WebGLGeometries deletes geometry.index on dispose,
    // which would throw away the cached GPU index buffer for all other tiles.
    geo.setIndex(null);
    geo.dispose();
  }

  /** One index BufferAttribute per `segs`, shared by every tile of that band. */
  _sharedIndex(segs) {
    const cached = this._indexCache.get(segs);
    if (cached) return cached;
    const N = segs + 1;
    const mainCount = N * N;
    const vertexCount = mainCount + 4 * N;
    const indexCount = segs * segs * 6 + 4 * (N - 1) * 6;
    const arr = vertexCount < 65536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
    let o = 0;
    for (let j = 0; j < segs; j++) {
      for (let i = 0; i < segs; i++) {
        const a = j * N + i;
        const b = a + 1;
        const c = a + N;
        const d = c + 1;
        arr[o++] = a; arr[o++] = c; arr[o++] = b;
        arr[o++] = b; arr[o++] = c; arr[o++] = d;
      }
    }
    // skirt faces
    for (let e = 0; e < 4; e++) {
      const s = mainCount + e * N;
      for (let k = 0; k < N - 1; k++) {
        // find main-grid partners for skirt index k
        let m0, m1;
        if (e === 0) { m0 = k; m1 = k + 1; }
        else if (e === 1) { m0 = (N - 1) * N + k; m1 = m0 + 1; }
        else if (e === 2) { m0 = k * N; m1 = (k + 1) * N; }
        else { m0 = k * N + N - 1; m1 = (k + 1) * N + N - 1; }
        arr[o++] = m0; arr[o++] = s + k; arr[o++] = m1;
        arr[o++] = m1; arr[o++] = s + k; arr[o++] = s + k + 1;
      }
    }
    const attr = new THREE.BufferAttribute(arr, 1);
    this._indexCache.set(segs, attr);
    return attr;
  }

  _rebuild(center) {
    const camX = center.x;
    const camZ = center.z;
    const ROOT = CONFIG.world.terrainRootSize;
    const half = ROOT * 0.5;
    const baseX = Math.floor((camX - half) / ROOT) * ROOT;
    const baseZ = Math.floor((camZ - half) / ROOT) * ROOT;
    const leaves = [];
    const maxLevel = CONFIG.world.terrainMaxLevel;
    const minSize = CONFIG.world.terrainMinSize;
    // Split earlier than the config radius: ~22% more leaves, so ridge
    // silhouettes and valley slopes gain geometric resolution while still
    // approaching from altitude, without a tile-count blow-up.
    const factor = CONFIG.world.terrainDetailDistance * 1.22;

    // Horizon mountain ring: the quadtree used to stop at the 2x2 root tiles
    // around the jet, so the ground ended as little as 16.4 km behind it.
    // An 8x8 macro grid keeps the Julian Alps, Triglav, Nanos, Sneznik, the
    // Dolomites, the Karst and the Istria coastline on the horizon out to
    // 135 km, inside the 160 km far plane.
    const HORIZON_RANGE = 135000; // outer cull distance
    const HORIZON_FULL = 48000;   // beyond this: level 0 only (~800 tris)
    const HORIZON_MID = 30000;    // beyond this: level 1 max (~819 m spacing)

    const seen = new Set();

    const visit = (x, z, size, level) => {
      const d = distanceToRect(camX, camZ, x, z, size);
      // distanceToRect is monotonic down the tree, so culling here discards
      // whole subtrees without building them.
      if (d > HORIZON_RANGE) return;
      // Horizon bands cap the subdivision level, so the far ring costs almost
      // no triangles and builds fast: level 0 roots (32,768 m, segmentsFar) are
      // silhouette-only, the mid ring may reach level 1 (16,384 m) where the
      // ~819 m vertex spacing is enough to read Alpine/Karst ridgelines. Inner
      // tiles (d <= 30 km) keep the exact existing quadtree rules.
      const bandLevel = d > HORIZON_FULL ? 0 : d > HORIZON_MID ? 1 : maxLevel;
      // Feature 37: mid-level tiles over steep ground (Nanos, Trnovski gozd,
      // the Solkan gorge, Stanjel hill) split one level deeper than flat
      // valley floor / ocean, so ridges keep their silhouette without spending
      // triangles on plains.
      let splitFactor = factor;
      if (level >= 3 && level < maxLevel) {
        const h = size * 0.5;
        const c = terrainHeight(x + h, z + h);
        let lo = c;
        let hi = c;
        for (let k = 0; k < 4; k++) {
          const hx = terrainHeight(k & 1 ? x + size : x, k & 2 ? z + size : z);
          if (hx < lo) lo = hx;
          else if (hx > hi) hi = hx;
        }
        if (hi - lo > Math.max(35, size * 0.06)) splitFactor = factor * 1.3;
      }
      if (level < bandLevel && level < maxLevel && size > minSize && d < size * splitFactor) {
        const h = size * 0.5;
        visit(x, z, h, level + 1);
        visit(x + h, z, h, level + 1);
        visit(x, z + h, h, level + 1);
        visit(x + h, z + h, h, level + 1);
        return;
      }
      const key = level + ':' + x + ':' + z;
      if (seen.has(key)) return;
      seen.add(key);
      leaves.push({ x, z, size, level });
    };

    // Centered 8x8 macro grid: two root tiles of margin around the camera, so
    // the horizon ring wraps the aircraft on every side.
    for (let oz = -3; oz <= 4; oz++) {
      for (let ox = -3; ox <= 4; ox++) {
        visit(baseX + ox * ROOT, baseZ + oz * ROOT, ROOT, 0);
      }
    }

    this.leaves = leaves;
    const activeKeys = new Set(leaves.map((l) => l.level + ':' + l.x + ':' + l.z));

    // Keep meshes that are no longer visible until their LOD replacements are
    // built, otherwise fast flight shows rectangular holes at tile boundaries.
    for (const key of activeKeys) this._stale.delete(key);
    for (const [key] of this.tiles) {
      if (!activeKeys.has(key)) this._stale.add(key);
    }
    // Invalidated meshes still drawing: keep them while their key is part of
    // the visible quadtree, drop them once it leaves range with no replacement.
    for (const [key, mesh] of this._staleTiles) {
      if (activeKeys.has(key)) continue;
      this._staleTiles.delete(key);
      this._releaseMesh(mesh);
    }

    // queue missing leaves, farthest first: _buildPending pops the nearest
    // tile with O(1) pop() instead of an O(n) shift() per tile.
    this.pending.length = 0;
    for (const leaf of leaves) {
      const key = leaf.level + ':' + leaf.x + ':' + leaf.z;
      if (this.tiles.has(key)) continue;
      leaf.key = key;
      leaf.dist = distanceToRect(camX, camZ, leaf.x, leaf.z, leaf.size);
      this.pending.push(leaf);
    }
    this.pending.sort((a, b) => b.dist - a.dist);
    this.lastBuildX = camX;
    this.lastBuildZ = camZ;
  }

  _buildPending(budgetTiles = 4, budgetMs = 4) {
    // Wall-clock budget: a High near tile costs ~8.5k terrainHeight samples, so
    // streaming must stop on time, not only on a tile count.
    const clock = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance
      : Date;
    const start = clock.now();
    let built = 0;
    while (this.pending.length && built < budgetTiles) {
      const node = this.pending.pop();
      if (this.tiles.has(node.key)) continue;
      const mesh = this._buildTile(node);
      // Swap the invalidated placeholder out only once its replacement exists,
      // so the ground never blinks while a streamed DEM patch is re-sampled.
      const stale = this._staleTiles.get(node.key);
      if (stale) {
        this._staleTiles.delete(node.key);
        this._releaseMesh(stale);
      }
      this.tiles.set(node.key, mesh);
      this.group.add(mesh);
      built++;
      // Always build at least one tile, then honour the time budget.
      if (clock.now() - start >= budgetMs) break;
    }
    return built;
  }

  _buildTile(node) {
    const { x, z, size, level } = node;
    // Mid rings go slightly denser than far ones (capped by the quality
    // preset); near rings already use segmentsNear.
    const segs = level >= 6 ? this.preset.segmentsNear
      : level >= 3 ? Math.max(30, Math.min(this.preset.segmentsNear, 36)) : this.preset.segmentsFar;
    const N = segs + 1;
    const step = size / segs;

    // heights including one sample border for normals
    const H = new Float32Array((N + 2) * (N + 2));
    for (let j = -1; j <= segs + 1; j++) {
      for (let i = -1; i <= segs + 1; i++) {
        H[(j + 1) * (N + 2) + (i + 1)] = terrainHeight(x + i * step, z + j * step);
      }
    }
    const hAt = (i, j) => H[(j + 1) * (N + 2) + (i + 1)];

    const skirtDepth = Math.max(40, Math.min(size * 0.12, 900));
    const mainCount = N * N;
    const skirtCount = 4 * N;
    const total = mainCount + skirtCount;

    const positions = new Float32Array(total * 3);
    const normals = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const color = new THREE.Color();

    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const idx = j * N + i;
        const wx = x + i * step;
        const wz = z + j * step;
        const h = hAt(i, j);
        // Single-surface sea: pure sea/seabed vertices (h <= 0.03) are pinned
        // exactly at SEA_LEVEL, and land vertices keep their true DEM height.
        // No sinking to -16 m, no coastline jitter vertices: the terrain mesh
        // itself is the water surface, so the old jagged horizontal tearing
        // bands across Grado are gone and there is no second plane to overlap.
        const meshH = h <= 0.03 ? SEA_LEVEL : h;
        positions[idx * 3] = wx;

        positions[idx * 3 + 1] = meshH;
        positions[idx * 3 + 2] = wz;

        // Normals / slope only, evaluated on the DEM field (not meshH) so the sun
        // lighting stays smooth across the shoreline ramp. Sampled on a fixed
        // 14 m world-space baseline when step < DEM pixel size: it depends only on
        // (wx, wz), so neighbouring tiles agree exactly and the DEM's sub-pixel
        // interpolation steps don't facet the shading.
        let dx;
        let dz;
        if (step >= 12) {
          dx = (hAt(i + 1, j) - hAt(i - 1, j)) / (2 * step);
          dz = (hAt(i, j + 1) - hAt(i, j - 1)) / (2 * step);
        } else {
          const nStep = 14;
          dx = (terrainHeight(wx + nStep, wz) - terrainHeight(wx - nStep, wz)) / (2 * nStep);
          dz = (terrainHeight(wx, wz + nStep) - terrainHeight(wx, wz - nStep)) / (2 * nStep);
        }
        const inv = 1 / Math.hypot(dx, 1, dz);
        normals[idx * 3] = -dx * inv;
        normals[idx * 3 + 1] = inv;
        normals[idx * 3 + 2] = -dz * inv;

        const slope = Math.hypot(dx, dz);
        vertexColor(h, slope, wx, wz, color, PALETTES[this.theater] || PALETTES.temperate);
        colors[idx * 3] = color.r;
        colors[idx * 3 + 1] = color.g;
        colors[idx * 3 + 2] = color.b;
      }
    }

    // skirts around the four edges
    let vi = mainCount;
    const addSkirt = (getI, getJ, outward) => {
      for (let k = 0; k < N; k++) {
        const i = getI(k);
        const j = getJ(k);
        const src = j * N + i;
        positions[vi * 3] = positions[src * 3];
        positions[vi * 3 + 1] = positions[src * 3 + 1] - skirtDepth;
        positions[vi * 3 + 2] = positions[src * 3 + 2];
        normals[vi * 3] = normals[src * 3];
        normals[vi * 3 + 1] = normals[src * 3 + 1];
        normals[vi * 3 + 2] = normals[src * 3 + 2];
        colors[vi * 3] = colors[src * 3] * 0.55;
        colors[vi * 3 + 1] = colors[src * 3 + 1] * 0.55;
        colors[vi * 3 + 2] = colors[src * 3 + 2] * 0.55;
        vi++;
      }
    };
    addSkirt((k) => k, () => 0, 0);
    addSkirt((k) => k, () => N - 1, 0);
    addSkirt(() => 0, (k) => k, 0);
    addSkirt(() => N - 1, (k) => k, 0);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    // The index depends only on `segs`: share one attribute per level band.
    geo.setIndex(this._sharedIndex(segs));
    geo.computeBoundingSphere();
    geo.boundingSphere.radius += skirtDepth;

    const mesh = new THREE.Mesh(geo, this.material);
    mesh.name = 'tile-' + node.key;
    // Receive real-time shadows from buildings, landmarks, trees and the F-16.
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.userData = { level, size };
    this.tilesBuilt++;
    return mesh;
  }

  update(dt, camera) {
    _cam.copy(camera.position);
    this.detailUniforms.uTerrTime.value += dt;
    // Drives the single-surface sea waves, beach foam and river flow.
    this.detailUniforms.uTime.value += dt;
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
    this.water.update(dt, camera);
  }

  setAtmosphere(sunDir, sunColor, skyColor) {
    // Keep the terrain sheen in step with the sun used by sky + water.
    if (sunDir) this.detailUniforms.uTerrSunDir.value.copy(sunDir);
    if (sunColor) this.detailUniforms.uTerrSunColor.value.copy(sunColor);
    // Aerial perspective haze tint follows the live sky.
    if (skyColor) this.detailUniforms.uTerrSkyColor.value.copy(skyColor);
    // Distant urban sprites only light up below the horizon (nightFactor 0 by
    // day, 1 once the sun is ~3.4 deg down - the same ramp as the terrain
    // emissive pass, so the 2D glow and the sprite layer switch together).
    if (sunDir && this._nightLights) {
      const night = smoothstep(0.06, -0.06, sunDir.y);
      this._nightLights.material.uniforms.uNight.value = night;
      this._nightLights.visible = night > 0.01;
    }
    this.water.setAtmosphere(sunDir, sunColor, skyColor);
  }

  dispose() {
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
      for (const tex of [this._waterBind.sea, this._waterBind.hd, this._waterBind.reg]) {
        if (tex && tex !== this._neutralSea && tex !== this._neutralRiver) tex.dispose();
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
    if (this._neutralRoad) this._neutralRoad.dispose();
    if (this._neutralCity) this._neutralCity.dispose();
    if (this._neutralLanduse) this._neutralLanduse.dispose();
    this.group.removeFromParent();
    this.material.dispose();
    this.water.dispose();
  }
}
