// Sun and moon ephemerides for the simulator clock.
//
// Pure math, no THREE and no DOM, so Node tests can import it directly.
//   - Sun: NOAA solar position (equation of time + declination, refraction).
//   - Moon: low-precision lunar theory after Schlyter / Meeus ch.47 (~0.5 deg).
//   - Day events: NOAA sunrise / sunset with the -0.833 deg solar disc + refraction.
//
// Conventions: latitude/longitude in degrees (east positive). Azimuth is degrees
// clockwise from true north. Elevation is degrees above the horizon.
// `toWorldDir` maps az/el into the sim's world axes (+X east, +Y up, +Z south).

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Fallback origin used when a theatre does not declare its own (Ajdovscina). */
export const DEFAULT_GEO = Object.freeze({ lat: 45.8878, lon: 13.8869 });

const norm360 = (a) => ((a % 360) + 360) % 360;
const norm1440 = (m) => ((m % 1440) + 1440) % 1440;
const sind = (a) => Math.sin(a * RAD);
const cosd = (a) => Math.cos(a * RAD);
const tand = (a) => Math.tan(a * RAD);
const asind = (x) => Math.asin(Math.max(-1, Math.min(1, x))) * DEG;
const acosd = (x) => Math.acos(Math.max(-1, Math.min(1, x))) * DEG;
const atan2d = (y, x) => Math.atan2(y, x) * DEG;

const MS_PER_DAY = 86400000;
const JD_UNIX_EPOCH = 2440587.5;

/** Julian day number of a JS Date (UTC based). */
export function julianDay(date) {
  return date.getTime() / MS_PER_DAY + JD_UNIX_EPOCH;
}

/** Minutes since UTC midnight, 0 <= m < 1440. */
function utcMinutesOfDay(date) {
  return (((date.getTime() / 60000) % 1440) + 1440) % 1440;
}

/**
 * Atmospheric refraction in degrees for a true geometric altitude (Meeus /
 * NOAA form). Near the horizon this lifts the apparent sun by ~0.57 deg.
 */
export function refractionDeg(elevDeg) {
  const h = elevDeg;
  if (h > 85) return 0;
  if (h < -20) return 0;
  if (h > 5) {
    const t = tand(h);
    return (58.1 / t - 0.07 / (t * t * t) + 0.000086 / (t ** 5)) / 3600;
  }
  if (h > -0.575) {
    return (1735 + h * (-518.2 + h * (103.4 + h * (-12.79 + h * 0.711)))) / 3600;
  }
  return (-20.772 / tand(h)) / 3600;
}

/** Solve Kepler's equation (radians) by Newton iteration. */
function keplerE(Mrad, e) {
  let E = Mrad + e * Math.sin(Mrad) * (1 + e * Math.cos(Mrad));
  for (let k = 0; k < 4; k++) {
    E -= (E - e * Math.sin(E) - Mrad) / (1 - e * Math.cos(E));
  }
  return E;
}

/**
 * NOAA solar core at Julian day `jd`: declination, apparent longitude, the
 * obliquity, and the equation of time in minutes.
 */
function sunCore(jd) {
  const T = (jd - 2451545) / 36525;
  const L0 = norm360(280.46646 + T * (36000.76983 + T * 0.0003032));
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sind(M) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + sind(2 * M) * (0.019993 - 0.000101 * T)
    + sind(3 * M) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const appLong = trueLong - 0.00569 - 0.00478 * sind(omega);
  const seconds = 21.448 - T * (46.815 + T * (0.00059 - T * 0.001813));
  const obliq0 = 23 + (26 + seconds / 60) / 60;
  const obliq = obliq0 + 0.00256 * cosd(omega);
  const decl = asind(sind(obliq) * sind(appLong));
  const y = tand(obliq / 2) ** 2;
  const L0r = L0 * RAD;
  const Mr = M * RAD;
  const eqRad = y * Math.sin(2 * L0r)
    - 2 * e * Math.sin(Mr)
    + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r)
    - 0.5 * y * y * Math.sin(4 * L0r)
    - 1.25 * e * e * Math.sin(2 * Mr);
  return { decl, appLong, obliq, eqTime: 4 * eqRad * DEG };
}

/**
 * Sun position for an instant and place.
 * @returns {{azimuthDeg:number, elevationDeg:number}} elevation includes refraction.
 */
export function sunPosition(dateUTC, latDeg, lonDeg) {
  const jd = julianDay(dateUTC);
  const s = sunCore(jd);
  const trueSolarTime = norm1440(utcMinutesOfDay(dateUTC) + s.eqTime + 4 * lonDeg);
  const ha = trueSolarTime / 4 - 180;
  const sinLat = sind(latDeg);
  const cosLat = cosd(latDeg);
  const elevTrue = asind(sinLat * sind(s.decl) + cosLat * cosd(s.decl) * cosd(ha));
  const elevationDeg = elevTrue + refractionDeg(elevTrue);
  const azS = atan2d(sind(ha), cosd(ha) * sinLat - tand(s.decl) * cosLat);
  return { azimuthDeg: norm360(azS + 180), elevationDeg };
}

/** Greenwich mean sidereal time in degrees for a Julian day. */
function gmstDeg(jd) {
  return norm360(280.46061837 + 360.98564736629 * (jd - 2451545));
}

/**
 * Geocentric moon and sun ecliptic data (Schlyter's low-precision theory).
 * Angles in degrees, distance in Earth radii.
 */
function moonCore(jd) {
  const d = jd - 2451543.5;
  const N = norm360(125.1228 - 0.0529538083 * d);
  const inc = 5.1454;
  const w = norm360(318.0634 + 0.1643573223 * d);
  const a = 60.2666;
  const e = 0.054900;
  const M = norm360(115.3654 + 13.0649929509 * d);

  // Sun (Schlyter): ecliptic longitude and mean anomaly.
  const Ms = norm360(356.0470 + 0.9856002585 * d);
  const ws = norm360(282.9404 + 4.70935e-5 * d);
  const es = 0.016709 - 1.151e-9 * d;
  const Es = keplerE(Ms * RAD, es) * DEG;
  const xs = cosd(Es) - es;
  const ys = Math.sqrt(1 - es * es) * sind(Es);
  const lonSun = norm360(atan2d(ys, xs) + ws);

  const Lm = norm360(M + w + N);
  const Dm = norm360(Lm - (Ms + ws));
  const F = norm360(Lm - N);

  const Er = keplerE(M * RAD, e);
  const xv = a * (Math.cos(Er) - e);
  const yv = a * Math.sqrt(1 - e * e) * Math.sin(Er);
  const v = atan2d(yv, xv);
  let r = Math.sqrt(xv * xv + yv * yv);

  const vw = v + w;
  const xh = r * (cosd(vw) * cosd(N) - sind(vw) * sind(N) * cosd(inc));
  const yh = r * (cosd(vw) * sind(N) + sind(vw) * cosd(N) * cosd(inc));
  const zh = r * sind(vw) * sind(inc);
  let lon = atan2d(yh, xh);
  let lat = atan2d(zh, Math.sqrt(xh * xh + yh * yh));

  lon += -1.274 * sind(M - 2 * Dm) + 0.658 * sind(2 * Dm) - 0.186 * sind(Ms)
    - 0.059 * sind(2 * M - 2 * Dm) - 0.057 * sind(M - 2 * Dm + Ms)
    + 0.053 * sind(M + 2 * Dm) + 0.046 * sind(2 * Dm - Ms) + 0.041 * sind(M - Ms)
    - 0.035 * sind(Dm) - 0.031 * sind(M + Ms) - 0.015 * sind(2 * F - 2 * Dm)
    + 0.011 * sind(M - 4 * Dm);
  lat += -0.173 * sind(F - 2 * Dm) - 0.055 * sind(M - F - 2 * Dm)
    - 0.046 * sind(M + F - 2 * Dm) + 0.033 * sind(F + 2 * Dm) + 0.017 * sind(2 * M + F);
  r += -0.58 * cosd(M - 2 * Dm) - 0.46 * cosd(2 * Dm);

  // Ecliptic -> equatorial.
  const ecl = 23.4393 - 3.563e-7 * d;
  const xg = r * cosd(lon) * cosd(lat);
  const yg = r * sind(lon) * cosd(lat);
  const zg = r * sind(lat);
  const xe = xg;
  const ye = yg * cosd(ecl) - zg * sind(ecl);
  const ze = yg * sind(ecl) + zg * cosd(ecl);
  const ra = norm360(atan2d(ye, xe));
  const dec = atan2d(ze, Math.sqrt(xe * xe + ye * ye));

  return { lon, lat, r, ra, dec, lonSun };
}

/**
 * Moon position for an instant and place (topocentric, parallax and refraction
 * applied). Accuracy is about 0.5 deg in direction.
 * @returns {{azimuthDeg:number, elevationDeg:number, distanceKm:number}}
 */
export function moonPosition(dateUTC, latDeg, lonDeg) {
  const jd = julianDay(dateUTC);
  const m = moonCore(jd);
  const lst = norm360(gmstDeg(jd) + lonDeg);
  const ha = norm360(lst - m.ra);
  const sinLat = sind(latDeg);
  const cosLat = cosd(latDeg);
  const elevGeo = asind(sinLat * sind(m.dec) + cosLat * cosd(m.dec) * cosd(ha));
  // Parallax lowers the moon as seen from the surface (asin(1/r) of Earth radii).
  const parallax = asind(1 / m.r);
  const elevTopo = elevGeo - parallax * cosd(elevGeo);
  const elevationDeg = elevTopo + refractionDeg(elevTopo);
  const azS = atan2d(sind(ha), cosd(ha) * sinLat - tand(m.dec) * cosLat);
  return {
    azimuthDeg: norm360(azS + 180),
    elevationDeg,
    distanceKm: m.r * 6378.14,
  };
}

/**
 * Lunar phase and bright-limb orientation.
 * fraction: illuminated share of the disc, 0..1.
 * phase: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter.
 * brightLimbAngleRad: position angle of the sunward limb, measured from
 * celestial north through east (radians, -PI..PI].
 */
export function moonIllumination(dateUTC) {
  const jd = julianDay(dateUTC);
  const m = moonCore(jd);
  const dLon = norm360(m.lon - m.lonSun);
  const cosPsi = cosd(m.lat) * cosd(dLon);
  const fraction = Math.min(1, Math.max(0, (1 - cosPsi) / 2));
  const phase = dLon / 360;

  // Sun equatorial coordinates from the NOAA core (apparent longitude).
  const s = sunCore(jd);
  const sunRa = atan2d(Math.cos(s.obliq * RAD) * sind(s.appLong), cosd(s.appLong));
  const sunDec = s.decl;
  const dRa = (sunRa - m.ra) * RAD;
  const ds = sunDec * RAD;
  const dm = m.dec * RAD;
  const brightLimbAngleRad = Math.atan2(
    Math.cos(ds) * Math.sin(dRa),
    Math.sin(ds) * Math.cos(dm) - Math.cos(ds) * Math.sin(dm) * Math.cos(dRa),
  );
  return { fraction, phase, brightLimbAngleRad };
}

/**
 * Sunrise, sunset and solar noon for a calendar date at a place, as local
 * decimal hours (0..24). Sunrise/sunset use the -0.833 deg apparent horizon.
 *
 * @param {string} dateLocal  "YYYY-MM-DD" (the local calendar date)
 * @param {number} latDeg
 * @param {number} lonDeg
 * @param {number} [tz]       fixed UTC offset in hours. Omit for Central European
 *                            time (CET/CEST, EU DST rules).
 * @returns {{sunrise:number|null, sunset:number|null, solarNoon:number}}
 *          sunrise/sunset are null on polar day or polar night.
 */
export function sunTimes(dateLocal, latDeg, lonDeg, tz) {
  const [y, m, d] = parseYmd(dateLocal);
  const dayMs = Date.UTC(y, m - 1, d);
  const dayJd = dayMs / MS_PER_DAY + JD_UNIX_EPOCH;

  // Solar noon in UTC minutes; re-evaluate the equation of time at that time.
  let noonMin = 720 - 4 * lonDeg;
  let core = sunCore(dayJd + noonMin / 1440);
  for (let k = 0; k < 2; k++) {
    noonMin = 720 - 4 * lonDeg - core.eqTime;
    core = sunCore(dayJd + noonMin / 1440);
  }

  const cosHa = (sind(-0.833) - sind(latDeg) * sind(core.decl))
    / (cosd(latDeg) * cosd(core.decl));
  const offset = Number.isFinite(tz)
    ? tz
    : centralEuropeOffsetHours(new Date(dayMs + noonMin * 60000));
  const toLocal = (utcMinutes) => norm24(utcMinutes / 60 + offset);

  const solarNoon = toLocal(noonMin);
  if (!(cosHa >= -1 && cosHa <= 1)) {
    return { sunrise: null, sunset: null, solarNoon };
  }
  const halfDayMin = 4 * acosd(cosHa);
  return {
    sunrise: toLocal(noonMin - halfDayMin),
    sunset: toLocal(noonMin + halfDayMin),
    solarNoon,
  };
}

/**
 * Hour presets relative to a day's sun events (local decimal hours). Values
 * are clamped into [0, 23.99] so the pill never wraps past midnight.
 */
export function dayPresets(times) {
  const clampH = (h) => Math.min(23.99, Math.max(0, h));
  const sr = Number.isFinite(times?.sunrise) ? times.sunrise : 6;
  const ss = Number.isFinite(times?.sunset) ? times.sunset : 18;
  const noon = Number.isFinite(times?.solarNoon) ? times.solarNoon : 12;
  return {
    dawn: clampH(sr - 0.25),
    morning: clampH(sr + 2),
    afternoon: clampH(noon + 2.5),
    golden: clampH(ss - 0.7),
    dusk: clampH(ss + 0.35),
    night: clampH(ss + 4),
  };
}

/** "☀ 07:12–16:23  ☾ 63%" style one-line summary for the menu and inspector. */
export function formatDayLabel(times, moonFraction) {
  const hm = (h) => {
    if (!Number.isFinite(h)) return '--:--';
    const t = Math.floor(norm24(h) * 60 + 1e-6) % 1440;
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  };
  const sun = times?.sunrise == null || times?.sunset == null
    ? (times?.sunrise == null && times?.sunset == null ? 'POLAR' : hm(times.sunrise) + '–' + hm(times.sunset))
    : hm(times.sunrise) + '–' + hm(times.sunset);
  const moon = Number.isFinite(moonFraction) ? Math.round(moonFraction * 100) + '%' : '--%';
  return '☀ ' + sun + '  ☾ ' + moon;
}

/**
 * Local clock time on a calendar date to a UTC epoch in milliseconds, using
 * Central European time (CET/CEST).
 */
export function localClockToMs(y, m, d, hour) {
  const base = Date.UTC(y, m - 1, d) + hour * 3600000;
  const off1 = centralEuropeOffsetHours(new Date(base - 3600000));
  const off2 = centralEuropeOffsetHours(new Date(base - off1 * 3600000));
  return base - off2 * 3600000;
}

/**
 * Central European offset from UTC for an instant: 2 (CEST) or 1 (CET).
 * DST runs from the last Sunday of March to the last Sunday of October, both
 * switching at 01:00 UTC.
 */
export function centralEuropeOffsetHours(dateUTC) {
  const t = dateUTC.getTime();
  const Y = dateUTC.getUTCFullYear();
  const lastSunday = (monthIdx) => {
    const last = new Date(Date.UTC(Y, monthIdx + 1, 0));
    return last.getUTCDate() - last.getUTCDay();
  };
  const start = Date.UTC(Y, 2, lastSunday(2), 1);
  const end = Date.UTC(Y, 9, lastSunday(9), 1);
  return t >= start && t < end ? 2 : 1;
}

/**
 * Unit world direction toward a body (sim axes: +X east, +Y up, +Z south).
 * Azimuth is clockwise from north, so north maps to -Z.
 */
export function toWorldDir(azimuthDeg, elevationDeg, out = { x: 0, y: 0, z: 0 }) {
  const az = azimuthDeg * RAD;
  const el = elevationDeg * RAD;
  const c = Math.cos(el);
  out.x = c * Math.sin(az);
  out.y = Math.sin(el);
  out.z = -c * Math.cos(az);
  return out;
}

function norm24(h) {
  return ((h % 24) + 24) % 24;
}

/** "YYYY-MM-DD" to [y, m, d]; throws on a malformed string. */
export function parseYmd(s) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!match) throw new Error('date must be YYYY-MM-DD: ' + s);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
