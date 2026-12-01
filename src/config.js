import { defineTunable, getTunable } from './core/tunables.js';

// Cockpit view knobs (tune panel group "cockpit view"). The defaults frame the
// panel like the reference pilot's-eye photos (refs 12/16): eye 0.57 m from the
// HUD glass and 0.43 m above the canopy sill, resting look 19 deg down (HUD in
// the upper third, MFDs at the centre, knees along the bottom edge) through a
// 104 deg render remapped by a mild 0.5 fisheye (centre scale of a ~89 deg
// lens). It was a 140 deg / 0.7 render (~109 deg at the centre) from 0.70 m,
// looking at the horizon, which made the tub read spacious.
const G_CKPT = 'cockpit view';
defineTunable('cockpit.eyeY', { group: G_CKPT, label: 'Eye height (m)', default: 1.26, min: 1.15, max: 1.38, step: 0.005 });
defineTunable('cockpit.eyeZ', { group: G_CKPT, label: 'Eye fore/aft (m, more negative = closer to the dash)', default: -2.58, min: -2.80, max: -2.30, step: 0.01 });
defineTunable('cockpit.lookPitch', { group: G_CKPT, label: 'Resting look pitch (rad, negative = down)', default: -0.33, min: -0.45, max: 0.10, step: 0.005 });
defineTunable('cockpit.lensFov', { group: G_CKPT, label: 'Lens render FOV (deg vertical)', default: 104, min: 70, max: 140, step: 1 });
defineTunable('cockpit.fisheye', { group: G_CKPT, label: 'Fisheye blend (0 = rectilinear)', default: 0.5, min: 0, max: 1, step: 0.01 });

export const CONFIG = {
  seed: 20261125,
  version: '1.0.0',

  render: {
    fov: 62,
    near: 0.3,
    far: 160000, // 160 km: the horizon mountain ring reaches 135 km
    fogDensity: 0.000016,
    exposure: 1.18, // default; live value via getTunable('render.exposure')
  },

  world: {
    seaLevel: 0,
    terrainRootSize: 32768,
    terrainMinSize: 128,
    terrainMaxLevel: 8,
    terrainDetailDistance: 1.55,
    tileCacheLimit: 1100,
    // Water plane must outlive the 160 km far plane so the sea never shows an
    // edge seam at the horizon.
    waterSize: 360000,
  },

  aircraft: {
    mass: 10800,          // kg, half fuel
    wingArea: 27.87,      // m^2
    maxThrust: 76000,     // N dry
    afterburner: 127000,  // N
    vne: 700,             // m/s
    gearHeight: 1.58,
    bellyHeight: 0.72,
    spawnSpeed: 0,
  },

  time: {
    startHour: 15.5,
    // Local calendar date (YYYY-MM-DD). null = today's real date.
    date: null,
    dayLengthSeconds: 1500, // one full 24h at time scale 1
    scales: [1, 5, 20, 60, 300, 600, 3600],
    scaleIndex: 0,
  },

  camera: {
    chaseDistance: 26,
    chaseHeight: 7.5,
    wingOffset: [7.5, 1.6, 4.0],
    // Helmet-cam GoPro fisheye (sim/lens.js): the cockpit renders a 140°
    // (vertical) rectilinear frame that the post-FX lens remaps corner-to-
    // corner (~149° x 100° shown, no black borders) with a cockpitFisheye
    // stereographic blend. cockpitFov is the plain lens used when post-FX is
    // off (LOW quality).
    cockpitFov: 100,
    // Live tunables (group "cockpit view", defined at the top of this file):
    // aircraft.js / postfx.js / hangar.js read the lens and the eye each frame.
    get cockpitLensFov() { return getTunable('cockpit.lensFov'); },
    get cockpitFisheye() { return getTunable('cockpit.fisheye'); },
    // Scene buffer supersampling while the fisheye is live (it magnifies the
    // centre, so this keeps the panel and HUD crisp).
    cockpitLensRenderScale: 1.3,
    // Same for the external action-cam barrel (centre zoom ~1.37x).
    externalLensRenderScale: 1.3,
    // F-16 design eye: 0.57 m behind the HUD combiner (z -3.15), 0.64 m from
    // the MIP face, 0.215 m above the glare-shield deck, 0.43 m above the sill
    // and 0.28 m ahead of the headrest: the pilot sits close to the dash, like
    // the reference pilot's-eye photos.
    get cockpitEyeY() { return getTunable('cockpit.eyeY'); },
    get cockpitEyeZ() { return getTunable('cockpit.eyeZ'); },
    get cockpitLookPitch() { return getTunable('cockpit.lookPitch'); },
    externalFov: 66,
    mouseSensitivity: 0.0022,
  },

  hud: {
    color: '#8dffb4',
    dim: 'rgba(141,255,180,0.55)',
  },
};

export const QUALITY = {
  low: {
    name: 'low',
    pixelRatio: 0.8,
    antialias: false,
    segmentsNear: 24,
    segmentsFar: 12,
    clouds: 130,
    cloudLayers: 2,
    buildingRadius: 5000,
    buildingLimit: 6000,
    treeRadius: 3400,
    treeLimit: 3200,
    airportRadius: 28000,
    roadDetail: false,
    shadows: false,
  },
  medium: {
    name: 'medium',
    pixelRatio: 1.0,
    antialias: true,
    segmentsNear: 32,
    segmentsFar: 16,
    clouds: 240,
    cloudLayers: 3,
    buildingRadius: 8000,
    buildingLimit: 16000,
    treeRadius: 5000,
    treeLimit: 9000,
    airportRadius: 45000,
    roadDetail: true,
    shadows: true,
  },
  high: {
    name: 'high',
    pixelRatio: 1.35,
    antialias: true,
    segmentsNear: 40,
    segmentsFar: 20,
    clouds: 340,
    cloudLayers: 4,
    buildingRadius: 11000,
    buildingLimit: 26000,
    treeRadius: 6800,
    treeLimit: 18000,
    airportRadius: 60000,
    roadDetail: true,
    shadows: true,
  },
};

// cloudBase mirrors the per-preset cloud climatology (src/sim/clouds/climatology.js).
export const WEATHER = {
  clear: {
    label: 'CLEAR', coverage: 0.04, density: 0.0, rain: 0, fog: 0.000008,
    wind: [2, 1], turbulence: 0.12, visibility: 1.0, cloudBase: 1800,
    windSpeed: 3,
  },
  few: {
    label: 'FEW', coverage: 0.22, density: 0.18, rain: 0, fog: 0.000012,
    wind: [4, 2], turbulence: 0.3, visibility: 0.98, cloudBase: 1500,
    windSpeed: 6,
  },
  scattered: {
    label: 'SCATTERED', coverage: 0.44, density: 0.4, rain: 0, fog: 0.000017,
    wind: [7, 3], turbulence: 0.55, visibility: 0.92, cloudBase: 1400,
    windSpeed: 9,
  },
  overcast: {
    label: 'OVERCAST', coverage: 0.82, density: 0.72, rain: 0, fog: 0.000026,
    wind: [9, 4], turbulence: 0.8, visibility: 0.82, cloudBase: 1000,
    windSpeed: 12,
  },
  storm: {
    label: 'STORM', coverage: 0.96, density: 0.95, rain: 0.85, fog: 0.00011,
    wind: [14, 7], turbulence: 1.4, visibility: 0.62, cloudBase: 1200,
    windSpeed: 18,
  },
  // Summer afternoon over the Vipava valley: humid cumulus congestus with one
  // cumulonimbus building over Caven and raining on Lokavec (see
  // src/sim/clouds/storm_cell.js). Rain is local to the cell, so 0 here.
  thunderstorm: {
    label: 'THUNDERSTORM · LOKAVEC', coverage: 0.42, density: 0.4, rain: 0, fog: 0.000016,
    wind: [6, 3], turbulence: 0.6, visibility: 0.93, cloudBase: 1300,
    windSpeed: 7,
  },
};

export const WIND = {
  auto: { label: 'AUTO (WEATHER)', speed: null, gustiness: null, turbulence: null },
  calm: { label: 'CALM · 3 KT', speed: 1.5, gustiness: 0.12, turbulence: 0.10 },
  breeze: { label: 'BREEZE · 12 KT', speed: 6.2, gustiness: 0.35, turbulence: 0.32 },
  windy: { label: 'WINDY · 24 KT', speed: 12.4, gustiness: 0.65, turbulence: 0.72 },
  gale: { label: 'GALE · 40 KT', speed: 20.5, gustiness: 1.0, turbulence: 1.35 },
  // Feature 30: Vipava burja, the NE katabatic wind that pours off the Nanos
  // plateau. It keeps a fixed heading instead of veering with time.
  // Blows FROM NE (045 deg) TOWARD SW (225 deg): windX < 0, windZ > 0.
  burja: {
    label: 'BURJA · 42 KT NE',
    speed: 21.6,
    gustiness: 1.0,
    turbulence: 1.55,
    dirRad: Math.PI * 0.75,
  },
};

export const THEATERS = {
  temperate: {
    label: 'TEMPERATE',
    fogTint: null,
    hazeBoost: 1.0,
    horizonTint: null,
    groundAmb: 0x5d5b45,
  },
  desert: {
    label: 'DESERT STRIKE',
    fogTint: 0xd9b88c,
    hazeBoost: 1.35,
    horizonTint: 0xe6c79c,
    groundAmb: 0x8a6d48,
  },
  vipava: {
    label: 'VIPAVA VALLEY',
    demUrl: './media/vipava_dem.png',
    metaUrl: './media/vipava_meta.json',
    // World origin (x = z = 0) in degrees: sun / moon ephemerides use it.
    lat: 45.8878,
    lon: 13.8869,
    // Crisp Adriatic blue zenith, warm limestone haze at the horizon.
    zenithTint: 0x2b74b8,
    horizonTint: 0xe9d7b4,
    fogTint: 0xe2d1b2,
    hazeBoost: 1.14,
    groundAmb: 0x60624a,
  },
};