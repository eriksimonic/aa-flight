// Precise sim clock entry for Free Cam ("T" overlay). Pure logic, no DOM, so
// Node tests can import it directly.
//
// Accepts "H:MM" / "HH:MM" (24 h, minute precision) and an optional
// "YYYY-MM-DD" date. Validation runs before anything is written, so a bad
// date never leaves the clock half-applied.
import { formatHourClock, parseDateString } from './time.js';

/** Parse "6:5", "06:05", "23:59". Returns {hour, minute} or null. "24:00" is rejected. */
export function parseClockEntry(text) {
  const m = /^\s*(\d{1,2})\s*:\s*(\d{1,2})\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** Parse "YYYY-MM-DD" (surrounding whitespace ok). Returns {y, m, d} or null. */
export function parseDateEntry(text) {
  return parseDateString(String(text ?? '').trim());
}

/**
 * Validate and apply a clock entry to a TimeSystem (src/sim/time.js).
 * `time` is required; `date` is optional (empty = keep the current date).
 * Returns {ok: true, clock, date} or {ok: false, field: 'time' | 'date'}.
 * Nothing is written unless both fields are valid.
 */
export function applyClockEntry(time, { time: timeText, date: dateText } = {}) {
  const parsed = parseClockEntry(timeText);
  if (!parsed) return { ok: false, field: 'time' };
  const hasDate = String(dateText ?? '').trim() !== '';
  if (hasDate && !parseDateEntry(dateText)) return { ok: false, field: 'date' };
  // Whole minutes divided by 60: formatHourClock's 1e-6 h guard keeps the
  // display on the exact minute after the float round-trip.
  time.setHour((parsed.hour * 60 + parsed.minute) / 60);
  if (hasDate) time.setDateString(String(dateText).trim());
  return { ok: true, clock: time.clock, date: time.dateString };
}

/** Free Cam time slider: one value per whole minute of the day, 0 = 00:00 … 1439 = 23:59. */
export const SLIDER_MAX = 1439;

/** Clamp and round a slider value (number or string) to whole minutes 0..1439. Non-numbers give 0. */
export function sliderValueToMinutes(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 0;
  return Math.min(SLIDER_MAX, Math.max(0, n));
}

/** Slider value to absolute hour (minute / 60). Exact for every whole minute. */
export function sliderValueToHour(v) {
  return sliderValueToMinutes(v) / 60;
}

/**
 * Hour of day to the slider value. Floors like formatHourClock (with the same
 * 1e-6 h guard), so the thumb sits on the minute the readout shows.
 */
export function hourToSliderValue(hour) {
  const h = Number(hour);
  if (!Number.isFinite(h)) return 0;
  const wrapped = ((h % 24) + 24) % 24;
  return Math.min(SLIDER_MAX, Math.floor(wrapped * 60 + 1e-6));
}

/**
 * Always-visible readout: "HH:MM · YYYY-MM-DD", plus "· ×N" while the clock
 * runs faster than real time (scale != 1) and "· PAUSED" when stopped.
 */
export function formatClockReadout(time) {
  let out = formatHourClock(time.hour) + ' · ' + time.dateString;
  if (time.paused) out += ' · PAUSED';
  else if (time.scale !== 1) out += ' · ×' + time.scale;
  return out;
}
