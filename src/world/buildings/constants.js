// Module-level constants, scratch objects and small key helpers for the
// instanced building system (split from buildings.js; pure move).

import * as THREE from 'three';

export const HAS_DOM = typeof document !== 'undefined' && typeof document.createElement === 'function';

export const MAX_CRATERS = 64;
export const ROAD_SAMPLE_STEP = 20; // metres between terrain samples along a street
export const STREET_RANGE = 15000; // ribbons are only built this close to the camera
export const STREET_REBUILD_DIST = 1200; // rebuild the ribbon mesh after this much travel
// Baked town streets (FSTR centre lines) are drawn as real-width 3D ribbons this
// close to the camera. The terrain SDF paint fades out across the same radius
// (uStreetMeshRange), so the two hand over without a line.
export const STREET_MESH_RANGE = 1400;
// The ribbon set is rebuilt after the camera has moved this far, and it is built
// STREET_MESH_MARGIN wider than the range, so a camera anywhere within the rebuild
// hysteresis still has every street inside STREET_MESH_RANGE under its ribbons.
export const STREET_MESH_REBUILD_M = 300;
export const STREET_MESH_MARGIN = 350;
// Night street lighting on the baked town streets (rebuild.js / buildings.js):
// lamp spacing along the way (m; also the town-street texture repeat, so the
// material's pool phase matches the lamp heads), lamp-head draw range, and the
// building count in a 300 m square that makes a street "built-up" (lit).
export const STREET_LAMP_SPACING = 34;
export const STREET_LAMP_RANGE = 1100;
export const STREET_LIT_MIN_BUILDINGS = 10;

export const COLLAPSE_MIN = 2.4; // seconds
export const COLLAPSE_SPAN = 1.4; // extra seconds, hashed per building (2.4..3.8 s)

export const RUIN_FIRE_LIFE = 75; // seconds a collapsed building keeps smouldering
export const RUIN_FIRE_CAP = 24; // active ember plumes keep the VFX pool bounded

// Real-world (baked OSM) city: one virtual settlement carries every baked
// building so the same grounding / damage / ruin pipeline applies unchanged.
export const CUSTOM_SETTLEMENT_ID = 'vipava-osm';
export const CUSTOM_SETTLEMENT_RADIUS = 52000; // reachable everywhere inside the 100 km region
export const LARGE_SETTLEMENT_RADIUS = 24000; // per-building stream radius for the OSM city
export const LARGE_SETTLEMENT_MIN_SIZE = 3000; // settlements larger than this stream per building
export const SPATIAL_CELL_SIZE = 1000; // 1 km spatial hash cells for O(visible) queries
// PERF-11 / PKT-09: only buildings this close to the camera are allowed into
// the sun shadow map, through layer-1 proxy meshes that share the main
// instance buffers. Everything further out is drawn but casts no shadow, which
// the +-1,400 m shadow box cannot show anyway.
export const SHADOW_NEAR_R = 2400;
export const CUSTOM_KINDS = ['house', 'apartment', 'industrial', 'tower', 'church', 'shed'];
// LJAJ (Ajdovscina) is a near-East-West grass strip, RWY 09/27 (heading 87),
// centred ~180 m from the DEM centre at (-22.8, -176). This fallback only runs
// when no custom airport list is installed, so it stays origin-centred: a
// 1,009 m x 60 m strip plus 30 m / 30 m clearance. Nothing built by OSM may sit
// on the strip.
export const LJAJ_RUNWAY_HALF_LENGTH_M = 540; // 1009 m strip / 2 + 35 m clearance either end
export const LJAJ_RUNWAY_HALF_WIDTH_M = 60;   // 60 m strip / 2 + 30 m clearance

// 4-tier procedural display/hide LOD thresholds (metres) per quality preset.
export const LOD_THRESHOLDS = {
  low: { close: 2200, mid: 6500, far: 14000 },
  medium: { close: 3600, mid: 10500, far: 22000 },
  high: { close: 5000, mid: 14500, far: 28000 },
};

// Warm Vipava / Primorska / Adriatic regional wall palettes.
export const CUSTOM_PALETTE = {
  house: [0xe0d1b5, 0xd6c3a1, 0xe4d5bf, 0xd0b28e, 0xc7b59a, 0xdbbe9e, 0xd1c5b2, 0xc5a687],
  apartment: [0xcec5b8, 0xc0bab0, 0xb6b0a4, 0xd4c9b4, 0xa5a39e, 0xc5b9aa],
  industrial: [0x9da09a, 0xa8a397, 0x8d918b, 0xb0a796, 0x94989a],
  // Neutral concrete and render (no blue glazing): tall blocks read as masonry.
  tower: [0xb4b0a7, 0xa9a59c, 0xbdb8ae, 0x9f9c95, 0xb8b2a6],
  church: [0xdfd7c6, 0xd6cdb9, 0xe5ddcc, 0xcfc5b0],
  shed: [0xb9ae99, 0xa89d8a, 0xc2b59f, 0x9d9382],
};

// Weathered Primorska / Vipava roof palettes (sun-baked muted clay, dusty
// terracotta, aged taupe-grey tiles, slate & industrial metal — no candy red).
export const ROOF_TERRACOTTA = [0x9a735c, 0x8f6652, 0xa37c62, 0x84604e, 0x916e59, 0x7d5d4e];
export const ROOF_TAUPE = [0x7e7468, 0x72695f, 0x8a8073, 0x696259];
export const ROOF_SLATE = [0x585b5e, 0x66686a, 0x4e5256, 0x6e6f6c];
export const ROOF_INDUSTRIAL = [0x7c7f7e, 0x6c7072, 0x8a8b87, 0x5f6468];
export const PLINTH_STONE = [0xa8a193, 0x9c9688, 0xb2aa9c, 0x928c7f];

export const cellKey = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);

export const _c = new THREE.Color();
// Scratch light colours for the per-frame sky uniforms: night ambient is a
// dark cool slate-blue and the moon fill is cool blue. Module-level so the
// update loop allocates nothing.
// Night ambient/moon for the box LOD, at the living_vipava_test 20% sRGB caps;
// box roofs add their own night sky fill (materials.js) so they never read black.
export const _nightAmb = new THREE.Color(0.022, 0.030, 0.035);
export const _moonCol = new THREE.Color(0.028, 0.040, 0.058);
export const _m = new THREE.Matrix4();
export const _q = new THREE.Quaternion();
export const _p = new THREE.Vector3();
export const _s = new THREE.Vector3();
export const _e = new THREE.Euler();

export const buildingKey = (s, b) => `${s.id}:${Math.round(b.x)}:${Math.round(b.z)}`;
