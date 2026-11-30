// Free Cam sim time panel, shown directly above the Free Cam bar. Mouse-first:
// slider (1-minute steps, live while dragging), HH:MM field, date with ±1 day,
// pause/play, rate buttons and NOW. It reads and writes the shared TimeSystem
// directly; there is no copy of clock state here.
//
// Clock behaviour: the clock runs at the selected rate and the slider follows
// it. Holding the slider (pointer down on it) pauses the clock while the thumb
// is moved; release restores the previous pause state and rate.
import { CONFIG } from '../config.js';
import { formatHourClock, parseDateString } from '../sim/time.js';
import {
  applyClockEntry, hourToSliderValue, sliderValueToHour,
} from '../sim/clock_entry.js';

/** Rate buttons shown in the panel (×1 is real time, like flight). */
export const FREECAM_RATES = [1, 60, 600, 3600];

export class FreeCamTimePanel {
  /**
   * @param {object} o
   * @param {HTMLElement} o.root  #freecam-time
   * @param {import('../sim/time.js').TimeSystem} o.time
   * @param {{suspended: boolean}} o.input  core Input; text fields set `suspended`
   * @param {() => number} [o.getFps]  live frame rate (the app's smoothed fps counter)
   */
  constructor({ root, time, input, getFps = null }) {
    this.root = root;
    this.time = time;
    this.input = input;
    this.getFps = getFps;
    this._fpsAt = 0;            // performance.now() of the last FPS text update
    this.visible = false;
    this.held = false;          // slider drag in progress: clock paused
    this._resumePaused = false; // pause state to restore when the drag ends
    this._raf = 0;
    this._tick = this._tick.bind(this);

    const q = (id) => root.querySelector('#' + id);
    this.readout = q('ft-readout');
    this.slider = q('ft-slider');
    this.timeEl = q('ft-time');
    this.dateEl = q('ft-date');
    this.pauseBtn = q('ft-pause');
    this.ratesEl = q('ft-rates');
    this.statusEl = q('ft-status');
    this.fpsEl = q('ft-fps');
    this._rateBtns = FREECAM_RATES.map((rate) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '×' + rate;
      b.dataset.rate = String(rate);
      b.title = rate === 1
        ? '×1 = sim rate, same as flight (24 h in 25 min)'
        : '×' + rate + ' = multiple of the sim rate';
      b.setAttribute('aria-label', 'Clock rate ×' + rate + ' of sim rate');
      this.ratesEl.appendChild(b);
      return b;
    });
    this._bind(q);
    this.render();
  }

  _bind(q) {
    // Mouse on the panel never reaches the canvas or the look handler: the
    // canvas owns pointer lock, and a DOM click here cannot re-capture it.
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.root.addEventListener('mousedown', (e) => e.stopPropagation());
    // Keys typed into a field must not reach game bindings (main.js window keydown).
    this.root.addEventListener('keydown', (e) => this._onKeyDown(e));

    // Hold the clock while the thumb is dragged; any pointer release ends it,
    // even when the pointer has left the slider.
    this.slider.addEventListener('pointerdown', () => this._beginHold());
    this._onWindowPointerUp = () => this._endHold();
    window.addEventListener('pointerup', this._onWindowPointerUp);
    window.addEventListener('pointercancel', this._onWindowPointerUp);
    this.slider.addEventListener('change', () => this._endHold());
    this.slider.addEventListener('input', () => {
      this.time.setHour(sliderValueToHour(this.slider.value));
      this.render();
    });

    this.timeEl.addEventListener('keydown', (e) => {
      if (e.code === 'Enter') { e.preventDefault(); this._commitTime(); this.timeEl.blur(); }
    });
    this.timeEl.addEventListener('input', () => this.timeEl.classList.remove('invalid'));

    this.dateEl.addEventListener('change', () => {
      const parsed = parseDateString(this.dateEl.value);
      if (parsed) this.time.setDateString(this.dateEl.value);
      this.render();
    });

    this._onFieldFocus = (e) => {
      if (e.target === this.timeEl || e.target === this.dateEl) this.input.suspended = true;
    };
    this._onFieldBlur = (e) => {
      if (e.target === this.timeEl) this._commitTime();
      if (e.target === this.timeEl || e.target === this.dateEl) {
        this.input.suspended = false;
        this.render();
      }
    };
    this.root.addEventListener('focusin', this._onFieldFocus);
    this.root.addEventListener('focusout', this._onFieldBlur);

    q('ft-date-prev').addEventListener('click', () => this._shiftDay(-1));
    q('ft-date-next').addEventListener('click', () => this._shiftDay(1));
    this.pauseBtn.addEventListener('click', () => {
      this.time.paused = !this.time.paused;
      this.render();
    });
    this._rateBtns.forEach((b) => b.addEventListener('click', () => {
      // Picking a rate also resumes a paused clock.
      this.time.setScaleIndex(CONFIG.time.scales.indexOf(Number(b.dataset.rate)));
      this.time.paused = false;
      this.render();
    }));
    q('ft-now').addEventListener('click', () => this._setNow());
  }

  /** Show or hide the panel together with the Free Cam bar (see MenuUI.showFreeCamBar). */
  setVisible(on) {
    on = !!on;
    if (on === this.visible) return;
    this.visible = on;
    this.root.classList.toggle('hidden', !on);
    cancelAnimationFrame(this._raf);
    this._raf = 0;
    if (on) {
      this.render();
      this._raf = requestAnimationFrame(this._tick);
    } else {
      this._endHold();
      if (this.root.contains(document.activeElement)) document.activeElement.blur();
      this.input.suspended = false;
    }
  }

  /** Pointer down on the slider: pause the clock until the drag ends. */
  _beginHold() {
    if (this.held) return;
    this.held = true;
    this._resumePaused = this.time.paused;
    this.time.paused = true;
    this.render();
  }

  /** Pointer released: restore the pause state from before the drag. */
  _endHold() {
    if (!this.held) return;
    this.held = false;
    this.time.paused = this._resumePaused;
    // Blur so the focused range input does not swallow WASD (core Input ignores INPUT targets).
    this.slider.blur();
    this.render();
  }

  _tick(now) {
    if (!this.visible) return;
    this.render();
    this._renderFps(now);
    this._raf = requestAnimationFrame(this._tick);
  }

  /** FPS text, refreshed twice a second so it stays readable and cheap. */
  _renderFps(now) {
    if (!this.getFps || !this.fpsEl) return;
    if (now - this._fpsAt < 500) return;
    this._fpsAt = now;
    const txt = 'FPS ' + Math.round(this.getFps());
    if (this.fpsEl.textContent !== txt) this.fpsEl.textContent = txt;
  }

  _onKeyDown(e) {
    const t = e.target;
    const inField = t === this.timeEl || t === this.dateEl;
    if (!inField) return; // slider and buttons keep normal keyboard behaviour
    // Stop here: the window keydown handler must not see typed keys.
    e.stopPropagation();
    if (e.code === 'Escape') {
      e.preventDefault();
      if (t === this.timeEl) this.render(); // discard the typed text
      t.blur();
    }
  }

  /** Apply the HH:MM field. Invalid text is marked and left for the user to fix. */
  _commitTime() {
    const r = applyClockEntry(this.time, { time: this.timeEl.value });
    this.timeEl.classList.toggle('invalid', !r.ok);
    if (r.ok) this.timeEl.value = r.clock;
    this.render();
  }

  _shiftDay(n) {
    this.time.addDays(n); // keeps the time of day
    this.render();
  }

  /** NOW: browser-local wall clock and date (same source as the default date). */
  _setNow() {
    const d = new Date();
    this.time.setHour(d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600);
    this.time.setDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
    this.render();
  }

  /** Copy TimeSystem state into the controls. Skips anything the user is editing. */
  render() {
    const t = this.time;
    // While the slider is held the clock is paused by the panel; show the real state.
    const paused = this.held ? this._resumePaused : t.paused;
    const hhmm = formatHourClock(t.hour);
    if (this.readout.textContent !== hhmm) this.readout.textContent = hhmm;
    if (!this.held) {
      const sv = String(hourToSliderValue(t.hour));
      if (this.slider.value !== sv) this.slider.value = sv;
    }
    if (document.activeElement !== this.timeEl && this.timeEl.value !== hhmm) {
      this.timeEl.value = hhmm;
      this.timeEl.classList.remove('invalid');
    }
    if (document.activeElement !== this.dateEl && this.dateEl.value !== t.dateString) {
      this.dateEl.value = t.dateString;
    }
    this.pauseBtn.textContent = paused ? '▶ PLAY' : '❚❚ PAUSE';
    this.pauseBtn.classList.toggle('on', paused);
    this.pauseBtn.setAttribute('aria-pressed', String(paused));
    this._rateBtns.forEach((b) => {
      const on = !paused && t.scale === Number(b.dataset.rate);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    let status;
    if (this.held) status = 'HELD · DRAG';
    else if (paused) status = 'PAUSED';
    else status = 'RUNNING ×' + t.scale;
    if (this.statusEl.textContent !== status) this.statusEl.textContent = status;
  }
}
