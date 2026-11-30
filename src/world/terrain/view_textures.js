// Satellite / baked-map texture binding for TerrainView. Mixed into the
// TerrainView prototype by terrainview.js (see applyMixin).
import * as THREE from 'three';
import { TERRAIN_DETAILS } from './palettes.js';
import { ORTHO_TIERS, WATER_TIERS, COAST_TIER, LAND_TIERS, LANDUSE_TIERS, LAKE_TIER, LAKE_META_URL, waterBoundsVec4, orthoBoundsVec4 } from './textures.js';
import { OrthoTileStreamer, ORTHO_TILES_META_URL, ORTHO_NEAR_META_URL } from './ortho_tiles.js';
import { buildUrbanNightLights, buildTownGlowSources } from './night_lights.js';
import { TownGlowVolume, findBrightTowns } from './town_glow_volume.js';

// Sprite budget for the urban night-light Points cloud (one draw call).
const NIGHT_LIGHT_BUDGET = 30000;

export class TerrainTextureMethods {
  /**
   * Bind the baked satellite tiers. Any tier may be null (a failed download
   * just disables that level); `meta` is the parsed vipava_ortho_meta.json.
   */
  setOrthoTextures({ tiles = null, regional = null, macro = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const tiers = { regional, macro };
    const slots = [
      ['regional', 'uOrthoReg', 'uOrthoRegBounds', 1],
      ['macro', 'uOrthoMacro', 'uOrthoMacroBounds', 2],
    ];
    let any = 0;
    for (const [key, texUniform, boundsUniform, comp] of slots) {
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
      u.uOrthoBlend.value.setComponent(comp, merged.blendM);
    }
    // HD tier = the streamed tile set (OrthoTileStreamer owns the array
    // texture and the per-layer uniforms; here only its grid edge blend).
    if (tiles) {
      const b = tiles.bounds();
      u.uOrthoHDBounds.value.copy(orthoBoundsVec4(b));
      u.uOrthoBlend.value.setComponent(0, b.blendM);
      tiles.setEnabled(true);
      any++;
    }
    u.uOrthoFlags.value.set(tiles ? 1 : 0, regional ? 1 : 0, macro ? 1 : 0, any ? 1 : 0);
    this._orthoState = any ? 'ready' : 'failed';
    if (any) this._orthoBind = { tiles, regional, macro, meta };
  }

  /** Disable the satellite drape (keeps the textures for a later re-bind). */
  clearOrthoTextures() {
    this.detailUniforms.uOrthoFlags.value.set(0, 0, 0, 0);
    this._orthoTiles?.setEnabled(false);
  }

  /**
   * Bind the baked single-surface water tiers: the EMODnet sea bathymetry map
   * (depth / shore distance / sediment / mask) and the two river SDF tiers
   * (signed distance / flow direction / width), plus the baked coastline SDF
   * (`coast`, see COAST_TIER). Any tier may be null; the shader then falls back
   * to its neutral 1x1 map for that slot and the coast feature stays off.
   */
  setWaterTextures({ sea = null, hd = null, reg = null, coast = null, lakes = null, meta = null } = {}) {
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
    prep(coast);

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

    // Coastline SDF: the meta entry may carry its own url/box/rangeM; any missing
    // field falls back to the COAST_TIER defaults.
    const coastMeta = (meta && meta.coast) || {};
    u.uCoastBounds.value.copy(waterBoundsVec4({
      xMin: coastMeta.xMin ?? COAST_TIER.xMin,
      xMax: coastMeta.xMax ?? COAST_TIER.xMax,
      zMin: coastMeta.zMin ?? COAST_TIER.zMin,
      zMax: coastMeta.zMax ?? COAST_TIER.zMax,
    }));
    u.uCoastRangeM.value = Number.isFinite(coastMeta.rangeM) ? coastMeta.rangeM : COAST_TIER.rangeM;

    u.uSeaMap.value = sea || this._neutralSea;
    u.uRiverSdfHd.value = hd || this._neutralRiver;
    u.uRiverSdfReg.value = reg || this._neutralRiver;
    u.uCoastSdf.value = coast || this._neutralCoast;
    u.uHasSeaMap.value = sea ? 1 : 0;
    u.uHasRiverMap.value = (hd || reg) ? 1 : 0;
    u.uHasCoast.value = coast ? 1 : 0;
    this.setLakeTexture(lakes ? lakes.tex : null, lakes ? lakes.meta : null);

    const any = sea || hd || reg || coast;
    this._waterState = any ? 'ready' : 'failed';
    if (any) this._waterBind = { sea, hd, reg, coast, lakes, meta };
  }

  /**
   * Bind the baked per-lake colour map (scripts/bake_lake_colors.py). Linear
   * data: RGB is sRGB-encoded colour (decoded in the shader), A is packed
   * clarity/reservoir flags sampled at texel centres. `meta` carries the box.
   * Passing null keeps the neutral A = 0 map, i.e. the teal fallback.
   */
  setLakeTexture(tex = null, meta = null) {
    const u = this.detailUniforms;
    if (tex) {
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
    }
    const m = meta || {};
    u.uLakeBounds.value.copy(waterBoundsVec4({
      xMin: m.xMin ?? LAKE_TIER.xMin,
      xMax: m.xMax ?? LAKE_TIER.xMax,
      zMin: m.zMin ?? LAKE_TIER.zMin,
      zMax: m.zMax ?? LAKE_TIER.zMax,
    }));
    const w = (tex && tex.image && tex.image.width) || m.width || LAKE_TIER.width;
    const h = (tex && tex.image && tex.image.height) || m.height || LAKE_TIER.height;
    u.uLakeSize.value.set(w, h);
    u.uLakeColor.value = tex || this._neutralLake;
    u.uHasLakes.value = tex ? 1 : 0;
  }

  /** Disable the baked water maps (keeps the textures for a later re-bind). */
  clearWaterTextures() {
    const u = this.detailUniforms;
    u.uHasSeaMap.value = 0;
    u.uHasRiverMap.value = 0;
    u.uHasCoast.value = 0;
    u.uHasLakes.value = 0;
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
    this._syncGlowVolume?.();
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
   * capped at NIGHT_LIGHT_BUDGET sprites (one draw call).
   * Returns the number of sprites placed (0 when there is nothing to draw).
   */
  setNightLightSources(zones, buildings = null, streets = null) {
    this.clearNightLightSources();
    // Town glow sources feed the sky's light-pollution dome (see bindNightSky).
    this._townGlow = buildTownGlowSources(zones, 8);
    // Volumetric glow over the bright towns only (building-density peaks), its
    // shape read per step from the baked town-light map.
    if (!this._glowVol) this._glowVol = new TownGlowVolume(this.group);
    this._glowVol.setTowns(findBrightTowns(buildings));
    this._syncGlowVolume();
    const points = buildUrbanNightLights(zones, NIGHT_LIGHT_BUDGET, buildings, streets);
    if (!points) { this._applyNightSky(); return 0; }
    this._nightLights = points;
    points.userData.count = points.userData.lightCount;
    this.group.add(points);
    this._applyNightSky();
    return points.userData.lightCount;
  }

  /**
   * Share the sky's weather haze and clock with the night-light sprites and
   * hand the sky the town glow sources. Safe to call before or after
   * setNightLightSources (the link is re-applied to every new cloud).
   */
  bindNightSky(sky) {
    this._nightSky = sky || null;
    this._applyNightSky();
  }

  _applyNightSky() {
    const sky = this._nightSky;
    if (sky && sky.nightUniforms && this._nightLights) {
      const u = this._nightLights.material.uniforms;
      u.uHaze = sky.nightUniforms.uHaze;
      u.uTime = sky.nightUniforms.uTime;
    }
    if (sky && typeof sky.setTownGlow === 'function') sky.setTownGlow(this._townGlow || []);
    if (sky && sky.nightUniforms && this._glowVol) this._glowVol.bindHaze(sky.nightUniforms.uHaze);
  }

  /** Hand the town glow volume the current city/night map and its bounds. */
  _syncGlowVolume() {
    if (!this._glowVol) return;
    const u = this.detailUniforms;
    const tex = u.uHasCityNight.value > 0.5 ? u.uCityNight.value : null;
    this._glowVol.setCityTexture(tex, u.uCityBounds.value);
    if (this._nightSky?.nightUniforms) this._glowVol.bindHaze(this._nightSky.nightUniforms.uHaze);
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
        const coastUrl = (meta && meta.coast && meta.coast.url)
          || './media/' + COAST_TIER.f;
        return Promise.all([
          load(urlFor('sea')).catch(() => null),
          load(urlFor('riversHd')).catch(() => null),
          load(urlFor('riversReg')).catch(() => null),
          // Optional baked coastline SDF: absent file = feature off, old shoreline.
          load(coastUrl).catch(() => null),
          // Optional baked lake colours: absent file = teal lake fallback.
          this._loadLakeTier(load),
        ]).then(([sea, hd, reg, coast, lakes]) => {
          this.setWaterTextures({ sea, hd, reg, coast, lakes, meta });
          // A theater switch during the download keeps the bind cached but
          // must not paint Adriatic water over a procedural theater.
          if (this.theater !== 'vipava') this.clearWaterTextures();
          if (!sea) console.warn('VIPAVA · EMODnet sea map unavailable, using height-field sea');
          if (!hd && !reg) console.warn('VIPAVA · river SDF maps unavailable, rivers fall back to meshes');
          if (!coast) console.warn('VIPAVA · coastline SDF unavailable, using the sea-mask shoreline');
          if (!lakes) console.warn('VIPAVA · lake colour map unavailable, lakes use the teal fallback');
        });
      })
      .catch((err) => {
        this._waterState = 'failed';
        console.warn('VIPAVA · water map load failed', err);
      });
  }

  /**
   * Fetch the optional per-lake colour map. Resolves to `{ tex, meta }`, or null
   * when the meta file or the PNG is missing (the lake tier then stays inert).
   */
  _loadLakeTier(load) {
    return fetch(LAKE_META_URL)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        if (!meta) return null;
        const url = (meta.url) || './media/' + LAKE_TIER.f;
        return load(url)
          .then((tex) => ({ tex, meta }))
          .catch(() => null);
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
    const getJson = (url) => fetch(url).then((res) => (res.ok ? res.json() : null)).catch(() => null);
    Promise.all([getJson(this._orthoMetaUrl), getJson(ORTHO_TILES_META_URL), getJson(ORTHO_NEAR_META_URL)])
      .then(([meta, tileMeta, nearMeta]) => {
        const resolved = {};
        for (const key of ['regional', 'macro']) {
          const m = (meta && meta[key]) || {};
          resolved[key] = m.url || './media/' + ORTHO_TIERS[key].f;
        }
        // HD tier: the streamed tile set; window side from main.js (phones
        // get a smaller window), 0 disables it.
        const win = this.orthoTileWindow | 0;
        if (tileMeta && tileMeta.version === 1 && win >= 2) {
          // Near tier (I-C38): optional second meta; absent file = far tier only.
          this._orthoTiles = new OrthoTileStreamer(tileMeta, this.detailUniforms, win, nearMeta || null);
        }
        return Promise.all([
          load(resolved.regional).catch(() => null),
          load(resolved.macro).catch(() => null),
        ]).then(([regional, macro]) => {
          this.setOrthoTextures({ tiles: this._orthoTiles || null, regional, macro, meta });
          // A theater switch during the download leaves the bind cached but
          // must not paint satellite imagery over a procedural theater.
          if (this.theater !== 'vipava') this.clearOrthoTextures();
          if (!this._orthoTiles && !regional && !macro) {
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
}
