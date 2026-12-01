// Theater, quality and mission-start methods of App.
// Split from src/main.js (class App); behaviour unchanged.
import { CONFIG, QUALITY, THEATERS } from '../config.js';
import { TerrainEdits, setActiveTerrainEdits } from '../world/terrain_edits.js';
import { setActiveDEM, setCustomAirports, terrainHeight } from '../world/terrain.js';
import { loadVipavaDEM, loadVipavaOSM, loadVipavaBuildings, loadVipavaStreets, loadVipavaWater, loadVipavaSurfaceMasks } from '../world/dem.js';
import { loadVipavaLanduse } from '../world/dem/surface_masks.js';
import { STREET_MESH_RANGE } from '../world/buildings/constants.js';
import { loadVipavaFootprints } from '../world/dem/footprints_bin.js';
import { clearSettlementCaches } from '../world/settlements.js';
import { fuelCapacityLb } from '../sim/fuel.js';
import { tunePresetForPhone } from '../ui/touch_controls.js';

export class AppTheaterMethods {
  setQuality(name) {
    const base = QUALITY[name];
    if (!base) return;
    const q = this.isTouch ? tunePresetForPhone(base) : base;
    this.preset = q;
    // PERF-19: a quality switch starts fresh at full dynamic scale.
    this._dynScale = 1.0;
    this._dynSlowSec = 0;
    this._dynFastSec = 0;
    this.renderer.setPixelRatio(this._pixelRatio());
    this.renderer.shadowMap.enabled = !!q.shadows;
    this.sky.setShadowQuality?.(q.name);
    this.renderer.shadowMap.needsUpdate = true;
    this.world.setPreset(q);
    this.clouds?.setPreset?.(q);
    this.postfx.setEnabled(q.name !== 'low');
    if (this.aircraft) this.aircraft.fisheyeLens = !!this.postfx.enabled;
    this.resize();
    this.ui.toast('QUALITY · ' + name.toUpperCase());
    // Feature 41: keep the menu pill in sync and persist the choice so the next
    // page load starts on the same preset.
    this.ui?.applySettings?.({ quality: name });
    this._saveSettings();
    this._saveLastView();
  }

  /**
   * Switch theater. `vipava` streams the baked real-world DEM + OSM extract and
   * re-grounds every system on it; `temperate` / `desert` drop the baked data
   * and restore the exact procedural terrain and spawn.
   */
  async setTheater(name) {
    const th = THEATERS[name];
    if (!th) return;
    this._activeTheater = name;
    this.sky.setTheater(name);
    this.world.setTheater(name);
    // Feature 33: the canyon course belongs to the Vipava height field; tear it
    // down on every theater switch (startFlight re-arms it after the DEM loads).
    this.canyonRun.stop();
    this._canyonState = null;

    if (name === 'vipava') {
      let dem = null;
      let osm = null;
      let buildingsBin = null;
      let water = null;
      let streets = null;
      let footprints = null;
      try {
        [dem, osm, buildingsBin, water, streets, footprints] = await Promise.all([
          loadVipavaDEM(
            th.demUrl || './media/vipava_dem.png',
            th.metaUrl || './media/vipava_meta.json',
          ).catch((err) => {
            console.warn('VIPAVA · DEM load failed, keeping procedural terrain', err);
            return null;
          }),
          loadVipavaOSM().catch(() => null),
          loadVipavaBuildings().catch(() => null),
          loadVipavaWater().catch(() => null),
          loadVipavaStreets().catch(() => null),
          loadVipavaFootprints().catch(() => null),
        ]);
      } catch (err) {
        console.warn('VIPAVA · dataset load failed, keeping procedural terrain', err);
      }

      const _t0 = performance.now();
      const mark = (s) => window.__bootStage?.(`  · ${s} +${Math.round(performance.now() - _t0)}ms`);
      mark('data downloaded');
      const customAirports = dem?.meta?.airports || null;
      if (dem) {
        setActiveDEM(dem);
        mark('setActiveDEM');
        // Procedural site caches may hold settlements chosen against the old
        // procedural land (now open sea); rebuild them on the real terrain.
        clearSettlementCaches();
        // The real fields (LJAJ, LJPO, LJDI, LIPQ, LJPZ) replace the procedural
        // grid, so the terrain flattens and runways are laid where they are
        // (asphalt paved, grass strips mown).
        setCustomAirports(customAirports);
        // Feature 38/39/41: full 53k binary OSM buildings + urban ground zones,
        // falling back seamlessly to the compact JSON list if needed.
        this.world.buildings.setCustomBuildings(
          buildingsBin?.records || osm?.buildings || null,
          osm?.urbanZones || null,
        );
        // Baked town streets as real-width 3D ribbons near the camera; the
        // paved SDF paint fades out over the same radius (null-safe: no file,
        // no ribbons, no fade).
        this.world.buildings.setCustomStreets(streets || null);
        this.world.terrain.setStreetMeshRange(streets ? STREET_MESH_RANGE : 0);
        // Real OSM footprints (walls + roofs) stream near the camera; null
        // keeps the box-only look.
        mark('buildings/streets set');
        this.world.buildings.setFootprints(footprints);
        mark('footprints set');
        // Distant 3D night-light sprites: one additive THREE.Points cloud built
        // from the same OSM urban zones plus the individual building records,
        // so far towns have real parallax depth at night where the 3D houses
        // have already faded out (~800 m+) and each active building scatters
        // pinpoint window lights instead of a uniform glow disc.
        // Lamps ride the baked street centrelines inside urban zones and window
        // lights sit on in-town facades; the sky gets the town glow sources.
        this.world.terrain.setNightLightSources(
          osm?.urbanZones || null,
          buildingsBin?.records || osm?.buildings || null,
          streets || null,
        );
        mark('night light sources');
        this.world.terrain.bindNightSky(this.sky);
        this.world.roads.setCustomRoads(osm?.roads || null);
        // Feature 31/33/40: hand the H4 + valley arteries (with bridge tags)
        // to the traffic pools so head/tail-light streaks ride over viaducts.
        this.world.roadTraffic.setCustomRoads(
          osm?.roads || [],
          (x, z) => this.world.heightAt(x, z),
        );
        // Real OSM rivers/lakes are draped on the freshly active HD DEM, so the
        // water has to be built after setActiveDEM/setCustomAirports above.
        // World forwards the same extract to the vegetation water mask, which
        // keeps every tree out of the lake beds and river channels.
        mark('roads set');
        this.world.setWaterData(water);
        mark('water data');
        // Strict 3D tree exclusion: the baked OSM road centrelines (halfWidth
        // + 4.5 m shoulder, plus each crown's radius) so no tree or canopy
        // ever sits on a carriageway. The CPU SDF/sea rasters stream in after
        // boot and the next vegetation rebuild picks them up.
        this.world.setRoadData(osm?.roads || null);
        loadVipavaSurfaceMasks()
          .then((masks) => {
            if (masks && this._activeTheater === 'vipava') this.world.setBakedMasks(masks);
          })
          .catch(() => {});
        // Baked OSM land use (HD + regional): trees follow forest / orchard /
        // garden / hedgerow data instead of noise over the farmland.
        loadVipavaLanduse()
          .then((landuse) => {
            if (landuse && this._activeTheater === 'vipava') this.world.vegetation?.setLanduse?.(landuse);
          })
          .catch(() => {});
        // Iconic landmarks are re-grounded per-pier & per-corner on the HD DEM.
        this.world.landmarks.setLandmarks(osm?.landmarks || null);
        this._vipavaRoads = osm?.roads || [];
        this._vipavaWater = water || null;
        this._vipavaLandmarks = osm?.landmarks || null;
        // Kneeboard map origin: the DEM centre is Ajdovščina (LJAJ).
        this._vipavaGeoOrigin = dem.meta
          ? { lat0: dem.meta.lat0, lon0: dem.meta.lon0 }
          : { lat0: 45.8878, lon0: 13.8869 };
        this._vipavaPlaces = [
          { name: 'Ajdovscina', x: 0, z: 0, kind: 'city' },
          { name: 'Vipava', x: 5380, z: 4150, kind: 'town' },
          { name: 'Nova Gorica', x: -18700, z: -7500, kind: 'city' },
          { name: 'Gorizia', x: -21000, z: -6200, kind: 'city' },
          { name: 'Solkan', x: -18200, z: -10000, kind: 'town' },
          { name: 'Dornberk', x: -11660, z: -90, kind: 'town' },
          { name: 'Branik', x: -7590, z: 3820, kind: 'town' },
          { name: 'Sempas', x: -11100, z: -4730, kind: 'town' },
          { name: 'Crnice', x: -8360, z: -2350, kind: 'town' },
          { name: 'Rence', x: -16890, z: -270, kind: 'town' },
          { name: 'Miren', x: -21650, z: -940, kind: 'town' },
          { name: 'Podnanos', x: 7000, z: 10150, kind: 'town' },
          { name: 'Tolmin', x: -12600, z: -32900, kind: 'town' },
          { name: 'Trieste', x: -8300, z: 26400, kind: 'city' },
          { name: 'Koper', x: -12200, z: 37800, kind: 'city' },
          { name: 'Izola', x: -17430, z: 39060, kind: 'town' },
          { name: 'Piran', x: -24800, z: 39800, kind: 'town' },
          { name: 'Postojna', x: 25400, z: 12600, kind: 'town' },
          { name: 'Sezana', x: -1100, z: 19800, kind: 'town' },
          { name: 'Idrija', x: 10700, z: -12800, kind: 'town' },
          { name: 'Monfalcone', x: -27500, z: 8900, kind: 'city' },
          { name: 'Grado', x: -39000, z: 23500, kind: 'town' },
          { name: 'Stanjel', x: -3200, z: 7100, kind: 'town' },
          { name: 'Nanos', x: 12900, z: 12900, kind: 'landmark' },
          ...(this.world.landmarks?.landmarks || []).map((l) => ({ name: l.name, x: l.x, z: l.z, kind: 'landmark' })),
        ];
        // OSM place names over the whole bake area (scripts/bake_places.py):
        // the curated Vipava entries above keep their hand-placed positions,
        // every other city / town / village is added from the bake.
        const placesFile = await fetch('./media/vipava_places.json')
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null);
        if (placesFile && Array.isArray(placesFile.places)) {
          const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
          const known = new Set(this._vipavaPlaces.map((p) => fold(p.name)));
          for (const p of placesFile.places) {
            const name = String(p.name || '').split(' / ')[0];
            if (!name || known.has(fold(name))) continue;
            known.add(fold(name));
            this._vipavaPlaces.push({ name, x: p.x, z: p.z, kind: p.kind || 'village' });
          }
        }
        mark('places');
        this._vipavaArea = placesFile?.area || null;
        // Night village fallback (I-A45): empty place nodes get synthetic lights.
        this.world.buildings?.houseLights?.setPlaces(this._vipavaPlaces);
        this.inspectorMap.setTheaterData({
          places: this._vipavaPlaces,
          landmarks: this.world.landmarks?.landmarks || [],
          roads: this._vipavaRoads,
          water: this._vipavaWater,
          geoOrigin: this._vipavaGeoOrigin,
          area: this._vipavaArea,
        });
        // Ajdovscina Airfield (LJAJ, ~180 m from the DEM centre) runs near
        // East-West (heading 87, RWY 09/27): spawnForAirport() starts the jet
        // 90 m before the RWY 09 threshold, nose east into the sunrise.
        const ljaj = customAirports?.find((ap) => ap.id === 'LJAJ' || ap.code === 'LJAJ')
          || customAirports?.[0]
          || null;
        this.spawn = ljaj
          ? this.spawnForAirport(ljaj)
          : {
            x: 0,
            z: 0,
            y: terrainHeight(0, 0) + CONFIG.aircraft.gearHeight + 0.02,
            heading: 90,
            airport: null,
          };
        // Gulf of Trieste is ~28 km south of the valley, well offshore.
        this.carrier.placeNear(-24000, 28000);

        // F9 painter: bind the colour grid to the terrain shader and install the
        // height-delta singleton, so strokes land on the real Vipava DEM.
        setActiveTerrainEdits(this.terrainEdits);
        this.world.terrain.setEditColorTexture(
          this.terrainEdits.createColorTexture(),
          this.terrainEdits.bounds,
        );
        if (!this._terrainEditsLoaded) {
          this._terrainEditsLoaded = true;
          const proj = await TerrainEdits.fetchProjectEdits('./media/vipava_edits.json');
          if (proj) this.terrainEdits.importJSON(proj);
          // Layer the in-progress draft (strokes since the last project save)
          // over the shipped edits instead of losing the user's work.
          this.terrainEdits.loadFromLocalStorage();
        }
      } else {
        setActiveDEM(null);
        setCustomAirports(null);
        this.world.buildings.setCustomBuildings(null);
        this.world.buildings.setCustomStreets(null);
        this.world.terrain.setStreetMeshRange(0);
        this.world.buildings.setFootprints(null);
        this.world.roads.setCustomRoads(null);
        this.world.roadTraffic.clear();
        this.world.setWaterData(null);
        this.world.setRoadData(null);
        this.world.setBakedMasks(null);
        this.world.vegetation?.setLanduse?.(null);
        this.world.landmarks.setLandmarks(null);
        this._vipavaGeoOrigin = null;
        this._vipavaPlaces = null;
        this._vipavaLandmarks = null;
        if (this._proceduralSpawn) this.spawn = this._proceduralSpawn;
      }
    } else {
      setActiveDEM(null);
      setCustomAirports(null);
      this.world.buildings.setCustomBuildings(null);
      this.world.buildings.setCustomStreets(null);
      this.world.terrain.setStreetMeshRange(0);
      this.world.buildings.setFootprints(null);
      this.world.roads.setCustomRoads(null);
      this.world.roadTraffic.clear();
      this.world.setWaterData(null);
      this.world.setRoadData(null);
      this.world.setBakedMasks(null);
      this.world.vegetation?.setLanduse?.(null);
      this.world.landmarks.setLandmarks(null);
      this._vipavaGeoOrigin = null;
      this._vipavaPlaces = null;
      this._vipavaLandmarks = null;
      if (this._proceduralSpawn) this.spawn = this._proceduralSpawn;
      this.carrier.placeNear(this.spawn.x, this.spawn.z);
    }

    // Only the baked Vipava field carries user paint: drop the delta hook and
    // hide the overlay on every other theater.
    if (name !== 'vipava') {
      setActiveTerrainEdits(null);
      this.world.terrain.clearEditColorTexture();
    }

    // Terrain, forests, cities and asphalt were all built for the previous
    // height field: repaint them around the new start point.
    this.camera.position.set(this.spawn.x, this.spawn.y + 8, this.spawn.z);
    this.world.terrain.refresh(this.camera.position, 16);
    this.world.buildings.rebuild(this.camera);
    this.world.roads.update(this.camera);
    this.world.vegetation.rebuild(this.camera);
    // Swap the runway set as well: drop the old theater's asphalt, then let
    // the system build whichever fields this theater now reports near us.
    this.world.airports.clear();
    this.world.airports.update(0.016, this.camera, this.weather, this.sky);
    this.ui.toast('THEATER · ' + th.label);
  }

  /** Airports shown on / pickable from the kneeboard: nearest fields + carrier deck. */
  _kneeboardAirports(flight) {
    const airports = this.world.airportsNear(flight.position.x, flight.position.z, 3);
    const deck = this.carrier ? this.carrier.getDeckPoint() : null;
    if (deck) airports.push(deck);
    return airports;
  }

  _startActiveMission(spawn) {
    // The loadout picked in the menu is what this flight carries (I-C42).
    const lo = this.loadout;
    this._flightLoadout = lo;
    this.weapons.setLoadout(lo);
    this.weapons.reset();
    this.vfx.reset();
    this.targets.clear();
    this.world.buildings.resetDamage();
    this.autopilot.disengage();
    this.fuel.reset(undefined, fuelCapacityLb(lo?.tanks));
    this.tanker.reset(spawn);
    this.ejection.reset();
    this.traffic.reset(this.aircraft.flight);
    this.kneeboard.clearTrack();
    this._divertAirport = null;
    this.replay.reset();
    this._playerHits = 0;
    this._flameoutNotified = false;
    this._lockedTarget = null;
    this._rwrContacts = [];
    // Feature 30: the canyon course only exists for the Soča Canyon Run.
    this._canyonFinishAnnounced = false;
    if (this.ui.mission === 'soca_run') this.canyonRun.start(this.world);
    else this.canyonRun.stop();
    this._canyonState = this.canyonRun.active ? this.canyonRun.getState() : null;
    const specs = this.missions.startMission(this.ui.mission || 'free', spawn, this.world);
    if (specs.length > 0) this.targets.spawnScenario(specs, this.world);
    this._missionSnap = this.missions.update(0, this.aircraft.flight, this.targets.targets, []);
    this._lastRadioCount = this._missionSnap?.radio?.length || 0;
  }
}
