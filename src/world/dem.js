// Headless-safe 16-bit RG-encoded digital elevation model.
//
// The baked Vipava Valley dataset is a lossless PNG where every pixel stores a
// 16-bit elevation split across the red (high byte) and green (low byte)
// channels: val = (R << 8) | G, elevation = val / scale + offset.
//
// Feature 37 adds:
//   * arbitrary rectangular world bounds (xMin/xMax/zMin/zMax + blendM),
//   * Catmull-Rom bicubic sampling for grids >= 4x4 (bilinear below),
//   * a nested high-resolution inset DEM blended into the outer mesh,
//   * a compact binary (FBLD v1) building loader.
//
// This module never touches `document` / `Image` at import time, so Node unit
// tests can construct HeightmapDEM from raw pixels. `loadVipavaDEM` is the only
// browser-facing entry point and is safe to call lazily.

export { HeightmapDEM } from './dem/heightmap.js';
export { worldToLatLon, latLonToTileXY, tileXYToLatLon, decodeTerrariumRGB } from './dem/geo.js';
export { StreamingTerrariumDEM } from './dem/streaming.js';
export {
  loadVipavaDEM, _resetVipavaDEMCache,
  loadVipavaOSM, _resetVipavaOSMCache,
  loadVipavaWater, _resetVipavaWaterCache,
} from './dem/loaders.js';
export { loadVipavaSurfaceMasks, _resetVipavaSurfaceMasksCache } from './dem/surface_masks.js';
export { parseBuildingsBinary, loadVipavaBuildings, _resetVipavaBuildingsCache } from './dem/buildings_bin.js';
export { parseFootprintsBinary, loadVipavaFootprints, _resetVipavaFootprintsCache } from './dem/footprints_bin.js';
export { parseStreetsBinary, loadVipavaStreets, _resetVipavaStreetsCache } from './dem/streets_bin.js';
