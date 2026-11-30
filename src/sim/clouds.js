// Volumetric cloud layer: a raymarched Perlin-Worley density field on a curved
// shell, lit by the sun/moon with multiple scattering and sky ambient, depth-
// composited over the HDR scene (see clouds/volumetric_pass.js). One CPU
// weather map drives both the GPU field and the CPU queries, so the in-cloud
// mist wash and the sun-flare occlusion match what is on screen.
//
// Weather presets set the morphology continuously: FEW = small fair-weather
// cumulus, SCATTERED = taller cumulus congestus, OVERCAST = a level lumpy
// stratocumulus deck, STORM = cumulonimbus towers with anvils over a low base.
import * as THREE from 'three';
import { clamp, smoothstep } from '../world/noise.js';
import { buildWeatherMap, coverageThreshold, makeWeatherTexture, sampleWeather } from './clouds/weather_map.js';
import { generateCloudNoise } from './clouds/noise3d.js';
import { VolumetricCloudPass } from './clouds/volumetric_pass.js';
import { makeRain, makeWindStreaks } from './clouds/precip.js';
import { blendClimatology, climatologyFor } from './clouds/climatology.js';
import { Orography, ORO_N } from './clouds/orography.js';
import { StormCell } from './clouds/storm_cell.js';

const WEATHER_PERIOD = 36000; // metres per weather-map tile
const SHAPE_PERIOD = 2600;
const DETAIL_PERIOD = 700; // fallback; per cloud type in the climatology
const DENS_MUL = 3.5;
const DENS_MUL_DECK = 1.6;
const ERODE = 0.7;
// Share of the sky light reaching a cloud's surface: the hemisphere a cloud
// face sees is half cloud, and the shaded side must stay clearly darker than
// the sunlit one (photos: sunlit faces 3-5x brighter than shaded bases).
const AMBIENT = 0.45;
const AMBIENT_DECK = 0.8;
const PI = Math.PI;

const QUALITY_MARCH = {
  high: { scale: 0.5, steps: 128 },
  medium: { scale: 0.42, steps: 96 },
  low: { scale: 0.34, steps: 56 },
};

const _tmp = new THREE.Vector3();
const _wind = { x: 0, y: 0, z: 0 };
const _oro = [0, 0];
const _cap = [0, 0];
const fract = (x) => x - Math.floor(x);
const _groundAlbedo = new THREE.Color(0.10, 0.10, 0.09);

export class CloudSystem {
  constructor(scene, preset, renderer = null) {
    this.scene = scene;
    this.preset = preset;
    this.group = new THREE.Group();
    this.group.name = 'clouds';
    scene.add(this.group);

    this.map = buildWeatherMap();
    this.weatherTex = makeWeatherTexture(this.map);
    this._time = 0;
    this._driftX = 0;
    this._driftZ = 0;
    this._inCloud = 0;
    this.sunTransmittance = 1;
    this.stats = { puffs: 0, clusters: 0 };
    this.layer = { bottom: 2000, thick: 1200, thresh: 1, soft: 0.15, boost: 1, cumulus: 1, storm: 0 };
    // Life: lifecycle clock, convective rise, wind at the cloud base / top.
    this._life = 0;
    this._rise = 0;
    this._riseDetail = 0;
    this._shearX = 0;
    this._shearZ = 0;
    this._windLo = null;
    this._windHi = null;
    this.oro = new Orography();
    // Burja cap cloud: strength eases in/out with the wind preset.
    this._cap = 0;
    this._capFlow = 0;
    // Isolated cumulonimbus over Lokavec (THUNDERSTORM preset).
    this.storm = new StormCell(scene);
    this._rainFall = 0;
    // Look-dev multipliers (1 = shipped look).
    this.tune = { densMul: 1, ambient: 1, ms: 1, detail: 1, erode: 1 };

    this.uniforms = {
      uShape: { value: null },
      uDetail: { value: null },
      uWeather: { value: this.weatherTex },
      uBottom: { value: 2000 },
      uThick: { value: 1200 },
      uCovThresh: { value: 1 },
      uCovSoft: { value: 0.15 },
      uCovBoost: { value: 1 },
      uCumulus: { value: 1 },
      uStorm: { value: 0 },
      uShellBottom: { value: 2000 },
      uScud: { value: 0 },
      uScudBottom: { value: 500 },
      uScudThick: { value: 400 },
      uSigma: { value: 0.05 },
      uWind: { value: new THREE.Vector2() },
      uWeatherScale: { value: 1 / WEATHER_PERIOD },
      uShapeScale: { value: 1 / SHAPE_PERIOD },
      uDetailScale: { value: 1 / DETAIL_PERIOD },
      uErode: { value: 0.5 },
      uMaxDist: { value: 80000 },
      uLightDir: { value: new THREE.Vector3(0.4, 0.7, 0.4).normalize() },
      uLightE: { value: new THREE.Vector3(6, 6, 6) },
      uAmbTop: { value: new THREE.Vector3(0.3, 0.4, 0.55) },
      uAmbBottom: { value: new THREE.Vector3(0.1, 0.1, 0.1) },
      uMs: { value: 1.6 },
      uFogColor: { value: new THREE.Vector3(0.6, 0.7, 0.8) },
      uFogDensity: { value: 1.5e-5 },
      uHorizon: { value: new THREE.Vector3(0.6, 0.7, 0.8) },
      uFlash: { value: 0 },
      uFrame: { value: 0 },
      uDebug: { value: 0 },
      uShadowStrength: { value: 0.6 },
      uDayVis: { value: 1 },
      uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uSkyZenith: { value: new THREE.Color(0.2, 0.4, 0.7) },
      uLife: { value: 0 },
      uDensMul: { value: 1 },
      uCap: { value: 0 },
      uCapLo: { value: 0 },
      uCapHi: { value: 0 },
      uCapFlow: { value: 0 },
      uCapDir: { value: new THREE.Vector2(1, 0) },
      uShellTop: { value: 3000 },
      uCell: { value: new THREE.Vector4(0, 0, 3000, 0) },
      uCellV: { value: new THREE.Vector4(1150, 10500, 0, 0) },
      uCellW: { value: new THREE.Vector4(1, 0, 1, 1) },
      uRainFall: { value: 0 },
      uFlashPos: { value: new THREE.Vector3() },
      uFlashLocal: { value: 0 },
      uRainbowK: { value: 0.3 },
      uShowers: { value: 0 },
      uRainDir: { value: new THREE.Vector2(1, 0) },
      uLifeAmp: { value: 1 },
      uRise: { value: 0 },
      uRiseDetail: { value: 0 },
      uLean: { value: new THREE.Vector2() },
      uShear: { value: new THREE.Vector2() },
      uOro: { value: this.oro.tex },
      uOroOrigin: { value: new THREE.Vector2() },
      uOroSize: { value: this.oro.size },
      uOroN: { value: ORO_N },
      uOroOn: { value: 0 },
      uOroConv: { value: 0 },
      uOroConvMean: { value: 0 },
      uOroLift: { value: 0 },
      uOroLiftUp: { value: 0 },
    };

    // Near-camera overlay (rain + wind streaks), drawn after the cloud
    // composite when the pass is live, else in the main scene.
    this.overlayGroup = new THREE.Group();
    this.overlayGroup.name = 'clouds-overlay';
    this.overlayScene = new THREE.Scene();
    this.rain = makeRain(this.overlayGroup);
    this.windStreaks = makeWindStreaks(this.overlayGroup);
    this.group.add(this.overlayGroup);

    this.pass = null;
    if (renderer) this.attachRenderer(renderer);
  }

  /**
   * Build the composer pass. The GPU noise volumes are generated lazily on
   * the pass's first render (generating them during app start-up left them
   * empty), verified with a 1-texel readback and retried if blank.
   */
  attachRenderer(renderer) {
    if (this.pass) return this.pass;
    if (!renderer || !renderer.capabilities || !renderer.capabilities.isWebGL2) return null;
    const q = QUALITY_MARCH[this.preset?.name] || QUALITY_MARCH.high;
    this.pass = new VolumetricCloudPass(this.uniforms, q);
    this.pass.overlay = this.overlayScene;
    this.pass.beforeRender = (r) => this._ensureNoise(r);
    return this.pass;
  }

  /** @returns {boolean} true when the noise volumes are ready. */
  _ensureNoise(renderer) {
    if (this._noiseReady) return true;
    if ((this._noiseTries = (this._noiseTries || 0) + 1) > 8) return false;
    try {
      if (this._noise) for (const t of this._noise.targets) t.dispose();
      const noise = generateCloudNoise(renderer);
      if (!noise) return false;
      const px = new Uint8Array(4 * 4);
      renderer.readRenderTargetPixels(noise.targets[0], 0, 0, 4, 1, px, 5);
      this._noise = noise;
      if (!px.some((v) => v > 0)) return false;
      this.uniforms.uShape.value = noise.shape;
      this.uniforms.uDetail.value = noise.detail;
      this._noiseReady = true;
      return true;
    } catch (err) {
      this.lastError = err;
      return false;
    }
  }

  /** Terrain height sampler (x, z) -> metres, for orographic forcing. */
  setTerrain(heightFn) {
    this.oro.setHeightFn(heightFn);
  }

  setPreset(preset) {
    this.preset = preset;
    if (!this.pass) return;
    const q = QUALITY_MARCH[preset?.name] || QUALITY_MARCH.high;
    this.pass.scale = q.scale;
    this.pass.setSteps(q.steps);
  }

  /**
   * Draw a subtree of transparent effects (afterburner, light halos) after
   * the clouds so the cloud deck never paints over them.
   */
  addLateObject(root) {
    if (this.pass && root) this.pass.addLateRoot(root);
  }

  /** Move the overlay between the main scene and the post-cloud overlay. */
  _routeOverlay(passLive) {
    if (this.pass) this.pass.routeLate(passLive);
    const want = passLive ? this.overlayScene : this.group;
    if (this.overlayGroup.parent !== want) want.add(this.overlayGroup);
    const use = passLive ? 1 : 0;
    this.rain.mat.uniforms.uUseDepth.value = use;
    this.windStreaks.mat.uniforms.uUseDepth.value = use;
  }

  // ------------------------------------------------------------ weather
  /**
   * Layer parameters from the real-world climatology of the active preset
   * (clouds/climatology.js), eased toward a new preset at the same rate the
   * WeatherSystem blends its own state, so a change of weather grows or
   * dissolves the clouds instead of snapping.
   */
  _layerFromWeather(st, weather, dt) {
    const name = weather?.presetName || 'few';
    if (!this.clim) this.clim = climatologyFor(name);
    else blendClimatology(this.clim, name, 1 - Math.pow(0.001, Math.max(0, dt)));
    const c = this.clim;
    const L = this.layer;
    const deck = 1 - c.cumulus;
    L.genus = c.genus;
    L.bottom = c.base;
    L.thick = Math.max(150, c.top - c.base);
    L.cumulus = clamp(c.cumulus, 0, 1);
    L.storm = clamp(c.storm, 0, 1);
    // Pannus / scud: 100-500 m under the raining base.
    L.scud = clamp(c.scud, 0, 1) * smoothstep(0.1, 0.6, clamp(st.rain ?? 0, 0, 1));
    L.scudThick = 300;
    L.scudBottom = Math.max(300, c.base - 550);
    // Coverage -> weather-map threshold. The 3D noise erodes part of every
    // coverage cell, so slightly more map area than the target sky fraction.
    // Clouds spend part of their life small or gone, so a cumulus field needs
    // more potential area than its mean sky fraction.
    const lifeComp = 1 + 0.45 * clamp(c.lifeAmp, 0, 1) * L.cumulus;
    // Burja is a cold, dry downslope wind: the free cumulus field mostly
    // clears (only the cap on the rim survives).
    const dry = 1 - 0.97 * (this._cap || 0);
    L.thresh = coverageThreshold(this.map.cdf, clamp(c.coverage * 1.2 * lifeComp * dry, 0, 0.995));
    L.soft = 0.12 + deck * 0.22;
    L.boost = 0.85 + deck * 0.35 + L.storm * 0.35;
    L.period = c.spacing * 14;
    L.shapePeriod = c.shapePeriod;
    L.sigma = c.sigma;
    L.life = Math.max(120, c.life);
    L.lifeAmp = clamp(c.lifeAmp, 0, 1);
    L.rise = c.rise;
    L.conv = c.conv;
    L.detailPeriod = c.detail || DETAIL_PERIOD;
    L.showers = Math.max(0, c.showers || 0) * (1 - (this._cap || 0));
    return L;
  }

  // CPU twin of the shader's weather() + vertical profile (no 3D noise).
  _cpuDensity(x, y, z) {
    const L = this.layer;
    const hf = (y - L.bottom) / L.thick;
    if (hf < 0 || hf > 1) return 0;
    const period = L.period || WEATHER_PERIOD;
    const lean = hf * (1 + (hf - 1) * L.storm);
    const lx = this.uniforms.uLean.value.x * lean, lz = this.uniforms.uLean.value.y * lean;
    x -= lx; z -= lz;
    const u = (x - this._driftX) / period;
    const v = (z - this._driftZ) / period;
    let r = sampleWeather(this.map, u, v, 0)
      + (sampleWeather(this.map, u * 0.23 + 0.37, v * 0.23 + 0.71, 2) - 0.5) * 0.18;
    const o = this.oro.sample(x, z, _oro);
    const U = this.uniforms;
    r += o[0] * U.uOroConv.value + o[1] * (o[1] > 0 ? U.uOroLiftUp.value : U.uOroLift.value);
    const ph = fract(this._life + sampleWeather(this.map, u, v, 3) * 2);
    const amp = L.lifeAmp ?? 0;
    let env = smoothstep(0, 0.35, ph) * (1 - smoothstep(0.6, 1, ph));
    const camP = this._camPos;
    if (camP) {
      const far = smoothstep(4000, 15000, Math.hypot(x - camP.x, z - camP.z));
      env += (smoothstep(0.3, 0.65, env) - env) * far;
    }
    env = 1 + (env - 1) * amp;
    const cov = clamp(smoothstep(L.thresh, L.thresh + L.soft, r) * L.boost * env, 0, 1);
    if (cov <= 0) return 0;
    const g = sampleWeather(this.map, u, v, 1) * (1 + (0.35 + 0.65 * smoothstep(0, 0.55, ph) - 1) * amp);
    let tower = 0.82 + (0.32 + 0.68 * g - 0.82) * L.cumulus;
    tower += (0.75 + 0.25 * g - tower) * L.storm;
    const h = hf / tower;
    if (h > 1) return 0;
    const base = smoothstep(0, 0.16 + (0.06 - 0.16) * L.cumulus, h);
    const top = 1 - smoothstep(0.55 + (0.30 - 0.55) * L.cumulus, 1, h);
    return clamp(cov * base * top * 1.4, 0, 1);
  }

  /**
   * Cloud-entry mist density at a world position: 0 in clear air, rising to 1
   * deep inside a cloud. Matches the rendered field's coverage and layer.
   */
  getCloudDensity(pos, weather) {
    if (!pos) return 0;
    const st = weather && weather.state ? weather.state : null;
    if (!st) return 0;
    const cap = this._capCpu(pos.x || 0, pos.y || 0, pos.z || 0);
    if ((st.coverage ?? 0) <= 0.02) return cap;
    return Math.max(cap, this._cpuDensity(pos.x || 0, pos.y || 0, pos.z || 0));
  }

  // CPU twin of showerDensity(): 0..1 rain intensity under a raining tower.
  _showerCpu(x, y, z) {
    const L = this.layer;
    if (!(L.showers > 0) || y > L.bottom) return 0;
    const d = this.uniforms.uRainDir.value;
    const qx = x - d.x * (L.bottom - y) * 0.35, qz = z - d.y * (L.bottom - y) * 0.35;
    const period = L.period || WEATHER_PERIOD;
    const u = (qx - this._driftX) / period, v = (qz - this._driftZ) / period;
    let r = sampleWeather(this.map, u, v, 0)
      + (sampleWeather(this.map, u * 0.23 + 0.37, v * 0.23 + 0.71, 2) - 0.5) * 0.18;
    const o = this.oro.sample(qx, qz, _oro);
    const U = this.uniforms;
    r += o[0] * U.uOroConv.value + o[1] * (o[1] > 0 ? U.uOroLiftUp.value : U.uOroLift.value);
    const ph = fract(this._life + sampleWeather(this.map, u, v, 3) * 2);
    const amp = L.lifeAmp ?? 0;
    const env = 1 + (smoothstep(0, 0.35, ph) * (1 - smoothstep(0.6, 1, ph)) - 1) * amp;
    const cov = clamp(smoothstep(L.thresh, L.thresh + L.soft, r) * L.boost * env, 0, 1.6);
    const tower = sampleWeather(this.map, u, v, 1) * (1 + (0.35 + 0.65 * smoothstep(0, 0.55, ph) - 1) * amp);
    const decay = smoothstep(0.6, 1, ph) * amp;
    const rainy = smoothstep(0.72, 1, cov) * smoothstep(0.45, 0.8, tower) * (1 - decay) * L.showers;
    return clamp(rainy, 0, 1) * smoothstep(L.bottom, L.bottom - 220, y);
  }

  // CPU twin of the cap cloud's vertical profile (no noise).
  _capCpu(x, y, z) {
    if (!(this._cap > 0.002) || !this.oro.cap) return 0;
    const c = this.oro.sampleCap(x, z, _cap);
    const thick = c[1] - c[0];
    if (thick <= 20 || y < c[0] || y > c[1]) return 0;
    const h = (y - c[0]) / thick;
    const prof = smoothstep(0, 0.15, h) * (1 - smoothstep(0.6, 1, h));
    return clamp(prof * smoothstep(20, 280, thick) * this._cap * 1.2, 0, 1);
  }

  /** Approximate transmittance from `pos` toward direction `dir` (unit). */
  transmittanceToward(pos, dir) {
    const L = this.layer;
    if (dir.y <= 0.02) return 1;
    const t0 = Math.max(0, (L.bottom - pos.y) / dir.y);
    const t1 = (L.bottom + L.thick - pos.y) / dir.y;
    if (t1 <= 0) return 1;
    const n = 20;
    const ds = (t1 - t0) / n;
    let od = 0;
    for (let i = 0; i < n; i++) {
      const t = t0 + (i + 0.5) * ds;
      od += this._cpuDensity(pos.x + dir.x * t, pos.y + dir.y * t, pos.z + dir.z * t) * ds;
    }
    return Math.exp(-od * this.uniforms.uSigma.value * 0.35);
  }

  update(dt, camera, weather, sky) {
    this._time += dt;
    const st = weather.state;
    if (camera?.position) (this._camPos || (this._camPos = new THREE.Vector3())).copy(camera.position);
    const L = this._layerFromWeather(st, weather, dt);
    this._updateMotion(dt, camera, weather, L);
    this._updateCap(dt, weather, L);
    this._updateStorm(dt, camera, weather);
    this._updateOrography(camera, sky, L);

    const u = this.uniforms;
    u.uBottom.value = L.bottom;
    u.uThick.value = L.thick;
    u.uCovThresh.value = L.thresh;
    u.uCovSoft.value = L.soft;
    u.uCovBoost.value = L.boost;
    u.uCumulus.value = L.cumulus;
    u.uStorm.value = L.storm;
    u.uScud.value = L.scud;
    u.uScudBottom.value = L.scudBottom;
    u.uScudThick.value = L.scudThick;
    u.uShellBottom.value = L.scud > 0.001 ? Math.min(L.bottom, L.scudBottom) : L.bottom;
    u.uShellTop.value = L.bottom + L.thick;
    if (u.uCap.value > 0.001 && this.oro.capArea > 0) {
      u.uShellBottom.value = Math.min(u.uShellBottom.value, this.oro.capLo);
      u.uShellTop.value = Math.max(u.uShellTop.value, this.oro.capHi);
    }
    u.uSigma.value = L.sigma;
    u.uWeatherScale.value = 1 / L.period;
    u.uShapeScale.value = 1 / L.shapePeriod;
    u.uWind.value.set(-this._driftX, -this._driftZ);
    u.uLifeAmp.value = L.lifeAmp;
    u.uShowers.value = L.showers;
    if (this._windLo) {
      const ws = Math.hypot(this._windLo.x, this._windLo.z);
      if (ws > 0.3) u.uRainDir.value.set(this._windLo.x / ws, this._windLo.z / ws);
    }
    const T = this.tune;
    // Real cumulus have hard boundaries: the density field ramps up within a
    // few tens of metres, so the edge is crisp and the turrets self-shadow.
    // Stratiform decks are lit mostly by light diffusing through them: keep
    // them softer and brighter underneath than heaped cumulus.
    u.uDensMul.value = (DENS_MUL_DECK + (DENS_MUL - DENS_MUL_DECK) * L.cumulus) * T.densMul;
    u.uMs.value = 1.6 * T.ms;
    u.uErode.value = ERODE * T.erode;
    u.uDetailScale.value = 1 / (L.detailPeriod * T.detail);
    u.uFlash.value = clamp(weather.flash || 0, 0, 1.5);

    this._updateLighting(sky, L);
    // The sky dims to overcast grey only while the camera is under the deck.
    if (sky) sky.cloudTop = st.coverage > 0.015 ? L.bottom + L.thick : null;

    const live = !!(this.pass && this.pass.live);
    this._routeOverlay(live);
    const visible = st.coverage > 0.015 || this.uniforms.uCap.value > 0.001 || this.storm.active;
    if (this.pass) this.pass.active = visible;

    if (camera && camera.position && sky && sky.sunDir) {
      const target = visible ? this.transmittanceToward(camera.position, sky.sunDir) : 1;
      this.sunTransmittance += (target - this.sunTransmittance) * (1 - Math.exp(-dt * 5));
    }

    const rainU = this.rain.mat.uniforms;
    rainU.uTime.value = this._time;
    rainU.uCamPos.value.copy(camera.position);
    // Under the Lokavec cell it rains locally, whatever the global state.
    const cp = camera.position;
    const localRain = Math.max(this.storm.rainAt(cp.x, cp.y, cp.z), this._showerCpu(cp.x, cp.y, cp.z));
    rainU.uRain.value = Math.max(st.rain, localRain);
    rainU.uWind.value.set(st.windX, st.windZ);
    this.rain.points.visible = rainU.uRain.value > 0.02;

    this._inCloud = this.getCloudDensity(camera.position, weather);

    const ws = this.windStreaks;
    const wMag = Math.hypot(st.windX, st.windZ);
    ws.drift.x += st.windX * dt * 1.8;
    ws.drift.z += st.windZ * dt * 1.8;
    ws.drift.y += Math.sin(this._time * 0.9) * (st.gust || 0) * dt * 2.5;
    const wInt = clamp((wMag - 2.5) / 14 + (st.gust || 0) * 0.45, 0, 1);
    const mistBoost = this._inCloud > 0.15 ? Math.min(1, (this._inCloud - 0.15) / 0.85) * 0.9 : 0;
    ws.mat.uniforms.uCamPos.value.copy(camera.position);
    ws.mat.uniforms.uDrift.value.copy(ws.drift);
    ws.mat.uniforms.uIntensity.value = clamp(
      wInt * (1 - (sky?.night ?? 0) * 0.55) * (1 + mistBoost) + this._inCloud * 0.4, 0, 1,
    );
    ws.points.visible = ws.mat.uniforms.uIntensity.value > 0.06;
    this.stats = { puffs: 0, clusters: 0, layer: { ...L } };
  }

  /**
   * Free Cam freeze: put every animated cloud clock on a fixed state derived
   * from `t` (seconds) and the current preset, so a frozen frame is the same
   * however long the session ran before. Climatology, wind smoothing, the cap
   * and the storm cell snap to their targets; drift/shear restart at zero; the
   * raymarcher's temporal history and blue-noise frame counter restart.
   */
  pinTime(t, camera, weather, sky) {
    const T = Number.isFinite(t) ? t : 0;
    this._time = T;
    this.clim = null;
    this._windLo = null;
    this._windHi = null;
    this._driftX = 0;
    this._driftZ = 0;
    this._shearX = 0;
    this._shearZ = 0;
    this._life = 0.35;
    this._rise = 0;
    this._riseDetail = 0;
    this._cap = weather?.windPresetName === 'burja' ? 1 : 0;
    this._capFlow = 0;
    this._rainFall = 0;
    if (this.windStreaks?.drift) this.windStreaks.drift.set(0, 0, 0);
    this.storm.pin(weather);
    if (camera?.position && weather) {
      this.update(0, camera, weather, sky);
      const st = weather.state;
      const visible = st.coverage > 0.015 || this.uniforms.uCap.value > 0.001 || this.storm.active;
      this.sunTransmittance = visible && sky?.sunDir ? this.transmittanceToward(camera.position, sky.sunDir) : 1;
    }
    this.pass?.restartSequence?.();
  }

  /**
   * Cloud motion from the real wind profile: the field drifts with the
   * steering wind in the lower third of the layer, the top slides with the
   * stronger, veered wind aloft (shear), the column leans downwind, turrets
   * churn upward and each cloud runs through its lifecycle.
   */
  _updateMotion(dt, camera, weather, L) {
    const st = weather.state;
    const cx = camera?.position?.x ?? 0, cz = camera?.position?.z ?? 0;
    const loAlt = L.bottom + L.thick * 0.3;
    // Storm tops shear at anvil level, but the cell itself is steered lower.
    const hiAlt = Math.min(L.bottom + L.thick, 9000);
    let lo, hi;
    if (typeof weather.windAt === 'function') {
      weather.windAt(cx, cz, Math.min(loAlt, 4500), _wind);
      lo = { x: _wind.x, z: _wind.z };
      weather.windAt(cx, cz, hiAlt, _wind);
      hi = { x: _wind.x, z: _wind.z };
    } else {
      lo = { x: st.windX * 1.25, z: st.windZ * 1.25 };
      hi = { x: st.windX * 1.6, z: st.windZ * 1.6 };
    }
    // Clouds respond to the mean wind, not every gust (~20 s smoothing).
    const k = this._windLo ? 1 - Math.exp(-dt / 20) : 1;
    this._windLo = this._windLo || { x: lo.x, z: lo.z };
    this._windHi = this._windHi || { x: hi.x, z: hi.z };
    this._windLo.x += (lo.x - this._windLo.x) * k;
    this._windLo.z += (lo.z - this._windLo.z) * k;
    this._windHi.x += (hi.x - this._windHi.x) * k;
    this._windHi.z += (hi.z - this._windHi.z) * k;
    const wl = this._windLo, wh = this._windHi;
    this._driftX += wl.x * dt;
    this._driftZ += wl.z * dt;
    // Shear: the top's extra drift, kept as an offset of the noise (the
    // envelope stays put, the turrets slide across it).
    this._shearX -= (wh.x - wl.x) * dt;
    this._shearZ -= (wh.z - wl.z) * dt;

    const u = this.uniforms;
    const spd = Math.hypot(wl.x, wl.z);
    const ux = spd > 0.1 ? wl.x / spd : 0, uz = spd > 0.1 ? wl.z / spd : 0;
    // Lean of the top: a small cumulus tilts a few hundred metres, a Cb's
    // upper part is blown out kilometres downwind.
    const leanM = clamp(spd / 10, 0, 1.5) * (350 * (1 - L.storm) + 2500 * L.storm);
    u.uLean.value.set(ux * leanM, uz * leanM);
    u.uShear.value.set(this._shearX, this._shearZ);

    this._life = fract(this._life + dt / L.life);
    this._rise += dt * L.rise;
    this._riseDetail += dt * L.rise * 2.2;
    u.uLife.value = this._life;
    u.uRise.value = this._rise;
    u.uRiseDetail.value = this._riseDetail;
  }

  /**
   * Burja cap cloud: the NE katabatic flow rides up over the Trnovski gozd /
   * Nanos rim and the air above its condensation level sits on the crest as
   * a cloud wall, spilling a few hundred metres down the lee slope before it
   * evaporates; the valley below stays clear. Moister air (more cloud in the
   * preset) lowers the condensation level and deepens the cap.
   */
  _updateCap(dt, weather, L) {
    const u = this.uniforms;
    const st = weather.state;
    const want = weather.windPresetName === 'burja' ? 1 : 0;
    this._cap += (want - this._cap) * (1 - Math.exp(-dt / 6));
    if (this._cap < 0.002) this._cap = want ? this._cap : 0;
    const hum = clamp(this.clim?.coverage ?? 0.2, 0, 1);
    this.oro.cap = this._cap > 0.002 ? { lcl: 1180 - 260 * hum, depth: 380 + 260 * hum } : null;
    u.uCap.value = this._cap * (this.oro.capArea > 0 ? 1 : 0);
    u.uCapLo.value = this.oro.capLo;
    u.uCapHi.value = this.oro.capHi;
    // Air streams through the stationary cloud at the (gusty) crest wind.
    const wx = st.windX, wz = st.windZ;
    const spd = Math.hypot(wx, wz);
    if (spd > 0.1) u.uCapDir.value.set(wx / spd, wz / spd);
    this._capFlow = (this._capFlow + spd * 1.3 * dt) % 3200;
    u.uCapFlow.value = this._capFlow;
  }

  _updateStorm(dt, camera, weather) {
    const sc = this.storm;
    if (!sc.heightFn) sc.heightFn = this.oro.heightFn;
    sc.update(dt, weather, camera, this._windLo);
    const u = this.uniforms;
    if (!sc.active) {
      u.uCell.value.w = 0;
      u.uFlashLocal.value = 0;
      return;
    }
    const wd = sc.windDir || { x: 1, z: 0 };
    u.uCell.value.set(sc.x, sc.z, sc.R, sc.strength);
    u.uCellV.value.set(sc.base, sc.top, sc.anvil, sc.rain);
    // Bounding radius: tower + anvil blown downwind + rain slant.
    u.uCellW.value.set(wd.x, wd.z, sc.tower, sc.R * (1 + 1.7 * sc.anvil + 2.3 * sc.anvil) + 2600);
    this._rainFall = (this._rainFall + 9 * dt) % 9600;
    u.uRainFall.value = this._rainFall;
    u.uFlashPos.value.copy(sc.flashPos);
    u.uFlashLocal.value = sc.flash;
    // Lightning lights the sky and scene too (distance-attenuated).
    weather.flash = Math.max(weather.flash || 0, sc.sceneFlash);
  }

  _updateOrography(camera, sky, L) {
    const u = this.uniforms;
    const o = this.oro;
    if (camera?.position) o.update(camera.position.x, camera.position.z, this._windLo.x, this._windLo.z);
    u.uOroOn.value = o.ready ? 1 : 0;
    u.uOroOrigin.value.set(o.origin.x, o.origin.z);
    u.uOroSize.value = o.size;
    // Thermals need sun on the slopes: weak in the morning, strongest in the
    // early afternoon, none at night or under a solid deck.
    const sunY = sky?.sunDir ? sky.sunDir.y : 0.5;
    const heat = smoothstep(0.08, 0.55, sunY);
    // In burja the cap cloud is the windward cloud; no thermals in the cold
    // dry flow either. The lee subsidence (clearing) stays.
    const noCap = 1 - (this._cap || 0);
    u.uOroConv.value = 0.22 * L.conv * heat * noCap;
    u.uOroConvMean.value = o.convMean;
    // Forced lift works day and night, on cumulus and decks alike.
    u.uOroLift.value = 0.28;
    u.uOroLiftUp.value = 0.28 * noCap;
  }

  _updateLighting(sky, L) {
    if (!sky) return;
    const u = this.uniforms;
    const sunY = sky.sunDir ? sky.sunDir.y : 0.5;
    // Clouds at altitude still catch the sun a little after ground sunset.
    const sunFade = smoothstep(-0.10, 0.10, sunY);
    const night = clamp(sky.night ?? 0, 0, 1);
    if (sunFade > 0.02 || !sky.moonDir) {
      u.uLightDir.value.copy(sky.sunDir || _tmp.set(0, 1, 0));
      const e = 2.95 * PI * sunFade * 0.85;
      const c = sky.sunColor;
      u.uLightE.value.set(c.r * e, c.g * e, c.b * e);
    } else {
      u.uLightDir.value.copy(sky.moonDir);
      const e = 0.35 * PI * night * 0.5;
      u.uLightE.value.set(0.62 * e, 0.72 * e, 1.0 * e);
    }
    if (u.uLightDir.value.y < 0.03) {
      // Below-horizon light: keep it grazing so the shell is lit from the side.
      u.uLightDir.value.y = 0.03;
      u.uLightDir.value.normalize();
    }

    const zen = sky.skyColor, hor = sky.horizonColor;
    // Cloud tops see mostly the zenith; sides see the horizon band. The
    // hemisphere-integrated sky is less saturated than any one sky pixel.
    let ar = zen.r * 0.7 + hor.r * 0.3, ag = zen.g * 0.7 + hor.g * 0.3, ab = zen.b * 0.7 + hor.b * 0.3;
    const lum = ar * 0.2126 + ag * 0.7152 + ab * 0.0722;
    ar += (lum - ar) * 0.3; ag += (lum - ag) * 0.3; ab += (lum - ab) * 0.3;
    u.uAmbTop.value.set(ar, ag, ab);
    // Ground bounce: terrain albedo x (direct sun reaching the ground + sky).
    const groundSun = 2.95 * Math.max(0, sunY) * sunFade * (1 - 0.75 * clamp((L.boost - 1) / 0.6, 0, 1));
    const c = sky.sunColor;
    u.uAmbBottom.value.set(
      _groundAlbedo.r * (c.r * groundSun + ar),
      _groundAlbedo.g * (c.g * groundSun + ag),
      _groundAlbedo.b * (c.b * groundSun + ab),
    );
    // Bases are lit mostly by light diffusing down through the cloud itself.
    u.uAmbBottom.value.addScaledVector(u.uAmbTop.value, 0.3);
    const amb = (AMBIENT_DECK + (AMBIENT - AMBIENT_DECK) * L.cumulus) * this.tune.ambient;
    u.uAmbTop.value.multiplyScalar(amb);
    u.uAmbBottom.value.multiplyScalar(amb);
    // Town light pollution warms night cloud bases a touch.
    const glow = (sky.cityGlow ?? 0) * night;
    u.uAmbBottom.value.x += 0.030 * glow;
    u.uAmbBottom.value.y += 0.016 * glow;
    u.uAmbBottom.value.z += 0.006 * glow;

    const fog = sky.scene && sky.scene.fog;
    if (fog) {
      u.uFogColor.value.set(fog.color.r, fog.color.g, fog.color.b);
      u.uFogDensity.value = fog.density ?? 1.5e-5;
    }
    u.uHorizon.value.set(hor.r, hor.g, hor.b);
    // Ground shadows: the sky light rig already dims the sun under overcast,
    // so the cloud shadow takes less on top of it; none without sun.
    u.uDayVis.value = smoothstep(-0.05, 0.25, sunY);
    if (sky.sunDir) u.uSunDirW.value.copy(sky.sunDir);
    u.uSunColor.value.copy(sky.sunColor);
    u.uSkyZenith.value.copy(zen);
    const ov = clamp((L.boost - 0.85) / 0.35, 0, 1);
    u.uShadowStrength.value = 0.38 * smoothstep(0.02, 0.2, sunY) * (1 - 0.6 * ov);
  }
}
