import { dayPartHours, formatHourClock, parseDateString } from '../sim/time.js';
import { CONFIG, THEATERS } from '../config.js';
import { ToastStack } from './toasts.js';
import { mountTexLabPanel } from './texlab_panel.js';
import {
  DEFAULT_GEO, formatDayLabel, localClockToMs, moonIllumination, sunTimes,
} from '../sim/astro.js';
import {
  DEFAULT_LOADOUT, LOADOUT_OPTIONS, LOADOUT_PRESETS, matchPreset, normalizeLoadout,
} from '../aircraft/loadout.js';
import { AIRCRAFT, DEFAULT_AIRCRAFT, aircraftById, stepAircraft } from '../aircraft/registry.js';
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

// Missions offered in the menu dropdown. The engine keeps sead/strike (MISSIONS).
const MENU_MISSIONS = ['free', 'cap', 'soca_run', 'nanos_sead', 'adriatic_cap'];

// ARMAMENT panel rows: [loadout key, row label]. Choices come from LOADOUT_OPTIONS.
const LOADOUT_STORES = [
  ['aim9', 'AIM-9X'],
  ['mk82', 'MK-82'],
  ['bffg', 'BFFG-9000'],
  ['tanks', 'EXT TANKS'],
];

/** 1280 -> "1,280" (no locale dependence, so the menu reads the same everywhere). */
function thousands(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const CONTROL_GROUPS = [
  {
    title: 'FLIGHT',
    cls: 'flt',
    items: [
      [['W', 'S'], 'Pitch down / up'],
      [['A', 'D'], 'Roll left / right'],
      [['Q', 'E'], 'Rudder / steer'],
      [['⇧', 'CTRL'], 'Throttle + / −'],
      [['↑', '↓'], 'Throttle (alt)'],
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
      [['P', 'ESC'], 'Pause'],
      [['H', '?'], 'Show / hide this list'],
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
  const groups = CONTROL_GROUPS.map((g) => `
    <div class="cm-group">
      <div class="cm-head cm-${g.cls}">${g.title}</div>
      <div class="cm-list">${g.items.map(([keys, label]) =>
        `<div class="cm-item"><span class="cm-keys">${keys.map((k) => `<kbd class="k-${g.cls}">${k}</kbd>`).join('')}</span><span class="cm-lbl">${label}</span></div>`
      ).join('')}</div>
    </div>
  `).join('');

  el.innerHTML = `<div class="cm-groups">${groups}</div>`;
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

    // One control reference, shown on request (H or ? / CONTROLS button).
    renderControlMap(this.$('help-map'));

    // Feature 33: Vipava Valley golden hour is the default showcase.
    this.mission = 'free';
    // Vipava is the only theater the menu offers (temperate/desert stay in the engine).
    this.theater = 'vipava';
    this.weather = 'few';
    this.wind = 'auto';
    this.quality = 'medium';
    this.hour = 17.6;
    // Local calendar date driving the sun and moon. CONFIG.time.date wins over today.
    this.date = parseDateString(CONFIG.time.date) ? CONFIG.time.date : todayYmdString();

    this._bindSelect('opt-mission', (v) => { this.mission = v; this.cb.onMission?.(v); });
    this._bindPills('opt-weather', (v) => { this.weather = v; this.cb.onWeather?.(v); });
    this._bindSelect('opt-wind', (v) => { this.wind = v; this.cb.onWind?.(v); });
    this._bindSelect('opt-quality', (v) => { this.quality = v; this.cb.onQuality?.(v); });
    this._bindSelect('opt-time', (v, sel) => {
      if (v === 'custom') return; // the CUSTOM entry only mirrors the slider
      // Day-relative presets (data-p) follow the sun for the chosen date and place.
      const opt = sel.selectedOptions?.[0];
      const h = opt?.dataset.p ? this._presetHour(opt.dataset.p) : parseFloat(v);
      if (!Number.isFinite(h)) return;
      this.hour = h;
      this._syncTimeSlider(h);
      this.cb.onTime?.(h);
    });
    this._bindTimeSlider();
    this._bindDateRow();

    // I-C42 / I-C39: ARMAMENT panel (default CLEAN) and plane selector (one aircraft today).
    this.loadout = { ...DEFAULT_LOADOUT };
    this.plane = DEFAULT_AIRCRAFT;
    this._buildLoadoutPanel();
    this._bindPlaneStage();
    this._paintLoadout();
    this._paintPlane();

    this.$('start-btn').addEventListener('click', () => this.cb.onStart?.());
    this.$('resume-btn').addEventListener('click', () => this.cb.onResume?.());
    this.$('respawn-btn').addEventListener('click', () => this.cb.onRespawn?.());
    this.$('menu-btn').addEventListener('click', () => this.cb.onMenu?.());
    this.$('controls-btn')?.addEventListener('click', () => this.showHelp());
    this.$('pause-controls-btn')?.addEventListener('click', () => this.showHelp());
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

  /** One <select> per setting: `cb(value, selectEl)` runs on every change. */
  _bindSelect(id, cb) {
    const sel = this.$(id);
    if (!sel) return;
    sel.addEventListener('change', () => cb(sel.value, sel));
  }

  /** Builds the store selects (LOADOUT_OPTIONS) and preset pills (LOADOUT_PRESETS) and wires them. */
  _buildLoadoutPanel() {
    const rows = this.$('opt-loadout-rows');
    if (rows) {
      rows.innerHTML = LOADOUT_STORES.map(([key, label]) => `
        <div class="option-row">
          <label class="option-label" for="opt-lo-${key}">${label}</label>
          <select id="opt-lo-${key}" class="sel">
            ${LOADOUT_OPTIONS[key].map((o) => `<option value="${o.v}">${o.label}</option>`).join('')}
          </select>
        </div>`).join('');
    }
    const presets = this.$('opt-loadout-preset');
    if (presets) {
      presets.innerHTML = Object.entries(LOADOUT_PRESETS)
        .map(([id, p]) => `<button type="button" data-v="${id}">${p.label}</button>`).join('');
    }
    this._bindPills('opt-loadout-preset', (v) => this._applyPreset(v));
    for (const [key] of LOADOUT_STORES) {
      this._bindSelect(`opt-lo-${key}`, () => this._commitLoadout(this._readLoadoutSelects()));
    }
  }

  /** Reads the four store selects into a loadout object (not yet normalised). */
  _readLoadoutSelects() {
    const count = (key) => Number(this.$(`opt-lo-${key}`)?.value);
    return {
      aim9: count('aim9'),
      mk82: count('mk82'),
      bffg: count('bffg'),
      tanks: this.$('opt-lo-tanks')?.value === 'true',
    };
  }

  _applyPreset(id) {
    const p = LOADOUT_PRESETS[id];
    if (p) this._commitLoadout(p.loadout);
  }

  /** Store a new loadout, repaint the panel and tell the app (App.setLoadout via main.js). */
  _commitLoadout(lo) {
    this.loadout = normalizeLoadout(lo);
    this._paintLoadout();
    this.cb.onLoadout?.(normalizeLoadout(this.loadout));
  }

  /** Paint this.loadout onto the selects and the preset highlight; CUSTOM tag when no preset matches. */
  _paintLoadout() {
    const lo = this.loadout;
    for (const [key] of LOADOUT_STORES) {
      const sel = this.$(`opt-lo-${key}`);
      if (sel) sel.value = String(lo[key]);
    }
    const preset = matchPreset(lo);
    for (const b of this.$('opt-loadout-preset')?.querySelectorAll('button') || []) {
      b.classList.toggle('on', b.dataset.v === preset);
    }
    const tag = this.$('opt-loadout-custom');
    if (tag) tag.hidden = preset !== null;
  }

  /** Show a loadout without firing onLoadout (boot restore, bridge). */
  setLoadout(lo) {
    this.loadout = normalizeLoadout(lo);
    this._paintLoadout();
  }

  /** Plane selector arrows and ◀ ▶ keys. Fires onPlane only when the choice changes. */
  stepPlane(dir) {
    const next = stepAircraft(this.plane, dir);
    if (next === this.plane) return; // one aircraft: nothing to step to
    this.plane = next;
    this._paintPlane();
    this.cb.onPlane?.(next);
  }

  /** Show a plane without firing onPlane (boot restore, hangar). */
  setPlane(id) {
    this.plane = aircraftById(id).id;
    this._paintPlane();
  }

  _bindPlaneStage() {
    this.$('plane-prev')?.addEventListener('click', () => this.stepPlane(-1));
    this.$('plane-next')?.addEventListener('click', () => this.stepPlane(1));
  }

  /** Paint the selector text from the registry entry; arrows dim while the ring has one aircraft. */
  _paintPlane() {
    const a = aircraftById(this.plane);
    const setText = (id, text) => { const el = this.$(id); if (el) el.textContent = text; };
    setText('plane-name', a.label);
    setText('plane-fullname', a.name);
    setText('plane-role', a.role);
    setText('plane-meta', [
      `MACH ${a.stats.maxMach.toFixed(1)}`,
      `${thousands(a.stats.ceilingFt)} FT`,
      `${thousands(a.stats.thrustLbf)} LBF`,
    ].join(' · '));
    const idle = AIRCRAFT.length < 2;
    for (const id of ['plane-prev', 'plane-next']) {
      const b = this.$(id);
      if (!b) continue;
      b.classList.toggle('is-idle', idle);
      b.setAttribute('aria-disabled', idle ? 'true' : 'false');
      b.title = idle ? 'More aircraft coming' : '';
    }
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
    const active = this.$('opt-time')?.selectedOptions?.[0];
    if (!active?.dataset.p) return;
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
      this._setPill('opt-time', h, true); // a matching preset, else CUSTOM hh:mm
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

  /**
   * Feature 41: paint a stored choice onto one pill group. Values that do not
   * match a button (an old or hand-edited localStorage record) leave the menu
   * untouched instead of blanking the highlight.
   */
  _setPill(id, value, isFloat = false) {
    const root = this.$(id);
    if (!root) return;
    if (root.tagName === 'SELECT') {
      this._setSelect(root, value, isFloat);
      return;
    }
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
   * Paint a <select> to `value`. For the time select (isFloat) an hour that
   * matches no preset reveals the CUSTOM hh:mm entry; other misses are ignored.
   */
  _setSelect(sel, value, isFloat = false) {
    const custom = sel.querySelector('option[value="custom"]');
    const hit = [...sel.options].find((o) => o.value !== 'custom' && (isFloat
      ? Math.abs(parseFloat(o.value) - Number(value)) < 0.05
      : o.value === String(value)));
    if (custom) custom.hidden = !!hit;
    if (hit) {
      sel.value = hit.value;
    } else if (custom && Number.isFinite(Number(value))) {
      custom.textContent = 'CUSTOM ' + formatHourClock(Number(value));
      custom.hidden = false;
      sel.value = 'custom';
    }
  }

  /**
   * Feature 41: re-apply sticky settings to the live UI state and its pills so
   * a reload keeps the player's quality, theater, mission, weather, wind and
   * time of day exactly as they left them.
   */
  applySettings(s = {}) {
    if (!s || typeof s !== 'object') return;
    if (typeof s.mission === 'string') {
      // Missions not offered on the menu (sead, strike) fall back to free flight.
      const m = MENU_MISSIONS.includes(s.mission) ? s.mission : 'free';
      this.mission = m;
      this._setPill('opt-mission', m);
    }
    if (typeof s.theater === 'string') {
      // Vipava is the only theater on the menu: saved temperate/desert fall back here.
      this.theater = 'vipava';
      this._setPill('opt-theater', 'vipava'); // fixed line, nothing to repaint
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

  showHelp() {
    this.help.classList.remove('hidden');
  }

  helpOpen() {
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