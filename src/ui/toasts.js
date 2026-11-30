// Shared on-screen message queue for transient toasts (#toast in index.html).
//
// Rules:
//   - at most TOAST_MAX messages are active (not fading) at once; when a newer
//     one arrives, the oldest active one fades out over TOAST_FADE_MS;
//   - an identical text repeated while still active is collapsed into the
//     existing line ("TEXT ×N") and its lifetime is reset instead of stacking;
//   - non-sticky messages expire after their lifetime (default TOAST_LIFETIME_MS);
//     sticky messages stay until the cap evicts them or dismiss() is called.
//
// ToastQueue is pure logic (no DOM, no timers) so it runs under plain Node.
// ToastStack binds a queue to a DOM element; it only touches `document` when
// it is constructed with an element, so importing this module is Node-safe.

export const TOAST_MAX = 2;
export const TOAST_LIFETIME_MS = 3500;
export const TOAST_FADE_MS = 200;
const TICK_MS = 100;

export class ToastQueue {
  constructor({ max = TOAST_MAX, lifetimeMs = TOAST_LIFETIME_MS, fadeMs = TOAST_FADE_MS } = {}) {
    this.max = max;
    this.lifetimeMs = lifetimeMs;
    this.fadeMs = fadeMs;
    /** Live entries in insertion order (oldest first), including fading ones. */
    this.items = [];
    this._seq = 0;
  }

  /** Active = shown and not fading out. These are what count toward the cap. */
  get active() {
    return this.items.filter((it) => it.fadeAt === null);
  }

  /**
   * Queue a message. Returns the entry (existing one when collapsed), or null
   * for empty text.
   */
  push(text, { ms, sticky = false, now = 0 } = {}) {
    const msg = text == null ? '' : String(text);
    if (!msg) return null;
    const life = Number.isFinite(ms) && ms > 0 ? ms : this.lifetimeMs;

    const dup = this.items.find((it) => it.fadeAt === null && it.text === msg);
    if (dup) {
      dup.count += 1;
      dup.sticky = dup.sticky || !!sticky;
      dup.expiresAt = dup.sticky ? null : now + life;
      return dup;
    }

    const item = {
      id: ++this._seq,
      text: msg,
      count: 1,
      sticky: !!sticky,
      bornAt: now,
      expiresAt: sticky ? null : now + life,
      fadeAt: null,
    };
    this.items.push(item);

    const active = this.active;
    for (let i = 0; i < active.length - this.max; i++) this._fade(active[i], now);
    return item;
  }

  /** Start fading one entry out (no-op if already fading or unknown id). */
  dismiss(id, now = 0) {
    const it = this.items.find((x) => x.id === id);
    if (it && it.fadeAt === null) this._fade(it, now);
  }

  /** Expire timed-out entries and drop entries whose fade has finished. */
  tick(now) {
    for (const it of this.items) {
      if (it.fadeAt === null && it.expiresAt !== null && it.expiresAt <= now) this._fade(it, now);
    }
    this.items = this.items.filter((it) => it.fadeAt === null || it.fadeAt > now);
    return this.items;
  }

  clear() {
    this.items = [];
  }

  /** Display label: the text, with a ×N suffix once collapsed. */
  static label(it) {
    return it.count > 1 ? `${it.text} ×${it.count}` : it.text;
  }

  _fade(it, now) {
    it.fadeAt = now + this.fadeMs;
  }
}

/**
 * DOM binding: keeps `el`'s children in sync with a ToastQueue. Each entry is
 * one `.item` div; entries leaving the queue get the `.out` class first (CSS
 * fades them over TOAST_FADE_MS) and are removed once their fade has finished.
 */
export class ToastStack {
  constructor(el, { queue = new ToastQueue(), clock = () => Date.now() } = {}) {
    this.el = el;
    this.queue = queue;
    this.clock = clock;
    this._nodes = new Map();
    this._timer = null;
  }

  push(text, opts = {}) {
    const item = this.queue.push(text, { ...opts, now: this.clock() });
    this._sync();
    this._ensureTimer();
    return item;
  }

  dismiss(id) {
    this.queue.dismiss(id, this.clock());
    this._sync();
  }

  /** Advance expiry and fades; normally driven by the internal timer. */
  tick() {
    this.queue.tick(this.clock());
    this._sync();
    if (this.queue.items.length === 0) this._stopTimer();
  }

  _ensureTimer() {
    if (this._timer !== null || typeof setInterval !== 'function') return;
    this._timer = setInterval(() => this.tick(), TICK_MS);
  }

  _stopTimer() {
    if (this._timer === null) return;
    clearInterval(this._timer);
    this._timer = null;
  }

  _sync() {
    const el = this.el;
    if (!el) return;
    const items = this.queue.items;
    const live = new Set(items.map((it) => it.id));
    for (const [id, node] of this._nodes) {
      if (!live.has(id)) {
        node.remove();
        this._nodes.delete(id);
      }
    }
    for (const it of items) {
      let node = this._nodes.get(it.id);
      if (!node) {
        node = el.ownerDocument.createElement('div');
        node.className = 'item';
        el.appendChild(node);
        this._nodes.set(it.id, node);
      }
      const label = ToastQueue.label(it);
      if (node.textContent !== label) node.textContent = label;
      node.classList.toggle('out', it.fadeAt !== null);
    }
    el.classList.toggle('show', items.length > 0);
  }
}
