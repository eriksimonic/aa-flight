// Terrain detail material: the stock Lambert material with the shared detail
// uniforms layered on top through onBeforeCompile. Split out of terrainview.js.
import * as THREE from 'three';
import { createOrthoTileUniforms } from './ortho_tiles.js';
import { ORTHO_TIERS, WATER_TIERS, COAST_TIER, LAND_TIERS, LANDUSE_TIERS, LAKE_TIER, neutralLakeTexture, waterBoundsVec4, orthoBoundsVec4 } from './textures.js';
import { DETAIL_VERTEX_PARS, DETAIL_VERTEX_MAIN, DETAIL_FRAGMENT_PARS, DETAIL_NORMAL, DETAIL_SHEEN } from './shaders/index.js';
import { DETAIL_CITYLIGHTS } from './shaders/citylights.glsl.js';
import { createNightUniforms } from './night_tunables.js';
import { createCityDayUniforms } from './city_day_tunables.js';
import { NIGHT_MASTER } from '../night_master.js';
import { DETAIL_ALBEDO_PRE, DETAIL_ALBEDO_POST } from './shaders/albedo/index.js';
import { TEXLAB_PARS, TEXLAB_ALBEDO } from './shaders/albedo/texlab_preview.glsl.js';

// Texture Lab preview (I-C30). The chunks are injected only while `texLab.on`;
// off, the assembled shader and cache key are exactly the pre-preview ones.
const texLab = { on: false, mats: new Set() };
const neutralTexLab = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
neutralTexLab.needsUpdate = true;
// Shared by every view and material: one value object per uniform.
export const TEXLAB_UNIFORMS = {
  uTexLabTex: { value: neutralTexLab },
  uTexLabScale: { value: 20 },
  uTexLabStrength: { value: 0.8 },
  uTexLabMode: { value: 0 },
  uTexLabClass: { value: 1 },
  uTexLabAntiTile: { value: 1 },
  uTexLabFade: { value: 8000 },
};

/**
 * Turn the Texture Lab shader on or off. Returns true when the state changed.
 * Terrain materials recompile lazily on their next render (needsUpdate).
 */
export function setTexLabShaderOn(on) {
  const next = !!on;
  if (next === texLab.on) return false;
  texLab.on = next;
  for (const m of texLab.mats) m.needsUpdate = true;
  return true;
}

export function isTexLabShaderOn() {
  return texLab.on;
}

// 1x1 fully-lit red texture: the always-legal sampler default for the mountain
// shadow (uTerrShadowOn = 0 keeps it out of the lighting).
function neutralTerrShadowTexture() {
  const tex = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Shared uniforms for the terrain detail pass. `view` must already carry the
 * neutral 1x1 textures (`_neutralOrtho`, ...) so the fallbacks are shared.
 * The returned object outlives onBeforeCompile: retuning a theater only
 * rewrites values, never recompiles the program.
 */
export function createDetailUniforms(view) {
  // Shared neutral lake map (A = 0): stored on the view so the water binder can
  // fall back to the same texture when a lake bind is cleared.
  if (!view._neutralLake) view._neutralLake = neutralLakeTexture();
  if (!view._neutralTerrShadow) view._neutralTerrShadow = neutralTerrShadowTexture();
  return {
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
    uTerrLightOn: { value: 0 },
    // Night-light tunables (night_tunables.js, live tuning panel).
    ...createNightUniforms(),
    // Daytime urban weight knobs (city_day_tunables.js, I-A54).
    ...createCityDayUniforms(),
    uNightMaster: NIGHT_MASTER, // all-lights master (night_master.js), shared object
    uTerrSunColor: { value: new THREE.Color(0xfff2d0) },
    uTerrTime: { value: 0 },
    uTerrSkyColor: { value: new THREE.Color(0x8fb4c8) },
    // Satellite ortho tiers: neutral 1x1 fallbacks, disabled until vipava.
    ...createOrthoTileUniforms(view._neutralOrthoArray),
    uOrthoReg: { value: view._neutralOrtho },
    uOrthoMacro: { value: view._neutralOrtho },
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
    uEditColorTex: { value: view._neutralEditColor },
    uEditBounds: { value: new THREE.Vector4(-50000, -50000, 1 / 100000, 1 / 100000) },
    uEditEnabled: { value: 0 },
    // Single-surface sea + baked river SDFs: neutral 1x1 linear fallbacks.
    uSeaMap: { value: view._neutralSea },
    uRiverSdfHd: { value: view._neutralRiver },
    uRiverSdfReg: { value: view._neutralRiver },
    uSeaBounds: { value: waterBoundsVec4(WATER_TIERS.sea) },
    uRiverHdBounds: { value: waterBoundsVec4(WATER_TIERS.riversHd) },
    uRiverRegBounds: { value: waterBoundsVec4(WATER_TIERS.riversReg) },
    uHasSeaMap: { value: 0 },
    uHasRiverMap: { value: 0 },
    // Baked per-lake colour + clarity/reservoir map (LAKE_TIER): neutral A = 0
    // until vipava_lakes.png loads; the shader keeps the teal fallback meanwhile.
    uLakeColor: { value: view._neutralLake },
    uLakeBounds: { value: waterBoundsVec4(LAKE_TIER) },
    uLakeSize: { value: new THREE.Vector2(LAKE_TIER.width, LAKE_TIER.height) },
    uHasLakes: { value: 0 },
    // Baked coastline SDF (task C1): neutral 1x1 (land everywhere), feature off
    // until the Vipava coast bake arrives. d in metres, see COAST_TIER.
    uCoastSdf: { value: view._neutralCoast },
    uCoastBounds: { value: waterBoundsVec4(COAST_TIER) },
    uCoastRangeM: { value: COAST_TIER.rangeM },
    uHasCoast: { value: 0 },
    // Baked road SDFs + city/night map: neutral 1x1 linear fallbacks.
    uRoadSdfHd: { value: view._neutralRoad },
    uRoadSdfReg: { value: view._neutralRoad },
    uCityNight: { value: view._neutralCity },
    uCityNightHd: { value: view._neutralCity },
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
    // Baked town streets drawn as 3D ribbons within this radius (0 = SDF paint only).
    uStreetMeshRange: { value: 0 },
    // How strongly the road surfaces take the satellite photo's detail (0 = pure procedural paint).
    uRoadPhotoBlend: { value: 0.55 },
    uHasCityNight: { value: 0 },
    uHasCityHd: { value: 0 },
    // OSM land-use map: neutral 1x1 zero map until the Vipava bake arrives.
    uLanduse: { value: view._neutralLanduse },
    uLanduseBounds: { value: waterBoundsVec4(LANDUSE_TIERS.hd) },
    uHasLanduse: { value: 0 },
    // Mountain self-shadow: neutral 1x1 (fully lit) and off until a sweep lands.
    uTerrShadowTex: { value: view._neutralTerrShadow },
    uTerrShadowBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
    uTerrShadowOn: { value: 0 },
    uTime: { value: 0 },
    ...TEXLAB_UNIFORMS,
  };
}

/**
 * Build the terrain material: a stock Lambert material whose shader is patched
 * to read `detailUniforms` (see createDetailUniforms).
 */
export function createDetailMaterial(detailUniforms) {
  // Keep the stock Lambert material: fog, directional/hemisphere lights and
  // shadow lookups stay exactly as Three.js computes them, and the detail is
  // layered on top through onBeforeCompile.
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    emissive: 0x1e2620,
    emissiveIntensity: 0.42,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, detailUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + DETAIL_VERTEX_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + DETAIL_VERTEX_MAIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + DETAIL_FRAGMENT_PARS + DETAIL_CITYLIGHTS + (texLab.on ? TEXLAB_PARS : ''))
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n' + (texLab.on ? DETAIL_ALBEDO_PRE + DETAIL_ALBEDO_POST + TEXLAB_ALBEDO : DETAIL_ALBEDO_PRE + DETAIL_ALBEDO_POST),
      )
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' + DETAIL_NORMAL)
      .replace(
        'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
        'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;\n' + DETAIL_SHEEN,
      );
  };
  material.customProgramCacheKey = () => (texLab.on ? 'terrain-detail-v4-texlab' : 'terrain-detail-v4');
  texLab.mats.add(material);
  material.addEventListener('dispose', () => texLab.mats.delete(material));
  return material;
}
