// Real star sky from the Yale Bright Star Catalogue (public/media/stars.bin,
// baked by scripts/bake_stars.py).
//
// Node-safe math (no DOM / WebGL at import time):
//   greenwichSiderealDeg(dateUTC), localSiderealDeg(dateUTC, lonDeg),
//   starDirection(raDeg, decDeg, lstDeg, latDeg, out), bvToRgb(bv),
//   limitingMagnitude(sunElDeg, moonBright), starDataFromBuffer(arrayBuffer)
//
// THREE-backed sky layer: class StarField. The stars' equatorial unit vectors
// are stored once; each frame a single rotation (local sidereal time + latitude)
// is applied to the whole Points object, and the vertex shader does the
// visibility / extinction / twinkle work.
//
// World convention: +X east, +Y up, +Z south (north = -Z). Azimuth clockwise
// from north.

const DEG = Math.PI / 180;
const SUN_NONE_DEG = -1.0;     // sun above this: no stars
const SUN_FULL_DEG = -18.0;    // sun below this: full limiting magnitude
const MAG_FAINT = 0.5;         // limiting magnitude at the first star (sun -1 deg)
const MAG_DEEP = 6.0;          // limiting magnitude at full dark
const MOON_LOSS_MAG = 1.5;     // full moon costs this much limiting magnitude
const BYTES_PER_STAR = 16;     // float32 x 4: raDeg, decDeg, vmag, bv

const wrap360 = (deg) => ((deg % 360) + 360) % 360;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Greenwich mean sidereal time, degrees (IAU 1982 / Astronomical Almanac). */
export function greenwichSiderealDeg(dateUTC) {
  const jd = dateUTC.getTime() / 86400000 + 2440587.5;
  const d = jd - 2451545.0;
  const t = d / 36525;
  const gmst = 280.46061837 + 360.98564736629 * d + 0.000387933 * t * t - (t * t * t) / 38710000;
  return wrap360(gmst);
}

/** Local mean sidereal time, degrees; longitude east-positive. */
export function localSiderealDeg(dateUTC, lonDeg) {
  return wrap360(greenwichSiderealDeg(dateUTC) + lonDeg);
}

/**
 * Unit vector (+X east, +Y up, +Z south) of a star given its J2000 equatorial
 * coordinates, the local sidereal time and the observer latitude.
 * Hour angle H = LST - RA; alt/az from the standard spherical formulas.
 */
export function starDirection(raDeg, decDeg, lstDeg, latDeg, out = [0, 0, 0]) {
  const H = (lstDeg - raDeg) * DEG;
  const dec = decDeg * DEG;
  const lat = latDeg * DEG;
  const sinAlt = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(H);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  // az from north, clockwise (east positive)
  const north = Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(H);
  const east = -Math.cos(dec) * Math.sin(H);
  const az = Math.atan2(east, north);
  const ca = Math.cos(alt);
  out[0] = ca * Math.sin(az);
  out[1] = Math.sin(alt);
  out[2] = -ca * Math.cos(az);
  return out;
}

/**
 * Star colour from B-V: Ballesteros' blackbody temperature, then the
 * Tanner Helland blackbody-to-RGB fit. Returns [r, g, b] in 0..1.
 */
export function bvToRgb(bv, out = [1, 1, 1]) {
  const b = Math.max(-0.4, Math.min(2.0, bv));
  const T = 4600 * (1 / (0.92 * b + 1.7) + 1 / (0.92 * b + 0.62));
  const t = T / 100;
  let r;
  let g;
  let bl;
  if (t <= 66) {
    r = 255;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
  }
  if (t <= 66) {
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
  } else {
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  }
  if (t >= 66) {
    bl = 255;
  } else if (t <= 19) {
    bl = 0;
  } else {
    bl = 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  }
  const c = (v) => Math.max(0, Math.min(255, v)) / 255;
  out[0] = c(r);
  out[1] = c(g);
  out[2] = c(bl);
  return out;
}

/**
 * Limiting visual magnitude for the sky brightness.
 * Sun above -1 deg: no stars (-Infinity). -1..-18 deg: ramps 0.5 -> 6.0 with a
 * smoothstep. Full moon subtracts 1.5 mag.
 */
export function limitingMagnitude(sunElDeg, moonBright = 0) {
  if (sunElDeg > SUN_NONE_DEG) return -Infinity;
  const t = clamp01((SUN_NONE_DEG - sunElDeg) / (SUN_NONE_DEG - SUN_FULL_DEG));
  const s = t * t * (3 - 2 * t);
  return MAG_FAINT + (MAG_DEEP - MAG_FAINT) * s - MOON_LOSS_MAG * clamp01(moonBright);
}

/** Parse a stars.bin ArrayBuffer into {data: Float32Array, count}. */
export function starDataFromBuffer(buffer) {
  const data = new Float32Array(buffer);
  if (data.length % 4 !== 0 || buffer.byteLength % BYTES_PER_STAR !== 0) {
    throw new Error(`stars.bin: unexpected size ${buffer.byteLength}`);
  }
  return { data, count: data.length / 4 };
}

/**
 * Fetch the baked catalogue. Browser only: Node callers read the file with fs
 * and pass the buffer to starDataFromBuffer().
 */
export async function loadStars(url = './media/stars.bin') {
  if (typeof fetch !== 'function') {
    throw new Error('loadStars needs fetch(); in Node use starDataFromBuffer(fs.readFileSync(path))');
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`stars: HTTP ${res.status} for ${url}`);
  return starDataFromBuffer(await res.arrayBuffer());
}

// Horizon-from-equatorial rotation for a given LST and latitude (row-major).
// x = E, y = U, z = -N with
//   E = -sinL*X + cosL*Y
//   U = sinφ*Z + cosφ*(cosL*X + sinL*Y)
//   N = cosφ*Z - sinφ*(cosL*X + sinL*Y)
// where (X, Y, Z) is the equatorial unit vector and L = LST.
function horizonRotation(lstDeg, latDeg, out) {
  const L = lstDeg * DEG;
  const p = latDeg * DEG;
  const sL = Math.sin(L);
  const cL = Math.cos(L);
  const sp = Math.sin(p);
  const cp = Math.cos(p);
  out[0] = -sL; out[1] = cL;      out[2] = 0;
  out[3] = cp * cL; out[4] = cp * sL; out[5] = sp;
  out[6] = sp * cL; out[7] = sp * sL; out[8] = -cp;
  return out;
}

const SHADER_VERT = /* glsl */`
  uniform float uSunEl;
  uniform float uMoonBright;
  uniform float uOvercast;
  uniform float uTime;
  uniform float uRadius;
  uniform float uPixelRatio;
  attribute float aVmag;
  attribute float aPhase;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;

  float limitingMag(float sunEl) {
    float t = clamp((-1.0 - sunEl) / 17.0, 0.0, 1.0);
    float s = t * t * (3.0 - 2.0 * t);
    return 0.5 + 5.5 * s - 1.5 * uMoonBright;
  }

  void main() {
    // position is the equatorial unit vector; the object's quaternion rotates
    // it into the horizon frame, so mat3(modelMatrix) * position is the
    // world-oriented direction (unit length).
    vec3 dir = mat3(modelMatrix) * position;
    float altDeg = degrees(asin(clamp(dir.y, -1.0, 1.0)));

    float mag = limitingMag(uSunEl) - aVmag;
    float sunFade = 1.0 - smoothstep(-1.5, -1.0, uSunEl);
    float extinction = smoothstep(0.0, 8.0, altDeg);
    float nearHorizon = 1.0 - smoothstep(4.0, 20.0, altDeg);
    float twinkle = 1.0 + 0.25 * nearHorizon * sin(uTime * (1.5 + 2.0 * aPhase) + aPhase * 60.0);

    vAlpha = smoothstep(0.0, 1.0, mag) * sunFade * extinction * (1.0 - uOvercast) * twinkle;
    vColor = aColor;

    float size = clamp(1.0 + (2.5 - aVmag) * 0.5, 1.0, 3.5);
    gl_PointSize = size * uPixelRatio;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position * uRadius, 1.0);
    // Pin to the far plane (as the sky dome does): stars only show where no
    // terrain or building was drawn, so hills and towns still hide them.
    gl_Position.z = gl_Position.w;
  }
`;

const SHADER_FRAG = /* glsl */`
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float disc = 1.0 - smoothstep(0.35, 1.0, d);
    float a = vAlpha * disc;
    if (a <= 0.001) discard;
    gl_FragColor = vec4(vColor, a);
  }
`;

export class StarField {
  /**
   * @param {object} THREE  the three module (passed in so this file stays Node-safe)
   * @param {{data: Float32Array, count?: number, radius?: number, pixelRatio?: number}} opts
   */
  constructor(THREE, { data, count, radius = 9000, pixelRatio = 1 }) {
    this.THREE = THREE;
    const n = count ?? data.length / 4;
    this.count = n;

    const pos = new Float32Array(n * 3);
    const mag = new Float32Array(n);
    const col = new Float32Array(n * 3);
    const phase = new Float32Array(n);
    const rgb = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const ra = data[i * 4] * DEG;
      const dec = data[i * 4 + 1] * DEG;
      const cd = Math.cos(dec);
      pos[i * 3] = cd * Math.cos(ra);
      pos[i * 3 + 1] = cd * Math.sin(ra);
      pos[i * 3 + 2] = Math.sin(dec);
      mag[i] = data[i * 4 + 2];
      bvToRgb(data[i * 4 + 3], rgb);
      col[i * 3] = rgb[0];
      col[i * 3 + 1] = rgb[1];
      col[i * 3 + 2] = rgb[2];
      phase[i] = (i * 0.61803398875) % 1;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('aVmag', new THREE.BufferAttribute(mag, 1));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));

    this.uniforms = {
      uSunEl: { value: -90 },
      uMoonBright: { value: 0 },
      uOvercast: { value: 0 },
      uTime: { value: 0 },
      uRadius: { value: radius },
      uPixelRatio: { value: pixelRatio },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: SHADER_VERT,
      fragmentShader: SHADER_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth,
      fog: false,
      toneMapped: false,
      blending: THREE.AdditiveBlending,
    });

    this.object3D = new THREE.Points(geometry, this.material);
    this.object3D.frustumCulled = false;
    this.object3D.visible = false;
    this.object3D.name = 'StarField';
    // Transparent list, drawn before clouds and other effects so they blend over the stars.
    this.object3D.renderOrder = -10;

    this._rot = new Array(9);
    this._m4 = new THREE.Matrix4();
  }

  /**
   * Per-frame update.
   * @param {Date} dateUTC
   * @param {number} latDeg observer latitude
   * @param {number} lonDeg observer longitude (east positive)
   * @param {number} sunElevationDeg
   * @param {{x:number,y:number,z:number}} cameraPosition sky is centred here
   * @param {{overcast?: number, moonBright?: number}} [cond]
   */
  update(dateUTC, latDeg, lonDeg, sunElevationDeg, cameraPosition, cond = {}) {
    const u = this.uniforms;
    u.uSunEl.value = sunElevationDeg;
    u.uOvercast.value = clamp01(cond.overcast ?? u.uOvercast.value);
    u.uMoonBright.value = clamp01(cond.moonBright ?? u.uMoonBright.value);
    // Free Cam freeze pins twinkle time (fixedTime, seconds) so frozen
    // captures are reproducible; null = wall clock.
    u.uTime.value = Number.isFinite(this.fixedTime)
      ? this.fixedTime
      : (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;

    this.object3D.visible = sunElevationDeg < SUN_NONE_DEG;
    if (!this.object3D.visible) return;

    const lst = localSiderealDeg(dateUTC, lonDeg);
    const r = horizonRotation(lst, latDeg, this._rot);
    this._m4.set(
      r[0], r[1], r[2], 0,
      r[3], r[4], r[5], 0,
      r[6], r[7], r[8], 0,
      0, 0, 0, 1,
    );
    this.object3D.quaternion.setFromRotationMatrix(this._m4);
    this.object3D.position.set(cameraPosition.x, cameraPosition.y, cameraPosition.z);
  }

  /** Overcast 0..1 and full-moon brightness 0..1 without a full update. */
  setConditions({ overcast, moonBright } = {}) {
    if (overcast !== undefined) this.uniforms.uOvercast.value = clamp01(overcast);
    if (moonBright !== undefined) this.uniforms.uMoonBright.value = clamp01(moonBright);
  }

  dispose() {
    this.object3D.geometry.dispose();
    this.material.dispose();
  }
}
