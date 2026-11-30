// Simulated clock and time acceleration.
//
// `hour` is local clock time (CET/CEST). `date` is the local calendar date.
// Together they give a UTC instant for the astronomy in astro.js. Hour wraps
// past 24 (or below 0) move the date by one day.
import { CONFIG } from '../config.js';
import { localClockToMs, sunPosition, sunTimes, dayPresets, DEFAULT_GEO } from './astro.js';

/**
 * Hour of day (0..24, fractional) as "HH:MM", truncated to the minute.
 * The 1e-6 h (~3.6 ms) guard stops float drift such as 10.99999999 from
 * showing as 10:59 after many 1-minute steps.
 */
export function formatHourClock(h) {
  const total = Math.floor(((Number(h) % 24) + 24) % 24 * 60 + 1e-6) % 1440;
  const hr = Math.floor(total / 60);
  const mn = total % 60;
  return String(hr).padStart(2, '0') + ':' + String(mn).padStart(2, '0');
}

/** Today's date in the local timezone of the browser / Node process. */
function todayLocal() {
  const now = new Date();
  return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
}

/** Parse "YYYY-MM-DD" into {y, m, d}, or null when malformed or impossible. */
export function parseDateString(s) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  return { y, m, d };
}

/**
 * Local clock hour (0..24) at which the sun's apparent elevation crosses
 * `targetDeg` on a calendar date, or null when it never crosses in the
 * requested direction that day. `rising` selects the morning crossing,
 * otherwise the evening one. Scans 5-minute steps, then bisects the first
 * bracketing interval.
 */
export function sunCrossingHour(dateLocal, lat, lon, targetDeg, rising) {
  const p = parseDateString(dateLocal);
  if (!p) return null;
  const elAt = (h) => sunPosition(new Date(localClockToMs(p.y, p.m, p.d, h)), lat, lon).elevationDeg - targetDeg;
  const STEP = 5 / 60;
  let prevH = 0;
  let prevF = elAt(0);
  for (let i = 1; i <= 288; i++) {
    const h = Math.min(24, i * STEP);
    const f = elAt(h);
    const crossed = rising ? (prevF < 0 && f >= 0) : (prevF >= 0 && f < 0);
    if (crossed) {
      let lo = prevH;
      let hi = h;
      let flo = prevF;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        const fm = elAt(mid);
        if ((fm < 0) === (flo < 0)) {
          lo = mid;
          flo = fm;
        } else {
          hi = mid;
        }
      }
      return (lo + hi) / 2;
    }
    prevH = h;
    prevF = f;
  }
  return null;
}

/**
 * Day-part clock presets resolved from the sun on a calendar date at a place
 * (local decimal hours, 0..23.99). Targets are apparent sun elevations:
 *   dawn    -4 deg rising      morning  +15 deg rising
 *   golden  +6 deg setting     dusk     -4 deg setting
 *   night   -25 deg setting, or solar midnight when the sun never gets that low
 *   afternoon  solar noon + 2.5 h (unchanged from the sunrise/sunset presets)
 * Where a crossing does not exist (polar day / night), the sunrise-based
 * presets from astro.js are used instead.
 */
export function dayPartHours(dateLocal, lat = DEFAULT_GEO.lat, lon = DEFAULT_GEO.lon) {
  const times = sunTimes(dateLocal, lat, lon);
  const fallback = dayPresets(times);
  const clampH = (h) => Math.min(23.99, Math.max(0, h));
  const pick = (h, fb) => (h === null ? fb : clampH(h));
  const cross = (target, rising) => sunCrossingHour(dateLocal, lat, lon, target, rising);
  let night = cross(-25, false);
  night = night === null ? (times.solarNoon + 12) % 24 : night;
  return {
    dawn: pick(cross(-4, true), fallback.dawn),
    morning: pick(cross(15, true), fallback.morning),
    afternoon: clampH(times.solarNoon + 2.5),
    golden: pick(cross(6, false), fallback.golden),
    dusk: pick(cross(-4, false), fallback.dusk),
    night: clampH(night),
  };
}

export class TimeSystem {
  constructor() {
    this.hour = CONFIG.time.startHour;
    this.scaleIndex = CONFIG.time.scaleIndex;
    this.dayLengthSeconds = CONFIG.time.dayLengthSeconds;
    this.paused = false;
    this.date = parseDateString(CONFIG.time.date) || todayLocal();
  }

  get scale() {
    return CONFIG.time.scales[this.scaleIndex];
  }

  get scaleLabel() {
    return '×' + this.scale;
  }

  setScaleIndex(i) {
    this.scaleIndex = (i + CONFIG.time.scales.length) % CONFIG.time.scales.length;
    return this.scale;
  }

  cycleScale() {
    return this.setScaleIndex(this.scaleIndex + 1);
  }

  /** Absolute hour of day. Does not change the date. */
  setHour(h) {
    this.hour = ((h % 24) + 24) % 24;
  }

  /** Set the local calendar date. Returns false (no change) when malformed. */
  setDate(y, m, d) {
    const ok = parseDateString(`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    if (!ok) return false;
    this.date = ok;
    return true;
  }

  /** Set the date from a "YYYY-MM-DD" string. Returns false when malformed. */
  setDateString(s) {
    const ok = parseDateString(s);
    if (!ok) return false;
    this.date = ok;
    return true;
  }

  /** Shift the calendar date by whole days (negative goes back). */
  addDays(n) {
    const t = Date.UTC(this.date.y, this.date.m - 1, this.date.d + Math.trunc(n));
    const dt = new Date(t);
    this.date = { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  }

  /** "YYYY-MM-DD" for the current calendar date. */
  get dateString() {
    const { y, m, d } = this.date;
    return String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  /**
   * UTC instant for the current date and local clock hour (CET/CEST).
   * Pass `out` (a Date) to reuse an allocation each frame.
   */
  dateUTC(out) {
    const ms = localClockToMs(this.date.y, this.date.m, this.date.d, this.hour);
    if (out) {
      out.setTime(ms);
      return out;
    }
    return new Date(ms);
  }

  /**
   * Move the clock to `raw` hours (any real number). Crossing midnight in
   * either direction steps the date by the number of whole days crossed.
   */
  _advanceTo(raw) {
    const days = Math.floor(raw / 24);
    if (days !== 0) this.addDays(days);
    this.hour = ((raw - days * 24) % 24 + 24) % 24;
  }

  /** Step the clock by `d` hours (fractional ok). Rolls the date at midnight. */
  addHours(d) {
    this._advanceTo(this.hour + d);
  }

  update(dt) {
    if (this.paused) return;
    // 24h per dayLengthSeconds at ×1
    this._advanceTo(this.hour + dt * (24 / this.dayLengthSeconds) * this.scale);
  }

  get clock() {
    return formatHourClock(this.hour);
  }

  /**
   * Day-part label from the sun's elevation at the current place, not the
   * clock hour. Geometry comes from the default origin, so it is only a
   * rough label when no theatre origin is set.
   */
  get phase() {
    const { lat, lon } = DEFAULT_GEO;
    const el = sunPosition(this.dateUTC(), lat, lon).elevationDeg;
    const rising = this.hour < sunTimes(this.dateString, lat, lon).solarNoon;
    if (el < -6) return 'NIGHT';
    if (el < 0) return rising ? 'DAWN' : 'DUSK';
    if (el < 20) return rising ? 'MORNING' : 'AFTERNOON';
    return 'MIDDAY';
  }
}
