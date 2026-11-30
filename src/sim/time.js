// Simulated clock and time acceleration.
import { CONFIG } from '../config.js';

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

export class TimeSystem {
  constructor() {
    this.hour = CONFIG.time.startHour;
    this.scaleIndex = CONFIG.time.scaleIndex;
    this.dayLengthSeconds = CONFIG.time.dayLengthSeconds;
    this.paused = false;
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

  setHour(h) {
    this.hour = ((h % 24) + 24) % 24;
  }

  addHours(d) {
    this.setHour(this.hour + d);
  }

  update(dt) {
    if (this.paused) return;
    // 24h per dayLengthSeconds at ×1
    this.hour += dt * (24 / this.dayLengthSeconds) * this.scale;
    this.hour = ((this.hour % 24) + 24) % 24;
  }

  get clock() {
    return formatHourClock(this.hour);
  }

  get phase() {
    const h = this.hour;
    if (h < 5) return 'NIGHT';
    if (h < 7.5) return 'DAWN';
    if (h < 11) return 'MORNING';
    if (h < 14) return 'MIDDAY';
    if (h < 18) return 'AFTERNOON';
    if (h < 20.5) return 'DUSK';
    return 'NIGHT';
  }
}