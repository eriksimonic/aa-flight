// Neutral placeholder textures, baked-map tier tables and bounds helpers for the terrain shader.
// Split out of terrainview.js (pure move, no behaviour change).

import * as THREE from 'three';

export function distanceToRect(px, pz, x, z, size) {
  const dx = Math.max(x - px, 0, px - (x + size));
  const dz = Math.max(z - pz, 0, pz - (z + size));
  return Math.hypot(dx, dz);
}

// Baked satellite tiers (scripts/bake_vipava_ortho.py). These defaults match
// vipava_ortho_meta.json and are used before the metadata arrives.
export const ORTHO_TIERS = {
  // HD tier = streamed 8 km tiles (ortho_tiles.js, scripts/bake_ortho_tiles.py);
  // these bounds are the tile grid and are replaced by vipava_ortho_tiles.json.
  // vipava_ortho_hd.jpg is no longer drawn (still read by offline bakes).
  hd: { f: 'vipava_ortho_hd.jpg', xMin: -50000, xMax: 62000, zMin: -70000, zMax: 66000, blendM: 1500 },
  regional: { f: 'vipava_ortho.jpg', xMin: -70000, xMax: 70000, zMin: -70000, zMax: 70000, blendM: 6000 },
  macro: { f: 'vipava_ortho_macro.jpg', xMin: -250000, xMax: 250000, zMin: -250000, zMax: 250000, blendM: 20000 },
};
export const ORTHO_META_URL = './media/vipava_ortho_meta.json';

// Baked single-surface water tiers (scripts/bake_adriatic_sea.py and
// scripts/bake_river_sdf.py). Defaults mirror vipava_water_meta.json and are
// used until that metadata arrives. All three are linear RGBA data maps.
export const WATER_META_URL = './media/vipava_water_meta.json';
export const WATER_TIERS = {
  sea: { f: 'vipava_sea.png', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 },
  riversHd: { f: 'vipava_rivers_sdf_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
  riversReg: { f: 'vipava_rivers_sdf.png', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 },
};

// Baked coastline SDF (task C1). Box and range mirror the "coast" entry of
// vipava_water_meta.json. Encoding: signed distance d in metres (positive land,
// negative sea) clamped to +/-rangeM, packed as a 16-bit value in R (high byte)
// and G (low byte); B = land(1)/sea(0). Linear data, same uv convention as the
// sea map. Decode (see water.glsl.js): n = (R*255*256 + G*255) / 65535,
// d = n * 2 * rangeM - rangeM. The tier is inert until the file arrives.
export const COAST_TIER = {
  f: 'vipava_coast_sdf.png',
  xMin: -51000, xMax: -4000, zMin: 8000, zMax: 48000,
  rangeM: 400,
};

// Baked per-lake colour map (scripts/bake_lake_colors.py, task L1). RGB = the
// lake's own sRGB colour from the HD ortho (decoded to linear in the shader);
// A = packed flags, nearest-sampled: 0 = not a still lake, else low7 = A*255 mod
// 128 -> clarity = (low7 - 64) / 63 and reservoir = A*255 >= 128. Same HD box and
// uv convention as the ortho tiers. Optional: the file is absent until baked, and
// the shader keeps its teal fallback (uHasLakes = 0).
export const LAKE_META_URL = './media/vipava_lakes_meta.json';
export const LAKE_TIER = {
  f: 'vipava_lakes.png',
  xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000,
  width: 4096, height: 3072,
};

// Baked road SDFs + the city bump / night-light map (scripts/bake_road_sdf.py).
// Defaults mirror vipava_landscape_meta.json and are used until that metadata
// arrives. All three are linear RGBA data maps (NoColorSpace).
export const LAND_META_URL = './media/vipava_landscape_meta.json';
export const LAND_TIERS = {
  roadsHd: { f: 'vipava_roads_sdf_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
  roadsReg: { f: 'vipava_roads_sdf.png', xMin: -70000, xMax: 70000, zMin: -70000, zMax: 70000 },
  cityNight: { f: 'vipava_city_night.png', xMin: -70000, xMax: 70000, zMin: -70000, zMax: 70000 },
  cityNightHd: { f: 'vipava_city_night_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
};

// Baked OSM land-use / cultivation map (scripts/bake_landuse.py). One sampler
// binds the HD tier (19.5 x 14.6 m texels) when it arrives, otherwise the
// regional bake; channels are R cultivation, G forest, B bare rock, A urban.
export const LANDUSE_META_URL = './media/vipava_landuse_meta.json';
export const LANDUSE_TIERS = {
  hd: { f: 'vipava_landuse_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
  reg: { f: 'vipava_landuse.png', xMin: -70000, xMax: 70000, zMin: -70000, zMax: 70000 },
};

export function waterBoundsVec4(tier) {
  return new THREE.Vector4(
    tier.xMin,
    tier.zMin,
    1 / (tier.xMax - tier.xMin),
    1 / (tier.zMax - tier.zMin),
  );
}

// 1x1 neutral DataTexture: a legal sampler binding with zero DOM/Image
// dependency, so the terrain shader compiles and runs in headless Node.
export function neutralOrthoTexture() {
  const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral edit-paint texture (byte 128 == exact 1.0x tint & saturation).
// Binding a real texture from the first frame means enabling the F9 painter only
// flips `uEditEnabled`; no recompile, no sampler rebind stall.
export function neutralEditColorTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([128, 128, 128, 128]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral sea map: alpha 0 (no sea), so the shader stays on its smooth
// height-field fallback until the baked EMODnet texture arrives.
export function neutralSeaTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral river SDF: sdfNorm 0.5 (bank), no flow, width 0 (no feature).
export function neutralRiverTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([128, 128, 128, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral coastline SDF: encodes d = +rangeM (deep inland land) in every
// pixel, so an unloaded coast reads as land far from the water. With
// uHasCoast = 0 the shader never samples it anyway.
export function neutralCoastTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral lake map: A = 0 (not a lake), so the lake tier stays inert until
// vipava_lakes.png arrives and the shader keeps its teal fallback.
export function neutralLakeTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral road SDF: sdfNorm 0.5 (asphalt edge), no tangent, width 0, so the
// road pass and its bump flattening stay completely inactive.
export function neutralRoadTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([128, 128, 128, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral city/night map: no building bump, no urban mask, no night glow.
export function neutralCityTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral land-use map: R=G=B=A=0, i.e. no cultivation, forest, rock or
// urban class anywhere, so every land-use-driven pass stays completely off.
export function neutralLanduseTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function orthoBoundsVec4(tier) {
  return new THREE.Vector4(
    tier.xMin,
    tier.zMin,
    1 / (tier.xMax - tier.xMin),
    1 / (tier.zMax - tier.zMin),
  );
}
