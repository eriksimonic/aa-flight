// Sky dome, sun/moon, stars, atmospheric lighting and fog.
import * as THREE from 'three';
import { CONFIG, THEATERS } from '../config.js';
import { clamp, smoothstep, lerp } from '../world/noise.js';
import {
  DEFAULT_GEO, localClockToMs, sunPosition, moonPosition, moonIllumination, toWorldDir,
} from './astro.js';
import { StarField, loadStars } from './stars.js';
import { defineTunable, getTunable } from '../core/tunables.js';

// Demo tunable: tone-mapping exposure (1.18 = historical CONFIG.render.exposure).
defineTunable('render.exposure', {
  group: 'render', label: 'Exposure (WHOLE picture, day + night)', default: 1.18, min: 0.4, max: 2.5, step: 0.01,
});

// Baked Yale Bright Star Catalogue (scripts/bake_stars.py), served from public/.
const STARS_URL = './media/stars.bin';
// Stars sit inside the far plane (160 km); the vertex shader pins them to it anyway.
const STAR_RADIUS = 120000;

const _sun = new THREE.Vector3();
const _moon = new THREE.Vector3();
const _zeroPos = new THREE.Vector3();
const _limb = new THREE.Vector3();
const _azEl = { x: 0, y: 0, z: 0 };
// Fallback date for callers that hand in a bare { hour } clock (headless
// perf tests): a summer solstice-ish day keeps the sun up at midday.
const FALLBACK_DATE = { y: 2024, m: 6, d: 21 };

// Constant palette. Allocated once at module load so update() never builds
// colours per frame (PERF-20).
const SUN_WARM = new THREE.Color(0xff6a2e);
const SUN_NOON = new THREE.Color(0xfff4e2);
const ZENITH_DAY = new THREE.Color(0x2c6ba4);
const ZENITH_DUSK = new THREE.Color(0x25365f);
const ZENITH_NIGHT = new THREE.Color(0x030711);
const HORIZON_DAY = new THREE.Color(0xc3dceb);
const HORIZON_DUSK = new THREE.Color(0xe08a51);
const HORIZON_NIGHT = new THREE.Color(0x0a1220);
const OVERCAST_GREY = new THREE.Color(0x8a9299);
const DAY_AMB = new THREE.Color(0xb4d6f2);
const NIGHT_AMB = new THREE.Color(0x1b2b4a);
const GROUND_AMB = new THREE.Color(0x363e34);

// Per-frame scratch colours. update() writes into these and reuses the result
// object, so a steady-state frame allocates zero THREE.Color instances.
const _sunCol = new THREE.Color();
const _zen = new THREE.Color();
const _hor = new THREE.Color();
const _amb = new THREE.Color();
const _groundAmb = new THREE.Color();
const _fogCol = new THREE.Color();
// Light-pollution dome: up to 8 town glow sources as unit bearings + strength.
const TOWN_MAX = 8;
const _townVec = Array.from({ length: TOWN_MAX }, () => new THREE.Vector4());
const _thTint = new THREE.Color();
const _result = {
  sunDir: _sun,
  moonDir: _moon,
  sunColor: _sunCol,
  skyColor: _zen,
  horizonColor: _hor,
  night: 0,
  lightLevel: 0,
  cityGlow: 0,
  haze: 0,
};

/** Unit world vector toward a body from az/el, written into a THREE.Vector3. */
function setDirFromAzEl(out, azimuthDeg, elevationDeg) {
  toWorldDir(azimuthDeg, elevationDeg, _azEl);
  return out.set(_azEl.x, _azEl.y, _azEl.z);
}

export class SkySystem {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;

    this.sunDir = new THREE.Vector3();
    this.moonDir = new THREE.Vector3();
    this.sunColor = new THREE.Color(0xfff3dd);
    this.skyColor = new THREE.Color(0x8fb8d8);
    this.horizonColor = new THREE.Color(0xbcd4e4);
    this.night = 0;
    this.lightLevel = 0; // 0 day .. 1 night, emissive city/street lights (see update)
    this.cityGlow = 0;   // 0..1 town light-pollution energy (clouds may read it)
    this.haze = 0;       // 0 clear .. 1 storm, from fog density + rain
    this._town = [];
    this.sunElevation = 1;
    this.moonElevation = -1;
    this.moonFraction = 0;   // illuminated share of the moon's disc, 0..1
    this.moonPhase = 0;      // 0 new, 0.5 full
    // Place for the ephemerides; setTheater() replaces it from the theatre config.
    this.lat = DEFAULT_GEO.lat;
    this.lon = DEFAULT_GEO.lon;
    this._dateScratch = new Date(0);

    this.hemi = new THREE.HemisphereLight(0xbcd8f0, 0x3d4432, 1.1);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff2d8, 2.4);
    this.sun.position.set(3000, 8000, 2000);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // Real-time shadow caster. The ortho frustum is re-centred (and texel
    // snapped) on the camera every frame in update(), so a ±1.05 km box is
    // plenty for buildings, trees, landmarks and the aircraft (~1.02 m/texel
    // on the 2048² High map, ~2.05 m/texel at 1024²).
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    // Depth range is centred tightly on the 6000 m sun offset: 7600 m of depth
    // instead of the old 13900 m nearly doubles depth precision, which lets the
    // bias stay tiny and keeps shadows anchored to their casters.
    this.sun.shadow.camera.near = 2200;
    this.sun.shadow.camera.far = 9800;
    const S = 1050;
    this.sun.shadow.camera.left = -S;
    this.sun.shadow.camera.right = S;
    this.sun.shadow.camera.top = S;
    this.sun.shadow.camera.bottom = -S;
    this.sun.shadow.bias = -0.00012;
    this.sun.shadow.normalBias = 0.35;
    this.sun.shadow.radius = 2.0;
    // PERF-11 prerequisite: the shadow pass also draws layer-1 proxies
    // (buildings). Layer 0 stays enabled, so ordinary casters are unaffected.
    this.sun.shadow.camera.layers.enable(1);
    this._shadowEnabled = true;
    // PERF-12 altitude cut-off, with hysteresis between 3500 m and 4000 m.
    this._altShadowOff = false;

    this.moon = new THREE.DirectionalLight(0x9fb8ff, 0.0);
    this.scene.add(this.moon);
    this.scene.add(this.moon.target);

    this.scene.fog = new THREE.FogExp2(0x9fbed4, CONFIG.render.fogDensity);

    this.dome = this._makeDome();
    this.scene.add(this.dome);
    // Real star field: null until the catalogue has loaded (sky works without it).
    this.stars = null;
    this._loadStarField();
    this._flash = 0;
    this._lastFlash = 0;
    this.flash = 0;
    this.theater = 'temperate';
  }

  /**
   * Fetch the star catalogue in the background and add the StarField to the
   * scene once it arrives. Browser only: Node (headless tests) has no window,
   * so nothing is fetched there and the sky simply has no stars.
   */
  _loadStarField() {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    loadStars(STARS_URL)
      .then(({ data, count }) => {
        const pixelRatio = this.renderer && typeof this.renderer.getPixelRatio === 'function'
          ? this.renderer.getPixelRatio() : 1;
        const field = new StarField(THREE, { data, count, radius: STAR_RADIUS, pixelRatio });
        field.object3D.visible = false;
        this.scene.add(field.object3D);
        this.stars = field;
      })
      .catch((err) => {
        console.warn('sky: star catalogue unavailable, night sky without stars', err);
      });
  }

  setTheater(name) {
    this.theater = THEATERS[name] ? name : 'temperate';
    // Theatres without a declared origin keep the Vipava default.
    const geo = THEATERS[this.theater];
    this.lat = Number.isFinite(geo?.lat) ? geo.lat : DEFAULT_GEO.lat;
    this.lon = Number.isFinite(geo?.lon) ? geo.lon : DEFAULT_GEO.lon;
  }

  /**
   * Shadow quality follows the render preset: off on `low`, 1024² on
   * `medium`, 2048² on `high`. Resizing the map needs the old target freed
   * and rebuilt, otherwise WebGL keeps the previous resolution.
   */
  setShadowQuality(name) {
    this._shadowEnabled = name !== 'low';
    const size = name === 'high' ? 2048 : 1024;
    this.sun.castShadow = this._shadowEnabled;
    if (this.sun.shadow.mapSize.x !== size || this.sun.shadow.mapSize.y !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  _makeDome() {
    // Radius stays comfortably inside CONFIG.render.far (160 km); the dome is
    // pinned to the far plane in the vertex shader anyway.
    const geo = new THREE.SphereGeometry(140000, 40, 24);
    this.uniforms = {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
      // Sunward tangent of the moon disc (unit, perpendicular to uMoonDir).
      uMoonLimb: { value: new THREE.Vector3(1, 0, 0) },
      uMoonPhase: { value: 0 },
      uSunColor: { value: new THREE.Color(0xfff1d6) },
      uZenith: { value: new THREE.Color(0x2f6fa8) },
      uHorizon: { value: new THREE.Color(0xc4d9e6) },
      uGround: { value: new THREE.Color(0x5a6157) },
      uNight: { value: 0 },
      uOvercast: { value: 0 },
      uOvercastDay: { value: 0 },
      uTime: { value: 0 },
      uFlash: { value: 0 },
      uTown: { value: _townVec },
      uDomeGain: { value: 0 },
      uDomeFall: { value: 0.052 },
    };
    // Shared with the urban night-light sprites (haze halo + twinkle clock).
    this.nightUniforms = { uHaze: { value: 0 }, uTime: this.uniforms.uTime };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth,
      fog: false,
      vertexShader: /* glsl */`
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          // Pin the dome to the far plane so opaque geometry always wins the
          // depth test and the sky shader only shades visible sky pixels.
          gl_Position.z = gl_Position.w;
        }
      `,
      fragmentShader: /* glsl */`
        precision highp float;
        uniform vec3 uSunDir, uMoonDir, uMoonLimb, uSunColor, uZenith, uHorizon, uGround;
        uniform float uNight, uOvercast, uOvercastDay, uTime, uFlash, uMoonPhase;
        uniform vec4 uTown[8];
        uniform float uDomeGain, uDomeFall;
        varying vec3 vDir;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        void main() {
          vec3 dir = normalize(vDir);
          float h = clamp(dir.y, -1.0, 1.0);
          float up = max(h, 0.0);

          vec3 sky = mix(uHorizon, uZenith, pow(up, 0.62));
          sky = mix(sky, uGround, smoothstep(0.0, -0.12, h));

          // overcast flattens the sky toward pale grey (daylight only; at night
          // the dome keeps its night colours)
          vec3 grey = mix(vec3(0.56, 0.60, 0.63), vec3(0.78, 0.81, 0.83), up);
          sky = mix(sky, grey, uOvercastDay * 0.86);

          // Sun glow + disc. Two Mie aureole lobes (a broad 5th-power bloom plus
          // a tight 32nd-power core) seat the sun inside a soft luminous
          // atmospheric halo, while the disc still pops on top of it.
          float sd = max(dot(dir, uSunDir), 0.0);
          float horizonGlow = pow(1.0 - abs(uSunDir.y), 2.0) * pow(max(dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(uSunDir.x, 0.0, uSunDir.z))), 0.0), 4.0);
          sky += uSunColor * (pow(sd, 5.0) * 0.24 + pow(sd, 32.0) * 0.38) * (1.0 - uOvercast * 0.85);
          sky += uSunColor * horizonGlow * 0.10 * (1.0 - uOvercast * 0.6);
          float disc = smoothstep(0.99955, 0.99988, sd) * smoothstep(-0.03, 0.05, uSunDir.y);
          sky += uSunColor * disc * 6.0;

          // moon: a sphere seen from the observer. Each disc point's normal is
          // rebuilt from its offset inside the disc, and the point is lit where
          // that normal faces the sun, so the terminator follows the real phase.
          // The unlit side keeps 4% earthshine. Below the horizon the disc is off.
          float mdRaw = dot(dir, uMoonDir);
          float moonDisc = smoothstep(0.99972, 0.99992, mdRaw) * smoothstep(-0.02, 0.03, uMoonDir.y);
          if (moonDisc > 0.0) {
            vec3 toEye = -uMoonDir;
            vec3 limbP = cross(toEye, uMoonLimb);
            vec3 off = dir - uMoonDir * mdRaw;
            // 0.02366 rad = angular radius of the drawn disc (sin of the edge angle).
            vec2 q = vec2(dot(off, uMoonLimb), dot(off, limbP)) / 0.02366;
            float r2 = min(dot(q, q), 1.0);
            vec3 nrm = uMoonLimb * q.x + limbP * q.y + toEye * sqrt(1.0 - r2);
            float lit = smoothstep(-0.04, 0.04, dot(nrm, uSunDir));
            float crater = 0.82 + 0.18 * hash21(floor(dir.xz * 240.0));
            sky += vec3(0.85, 0.9, 1.0) * moonDisc * mix(0.04, 1.0, lit) * 3.2 * crater * (1.0 - uOvercast * 0.9);
          }
          float moonHalo = mix(0.35, 1.0, uMoonPhase);
          sky += vec3(0.4, 0.5, 0.8) * pow(max(mdRaw, 0.0), 24.0) * 0.08 * moonHalo * (1.0 - uOvercast);

          // Stars are drawn by StarField (real catalogue), not in this shader.

          // Light-pollution dome over the live towns: a warm sodium blob on each
          // town's bearing (angular Gaussian, wider and stronger in haze/overcast,
          // gently flickering in storms). Lightning is added after it, untouched.
          // Each town is a broad AZIMUTH lobe (Gaussian in bearing, sigma from
          // the town's angular radius) that is multiplied by an ELEVATION decay
          // from the horizon line: it hugs the horizon and never forms a disc.
          float dirAz = atan(dir.x, dir.z);
          float townSum = 0.0;
          for (int i = 0; i < 8; i++) {
            vec4 tw = uTown[i];
            if (tw.w <= 0.0) continue;
            float dAz = dirAz - atan(tw.x, tw.y);
            dAz = atan(sin(dAz), cos(dAz));
            float sig = tw.z;
            townSum += tw.w * exp(-0.5 * (dAz * dAz) / (sig * sig));
          }
          townSum = 1.0 - exp(-townSum);
          float elev = asin(clamp(h, 0.0, 1.0));
          // e-fold of elevation: ~3 deg clear, ~8 deg in haze / overcast.
          float domeFall = exp(-elev / uDomeFall);
          float domeAbove = smoothstep(-0.01, 0.02, h);
          // Warm sodium at the horizon, drifting to pinkish grey as it weakens.
          vec3 sodium = vec3(1.0, 0.56, 0.24);
          vec3 pinkGrey = vec3(0.70, 0.62, 0.60);
          vec3 domeCol = mix(sodium, pinkGrey, smoothstep(0.0, 0.14, elev));
          sky += domeCol * townSum * uDomeGain * 0.05 * domeFall * domeAbove;

          // lightning flash
          sky += vec3(0.75, 0.82, 1.0) * uFlash * 1.4;

          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    // Draw last within the opaque list (PERF-14). Transparent effects still
    // render after it, since three.js sorts the transparent list separately.
    mesh.renderOrder = 900;
    return mesh;
  }

  update(dt, time, weather, camera, stormFlash = 0, cockpitView = false) {
    // Headless tests may hand us a stub (or no) camera: fall back to origin so
    // the light rig still resolves instead of throwing.
    const camPos = camera && camera.position ? camera.position : _zeroPos;
    // Real ephemerides for the theatre's date, clock and place. A bare
    // { hour } stub (headless perf tests) gets a fixed summer date.
    const when = this._dateScratch;
    if (typeof time.dateUTC === 'function') time.dateUTC(when);
    else when.setTime(localClockToMs(FALLBACK_DATE.y, FALLBACK_DATE.m, FALLBACK_DATE.d, time.hour ?? 12));
    const sp = sunPosition(when, this.lat, this.lon);
    const mp = moonPosition(when, this.lat, this.lon);
    const il = moonIllumination(when);
    setDirFromAzEl(_sun, sp.azimuthDeg, sp.elevationDeg);
    setDirFromAzEl(_moon, mp.azimuthDeg, mp.elevationDeg);
    this.moonFraction = il.fraction;
    this.moonPhase = il.phase;
    this.moonElevation = _moon.y;
    // Sunward tangent of the moon disc: the sun's direction minus its component
    // along the moon. Used by the shader to orient the lit limb.
    const sd = _sun.dot(_moon);
    _limb.copy(_sun).addScaledVector(_moon, -sd);
    if (_limb.lengthSq() < 1e-10) {
      // Sun and moon coincide (new moon): any tangent will do.
      _limb.set(0, 1, 0).addScaledVector(_moon, -_moon.y);
      if (_limb.lengthSq() < 1e-10) _limb.set(1, 0, 0).addScaledVector(_moon, -_moon.x);
    }
    _limb.normalize();
    this.sunDir.copy(_sun);
    this.moonDir.copy(_moon);
    this.sunElevation = _sun.y;

    const dayT = smoothstep(-0.16, 0.22, _sun.y);
    const duskT = 1 - smoothstep(0.04, 0.38, Math.abs(_sun.y));
    this.night = 1 - dayT;
    // Shared emissive-light curve (windows, street lamps, landmarks, traffic,
    // town glow): fully on below about -4.5 deg sun, off by +5.7 deg. Unlike
    // `night` (which keeps ambient/sun mixing), lights must be gone once the
    // sky has brightened. Capped by `night` so twilight never gets brighter
    // than before (the two curves cross near -4 deg sun) and night is unchanged.
    this.lightLevel = Math.min(this.night, 1 - smoothstep(-0.08, 0.10, _sun.y));

    // sun colour: deep orange at horizon → warm white
    _sunCol.copy(SUN_WARM).lerp(SUN_NOON, smoothstep(0.02, 0.5, _sun.y));
    this.sunColor.copy(_sunCol);

    _zen.copy(ZENITH_NIGHT).lerp(ZENITH_DUSK, smoothstep(-0.28, 0.05, _sun.y))
      .lerp(ZENITH_DAY, smoothstep(0.02, 0.45, _sun.y));
    _hor.copy(HORIZON_NIGHT).lerp(HORIZON_DUSK, smoothstep(-0.25, 0.0, _sun.y))
      .lerp(HORIZON_DAY, smoothstep(0.02, 0.32, _sun.y));

    // overcast pushes colours toward grey; desert theater adds warm dust-haze tint
    // Above the cloud deck (top published by CloudSystem) the sky is clear:
    // the grey dome, dimmed sun and thick haze belong under the deck only.
    const above = Number.isFinite(this.cloudTop)
      ? smoothstep(this.cloudTop - 50, this.cloudTop + 450, camPos.y) : 0;
    this.aboveDeck = above;
    const overcast = weather.state.overcast * (1 - above);
    // Daylight grey only applies with daylight: at night the deck takes the
    // night sky colours (otherwise overcast clouds read lit grey-white).
    _zen.lerp(OVERCAST_GREY, overcast * 0.7 * dayT);
    _hor.lerp(OVERCAST_GREY, overcast * 0.55 * dayT);

    const th = THEATERS[this.theater] || THEATERS.temperate;
    if (th.zenithTint != null && dayT > 0.05) {
      // Crisp, deep blue Mediterranean / Adriatic sky.
      _zen.lerp(_thTint.setHex(th.zenithTint), 0.32 * dayT * (1 - overcast * 0.5));
    }
    if (th.horizonTint != null && dayT > 0.05) {
      _hor.lerp(_thTint.setHex(th.horizonTint), 0.34 * dayT * (1 - overcast * 0.4));
    }

    this.skyColor.copy(_zen);
    this.horizonColor.copy(_hor);

    this.uniforms.uSunDir.value.copy(_sun);
    this.uniforms.uMoonDir.value.copy(_moon);
    this.uniforms.uMoonLimb.value.copy(_limb);
    this.uniforms.uMoonPhase.value = this.moonFraction;
    this.uniforms.uSunColor.value.copy(_sunCol);
    this.uniforms.uZenith.value.copy(_zen);
    this.uniforms.uHorizon.value.copy(_hor);
    this.uniforms.uGround.value.copy(_hor).multiplyScalar(0.35);
    this.uniforms.uNight.value = this.night;
    this.uniforms.uOvercast.value = overcast;
    this.uniforms.uOvercastDay.value = overcast * dayT;
    this.uniforms.uTime.value += dt;
    this.uniforms.uFlash.value = stormFlash;
    this._updateCityGlow(camera, weather);

    // lighting
    this.sun.color.copy(_sunCol);
    this.sun.intensity = 2.95 * smoothstep(-0.08, 0.22, _sun.y) * (1 - overcast * 0.56);
    // Sun and moon rides stay far outside the world so the light stays
    // directional; the shadow frustum follows the camera below.
    this.sun.position.copy(camPos).addScaledVector(_sun, 6000);
    this.sun.target.position.copy(camPos);
    this.sun.target.updateMatrixWorld();

    // Real-time shadows. `castShadow` is gated on the preset, sun elevation and
    // cloud cover so the shadow pass costs nothing at night or overcast. The
    // shadow target is snapped to an 8 m world grid: without it the ortho
    // frustum slides sub-texel every frame and shadow edges crawl.
    const activeShadow = this._shadowEnabled && _sun.y > 0.05 && overcast < 0.85;
    this.sun.castShadow = activeShadow;
    if (activeShadow) {
      const SNAP = 8;
      const tx = Math.round(camPos.x / SNAP) * SNAP;
      const ty = Math.round(camPos.y / SNAP) * SNAP;
      const tz = Math.round(camPos.z / SNAP) * SNAP;
      this.sun.target.position.set(tx, ty, tz);
      this.sun.position.set(tx, ty, tz).addScaledVector(_sun, 6000);
      this.sun.target.updateMatrixWorld();
      this.sun.shadow.camera.updateProjectionMatrix();
    }

    // PERF-12: above 4 km the shadow box covers a sliver of the view, so the
    // whole caster set still renders into the 2048² map for nothing. Turn the
    // shadow result off via `shadow.intensity` (never `castShadow`, which would
    // recompile every lit material) and stop the shadow pass entirely.
    // Hysteresis (off above 4000 m, back on below 3500 m) stops flicker when
    // the camera skims the threshold.
    if (!this._altShadowOff && camPos.y > 4000) this._altShadowOff = true;
    else if (this._altShadowOff && camPos.y < 3500) this._altShadowOff = false;
    this.sun.shadow.intensity = this._altShadowOff ? 0 : 1;
    if (this.renderer && this.renderer.shadowMap) {
      // Above 4 km the global sun's shadow pass is worthless, but the cockpit
      // has its own `cockpitSun` at 2.4 mm/texel driving the interior shadows —
      // freezing `autoUpdate` starves it. Keep the pass alive for cockpit view.
      this.renderer.shadowMap.autoUpdate = !this._altShadowOff || !!cockpitView;
    }

    // Moonlight: scales with the lit fraction (new moon = darkest nights) and
    // fades out as the moon sets.
    const moonUp = smoothstep(-0.01, 0.03, _moon.y);
    this.moon.intensity = 0.35 * this.night * (1 - overcast * 0.5)
      * Math.pow(this.moonFraction, 1.5) * moonUp;
    this.moon.color.setHex(0x9fb8ff);
    this.moon.position.copy(camPos).addScaledVector(_moon, 8000);
    this.moon.target.position.copy(camPos);
    this.moon.target.updateMatrixWorld();

    _amb.copy(NIGHT_AMB).lerp(DAY_AMB, dayT);
    _groundAmb.copy(GROUND_AMB).lerp(_thTint.setHex(th.groundAmb || 0x767864), dayT);
    this.hemi.color.copy(_amb);
    this.hemi.groundColor.copy(_groundAmb);
    // Daylight fill is deliberately well below the sun key: a hemisphere this
    // strong used to wash out shadow contrast and flatten terrain relief.
    this.hemi.intensity = lerp(0.38, 1.05, dayT) * (1 - overcast * 0.10);

    // fog color = horizon, warmer at dusk, blue-leaning toward the zenith in
    // daylight so it blends seamlessly with the bluish Rayleigh aerial
    // perspective on distant terrain, warm desert dust haze in desert theater
    _fogCol.copy(_hor).lerp(_sunCol, duskT * 0.18);
    _fogCol.lerp(_zen, 0.16 * dayT * (1 - overcast * 0.6));
    if (th.fogTint != null && dayT > 0.05) {
      _fogCol.lerp(_thTint.setHex(th.fogTint), 0.28 * dayT);
    }
    if (this.scene.fog) {
      this.scene.fog.color.copy(_fogCol);
      this.scene.fog.density = weather.state.fog * (1 + overcast * 0.6) * (th.hazeBoost || 1.0)
        * (1 - 0.45 * above * Math.min(1, weather.state.overcast * 1.5));
    }

    this.dome.position.copy(camPos);
    this.dome.rotation.y = 0;

    if (this.stars) {
      // Moon brightness: illuminated share, only while the moon is up.
      const moonBright = il.fraction * smoothstep(-0.01, 0.03, _moon.y);
      this.stars.update(when, this.lat, this.lon, sp.elevationDeg, camPos, { overcast, moonBright });
    }

    // bloom-free exposure adaptation
    if (this.renderer) {
      this.renderer.toneMappingExposure = getTunable('render.exposure') * (0.95 + 0.22 * dayT);
    }

    _result.night = this.night;
    _result.lightLevel = this.lightLevel;
    _result.cityGlow = this.cityGlow;
    _result.haze = this.haze;
    return _result;
  }

  /**
   * Town glow sources for the light-pollution dome: [{x, z, strength}] in world
   * metres (strength 0..1). Set once per theater from the baked urban zones.
   */
  setTownGlow(list) {
    this._town = Array.isArray(list) ? list.slice(0, TOWN_MAX) : [];
  }

  /**
   * Weather + town glow. Haze (fog density) and rain lift the dome gain and
   * widen it: clear = faint, haze/overcast = much stronger and wider, storm =
   * strong and flickering. Writes the per-frame uniforms and this.cityGlow
   * (0..1), which clouds can read later.
   */
  _updateCityGlow(camera, weather) {
    const st = weather && weather.state ? weather.state : null;
    const fog = st && Number.isFinite(st.fog) ? st.fog : 0;
    const rain = st && Number.isFinite(st.rain) ? Math.min(1, Math.max(0, st.rain)) : 0;
    const fogN = Math.min(1, Math.max(0, (fog - 8e-6) / 6e-5));
    const haze = Math.min(1, Math.max(0, fogN * 0.9 + rain * 0.6));
    this.haze = haze;
    this.nightUniforms.uHaze.value = haze;

    const t = this.uniforms.uTime.value;
    const flicker = 1 + rain * 0.16
      * (0.5 * Math.sin(t * 2.7) + 0.3 * Math.sin(t * 6.1 + 0.6) + 0.2 * Math.sin(t * 13.3 + 2.0));
    const gain = (0.4 + 1.6 * Math.pow(haze, 0.6)) * this.night * flicker;
    this.uniforms.uDomeGain.value = gain;
    // Elevation e-fold: ~3 deg clear, ~8 deg in haze and overcast.
    this.uniforms.uDomeFall.value = 0.052 + 0.08 * haze;

    const camPos = camera && camera.position ? camera.position : _zeroPos;
    let sumW = 0;
    for (let i = 0; i < TOWN_MAX; i++) {
      const v = _townVec[i];
      const src = this._town && this._town[i];
      if (!src || this.night <= 0.001) { v.set(0, 0, 0, 0); continue; }
      const dx = src.x - camPos.x;
      const dz = src.z - camPos.z;
      const d = Math.hypot(dx, dz) || 1;
      // Fade with distance; ease off right inside a town so the dome never
      // swamps the sky when the camera is over the lights.
      const fall = (1 - 0.85 * smoothstep(50000, 130000, d))
        * (0.35 + 0.65 * smoothstep(500, 4000, d));
      const w = src.strength * fall;
      // Bearing as (sin, cos) and the lobe's azimuth sigma: the town's own
      // angular radius, a little wider with haze so the glow spreads.
      const sinAz = dx / d;
      const cosAz = dz / d;
      const r = Number.isFinite(src.r) && src.r > 0 ? src.r : 2000;
      const sig = Math.min(0.5, Math.max(0.05, Math.atan2(r, d) * 1.1 + 0.03)) * (1 + 0.5 * haze);
      v.set(sinAz, cosAz, sig, w);
      sumW += w;
    }
    this.cityGlow = Math.min(1, Math.max(0, sumW * gain / 2.4));
  }
}