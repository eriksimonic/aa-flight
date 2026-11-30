import { dayPartHours, formatHourClock, parseDateString } from '../sim/time.js';
import { CONFIG, THEATERS } from '../config.js';
import { ToastStack } from './toasts.js';
import { mountTexLabPanel } from './texlab_panel.js';
import {
  DEFAULT_GEO, formatDayLabel, localClockToMs, moonIllumination, sunTimes,
} from '../sim/astro.js';
// Visual keyboard + categorized reference control map shared by Menu and ESC Pause.

/** "YYYY-MM-DD" from a {y, m, d} triple. */
export function ymdString({ y, m, d }) {
  return String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

/** Today's local calendar date as "YYYY-MM-DD". */
export function todayYmdString() {
  const now = new Date();
  return ymdString({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() });
}

/** Shift a "YYYY-MM-DD" string by whole days. Returns the input when malformed. */
export function shiftYmd(s, days) {
  const p = parseDateString(s);
  if (!p) return s;
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return ymdString({ y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() });
}

const KEY_ROWS = [
  [
    { k: '1', s: 'GUN', c: 'cbt' },
    { k: '2', s: 'AIM9', c: 'cbt' },
    { k: '3', s: 'MK82', c: 'cbt' },
    { k: '4', s: 'BFFG', c: 'cbt' },
    { k: '[', s: '-1H', c: 'wld' },
    { k: ']', s: '+1H', c: 'wld' },
  ],
  [
    { k: 'TAB', s: 'WPN', c: 'cbt', w: 1.4 },
    { k: 'Q', s: 'YAW', c: 'flt' },
    { k: 'W', s: 'DWN', c: 'flt' },
    { k: 'E', s: 'YAW', c: 'flt' },
    { k: 'R', s: 'RST', c: 'sys' },
    { k: 'T', s: 'TIM', c: 'wld' },
    { k: 'Y', s: 'WX', c: 'wld' },
    { k: 'U', s: 'WND', c: 'wld' },
    { k: 'O', s: 'ZM', c: 'sys' },
  ],
  [
    { k: 'A', s: 'ROL', c: 'flt' },
    { k: 'S', s: 'UP', c: 'flt' },
    { k: 'D', s: 'ROL', c: 'flt' },
    { k: 'F', s: 'FLP', c: 'flt' },
    { k: 'G', s: 'GER', c: 'flt' },
    { k: 'H', s: 'HLP', c: 'sys' },
    { k: 'J', s: 'EJC', c: 'cbt' },
    { k: 'K', s: 'MAP', c: 'sys' },
    { k: 'L', s: 'WNG', c: 'sys' },
  ],
  [
    { k: '⇧', s: 'THR+', c: 'flt', w: 1.5 },
    { k: 'Z', s: 'AP', c: 'sys' },
    { k: 'X', s: 'FLR', c: 'cbt' },
    { k: 'C', s: 'CAM', c: 'wld' },
    { k: 'V', s: 'VIEW', c: 'wld' },
    { k: 'I', s: 'PLANE', c: 'wld' },
    { k: 'B', s: 'BRK', c: 'flt' },
    { k: 'N', s: 'NVG', c: 'cbt' },
    { k: 'M', s: 'MUT', c: 'sys' },
  ],
  [
    { k: 'CTRL', s: 'THR-', c: 'flt', w: 1.6 },
    { k: 'SPACE', s: 'FIRE WEAPON', c: 'cbt', w: 4.2 },
    { k: 'F5', s: 'WPN CAM', c: 'wld', w: 1.5 },
    { k: 'F6', s: 'PHOTO', c: 'wld', w: 1.3 },
    { k: 'F7', s: 'FREE', c: 'wld', w: 1.3 },
    { k: 'ESC', s: 'PAUSE', c: 'sys', w: 1.4 },
  ],
];

const CONTROL_GROUPS = [
  {
    title: 'FLIGHT',
    cls: 'flt',
    items: [
      [['W', 'S'], 'Pitch down / up'],
      [['A', 'D'], 'Roll left / right'],
      [['Q', 'E'], 'Rudder / steer'],
      [['⇧', 'CTRL'], 'Throttle + / −'],
      [['G', 'F'], 'Gear / Flaps'],
      [['B'], 'Brakes / airbrake'],
    ],
  },
  {
    title: 'COMBAT',
    cls: 'cbt',
    items: [
      [['SPC'], 'Fire weapon'],
      [['TAB'], 'Cycle weapon'],
      [['1', '2', '3', '4'], 'GUN / AIM-9 / MK-82 / BFFG'],
      [['X'], 'Deploy flares'],
      [['N'], 'NVG night vision'],
      [['J'], 'ACES II eject'],
    ],
  },
  {
    title: 'SYSTEMS',
    cls: 'sys',
    items: [
      [['Z'], 'Autopilot mode'],
      [['K', 'O'], 'Kneeboard / zoom'],
      [['L'], 'Toggle wingman'],
      [['R'], 'Reset to runway'],
      [['M'], 'Mute audio'],
    ],
  },
  {
    title: 'VIEW & WORLD',
    cls: 'wld',
    items: [
      [['V'], 'Cockpit view'],
      [['C'], 'Camera cycle / flyby'],
      [['I'], 'Cycle: hide FX → hide plane + FX → normal (external view)'],
      [['ALT+←↑↓→'], 'Pan camera'],
      [['ALT++', 'ALT+−'], 'Camera distance'],
      [['Y', 'U'], 'Weather / wind'],
      [['T'], 'Time scale'],
      [['[', ']'], 'Time − / + 1h'],
      [['F5'], 'Weapon follow-cam'],
      [['F6'], 'Photo mode / PNG'],
      [['CTRL+F'], 'Free cam & big map (M)'],
      [['F2', 'F4'], 'Replay / replay speed'],
      [['F1', 'F3'], 'Hide UI / Perf'],
    ],
  },
];

function renderControlMap(el) {
  if (!el) return;
  const kbdRows = KEY_ROWS.map((row) =>
    `<div class="kb-row">${row.map((key) => {
      const style = key.w ? ` style="flex:${key.w}"` : '';
      return `<div class="kb-cap kb-${key.c}"${style}><b>${key.k}</b><i>${key.s}</i></div>`;
    }).join('')}</div>`
  ).join('');

  const legend = `
    <div class="kb-legend">
      <span class="leg-flt"><i></i>FLIGHT</span>
      <span class="leg-cbt"><i></i>COMBAT</span>
      <span class="leg-sys"><i></i>SYSTEMS</span>
      <span class="leg-wld"><i></i>VIEW/WORLD</span>
    </div>
  `;

  const groups = CONTROL_GROUPS.map((g) => `
    <div class="cm-group">
      <div class="cm-head cm-${g.cls}">${g.title}</div>
      <div class="cm-list">${g.items.map(([keys, label]) =>
        `<div class="cm-item"><span class="cm-keys">${keys.map((k) => `<kbd class="k-${g.cls}">${k}</kbd>`).join('')}</span><span class="cm-lbl">${label}</span></div>`
      ).join('')}</div>
    </div>
  `).join('');

  el.innerHTML = `<div class="kb-board">${kbdRows}</div>${legend}<div class="cm-groups">${groups}</div>`;
}

// DOM UI: boot, menu, pause, help, crash, toasts, ATC strip.
export class UI {
  constructor(callbacks = {}) {
    this.cb = callbacks;
    this.$ = (id) => document.getElementById(id);
    this.boot = this.$('boot');
    this.bootBar = this.$('boot-bar');
    this.bootStatus = this.$('boot-status');
    this.menu = this.$('menu');
    this.pause = this.$('pause');
    this.help = this.$('help');
    this.crash = this.$('crash');
    this.toastEl = this.$('toast');
    this.debugEl = this.$('debug');
    this.atcEl = this.$('atc');
    this.pauseStats = this.$('pause-stats');
    this.crashReason = this.$('crash-reason');
    this.crashSub = this.$('crash-sub');

    renderControlMap(this.$('menu-control-map'));
    renderControlMap(this.$('pause-control-map'));

    // Feature 33: Vipava Valley golden hour is the default showcase.
    this.mission = 'free';
    this.theater = 'vipava';
    this.weather = 'few';
    this.wind = 'auto';
    this.quality = 'medium';
    this.hour = 17.6;
    // Local calendar date driving the sun and moon. CONFIG.time.date wins over today.
    this.date = parseDateString(CONFIG.time.date) ? CONFIG.time.date : todayYmdString();

    this._bindPills('opt-mission', (v) => { this.mission = v; this.cb.onMission?.(v); });
    this._bindPills('opt-theater', (v) => {
      this.theater = v;
      this.cb.onTheater?.(v);
      this._refreshDayInfo();
    });
    this._bindPills('opt-weather', (v) => { this.weather = v; this.cb.onWeather?.(v); });
    this._bindPills('opt-wind', (v) => { this.wind = v; this.cb.onWind?.(v); });
    this._bindPills('opt-quality', (v) => { this.quality = v; this.cb.onQuality?.(v); });
    this._bindPills('opt-time', (v, b) => {
      // Day-relative pills (data-p) follow the sun for the chosen date and place.
      const h = b?.dataset.p ? this._presetHour(b.dataset.p) : parseFloat(v);
      if (!Number.isFinite(h)) return;
      this.hour = h;
      this._syncTimeSlider(h);
      this.cb.onTime?.(h);
    });
    this._bindTimeSlider();
    this._bindDateRow();

    this.$('start-btn').addEventListener('click', () => this.cb.onStart?.());
    this.$('resume-btn').addEventListener('click', () => this.cb.onResume?.());
    this.$('respawn-btn').addEventListener('click', () => this.cb.onRespawn?.());
    this.$('menu-btn').addEventListener('click', () => this.cb.onMenu?.());
    this.$('help-close').addEventListener('click', () => this.hideHelp());
    this.$('crash-reset').addEventListener('click', () => this.cb.onRespawn?.());

    // Feature 33: floating Photo Mode bar (hidden unless Photo Mode is active).
    this.photoBar = this.$('photo-bar');
    this.photoSave = this.$('photo-save');
    this.photoExit = this.$('photo-exit');
    this.photoSave?.addEventListener('click', () => this.cb.onPhotoSave?.());
    this.photoExit?.addEventListener('click', () => this.cb.onPhotoExit?.());

    this.freeCamBar = this.$('freecam-bar');
    this.freeCamInfo = this.$('freecam-info');
    this.freeCamClock = this.$('freecam-clock');
    this.freeCamMap = this.$('freecam-map');
    this.freeCamSpawn = this.$('freecam-spawn');
    this.freeCamExit = this.$('freecam-exit');
    this.freeCamMap?.addEventListener('click', () => this.cb.onFreeCamMap?.());
    this.freeCamSpawn?.addEventListener('click', () => this.cb.onFreeCamSpawn?.());
    this.freeCamExit?.addEventListener('click', () => this.cb.onFreeCamExit?.());
    this.texLabPanel = mountTexLabPanel(this.freeCamBar);

    this.toasts = new ToastStack(this.toastEl);
    this._atcTimer = 0;
  }

  _bindPills(id, cb) {
    const root = this.$(id);
    if (!root) return;
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      for (const x of root.querySelectorAll('button')) x.classList.remove('on');
      b.classList.add('on');
      cb(b.dataset.v, b);
    });
  }

  /** Place for ephemerides: the chosen theatre's origin, else the Vipava default. */
  _geo() {
    const t = THEATERS[this.theater];
    return Number.isFinite(t?.lat) && Number.isFinite(t?.lon)
      ? { lat: t.lat, lon: t.lon }
      : { lat: DEFAULT_GEO.lat, lon: DEFAULT_GEO.lon };
  }

  /** Sun-relative hour for a day-part key (dawn, morning, golden, ...) on the current date. */
  _presetHour(key) {
    const { lat, lon } = this._geo();
    return dayPartHours(this.date, lat, lon)[key];
  }

  /** Re-resolve the active day-relative pill after the date changes and push the new hour. */
  _reapplyActivePreset() {
    const active = this.$('opt-time')?.querySelector('button.on[data-p]');
    if (!active) return;
    const h = this._presetHour(active.dataset.p);
    if (!Number.isFinite(h)) return;
    this.hour = h;
    this._syncTimeSlider(h);
    this.cb.onTime?.(h);
  }

  /** Date row: ◀ and ▶ step one day, the picker sets any date. */
  _bindDateRow() {
    const input = this.$('opt-date');
    if (!input) return;
    const setDate = (s) => {
      if (!parseDateString(s)) return;
      this.date = s;
      input.value = s;
      this._refreshDayInfo();
      this._reapplyActivePreset();
      this.cb.onDate?.(s);
    };
    input.addEventListener('change', () => setDate(input.value));
    this.$('opt-date-prev')?.addEventListener('click', () => setDate(shiftYmd(this.date, -1)));
    this.$('opt-date-next')?.addEventListener('click', () => setDate(shiftYmd(this.date, 1)));
    this._refreshDayInfo();
  }

  /** Paint the sunrise–sunset and moon-illumination summary for the date and place. */
  _refreshDayInfo() {
    const info = this.$('opt-date-info');
    const input = this.$('opt-date');
    if (input && input.value !== this.date) input.value = this.date;
    if (!info) return;
    const { lat, lon } = this._geo();
    const p = parseDateString(this.date);
    if (!p) return;
    const times = sunTimes(this.date, lat, lon);
    const moon = moonIllumination(new Date(localClockToMs(p.y, p.m, p.d, 12)));
    info.textContent = formatDayLabel(times, moon.fraction);
  }

  /**
   * Fine time-of-day slider under the TIME pills (5-minute steps). Dragging
   * clears the pill highlight, sends onTime at most once per animation frame,
   * and drops focus on release so game keys are not swallowed by the slider.
   */
  _bindTimeSlider() {
    const input = this.$('opt-time-slider');
    if (!input) return;
    let pending = null;
    let raf = null;
    const flush = () => {
      if (raf != null) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        else clearTimeout(raf);
        raf = null;
      }
      if (pending == null) return;
      const h = pending;
      pending = null;
      this.cb.onTime?.(h);
    };
    input.addEventListener('input', () => {
      const h = Number(input.value);
      if (!Number.isFinite(h)) return;
      this.hour = h;
      this._clearPills('opt-time');
      this._setTimeLabel(h);
      pending = h;
      if (raf != null) return;
      const run = () => { raf = null; flush(); };
      raf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(run)
        : setTimeout(run, 16);
    });
    const release = () => {
      flush();
      input.blur();
    };
    input.addEventListener('change', release);
    input.addEventListener('pointerup', release);
  }

  /** Move the slider and its label to `h` (pill selection or stored settings). */
  _syncTimeSlider(h) {
    const input = this.$('opt-time-slider');
    if (!input || !Number.isFinite(h)) return;
    input.value = String(h);
    this._setTimeLabel(h);
  }

  _setTimeLabel(h) {
    const label = this.$('opt-time-val');
    if (label) label.textContent = formatHourClock(h);
  }

  _clearPills(id) {
    const root = this.$(id);
    if (!root) return;
    for (const b of root.querySelectorAll('button')) b.classList.remove('on');
  }

  /**
   * Feature 41: paint a stored choice onto one pill group. Values that do not
   * match a button (an old or hand-edited localStorage record) leave the menu
   * untouched instead of blanking the highlight.
   */
  _setPill(id, value, isFloat = false) {
    const root = this.$(id);
    if (!root) return;
    const buttons = root.querySelectorAll('button');
    let match = null;
    for (const b of buttons) {
      const hit = isFloat
        ? Math.abs(parseFloat(b.dataset.v) - Number(value)) < 0.05
        : b.dataset.v === String(value);
      if (hit) { match = b; break; }
    }
    if (!match) return;
    for (const b of buttons) b.classList.remove('on');
    match.classList.add('on');
  }

  /**
   * Feature 41: re-apply sticky settings to the live UI state and its pills so
   * a reload keeps the player's quality, theater, mission, weather, wind and
   * time of day exactly as they left them.
   */
  applySettings(s = {}) {
    if (!s || typeof s !== 'object') return;
    if (typeof s.mission === 'string') {
      this.mission = s.mission;
      this._setPill('opt-mission', s.mission);
    }
    if (typeof s.theater === 'string') {
      this.theater = s.theater;
      this._setPill('opt-theater', s.theater);
    }
    if (typeof s.weather === 'string') {
      this.weather = s.weather;
      this._setPill('opt-weather', s.weather);
    }
    if (typeof s.wind === 'string') {
      this.wind = s.wind;
      this._setPill('opt-wind', s.wind);
    }
    if (typeof s.quality === 'string') {
      this.quality = s.quality;
      this._setPill('opt-quality', s.quality);
    }
    if (Number.isFinite(s.hour)) {
      this.hour = s.hour;
      this._setPill('opt-time', s.hour, true);
      this._syncTimeSlider(s.hour);
    }
    if (typeof s.date === 'string' && parseDateString(s.date)) this.date = s.date;
    this._refreshDayInfo();
  }

  setBootProgress(p, text) {
    if (this.bootBar) this.bootBar.style.width = Math.round(p * 100) + '%';
    if (text && this.bootStatus) this.bootStatus.textContent = text;
  }

  hideBoot() {
    this.boot?.classList.add('hidden');
  }

  showMenu() {
    this.menu.classList.remove('hidden');
    this.pause.classList.add('hidden');
    this.crash.classList.add('hidden');
  }

  hideMenu() {
    this.menu.classList.add('hidden');
  }

  showPause(stats) {
    this.pause.classList.remove('hidden');
    if (stats) {
      this.pauseStats.innerHTML = stats;
    }
  }

  hidePause() {
    this.pause.classList.add('hidden');
  }

  toggleHelp() {
    this.help.classList.toggle('hidden');
    return !this.help.classList.contains('hidden');
  }

  hideHelp() {
    this.help.classList.add('hidden');
  }

  showCrash(reason) {
    this.crashReason.textContent = reason || 'IMPACT';
    this.crashSub.textContent = 'Airframe lost. Press R or reset to return to the runway.';
    this.crash.classList.remove('hidden');
  }

  hideCrash() {
    this.crash.classList.add('hidden');
  }

  /** Feature 33: show / hide the floating Photo Mode bar. */
  showPhotoBar(on) {
    if (!this.photoBar) return;
    this.photoBar.classList.toggle('hidden', !on);
  }

  /** Show / hide the floating Free Camera status bar (F7). */
  showFreeCamBar(on) {
    if (this.freeCamBar) this.freeCamBar.classList.toggle('hidden', !on);
    this.freeCamTime?.setVisible(on); // time panel rides above the bar
    if (!on) this.freeCamLayers?.setOpen(false); // layers panel closes with the bar
  }

  setFreeCamInfo(text) {
    if (this.freeCamInfo) this.freeCamInfo.textContent = text;
  }

  /** Always-visible sim clock readout in the Free Cam bar ("HH:MM · YYYY-MM-DD"). */
  setFreeCamClock(text) {
    if (this.freeCamClock && this.freeCamClock.textContent !== text) this.freeCamClock.textContent = text;
  }

  /**
   * Persistent small tag shown while the I-key "hide plane" state is active.
   * Empty text removes it. Built in JS (no index.html/CSS dependency).
   */
  setPlaneFxIndicator(text) {
    if (!text) {
      if (this.planeFxEl) this.planeFxEl.style.display = 'none';
      return;
    }
    if (!this.planeFxEl) {
      const el = document.createElement('div');
      el.id = 'plane-fx-indicator';
      el.setAttribute('aria-live', 'polite');
      el.style.cssText = [
        'position:fixed', 'top:64px', 'left:50%', 'transform:translateX(-50%)',
        'padding:3px 9px', 'border:1px solid rgba(255,190,80,.7)',
        'background:rgba(20,14,4,.6)', 'color:#ffbe50',
        'font:600 11px/1.2 ui-monospace,monospace', 'letter-spacing:.08em',
        'pointer-events:none', 'z-index:40', 'white-space:nowrap',
      ].join(';');
      document.body.appendChild(el);
      this.planeFxEl = el;
    }
    if (this.planeFxEl.textContent !== text) this.planeFxEl.textContent = text;
    this.planeFxEl.style.display = '';
  }

  /** Transient on-screen message; at most TOAST_MAX visible (see toasts.js). */
  toast(text, ms) {
    return this.toasts.push(text, { ms });
  }

  setATC(html) {
    if (!this.atcEl) return;
    if (html) {
      this.atcEl.innerHTML = html;
      this.atcEl.classList.remove('hidden');
    } else {
      this.atcEl.classList.add('hidden');
    }
  }

  setDebug(text, visible) {
    if (!this.debugEl) return;
    this.debugEl.textContent = text;
    this.debugEl.classList.toggle('hidden', !visible);
  }
}