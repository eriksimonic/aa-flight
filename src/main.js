import './diag.js';
import { MOBILE_TIER } from './core/mobile_tier.js';
import './ui/style.css';
import * as THREE from 'three';
import { CONFIG, QUALITY, WEATHER, WIND, THEATERS } from './config.js';
import { on } from './core/events.js';
import { Input } from './core/input.js';
import { SimAudio } from './core/audio.js';
import { CombatAudio } from './core/combat_audio.js';
import { BitchingBetty } from './core/betty.js';
import { attachMcpBridge } from './core/mcp_bridge.js';
import { isAgentShotPage } from './core/agentshot.js';
import { attachAnnotator } from './ui/annotator.js';
import { World } from './world/world.js';
import { TerrainEdits } from './world/terrain_edits.js';
import { CarrierGroup } from './world/carrier.js';
import { TimeSystem } from './sim/time.js';
import { WeatherSystem } from './sim/weather.js';
import { SkySystem } from './sim/sky.js';
import { CloudSystem } from './sim/clouds.js';
import { CombatVFX } from './sim/vfx.js';
import { FuelSystem, TankerSystem } from './sim/fuel.js';
import { AirTrafficSystem } from './sim/traffic.js';
import { Aircraft } from './aircraft/aircraft.js';
import { ReplaySystem } from './aircraft/replay.js';
import { AutopilotSystem, ILSComputer } from './aircraft/autopilot.js';
import { EjectionSystem } from './aircraft/ejection.js';
import { WeaponSystem } from './combat/weapons.js';
import { TargetSystem } from './combat/targets.js';
import { MissionDirector, MISSIONS } from './combat/missions.js';
import { CanyonRunSystem } from './combat/canyon_run.js';
import { PostFXSystem } from './sim/postfx.js';
import { FlightJuiceSystem } from './sim/juice.js';
import { WeaponCamSystem, PhotoModeController, FreeCamController } from './aircraft/weapon_cam.js';
import { HUD } from './ui/hud.js';
import { TacticalOverlay } from './ui/tactical.js';
import { KneeboardMap } from './ui/kneeboard.js';
import { InspectorMap, camYawToHeadingDeg } from './ui/inspector_map.js';
import { TerrainEditorUI } from './ui/terrain_editor.js';
import { AutopilotPromptUI } from './ui/autopilot_menu.js';
import { UI } from './ui/menu.js';
import { ClockEntry } from './ui/clock_entry.js';
import { FreeCamTimePanel } from './ui/freecam_time.js';
import { terrainHeight } from './world/terrain.js';
import { applyMixin } from './core/mixin.js';
import { AppTheaterMethods } from './app/theater.js';
import { AppInputMethods } from './app/input.js';
import { TouchControls, isTouchDevice, tunePresetForPhone, PHONE_FRAME_CAP_MS, PHONE_DYN_MIN } from './ui/touch_controls.js';
import { AppAutopilotMethods } from './app/autopilot_actions.js';
import { AppTerrainEditorMethods } from './app/terrain_editor_mode.js';
import { AppFreeCamMethods } from './app/freecam.js';
import { RenderLayers } from './app/layers.js';
import { FreeCamLayerPanel } from './ui/freecam_layers.js';
import { AppPersistenceMethods } from './app/persistence.js';
import { AppCameraModeMethods } from './app/camera_modes.js';
import { AppSessionMethods } from './app/flight_session.js';
import { AppLoopMethods } from './app/flight_loop.js';
import { AppLoadoutMethods } from './app/loadout.js';
import { AppHangarMenuMethods } from './app/hangar_menu.js';

class App {
  constructor() {
    this.canvas = document.getElementById('scene');
    this.scene = new THREE.Scene();
    // Feature 41: read the sticky menu choices first — the quality preset must
    // exist before WebGLRenderer / World / PostFX initialise, otherwise a
    // returning player boots at `medium` and starts over.
    const savedSettings = this._loadSettings();
    this._savedSettings = savedSettings;
    // Phones default to the low preset until the player picks one in the menu.
    this.isTouch = isTouchDevice();
    // I-C72: ?quality=mobile on desktop forces the phone tier for testing.
    if (MOBILE_TIER && !this.isTouch) this.isTouch = true;
    if (this.isTouch && !savedSettings.quality) savedSettings.quality = 'low';
    if (new URLSearchParams(location.search).get('quality') === 'mobile') savedSettings.quality = 'low';
    this.preset = (savedSettings.quality && QUALITY[savedSettings.quality]) || QUALITY.medium;
    if (this.isTouch) this.preset = tunePresetForPhone(this.preset);
    // Phones only: 30 fps frame cap and a lower dynamic-resolution floor
    // (0 / 0.75 keep the desktop behaviour unchanged).
    this._frameCapMs = this.isTouch ? PHONE_FRAME_CAP_MS : 0;
    this._dynMin = this.isTouch ? PHONE_DYN_MIN : 0.75;
    this._capLast = 0;
    this.mode = 'boot';
    this.ready = false;
    this.paused = false;
    // PERF-19: dynamic resolution state. `_dynScale` multiplies the preset
    // pixel ratio; the EMA and the two dwell timers decide when to step it.
    // Initialised before the renderer so `_pixelRatio()` is safe at setup.
    this._dynScale = 1.0;
    this._frameEmaMs = 16.6;
    this._dynSlowSec = 0;
    this._dynFastSec = 0;
    this._dynLastResizeSec = -10;
    this._dynClockSec = 0;
    this.uiHidden = false;
    this.debug = false;
    this.muted = false;
    this.last = performance.now();
    this.fps = 60;
    this._statTimer = 0;
    this._atcTimer = 0;
    this._crashTimer = 0;
    this._toastFlags = new Set();

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      // No canvas MSAA: Medium/High run PostFX, which rasterises the scene into
      // a 4x MSAA HalfFloat target and then FXAA the tonemapped result, so the
      // default framebuffer only ever receives the FXAA quad. Low already used
      // antialias: false (PERF-04).
      // Phones: canvas MSAA. Apple/mobile tile GPUs resolve it on-chip, so it
      // is nearly free, and the phone `low` preset runs without PostFX.
      antialias: !!this.isTouch,
      powerPreference: 'high-performance',
      stencil: false,
      alpha: false,
    });
    this.renderer.setPixelRatio(this._pixelRatio());
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    // I-C72: live render stats for the diag relay (tier, dpr, size, draw load).
    window.__diagExtra = () => {
      const i = this.renderer.info;
      const sz = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      return {
        tier: MOBILE_TIER ? 'mobile' : 'desktop', touch: this.isTouch, preset: this.preset.name,
        dpr: +this.renderer.getPixelRatio().toFixed(2), dyn: +this._dynScale.toFixed(2),
        buf: `${sz.x}x${sz.y}`, calls: i.render.calls, tris: i.render.triangles,
        geos: i.memory.geometries, texs: i.memory.textures, post: !!this.postfx?.enabled,
      };
    };
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = CONFIG.render.exposure;
    // Real-time directional shadows (off on the low preset, which is built for
    // integrated GPUs). r187 removed PCFSoftShadowMap — it warned once and fell
    // back to PCFShadowMap (5 hardware PCF taps) — so request PCF directly.
    this.renderer.shadowMap.enabled = !!this.preset.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.input = new Input();
    this.input.attach(this.canvas);
    this.input.captured = this.canvas;
    this.audio = new SimAudio();
    this.combatAudio = new CombatAudio();
    this.betty = new BitchingBetty({ onChime: () => this.audio.click() });
    this._playerHits = 0;
    this._lastRadioCount = 0;
    this._lockedTarget = null;
    this._rwrContacts = [];
    this._missionSnap = null;
    this._fuelState = null;
    this._tankerState = null;
    this._autoLandAirport = null;
    // Press-and-hold H: a quick tap toggles help on keyup, a 450 ms hold
    // hands the jet to the smart autopilot (auto-land / auto-refuel cycle).
    this._keyHDownAt = 0;
    this._keyHHeldFired = false;
    this._ilsState = null;
    this._divertAirport = null;
    this._meatballState = null;
    // Baked Vipava geography for the kneeboard map: DEM origin + named places.
    this._vipavaGeoOrigin = null;
    this._vipavaPlaces = null;
    this._cloudMist = 0;
    this._rwrHighest = 'NONE';
    this._replayActive = false;
    this._flameoutNotified = false;
    on('ils:callout', (ev) => {
      if (this.mode === 'fly' && ev && ev.text) {
        this.betty.announce(ev.text);
        this.ui.toast('ILS · ' + ev.text.toUpperCase());
      }
    });

    this.ui = new UI({
      // Vipava is the only theater on the menu: a saved temperate/desert falls back here.
      onStart: () => { this.ui.theater = 'vipava'; this.startFlight(); },
      onResume: () => this.resume(),
      onRespawn: () => this.respawn(),
      onMenu: () => this.returnToMenu(),
      // Menu ARMAMENT panel + plane selector (I-C42 / ih9). Implemented by
      // App.setLoadout (src/app/loadout.js) and App.setPlane (src/app/hangar_menu.js).
      onLoadout: (lo) => this.setLoadout?.(lo),
      onPlane: (id) => this.setPlane?.(id),
      onMission: (m) => {
        if (MISSIONS[m]) this.ui.toast('MISSION · ' + MISSIONS[m].label);
        this._saveSettings();
      },
      onTheater: (th) => {
        this.setTheater(th);
        this._saveSettings();
      },
      onWeather: (w) => {
        this.weather.setPreset(w, true);
        this.ui.toast('WEATHER · ' + WEATHER[w].label);
        this._saveSettings();
      },
      onWind: (w) => {
        this.weather.setWindPreset(w, true);
        this.ui.toast('WIND · ' + WIND[w].label);
        this._saveSettings();
      },
      onQuality: (q) => {
        this.setQuality(q);
        this._saveSettings();
      },
      onTime: (h) => {
        this.time.setHour(h);
        this.ui.toast('TIME ' + this.time.clock);
        this._saveSettings();
      },
      onDate: (s) => {
        this.time.setDateString(s);
        this.ui.toast('DATE · ' + s);
        this._saveSettings();
      },
      // Feature 33: floating Photo Mode bar buttons.
      onPhotoSave: () => this._savePhoto(),
      onPhotoExit: () => this.exitPhotoMode(),
      onFreeCamMap: () => this.toggleInspectorMap(),
      onFreeCamSpawn: () => this.spawnAircraftAt(
        this.freeCam.position.x,
        this.freeCam.position.z,
        camYawToHeadingDeg(this.freeCam.yaw),
      ),
      onFreeCamExit: () => this.exitFreeCam(),
    });

    // Feature 41: paint the saved pills and adopt their values *before* the
    // time / weather systems read this.ui.hour and this.ui.weather below.
    this.ui.applySettings(savedSettings);

    this.time = new TimeSystem();
    this.time.setHour(this.ui.hour);
    this.time.setDateString(this.ui.date);
    this.weather = new WeatherSystem(this.ui.weather, this.ui.wind);
    this.sky = new SkySystem(this.scene, this.renderer);
    // Feature 41: the sky builds its shadow map at 2048²; match the preset that
    // was actually restored (medium/low must drop back to 1024² / off).
    this.sky.setShadowQuality?.(this.preset.name);

    this.spawn = this.chooseSpawn();
    // Kept so switching back from a baked theater restores the procedural start.
    this._proceduralSpawn = this.spawn;
    this.world = new World(this.scene, this.preset);
    // Streamed HD ortho tiles: 5 x 5 resident 8 km tiles (+-16..24 km around
    // the camera, ~140 MB GPU); phones keep a 3 x 3 window.
    this.world.terrain.orthoTileWindow = this.isTouch ? 3 : 5;
    // Offshore carrier group. Its deck elevation is published through
    // world.heightAt() so the jet lands, taxis and catapults like any runway.
    this.carrier = new CarrierGroup(this.scene);
    this.carrier.placeNear(this.spawn.x, this.spawn.z);
    this.world.carrier = this.carrier;
    this.aircraft = new Aircraft(this.scene, this.world);
    this.camera = this.aircraft.camera;
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();

    this.aircraft.reset(this.spawn);
    this.aircraft.model.position.copy(this.aircraft.flight.position);
    this.aircraft.model.quaternion.copy(this.aircraft.flight.quaternion);

    this.clouds = new CloudSystem(this.scene, this.preset, this.renderer);
    this.vfx = new CombatVFX(this.scene);
    this.weapons = new WeaponSystem(this.scene);
    this.targets = new TargetSystem(this.scene);
    this.missions = new MissionDirector();
    this.tactical = new TacticalOverlay();
    this.autopilot = new AutopilotSystem();
    this.ils = new ILSComputer();
    this.fuel = new FuelSystem();
    this.tanker = new TankerSystem(this.scene);
    this.ejection = new EjectionSystem(this.scene);
    this.traffic = new AirTrafficSystem(this.scene);
    this.kneeboard = new KneeboardMap();
    this.replay = new ReplaySystem();
    this.hud = new HUD(document.getElementById('hud'));
    this.hud.setVisible(false);
    if (this.isTouch) {
      // Phones: compact HUD/tactical symbology + the touch control overlay.
      this.hud.compact = true;
      this.tactical.compact = true;
      this.touchControls = new TouchControls(this);
      this.touchControls.attach();
    }

    // Hold-H Smart Autopilot Command Prompt + live flight-plan strip. The
    // callbacks are the only action surface: the module owns its own DOM and
    // never installs a global key hook (main.js routes keys to it).
    this.autopilotPrompt = new AutopilotPromptUI({
      onSelectLand: (ap) => this._startAutoLand(ap),
      onSelectRefuel: () => this._startAutoRefuel(),
      onSelectHold: () => this._startCruiseHold(),
      onDisengage: () => this._disengageAutopilot(),
      onClose: () => {
        if (this.mode === 'fly' && !this.freeCam.active && !this.terrainEditor.active) {
          this.input.requestPointerLock();
        }
      },
    });

    // Feature 30/32 runtime systems: Soča canyon gates, selective bloom,
    // flight juice, weapon follow-cam and the frozen-photo camera.
    this.canyonRun = new CanyonRunSystem(this.scene);
    this.postfx = new PostFXSystem(this.renderer, this.scene, this.aircraft.camera, {
      enabled: this.preset.name !== 'low',
    });
    if (this.clouds.pass) this.postfx.setCloudPass(this.clouds.pass);
    // Free Cam LAYERS panel: per-frame render-layer toggles and freeze.
    this.layers = new RenderLayers(this);
    this.clouds.setTerrain((x, z) => this.world.heightAt(x, z));
    // Thunder follows each Lokavec lightning flash at the speed of sound.
    this.clouds.storm.onStrike = (d, cg) => this.audio?.thunder?.(d, cg);
    // The player's afterburner and nav-light halos draw after the clouds.
    const ud = this.aircraft?.model?.userData;
    if (ud?.burnerGroup) this.clouds.addLateObject(ud.burnerGroup);
    for (const h of ud?.navLights?.halos || []) this.clouds.addLateObject(h);
    this.juice = new FlightJuiceSystem();
    this.weaponCam = new WeaponCamSystem();
    this.photoMode = new PhotoModeController();
    this.freeCam = new FreeCamController();
    this._freeCamReturnMode = 'fly';
    this._freeCamBarTimer = 0;
    // Feature 41: throttle for the last-view autosave, and the theater that is
    // actually loaded right now (so a restore knows whether to switch).
    this._lastViewTimer = 0;
    this._activeTheater = null;
    // Reused smart-autopilot context: one object for the whole flight so the
    // per-frame computeCommand call allocates nothing.
    this._apContext = {
      airport: null,
      tanker: null,
      fuel: null,
      terrainHeight: (x, z) => this.world.heightAt(x, z),
    };
    this._vipavaRoads = [];
    this._vipavaWater = null;
    this._vipavaLandmarks = null;
    // Throttle clock for mid-stroke object re-grounding in the F9 editor.
    this._lastRegroundAt = 0;
    // Free Cam "T" overlay: exact HH:MM / YYYY-MM-DD entry. While open it owns
    // the keyboard (see the window keydown guard below and Input.suspended).
    this.clockEntry = new ClockEntry({
      root: document.getElementById('clock-entry'),
      timeInput: document.getElementById('clock-entry-time'),
      dateInput: document.getElementById('clock-entry-date'),
      errorEl: document.getElementById('clock-entry-error'),
      getClock: () => ({ hour: this.time.hour, dateString: this.time.dateString }),
      onApply: (values) => this.commitClockEntry(values),
      onOpen: () => {
        this.input.suspended = true;
        this.input.down.clear();
      },
      onClose: () => {
        this.input.suspended = false;
      },
    });
    // Free Cam time panel above the bar: slider, HH:MM, date, pause, rates, NOW.
    if (this.ui && document.getElementById('freecam-time')) {
      this.ui.freeCamTime = new FreeCamTimePanel({
        root: document.getElementById('freecam-time'),
        time: this.time,
        input: this.input,
        getFps: () => this.fps,
      });
    }
    if (this.ui && document.getElementById('freecam-layers')) {
      this.ui.freeCamLayers = new FreeCamLayerPanel({
        root: document.getElementById('freecam-layers'),
        toggle: document.getElementById('freecam-layers-btn'),
        layers: this.layers,
      });
    }
    this.inspectorMap = new InspectorMap({
      onTeleport: (x, z, agl, closeMap) => {
        const ground = this.world.heightAt(x, z);
        this.freeCam.teleport(x, ground + agl, z, this.freeCam.yaw, -0.38);
        if (closeMap) {
          this.inspectorMap.hide();
        } else {
          this.inspectorMap.render(this._inspectorState());
        }
        this.ui.toast(`TELEPORT · (${Math.round(x)}, ${Math.round(z)}) · AGL ${agl} M`);
        this._saveLastView();
      },
      onSpawnAircraft: (x, z, heading) => this.spawnAircraftAt(x, z, heading),
      onTime: (h) => {
        this.time.setHour(h);
        this._saveLastView();
      },
      onDate: (s) => {
        this.time.setDateString(s);
        this.ui.applySettings({ date: s });
        this._saveSettings();
        this._saveLastView();
      },
      onWeather: (w) => {
        this.weather.setPreset(w, true);
        this._saveLastView();
      },
      onClose: () => {
        if (this.freeCam.active) this.input.requestPointerLock();
      },
    });
    this.inspectorMap.attach(document.getElementById('inspector-map'));
    // The inspector's date row reads state.date; freecam.js does not supply it.
    const baseInspectorState = this._inspectorState.bind(this);
    this._inspectorState = () => ({ ...baseInspectorState(), date: this.time.dateString });

    // F9 Terrain & Color Paint Editor: sparse height deltas + an RGBA tint grid
    // over the live Vipava DEM. Headless/Node-safe; the panel and the 3D brush
    // ring are only built once the editor is actually shown.
    this.terrainEdits = new TerrainEdits();
    this._terrainEditsLoaded = false;
    this._editorOpenedFreeCam = false;
    this.terrainEditor = new TerrainEditorUI({
      scene: this.scene,
      edits: this.terrainEdits,
      onHeightChanged: (bounds) => this._onTerrainEditsHeightChanged(bounds),
      onStrokeEnd: (ev) => this._onTerrainEditsStrokeEnd(ev),
      onSaveProject: (jsonObj) => this._saveTerrainEditsToProject(jsonObj),
      onTeleport: (spot) => this._teleportTerrainEditor(spot),
      onExit: () => this.exitTerrainEditor(),
      onToast: (msg) => this.ui.toast(msg),
    });

    // Painting needs the OS cursor: capture-phase canvas handlers, so neither
    // the camera nor Input._onMouseDown can grab the pointer lock mid-stroke.
    window.addEventListener('pointerdown', (e) => {
      if (!this.terrainEditor.active) return;
      if (e.target !== this.canvas) return;
      if (this.terrainEditor.isPointerOverUI(e.target)) return;
      this.terrainEditor.onPointerDown(
        e, this.camera, this.canvas, (x, z) => this.world.heightAt(x, z),
      );
      e.stopPropagation();
    }, true);
    window.addEventListener('pointermove', (e) => {
      if (!this.terrainEditor.active) return;
      const res = this.terrainEditor.onPointerMove(
        e, this.camera, this.canvas, (x, z) => this.world.heightAt(x, z),
      );
      // Right-drag look: the editor owns the deltas, the free camera applies them.
      if (res && (res.lookDx || res.lookDy)) this.freeCam.look(res.lookDx, res.lookDy);
    }, true);
    window.addEventListener('pointerup', (e) => {
      if (this.terrainEditor.active) this.terrainEditor.onPointerUp(e);
    });
    window.addEventListener('contextmenu', (e) => {
      if (this.terrainEditor.active) e.preventDefault();
    });
    // The canvas mousedown handler inside Input (src/core/input.js) is what
    // actually requests the pointer lock; swallow it at capture time instead.
    window.addEventListener('mousedown', (e) => {
      if (this.terrainEditor.active && e.target === this.canvas) e.stopPropagation();
    }, true);
    this._canyonState = null;
    this._juiceState = null;
    // AERO-2: reusable loadout scratch — live fuel/ordnance pushed into the
    // flight model each frame without allocating a fresh object.
    this._loadoutScratch = { fuelLb: 0, aim9: 0, mk82: 0, bffg: 0 };
    // VIPER-OPTICS: one reusable optics scratch, written every frame in the
    // render loop so the helmet-cam lens never allocates.
    this._opticsScratch = {
      cockpitView: false,
      speedNorm: 0,
      gLoad: 1,
      afterburner: false,
      machPulse: 0,
      aglNorm: 0,
      freeCam: false,
      menu: false,
      night: 0,
      sunScreenX: 0.5,
      sunScreenY: 0.5,
      sunFlare: 0,
      sunColor: null,
    };
    this._weaponCamState = null;
    this._canyonFinishAnnounced = false;
    this._photoDrag = null;
    this.postfx.resize(window.innerWidth, window.innerHeight, this._pixelRatio());

    // Feature 33: Photo Mode drag-orbit. Capture phase, so the canvas never
    // grabs the pointer lock while the simulation is frozen for the shot.
    window.addEventListener('mousedown', (e) => {
      if (!this.photoMode.active || e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('#photo-bar')) return;
      e.preventDefault();
      e.stopPropagation();
      this._photoDrag = { x: e.clientX, y: e.clientY };
    }, true);
    window.addEventListener('mousemove', (e) => {
      if (!this._photoDrag) return;
      const dx = e.clientX - this._photoDrag.x;
      const dy = e.clientY - this._photoDrag.y;
      this._photoDrag.x = e.clientX;
      this._photoDrag.y = e.clientY;
      this.photoMode.orbit(dx, dy);
    }, true);
    window.addEventListener('mouseup', () => { this._photoDrag = null; }, true);

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => {
      // Clock entry owns the keyboard while open; game bindings must not fire.
      if (this.clockEntry?.isOpen) return;
      this.onKey(e);
    });
    window.addEventListener('keyup', (e) => this.onKeyUp(e));

    // Feature 41: flush the Free Cam pose on tab hide / reload. Guarded so a
    // headless import of this module never touches a missing global.
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => this._saveLastView());
      window.addEventListener('pagehide', () => this._saveLastView());
      // Tab switch / mobile backgrounding: pagehide does not always fire, so
      // flush as soon as the document is hidden.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this._saveLastView();
      });
    }
    window.addEventListener('mousedown', (e) => {
      if (this.mode === 'fly' && this.kneeboard.visible && e.button === 0) {
        const f = this.aircraft.flight;
        const picked = this.kneeboard.pickAirportAt(
          e.clientX, e.clientY, window.innerWidth, window.innerHeight,
          f, this._kneeboardAirports(f),
        );
        if (picked) {
          this._divertAirport = picked;
          this.audio.click();
          this.ui.toast(`DIVERT · ${picked.code} ${picked.name.toUpperCase()}`);
        }
      }
    });

    this.loop = this.loop.bind(this);
    this.init();
  }

  async init() {
    const raf = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const _sbp = this.ui.setBootProgress.bind(this.ui);
    this.ui.setBootProgress = (f, t) => { window.__bootStage?.(`${(f * 100) | 0}% ${t}`); return _sbp(f, t); };
    try {
      this.ui.setBootProgress(0.06, 'INITIALISING FLIGHT SYSTEMS');
      await raf();
      this.ui.setBootProgress(0.12, 'RAISING LANDMASS');
      await raf();

      const cp = this.camera.position;
      cp.set(this.spawn.x, this.spawn.y + 8, this.spawn.z);
      this.world.terrain.refresh(cp, 1);
      await raf();

      // Build the nearest terrain tiles while the boot bar animates. The rest
      // streams in behind the menu, so boot never waits on the full quadtree.
      const bootTarget = 90;
      for (let i = 0; i < 9; i++) {
        this.world.terrain._buildPending(12);
        this.ui.setBootProgress(0.16 + i * 0.04, 'CUTTING TERRAIN');
        await raf();
        if (this.world.terrain.pending.length === 0 || this.world.terrain.tiles.size >= bootTarget) break;
      }

      this.ui.setBootProgress(0.56, 'PAVING RUNWAYS');
      await raf();
      this.sky.update(0.016, this.time, this.weather, this.camera, 0);
      this.world.weather = this.weather;
      this.world.airports.update(0.016, this.camera, this.weather, this.sky);
      await raf();

      this.ui.setBootProgress(0.68, 'BUILDING SETTLEMENTS');
      await raf();
      this.world.buildings.rebuild(this.camera);
      this.ui.setBootProgress(0.82, 'PLANTING FORESTS');
      await raf();
      this.world.vegetation.rebuild(this.camera);
      await raf();

      this.ui.setBootProgress(0.92, 'WEATHER UPLINK');
      this.clouds.update(0.016, this.camera, this.weather, this.sky);
      await raf();

      // Feature 33: Vipava Valley is the default showcase — stream the real
      // DEM + OSM extract (traffic included) during boot so the menu opens
      // over Ajdovščina instead of the procedural placeholder.
      if (this.ui.theater === 'vipava') {
        this.ui.setBootProgress(0.96, 'STREAMING VIPAVA VALLEY');
        await raf();
        await this.setTheater('vipava');
        this.aircraft.reset(this.spawn);
        this._syncAircraftModel();
      } else if (this.ui.theater !== 'temperate' && THEATERS[this.ui.theater]) {
        // Feature 41: a saved theater (desert, …) must be loaded now too, or
        // the menu would advertise a map the camera is not actually over.
        this.ui.setBootProgress(0.96, 'STREAMING ' + THEATERS[this.ui.theater].label);
        await raf();
        await this.setTheater(this.ui.theater);
        this.aircraft.reset(this.spawn);
        this._syncAircraftModel();
      }

      // I-C42 / I-C44: pilot loadout and plane selection (src/app/loadout.js, hangar_menu.js).
      this._initLoadout();
      this._initHangarMenu();
      this.ui.setBootProgress(1, 'READY');
      await new Promise((r) => setTimeout(r, 260));
      this.ui.hideBoot();
      this.aircraft.setMode('cockpit');
      this.mode = 'menu';
      this.ready = true;
      this.last = performance.now();
      if (isAgentShotPage()) {
        // Live-capture tab (shot.mjs --live): skip the menu so the visible window
        // shows the world being captured; set_camera then moves this Free Cam.
        this.toggleFreeCam();
        this.ui.showFreeCamBar(false);
      } else {
        this.ui.showMenu();
        // Feature 41: if the last session ended inside Free Cam, drop straight
        // back onto that pose. No pointer lock here — it needs a user gesture,
        // and clicking the canvas already grabs it while Free Cam is active.
        await this._restoreLastView();
      }
      requestAnimationFrame(this.loop);
    } catch (err) {
      console.error(err);
      window.__diag?.errors.push('init: ' + (err && err.stack || err)); window.__diag?.send?.('init-error', String(err && err.stack || err)); window.__diag?.show?.();
      this.ui.setBootProgress(0.2, 'WEBGL / INIT ERROR — SEE CONSOLE');
      const s = document.createElement('pre');
      s.style.cssText = 'position:fixed;bottom:20px;left:20px;color:#ff8a7a;font:10px monospace;z-index:99;max-width:90vw;white-space:pre-wrap';
      s.textContent = String(err?.stack || err);
      document.body.appendChild(s);
    }
  }

  /** Effective device pixel ratio under the active quality preset. */
  _pixelRatio() {
    // A pinned render size (live capture) always renders at 1x.
    if (this._renderSizeOverride) return 1;
    // PERF-19: the dynamic scale multiplies the preset cap so heavy scenes can
    // shed fillrate on the GPU. `window` is guarded for headless Node imports.
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    return Math.min(dpr, this.preset.pixelRatio) * this._dynScale;
  }

  // Pins the render + HUD size to w x h CSS px (dpr 1) for reproducible live
  // captures; pass null to follow the window again. Used by set_render_size.
  setRenderSize(size) {
    this._renderSizeOverride = size && size.w > 0 && size.h > 0 ? { w: size.w, h: size.h } : null;
    if (this.hud && typeof this.hud.setSizeOverride === 'function') {
      this.hud.setSizeOverride(this._renderSizeOverride);
    }
    this.resize();
  }

  resize() {
    const pinned = this._renderSizeOverride || null;
    const w = pinned ? pinned.w : window.innerWidth;
    const h = pinned ? pinned.h : window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.renderer.setPixelRatio(this._pixelRatio());
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Feature 32: bloom render targets follow the canvas or the glare smears.
    this.postfx.resize(w, h, this._pixelRatio());
  }
}

applyMixin(App, AppTheaterMethods);
applyMixin(App, AppInputMethods);
applyMixin(App, AppAutopilotMethods);
applyMixin(App, AppTerrainEditorMethods);
applyMixin(App, AppFreeCamMethods);
applyMixin(App, AppPersistenceMethods);
applyMixin(App, AppCameraModeMethods);
applyMixin(App, AppSessionMethods);
applyMixin(App, AppLoopMethods);
applyMixin(App, AppLoadoutMethods);
applyMixin(App, AppHangarMenuMethods);


window.addEventListener('DOMContentLoaded', () => {
  const app = new App();
  window.__falcon = app;
  attachMcpBridge(app);
  if (import.meta.env?.DEV || /[?&]annotate=1/.test(location.search)) attachAnnotator(app);
  // Dev-only live tuning panel (Ctrl+Shift+K); dynamic import keeps it out of the production bundle.
  if (import.meta.env?.DEV) import('./ui/tune_panel.js').then((m) => m.mountTunePanel(app));
});