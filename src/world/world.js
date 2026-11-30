// World aggregate: terrain, airports, settlements, vegetation.
import * as THREE from 'three';
import { TerrainView } from './terrainview.js';
import { AirportSystem } from './airports.js';
import { BuildingSystem } from './buildings.js';
import { VegetationSystem } from './vegetation.js';
import { RoadNetwork } from './roadnet.js';
import { InlandWaterSystem } from './water.js';
import { LandmarkSystem } from './landmarks.js';
import { RoadTrafficSystem } from './traffic_roads.js';
import { terrainHeight, slopeAt, airportNear, airportsNear, getActiveDEM } from './terrain.js';

// Vehicle budget per quality preset (mirrors traffic_roads.js).
const TRAFFIC_BUDGET = { low: 120, medium: 220, high: 320 };

// Live AWS Terrarium streaming kicks in when the camera crosses (or nears) the
// edge of the baked 500x500 km macro ring, where baked detail runs out.
const STREAM_MACRO_RING = 180000;
const STREAM_INTERVAL = 0.5;

export class World {
  constructor(scene, preset) {
    this.scene = scene;
    this.preset = preset;
    this.terrain = new TerrainView(scene, preset);
    this.airports = new AirportSystem(scene, preset);
    this.buildings = new BuildingSystem(scene, preset);
    this.vegetation = new VegetationSystem(scene, preset);
    this.roads = new RoadNetwork(scene, preset, { bridgesOnly: true });
    // Real OSM rivers & lakes, draped over the active terrain (Vipava theater).
    // All-Water-in-Terrain: every river, lake and reservoir is baked into the
    // terrain SDF (and its basin flattened in the DEM), so this system builds
    // zero 3D water triangles -- no sheet ever overlaps the terrain surface.
    this.inlandWater = new InlandWaterSystem(scene, { bakedInTerrain: true });
    // Iconic real-world landmarks (churches, bridges, dams, masts, castles,
    // lighthouses) re-grounded on the active DEM when the theater is Vipava.
    this.landmarks = new LandmarkSystem(scene);
    // Feature 31: two instanced pools of headlight/taillight streaks that keep
    // the H4 expressway and valley arteries alive at night. Roads are handed
    // over by main.js once the baked OSM extract has loaded.
    this.roadTraffic = new RoadTrafficSystem(scene, preset);
    // Optional offshore carrier group; main.js attaches one once it is placed.
    this.carrier = null;
    // Live AWS Terrarium streamer bound to the active DEM (null when offline).
    this._streamTimer = 0;
    this._boundStreamDEM = null;
  }

  setPreset(preset) {
    this.preset = preset;
    this.terrain.preset = preset;
    this.airports.preset = preset;
    this.buildings.preset = preset;
    this.vegetation.preset = preset;
    this.roads.preset = preset;
    this.buildings._needsRebuild = true;
    this.vegetation._lastX = Infinity;
    // Traffic pools are sized once; follow the new budget without ever
    // exceeding the allocated instance slots (a smaller quality stays safe).
    const traffic = this.roadTraffic;
    if (traffic) {
      traffic.preset = preset;
      const pool = traffic.headMesh ? traffic.headMesh.instanceMatrix.count : Infinity;
      const budget = TRAFFIC_BUDGET[String(preset.name || 'medium').toLowerCase()] || 220;
      traffic.maxVehicles = Math.min(budget, pool);
      if (traffic.roads.length > 0) traffic._spawnVehicles();
    }
  }

  setTheater(name) {
    this.terrain.setTheater(name);
    if (this.vegetation && this.vegetation.group) {
      // Sparse arid theater: dim vegetation slightly in desert mode
      this.vegetation.group.visible = name !== 'desert';
    }
  }

  /**
   * Hand the baked `vipava_water.json` extract to both consumers. The inland
   * water system builds no mesh in `bakedInTerrain` mode; the vegetation system
   * indexes the same polygons/polylines so no tree can spawn in a lake bed or
   * river channel (6 m shoreline margin).
   */
  setWaterData(data) {
    this.inlandWater?.setWaterData?.(data);
    this.vegetation?.setWaterData?.(data);
    return this;
  }

  /**
   * Hand the baked OSM road centreline network to the vegetation system so no
   * 3D tree ever spawns on a carriageway or its shoulder (halfWidth + 4.5 m).
   */
  setRoadData(data) {
    this.vegetation?.setRoadData?.(data);
    return this;
  }

  /**
   * Hand the CPU copies of the baked road / river SDFs and the sea mask to the
   * vegetation system: strict exclusion on roads, rivers, lakes and the sea.
   */
  setBakedMasks(masks) {
    this.vegetation?.setBakedMasks?.(masks);
    return this;
  }

  update(dt, camera, sky, weather) {
    this._updateDEMStreaming(dt, camera);
    this.terrain.update(dt, camera);
    this.terrain.setAtmosphere(sky.sunDir, sky.sunColor, sky.skyColor, sky.lightLevel);
    this.airports.update(dt, camera, weather, sky);
    this.buildings.update(dt, camera, sky);
    this.roads.update(camera, sky);
    this.vegetation.update(dt, camera, sky);
    this.inlandWater.update(dt, sky);
    // Emissive lights follow the shared lightLevel curve (off by dawn).
    const lightLevel = sky.lightLevel ?? sky.night;
    this.landmarks.update(dt, lightLevel, sky);
    // Feature 31: night lights on the H4/Vipava arteries, culled at 22 km.
    this.roadTraffic.update(dt, camera.position, lightLevel);
  }

  // Live AWS Terrarium tiles: rebind the tile-ready hook whenever a different
  // streamer becomes active, and fetch a 3x3 tile block around the camera once
  // the baked macro bake runs out. Headless/offline safe — requestAround() is a
  // no-op without fetch/document and never throws.
  _updateDEMStreaming(dt, camera) {
    const dem = getActiveDEM();
    const stream = dem && dem.streamingDEM;
    if (!stream) return;

    if (this._boundStreamDEM !== stream) {
      stream.onTileLoaded = (b) => {
        if (b && this.terrain?.invalidateBounds) {
          this.terrain.invalidateBounds(b.xMin, b.xMax, b.zMin, b.zMax);
        }
      };
      this._boundStreamDEM = stream;
      this._streamTimer = 0;
    }

    const pos = camera?.position;
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return;
    if (Math.max(Math.abs(pos.x), Math.abs(pos.z)) <= STREAM_MACRO_RING) return;

    this._streamTimer -= dt;
    if (this._streamTimer > 0) return;
    this._streamTimer = STREAM_INTERVAL;
    if (typeof stream.requestAround === 'function') {
      stream.requestAround(pos.x, pos.z, 1);
    }
  }

  heightAt(x, z) {
    const h = terrainHeight(x, z);
    // A carrier deck is walkable/landable ground wherever it floats above the sea.
    if (this.carrier) {
      const deck = this.carrier.getDeckElevation(x, z);
      if (deck !== null && deck > h) return deck;
    }
    return h;
  }

  slopeAt(x, z) {
    return slopeAt(x, z);
  }

  nearestAirport(x, z, maxDist = 60000) {
    return airportNear(x, z, maxDist);
  }

  airportsNear(x, z, radius = 2) {
    return airportsNear(x, z, radius);
  }
}