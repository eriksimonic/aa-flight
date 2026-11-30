// Free Cam "T" overlay: a small HH:MM + YYYY-MM-DD form. Enter applies, Esc
// cancels. Every keydown and keyup inside the panel stops propagation, so the
// game's window-level handlers (src/main.js onKey / onKeyUp) and the Input
// class never see typing.
import { formatHourClock } from '../sim/time.js';

export class ClockEntry {
  /**
   * @param {object} o
   * @param {HTMLElement} o.root         #clock-entry panel
   * @param {HTMLInputElement} o.timeInput
   * @param {HTMLInputElement} o.dateInput
   * @param {HTMLElement} o.errorEl
   * @param {() => {hour:number, dateString:string}} o.getClock
   * @param {({time:string, date:string}) => {ok:boolean, field?:string}} o.onApply
   * @param {() => void} [o.onOpen]
   * @param {() => void} [o.onClose]
   */
  constructor(o) {
    this.root = o.root;
    this.timeInput = o.timeInput;
    this.dateInput = o.dateInput;
    this.errorEl = o.errorEl;
    this.getClock = o.getClock;
    this.onApply = o.onApply;
    this.onOpen = o.onOpen || (() => {});
    this.onClose = o.onClose || (() => {});
    this.isOpen = false;

    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onSubmit = this._onSubmit.bind(this);
    this.root.addEventListener('keydown', this._onKeyDown);
    this.root.addEventListener('keyup', this._onKeyUp);
    this.root.addEventListener('submit', this._onSubmit);
  }

  /** Prefill from the current sim clock and show the panel. */
  open() {
    if (this.isOpen) return;
    const c = this.getClock();
    this.timeInput.value = formatHourClock(c.hour);
    this.dateInput.value = c.dateString;
    this._showError('');
    this.root.classList.remove('hidden');
    this.isOpen = true;
    this.onOpen();
    this.timeInput.focus();
    this.timeInput.select();
  }

  /** Hide the panel without applying. */
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.add('hidden');
    this.timeInput.blur();
    this.dateInput.blur();
    this.onClose();
  }

  /** Try to apply the typed values. Stays open with a message when invalid. */
  apply() {
    const r = this.onApply({
      time: this.timeInput.value,
      date: this.dateInput.value,
    });
    if (!r || !r.ok) {
      const field = r && r.field;
      this._showError(field === 'date'
        ? 'DATE INVALID · USE YYYY-MM-DD (REAL DAY)'
        : 'TIME INVALID · USE HH:MM (00:00-23:59)');
      (field === 'date' ? this.dateInput : this.timeInput).focus();
      return false;
    }
    this.close();
    return true;
  }

  _showError(text) {
    if (this.errorEl) this.errorEl.textContent = text;
  }

  _onKeyDown(e) {
    // Keep every key inside the panel: game bindings must not fire while typing.
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      this.apply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    }
  }

  _onKeyUp(e) {
    e.stopPropagation();
  }

  _onSubmit(e) {
    e.preventDefault();
    this.apply();
  }
}
