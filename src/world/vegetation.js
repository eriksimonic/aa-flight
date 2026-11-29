// Dense, organic instanced forests for the Primorska / Vipava valley.
//
// Five draw calls total, split into a near ring and a far ring so only the
// trees inside the sun shadow box pay for the shadow pass:
//   1. trunks       — tapered bark cylinders, near trees only
//   2. leavesNear   — merged/welded 4-lobe broadleaf canopy (320 tris, <=168 verts)
//   3. leavesFar    — welded low-poly 4-lobe broadleaf canopy (80 tris)
//   4. conifersNear — merged 3-tier conifer canopy (Mediterranean pine / spruce)
//   5. conifersFar  — same conifer geometry, no shadows
//
// Canopy geometries bake a soft bottom-to-top ambient-occlusion gradient into
// their vertex colours; per-tree instance colours tint the whole crown. The
// renderer runs ACESFilmic + sRGB output, so palette hexes are converted to
// linear before upload (linear ~0.04..0.14 => realistic dark forest greens).
//
// Headless-safe: no document/window access, `scene` may be null or a plain
// { add, remove } stub, and every emitted index is clamped to its pool.
//
// Strict surface exclusion: a stem is rejected when it sits on a baked road
// centreline (halfWidth + 4.5 m shoulder plus its own crown radius, so no
// canopy overhangs asphalt), inside / on the bank of a river or lake (vector
// extract + baked SDF, 6 m / 5 m margins), or on the sea (`y <= 1.5 m` or an
// active EMODnet sea-mask texel). Masks are plain typed arrays, so the Node
// tests exercise the exact same code path as the browser.
//
// Stability: `rebuild()` walks cells nearest-first on a smooth score (distance,
// plus an out-of-FOV penalty behind the camera) and cuts off at `treeLimit`
// inside a single 75 m bucket, so the emitted forest is a stable disc/teardrop
// around the camera. Moving the camera adds trees at the leading rim and drops
// them at the trailing rim instead of re-shuffling the whole neighborhood.

import * as THREE from 'three';
import { makeBroadleafCanopy, makeBroadleafCanopyFar, makeConiferCanopy } from './vegetation/canopy_geometry.js';
import { applyMixin } from '../core/mixin.js';
import { VegetationMaskMethods } from './vegetation/masks.js';
import { VegetationMaterialMethods } from './vegetation/materials.js';
import { VegetationCellMethods } from './vegetation/cells.js';
import { VegetationRebuildMethods } from './vegetation/rebuild.js';

export {
  VEG_NEAR_R,
  VEG_CELL,
  MAX_CELL_CACHE,
  WATER_GRID_CELL,
  WATER_SHORE_MARGIN,
  RIVER_WATER_STEP_M,
  ROAD_SHOULDER_MARGIN,
  WATER_BANK_MARGIN,
  SEA_MAX_TREE_Y,
} from './vegetation/constants.js';
export { mergeSimpleGeometries } from './vegetation/canopy_geometry.js';

export class VegetationSystem {
  constructor(scene, preset) {
    this.scene = scene || null;
    this.preset = preset || null;

    // Pools are sized once from the largest preset so a live quality switch
    // (medium -> high) can never write past the allocated instance buffers.
    const presetLimit = this.preset && this.preset.treeLimit ? this.preset.treeLimit : 9000;
    const poolCap = Math.max(18000, presetLimit);
    this._poolCap = poolCap;
    // Broadleaf needs headroom to dominate the valley floor, conifers to
    // dominate the Alpine belt; both pools together exceed the largest
    // treeLimit so every emitted tree finds a slot at any mix ratio.
    this.broadCap = Math.ceil(poolCap * 0.8);
    this.coniferCap = Math.ceil(poolCap * 0.7);
    this.trunkCap = poolCap;

    this.trunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 1, 5);
    this.trunkGeo.translate(0, 0.5, 0);
    this.trunkMat = new THREE.MeshLambertMaterial({ color: 0x4b3b2c });

    this.leafGeo = makeBroadleafCanopy();
    this.leafFarGeo = makeBroadleafCanopyFar();
    this.leafMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });

    this.coniferGeo = makeConiferCanopy();
    this.coniferMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });

    // Aerial perspective (VI PER-ATMOS parity): the same height-aware Rayleigh
    // + Mie air the terrain heightfield and OSM highways fade into, injected
    // into the stock Lambert program so the diffuse/vertex-colour/shadow/fog
    // chain stays exactly as Three.js builds it. A distant crown therefore
    // dissolves into the valley haze on the same physical curve as the hills
    // instead of staying a dark dot on a bright slope. One shared uniform
    // table: update() only copies values into it, so retinting the atmosphere
    // every frame allocates nothing and never recompiles the program.
    this._atmosUniforms = {
      uVegSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
      uVegSunColor: { value: new THREE.Color(0xfff2d0) },
      uVegSkyColor: { value: new THREE.Color(0x8fb4c8) },
    };
    this._attachAerialHaze(this.trunkMat, 'veg-trunk-aerial-v1', false);
    this._attachAerialHaze(this.leafMat, 'veg-leaf-aerial-v2', true);
    this._attachAerialHaze(this.coniferMat, 'veg-conifer-aerial-v2', true);

    // Near ring: full-detail crowns plus trunks, cast and receive shadows.
    // Far ring: welded low-poly broadleaf / shared conifer crown, no shadows
    // and no trunks (PERF-01, PERF-05). Each pool is sized to its species cap
    // so a live quality switch (or an all-one-species camera position) can
    // never write past the allocated instance buffers; both near and far
    // pools of a species share one mesh material.
    this.trunks = new THREE.InstancedMesh(this.trunkGeo, this.trunkMat, this.trunkCap);
    this.leavesNear = new THREE.InstancedMesh(this.leafGeo, this.leafMat, this.broadCap);
    this.leavesFar = new THREE.InstancedMesh(this.leafFarGeo, this.leafMat, this.broadCap);
    this.conifersNear = new THREE.InstancedMesh(this.coniferGeo, this.coniferMat, this.coniferCap);
    this.conifersFar = new THREE.InstancedMesh(this.coniferGeo, this.coniferMat, this.coniferCap);

    this.trunks.name = 'vegetation-trunks';
    this.leavesNear.name = 'vegetation-leaves-near';
    this.leavesFar.name = 'vegetation-leaves-far';
    this.conifersNear.name = 'vegetation-conifers-near';
    this.conifersFar.name = 'vegetation-conifers-far';

    for (const mesh of [this.trunks, this.leavesNear, this.leavesFar, this.conifersNear, this.conifersFar]) {
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
    }
    this.trunks.castShadow = false;
    this.trunks.receiveShadow = false;
    this.leavesNear.castShadow = true;
    this.leavesNear.receiveShadow = true;
    this.conifersNear.castShadow = true;
    this.conifersNear.receiveShadow = true;
    this.leavesFar.castShadow = false;
    this.leavesFar.receiveShadow = false;
    this.conifersFar.castShadow = false;
    this.conifersFar.receiveShadow = false;

    this.group = new THREE.Group();
    this.group.name = 'vegetation';
    this.group.add(
      this.trunks,
      this.leavesNear,
      this.leavesFar,
      this.conifersNear,
      this.conifersFar,
    );
    if (this.scene && typeof this.scene.add === 'function') this.scene.add(this.group);

    this._lastX = Infinity;
    this._lastZ = Infinity;
    this._trees = 0;
    this._broad = 0;
    this._conifer = 0;
    // Previous live count per mesh, so an idle pool skips its upload entirely
    // (PERF-06) and a shrunk pool still uploads its new (shorter) live range.
    this._lastCounts = {
      trunks: 0,
      leavesNear: 0,
      leavesFar: 0,
      conifersNear: 0,
      conifersFar: 0,
    };

    // Deterministic per-cell forest cache (PKT-11 / PERF-10): cell => packed
    // Float32Array of accepted trees, or null for a cell with no trees. The
    // payload depends only on `(cx, cz)` and the active terrain / airport set,
    // so it survives preset changes (treeRadius / treeLimit only change how far
    // the walk goes and where it stops) and must only be dropped when the DEM or
    // the baked airports change, on dispose(), or via clearCellCache().
    this._cellCache = new Map();
    this._cachePruneX = Infinity;
    this._cachePruneZ = Infinity;
    // Scratch order buffer for the radial walk (bucket-major keys). Reused
    // across rebuilds so a rebuild allocates nothing in steady flight.
    this._orderBuf = null;
    this._epochDEM = null;
    this._epochAirports = null;
    this._cellHits = 0;
    this._cellMisses = 0;
    // Read-only observability for tests: terrainHeight calls made by the last
    // rebuild. Cached cells cost zero samples, which is the whole point.
    this._heightSamples = 0;

    // Water exclusion mask (rivers, lakes, reservoirs). `setWaterData()` builds
    // a coarse 500 m spatial hash of expanded lake polygons / river segments so
    // `isWater(x, z)` is O(nearby features) per stem. Null until a water
    // extract is installed, so non-Vipava theaters pay one null check.
    this._waterData = null;
    this._waterGrid = null;
    this._epochWater = null;

    // Road + baked-surface exclusion (strict 3D off-limits zones). All null
    // until a route/SDF extract is installed, so a procedural theater pays a
    // handful of null checks per stem.
    //   * `_roadGrid`    -- 500 m hash of baked OSM road centreline segments;
    //   * `_roadSdfs`    -- packed `vipava_roads_sdf*.png` rasters (finest first);
    //   * `_riverSdfs`   -- packed `vipava_rivers_sdf*.png` rasters (finest first);
    //   * `_seaMask`     -- packed `vipava_sea.png` alpha channel.
    this._roadData = null;
    this._roadGrid = null;
    this._roadStats = null;
    this._roadSdfs = [];
    this._riverSdfs = [];
    this._seaMask = null;
    this._bakedMasks = null;
    this._epochRoad = null;
    this._epochMasks = null;
  }

  /** Backwards-compatible aliases: the near pool is the full-detail forest. */
  get leaves() {
    return this.leavesNear;
  }

  get conifers() {
    return this.conifersNear;
  }
}

applyMixin(VegetationSystem, VegetationMaskMethods);
applyMixin(VegetationSystem, VegetationMaterialMethods);
applyMixin(VegetationSystem, VegetationCellMethods);
applyMixin(VegetationSystem, VegetationRebuildMethods);
