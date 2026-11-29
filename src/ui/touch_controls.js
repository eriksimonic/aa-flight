// Mobile / touch control scheme (phones in landscape).
//
//   LEFT  zone  — throttle: drag up/down anywhere (relative, so touching never
//                 jumps the throttle). Bar on the left edge shows commanded and
//                 spooled thrust plus the afterburner band.
//   RIGHT zone  — floating stick: put the thumb down anywhere, drag to pitch /
//                 roll (expo curve for fine control near centre).
//   GYRO        — optional fine trim from tilting the phone (needs HTTPS on
//                 iOS). Calibrates the neutral pose when switched on.
//   Buttons     — small labelled buttons; each one simply dispatches the
//                 keyboard event the desktop binding uses, so every action
//                 goes through the exact same code path as the keyboard.
//
// Output: `input.touch.pitch / .roll` (merged in AppInputMethods.buildCommand)
// and `flight.targetThrottle` written directly while the throttle is dragged.
// Browser-only module: never imported by the headless Node tests.

const STORE_KEY = 'falcon.touch.v1';
const STICK_DEADZONE = 0.07;      // fraction of stick radius
const RUDDER_DEADZONE = 0.08;     // fraction of rudder half-travel
const AB_THRESHOLD = 0.89;        // flight.js: afterburner above this throttle
const MIL_DETENT = 0.87;          // full military power, just below the AB band
const GYRO_DEADZONE = 1.5;        // degrees
const GYRO_FULL = 22;             // degrees of tilt for full gyro authority
const GYRO_AUTHORITY = 0.5;       // gyro alone never exceeds ±50 % stick
const GYRO_SENS = [0.5, 1, 1.5, 2];

export function isTouchDevice() {
  if (typeof window === 'undefined') return false;
  try {
    const q = new URLSearchParams(window.location.search).get('touch');
    if (q === '1') return true;
    if (q === '0') return false;
  } catch { /* ignore */ }
  // Phones/tablets only: the PRIMARY pointer is a finger and nothing hovers.
  // Touchscreen laptops/desktops report a fine, hovering primary pointer (the
  // mouse/trackpad), so they keep the desktop experience. ?touch=1 forces it.
  return !!(window.matchMedia && window.matchMedia('(pointer: coarse) and (hover: none)').matches);
}

// Phone render tuning (touch devices only; desktop presets are untouched).
// The `low` preset keeps its name so every subsystem keyed on preset.name (LOD,
// traffic, road capacity, shadows, PostFX off) stays on its cheapest path. The
// fill-rate saved by trimming far trees / buildings / clouds is spent on
// resolution instead: on a 6" screen sharpness reads far better than density.
export const PHONE_FRAME_CAP_MS = 1000 / 30;  // 30 fps target: 2x frame budget, less thermal throttle
export const PHONE_DYN_MIN = 0.6;             // dyn-res floor (x pixelRatio 1.35 ≈ old low 0.8)
const PHONE_LOW = {
  pixelRatio: 1.35,
  clouds: 90,
  treeRadius: 2800,
  treeLimit: 2400,
  buildingRadius: 4200,
  buildingLimit: 4500,
};
export function tunePresetForPhone(q) {
  if (!q || q.name !== 'low') return q;
  return { ...q, ...PHONE_LOW };
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// Expo: gentle near centre, full authority at the rim.
const expo = (v) => Math.sign(v) * (0.35 * Math.abs(v) + 0.65 * v * v);
const DEG = 180 / Math.PI;

// Corners: the only always-visible buttons (declutter for small screens).
const TOP_LEFT = [
  { label: '❚❚', key: 'Escape', cls: 'tc-pause', title: 'Pause' },
];
const TOP_RIGHT = [
  { label: 'CAM', key: 'KeyC' },
  { label: '⋯', id: 'more', action: 'more', cls: 'tc-morebtn' },
];
// Landing cluster: only shown on the ground or low & slow.
const LANDING = [
  { label: 'GEAR', key: 'KeyG' },
  { label: 'FLAPS', key: 'KeyF' },
  { label: 'BRAKE', key: 'KeyB', hold: true },
];
const LANDING_AGL_M = 600;
const LANDING_SPEED_MS = 115;   // ~225 kt
const WPN_LABEL = { GUN: 'GUN', AIM9: 'AIM-9', MK82: 'MK-82', BFFG: 'BFFG' };

// "More" panel: everything else, grouped.
const MORE = [
  ['FLIGHT', [
    { label: 'GEAR', key: 'KeyG' },
    { label: 'FLAPS', key: 'KeyF' },
    { label: 'AP', key: 'KeyZ' },
    { label: 'AUTOPILOT MENU', key: 'KeyH', holdMs: 450 },
    { label: 'MAP', key: 'KeyK' },
    { label: 'RESET', key: 'KeyR' },
    { label: 'EJECT (HOLD)', key: 'KeyJ', longPress: 900, cls: 'tc-danger' },
    { label: 'WINGMAN', key: 'KeyL' },
  ]],
  ['WEAPONS', [
    { label: 'GUN', key: 'Digit1' },
    { label: 'AIM-9', key: 'Digit2' },
    { label: 'MK-82', key: 'Digit3' },
    { label: 'BFFG', key: 'Digit4' },
    { label: 'NVG', key: 'KeyN' },
  ]],
  ['WORLD', [
    { label: 'TIME −1H', key: 'BracketLeft' },
    { label: 'TIME +1H', key: 'BracketRight' },
    { label: 'TIME ×', key: 'KeyT' },
    { label: 'WEATHER', key: 'KeyY' },
    { label: 'WIND', key: 'KeyU' },
  ]],
  ['VIEW', [
    { label: 'VIEW', key: 'KeyV' },
    { label: 'HUD', key: 'F1' },
    { label: 'REPLAY', key: 'F2' },
    { label: 'WEAPON CAM', key: 'F5' },
    { label: 'PHOTO', key: 'F6' },
    { label: 'MUTE', key: 'KeyM' },
  ]],
  ['TOUCH', [
    { label: 'GYRO', id: 'gyro', action: 'gyro' },
    { label: 'FULLSCREEN', action: 'fullscreen' },
    { label: 'STICK: PULL=UP', id: 'invert', action: 'invert' },
    { label: 'GYRO CAL', action: 'gyrocal' },
    { label: 'GYRO SENS ×1', id: 'sens', action: 'sens' },
    { label: 'GYRO PITCH: ON', id: 'gpitch', action: 'gpitch' },
  ]],
];

export class TouchControls {
  constructor(app) {
    this.app = app;
    this.input = app.input;
    this.input.touch = this.input.touch || { pitch: 0, roll: 0, yaw: 0 };
    this.stick = { id: null, ox: 0, oy: 0, x: 0, y: 0, pitch: 0, roll: 0 };
    this.thr = { id: null };
    this.rud = { id: null, yaw: 0 };
    this.gyro = {
      on: false, listening: false, calib: null, needCal: false,
      roll: 0, pitch: 0, u: null,
    };
    this.settings = { invert: false, sens: 1, gyroPitch: true };
    this._loadSettings();
    this._held = new Map();   // pointerId -> {key, timer}
    this._onOrient = this._onOrient.bind(this);
    this._tick = this._tick.bind(this);
  }

  // ------------------------------------------------------------------ setup
  attach() {
    document.documentElement.classList.add('touch-device');
    const root = document.createElement('div');
    root.id = 'touch-ui';
    root.className = 'tc-off';
    root.innerHTML = `
      <div class="tc-zone tc-left" data-zone="thr">
        <div class="tc-hint">THROTTLE<br>SLIDE ↕</div>
      </div>
      <div class="tc-rudder">
        <div class="tc-rud-track"><i></i><div class="tc-rud-knob"></div></div>
        <div class="tc-rud-label">◀ RUDDER ▶</div>
      </div>
      <div class="tc-zone tc-right" data-zone="stick">
        <div class="tc-hint">STICK</div>
        <div class="tc-stick"><i class="tc-cross"></i><div class="tc-knob"></div></div>
      </div>
      <div class="tc-thr">
        <div class="tc-thr-track">
          <div class="tc-thr-ab"></div>
          <div class="tc-thr-fill"></div>
          <div class="tc-thr-spool"></div>
          <div class="tc-thr-knob"></div>
        </div>
        <div class="tc-thr-val">0%</div>
      </div>
      <div class="tc-corner tc-tl"></div>
      <div class="tc-corner tc-tr"></div>
      <div class="tc-weapons">
        <button class="tc-btn tc-fire" type="button">FIRE</button>
        <div class="tc-wrow">
          <button class="tc-btn tc-wpn" type="button">GUN</button>
          <button class="tc-btn tc-flr" type="button">FLR</button>
        </div>
        <div class="tc-landing"></div>
      </div>
      <div class="tc-gyro-ind hidden">GYRO</div>
      <div class="tc-more hidden"><div class="tc-more-inner"></div></div>
      <div class="tc-rotate">ROTATE PHONE TO LANDSCAPE</div>`;
    document.body.appendChild(root);
    this.root = root;
    this.el = {
      left: root.querySelector('.tc-left'),
      right: root.querySelector('.tc-right'),
      stick: root.querySelector('.tc-stick'),
      knob: root.querySelector('.tc-knob'),
      rudder: root.querySelector('.tc-rudder'),
      rudTrack: root.querySelector('.tc-rud-track'),
      rudKnob: root.querySelector('.tc-rud-knob'),
      thr: root.querySelector('.tc-thr'),
      thrTrack: root.querySelector('.tc-thr-track'),
      thrKnob: root.querySelector('.tc-thr-knob'),
      thrFill: root.querySelector('.tc-thr-fill'),
      thrSpool: root.querySelector('.tc-thr-spool'),
      thrVal: root.querySelector('.tc-thr-val'),
      tl: root.querySelector('.tc-tl'),
      tr: root.querySelector('.tc-tr'),
      landing: root.querySelector('.tc-landing'),
      wpn: root.querySelector('.tc-wpn'),
      more: root.querySelector('.tc-more'),
      moreInner: root.querySelector('.tc-more-inner'),
      gyroInd: root.querySelector('.tc-gyro-ind'),
    };

    for (const b of TOP_LEFT) this.el.tl.appendChild(this._makeButton(b));
    for (const b of TOP_RIGHT) this.el.tr.appendChild(this._makeButton(b));
    for (const b of LANDING) this.el.landing.appendChild(this._makeButton(b));
    this._bindButton(root.querySelector('.tc-fire'), { key: 'Space', hold: true });
    this._bindButton(root.querySelector('.tc-wpn'), { key: 'Tab' });
    this._bindButton(root.querySelector('.tc-flr'), { key: 'KeyX' });
    for (const [title, items] of MORE) {
      const g = document.createElement('div');
      g.className = 'tc-group';
      g.innerHTML = `<div class="tc-gtitle">${title}</div>`;
      const row = document.createElement('div');
      row.className = 'tc-grow';
      for (const it of items) row.appendChild(this._makeButton(it));
      g.appendChild(row);
      this.el.moreInner.appendChild(g);
    }
    const legend = document.createElement('div');
    legend.className = 'tc-legend';
    legend.textContent = 'GEAR/FLAPS/BRAKE APPEAR NEAR THE GROUND · LEFT SIDE: THROTTLE LEVER — THUMB HEIGHT = THRUST, DETENT AT MIL, TOP BAND = AFTERBURNER · '
      + 'BOTTOM-LEFT: RUDDER SLIDER (SPRINGS BACK) · RIGHT SIDE: FIXED STICK — DEFLECTION FROM ITS CENTRE, LET GO TO CENTRE · '
      + 'GYRO: TILT PHONE FOR FINE TRIM (RECALIBRATE IN YOUR NORMAL GRIP) · TAP OUTSIDE TO CLOSE';
    this.el.moreInner.appendChild(legend);
    this.el.more.addEventListener('pointerdown', (e) => {
      if (e.target === this.el.more) { e.preventDefault(); this._toggleMore(false); }
    });

    this._bindZone(this.el.left, 'thr');
    this._bindZone(this.el.right, 'stick');
    this._bindZone(this.el.rudder, 'rudder');

    // Stop iOS page scroll / rubber-band / pinch-zoom / double-tap-zoom while
    // flying. Menus (.screen) keep native scrolling.
    const block = (e) => {
      if (e.target.closest && e.target.closest('.screen, #ap-command-prompt, input, select')) return;
      e.preventDefault();
    };
    document.addEventListener('touchmove', block, { passive: false });
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    root.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    root.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('orientationchange', () => { if (this.gyro.on) this.gyro.needCal = true; });
    this._refreshLabels();
    requestAnimationFrame(this._tick);
  }

  _makeButton(spec) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tc-btn' + (spec.cls ? ' ' + spec.cls : '');
    b.textContent = spec.label;
    if (spec.id) b.dataset.id = spec.id;
    this._bindButton(b, spec);
    return b;
  }

  _bindButton(b, spec) {
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { b.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      b.classList.add('down');
      if (spec.action) { this._action(spec.action); return; }
      if (spec.longPress) {
        const timer = setTimeout(() => { this._tap(spec.key); b.classList.add('fired'); }, spec.longPress);
        this._held.set(e.pointerId, { timer });
        return;
      }
      this._key('keydown', spec.key);
      if (spec.hold) {
        this._held.set(e.pointerId, { key: spec.key });
      } else if (spec.holdMs) {
        const timer = setTimeout(() => this._key('keyup', spec.key), spec.holdMs);
        this._held.set(e.pointerId, { timer: null, deferred: timer });
      } else {
        this._key('keyup', spec.key);
        // Menu-ish actions close the more-panel so the result is visible.
        if (!this.el.more.classList.contains('hidden') && spec.key !== 'BracketLeft' && spec.key !== 'BracketRight') {
          this._toggleMore(false);
        }
      }
    });
    const up = (e) => {
      b.classList.remove('down', 'fired');
      const h = this._held.get(e.pointerId);
      if (!h) return;
      this._held.delete(e.pointerId);
      if (h.timer) clearTimeout(h.timer);
      if (h.key) this._key('keyup', h.key);
      if (h.deferred) this._toggleMore(false);
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
  }

  _key(type, code) {
    window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }));
  }

  _tap(code) {
    this._key('keydown', code);
    this._key('keyup', code);
  }

  _action(name) {
    const toast = (t) => this.app.ui?.toast?.(t);
    if (name === 'more') this._toggleMore();
    else if (name === 'gyro') this._toggleGyro();
    else if (name === 'fullscreen') this._fullscreen();
    else if (name === 'gyrocal') {
      if (!this.gyro.on) { toast('GYRO IS OFF'); return; }
      this.gyro.needCal = true;
      toast('GYRO · CALIBRATED');
    } else if (name === 'invert') {
      this.settings.invert = !this.settings.invert;
      toast(this.settings.invert ? 'STICK · PULL DOWN = NOSE DOWN' : 'STICK · PULL DOWN = NOSE UP');
    } else if (name === 'sens') {
      const i = GYRO_SENS.indexOf(this.settings.sens);
      this.settings.sens = GYRO_SENS[(i + 1) % GYRO_SENS.length];
      toast('GYRO SENSITIVITY ×' + this.settings.sens);
    } else if (name === 'gpitch') {
      this.settings.gyroPitch = !this.settings.gyroPitch;
      toast(this.settings.gyroPitch ? 'GYRO · PITCH + ROLL' : 'GYRO · ROLL ONLY');
    }
    this._saveSettings();
    this._refreshLabels();
  }

  _fullscreen() {
    const d = document;
    const el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) {
      (d.exitFullscreen || d.webkitExitFullscreen)?.call(d);
      return;
    }
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (req) {
      const p = req.call(el, { navigationUI: 'hide' });
      if (p && p.catch) p.catch(() => this._fullscreenHint());
      screen.orientation?.lock?.('landscape').catch?.(() => {});
    } else {
      this._fullscreenHint();
    }
  }

  _fullscreenHint() {
    const standalone = window.navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches;
    this.app.ui?.toast?.(standalone
      ? 'ALREADY FULLSCREEN (HOME-SCREEN APP)'
      : 'IPHONE: SHARE → ADD TO HOME SCREEN, THEN LAUNCH FROM THE ICON FOR FULLSCREEN', 4500);
  }

  _toggleMore(force) {
    const show = force ?? this.el.more.classList.contains('hidden');
    this.el.more.classList.toggle('hidden', !show);
  }

  _refreshLabels() {
    const q = (id) => this.root.querySelector(`[data-id="${id}"]`);
    q('invert').textContent = this.settings.invert ? 'STICK: PULL=DOWN' : 'STICK: PULL=UP';
    q('sens').textContent = 'GYRO SENS ×' + this.settings.sens;
    q('gpitch').textContent = this.settings.gyroPitch ? 'GYRO PITCH: ON' : 'GYRO PITCH: OFF';
    q('gyro').classList.toggle('on', this.gyro.on);
    this.el.gyroInd.classList.toggle('hidden', !this.gyro.on);
  }

  // ------------------------------------------------------------------ zones
  // Both controls are FIXED: the stick measures deflection from a permanent
  // base (bottom-right), the throttle maps thumb height on its track straight
  // to the throttle setting. Touching anywhere in a zone grabs its control.
  _bindZone(el, kind) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      if (kind === 'stick') {
        if (this.stick.id !== null) return;
        this.stick.id = e.pointerId;
        this._updateStick(e.clientX, e.clientY);
      } else if (kind === 'rudder') {
        if (this.rud.id !== null) return;
        this.rud.id = e.pointerId;
        this._updateRudder(e.clientX);
      } else {
        if (this.thr.id !== null) return;
        this.thr.id = e.pointerId;
        this._updateThrottle(e.clientY);
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (kind === 'stick' && e.pointerId === this.stick.id) this._updateStick(e.clientX, e.clientY);
      else if (kind === 'rudder' && e.pointerId === this.rud.id) this._updateRudder(e.clientX);
      else if (kind === 'thr' && e.pointerId === this.thr.id) this._updateThrottle(e.clientY);
    });
    const end = (e) => {
      if (kind === 'stick' && e.pointerId === this.stick.id) this._releaseStick();
      else if (kind === 'rudder' && e.pointerId === this.rud.id) this._releaseRudder();
      else if (kind === 'thr' && e.pointerId === this.thr.id) this._releaseThrottle();
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  // Spring-centred rudder: deflection from the track centre, slide left = yaw
  // left (yaw > 0 is KeyQ). Release snaps back to neutral.
  _updateRudder(x) {
    const r = this.el.rudTrack.getBoundingClientRect();
    const half = Math.max(1, r.width * 0.5);
    const d = clamp((x - (r.left + half)) / half, -1, 1);
    const m = Math.abs(d);
    const k = m < RUDDER_DEADZONE ? 0 : (m - RUDDER_DEADZONE) / (1 - RUDDER_DEADZONE);
    this.rud.yaw = -Math.sign(d) * (0.4 * k + 0.6 * k * k);
    this.el.rudder.classList.add('active');
    this.el.rudKnob.style.transform = `translateX(${d * half}px)`;
  }

  _releaseRudder() {
    this.rud.id = null;
    this.rud.yaw = 0;
    this.el.rudder.classList.remove('active');
    this.el.rudKnob.style.transform = '';
  }

  _updateThrottle(y) {
    const f = this.app.aircraft?.flight;
    if (!f) return;
    const r = this.el.thrTrack.getBoundingClientRect();
    let t = clamp((r.bottom - y) / Math.max(1, r.height), 0, 1);
    // MIL detent just below the afterburner band.
    if (t > MIL_DETENT - 0.03 && t < AB_THRESHOLD + 0.03) t = MIL_DETENT;
    f.targetThrottle = t;
    this.el.thr.classList.add('active');
  }

  _releaseThrottle() {
    this.thr.id = null;
    this.el.thr.classList.remove('active');
  }

  _updateStick(x, y) {
    const s = this.stick;
    const r = this.el.stick.getBoundingClientRect();
    const R = r.width * 0.5;
    let dx = (x - (r.left + R)) / R;
    let dy = (y - (r.top + R)) / R;
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    // Small radial deadzone so a resting thumb on the centre is truly neutral.
    const mm = Math.min(1, m);
    const k = mm < STICK_DEADZONE ? 0 : (mm - STICK_DEADZONE) / (1 - STICK_DEADZONE) / (mm || 1);
    // roll > 0 banks LEFT (KeyA); pitch > 0 is nose UP (KeyS, stick pulled back).
    s.roll = -expo(dx * k);
    s.pitch = expo(dy * k) * (this.settings.invert ? -1 : 1);
    this.el.stick.classList.add('active');
    this.el.knob.style.transform = `translate(${dx * R}px, ${dy * R}px)`;
  }

  _releaseStick() {
    const s = this.stick;
    s.id = null;
    s.pitch = s.roll = 0;
    this.el.stick.classList.remove('active');
    this.el.knob.style.transform = '';
  }

  // ------------------------------------------------------------------- gyro
  async _toggleGyro() {
    const toast = (t) => this.app.ui?.toast?.(t, 3200);
    if (this.gyro.on) {
      this.gyro.on = false;
      this.gyro.roll = this.gyro.pitch = 0;
      toast('GYRO · OFF');
      this._refreshLabels();
      return;
    }
    if (!window.isSecureContext) {
      toast('GYRO NEEDS HTTPS — OPEN THE HTTPS ADDRESS (PORT 8443)');
      return;
    }
    const DOE = window.DeviceOrientationEvent;
    if (!DOE) { toast('GYRO · NOT SUPPORTED ON THIS DEVICE'); return; }
    if (typeof DOE.requestPermission === 'function') {
      try {
        const r = await DOE.requestPermission();
        if (r !== 'granted') { toast('GYRO · PERMISSION DENIED'); return; }
      } catch {
        toast('GYRO · PERMISSION FAILED');
        return;
      }
    }
    if (!this.gyro.listening) {
      window.addEventListener('deviceorientation', this._onOrient);
      this.gyro.listening = true;
    }
    this.gyro.on = true;
    this.gyro.needCal = true;
    this.gyro.u = null;
    toast('GYRO · ON — HOLD YOUR NORMAL GRIP (CALIBRATING)');
    this._refreshLabels();
  }

  _screenAngle() {
    const a = (screen.orientation && typeof screen.orientation.angle === 'number')
      ? screen.orientation.angle
      : (typeof window.orientation === 'number' ? window.orientation : 0);
    return (a * Math.PI) / 180;
  }

  _onOrient(e) {
    const g = this.gyro;
    if (!g.on || e.beta == null || e.gamma == null) return;
    // World "up" in device coordinates from the W3C Z-X'-Y'' Euler angles
    // (alpha drops out). Continuous through the beta = ±90° gimbal point.
    const b = e.beta / DEG;
    const c = e.gamma / DEG;
    let ux = -Math.sin(c) * Math.cos(b);
    let uy = Math.sin(b);
    const uz = Math.cos(c) * Math.cos(b);
    // Rotate into screen axes for the current UI orientation.
    const a = this._screenAngle();
    const sx = ux * Math.cos(a) - uy * Math.sin(a);
    const sy = ux * Math.sin(a) + uy * Math.cos(a);
    // Low-pass the sensor before turning it into angles.
    if (!g.u) g.u = { x: sx, y: sy, z: uz };
    else {
      const k = 0.25;
      g.u.x += (sx - g.u.x) * k;
      g.u.y += (sy - g.u.y) * k;
      g.u.z += (uz - g.u.z) * k;
    }
    // Lateral tilt: "up" leaning toward screen-right = right edge raised =
    // wheel turned left. Fore/aft tilt: screen facing up more = top edge away.
    const lat = Math.asin(clamp(g.u.x, -1, 1)) * DEG;
    const fore = Math.asin(clamp(g.u.z, -1, 1)) * DEG;
    if (g.needCal || !g.calib) {
      g.calib = { lat, fore };
      g.needCal = false;
    }
    const shape = (deg) => {
      const m = Math.abs(deg) - GYRO_DEADZONE;
      if (m <= 0) return 0;
      return Math.sign(deg) * clamp((m * this.settings.sens) / GYRO_FULL, 0, 1) * GYRO_AUTHORITY;
    };
    g.roll = shape(lat - g.calib.lat);
    // Top edge toward you (screen more upright) = pull = nose up.
    g.pitch = this.settings.gyroPitch
      ? -shape(fore - g.calib.fore) * (this.settings.invert ? -1 : 1)
      : 0;
  }

  // ------------------------------------------------------------------ frame
  _tick() {
    requestAnimationFrame(this._tick);
    const app = this.app;
    const flying = app.mode === 'fly'
      && !app.freeCam?.active && !app.photoMode?.active && !app.terrainEditor?.active
      && !app.autopilotPrompt?.open;
    this.root.classList.toggle('tc-off', !flying);
    if (flying && !this._flyingSince) this._flyingSince = performance.now();
    if (!flying) this._flyingSince = 0;
    this.root.classList.toggle('tc-hints', flying && performance.now() - this._flyingSince < 9000);
    if (!flying) {
      if (this.stick.id !== null) this._releaseStick();
      if (this.rud.id !== null) this._releaseRudder();
      this.thr.id = null;
      for (const [, h] of this._held) {
        if (h.timer) clearTimeout(h.timer);
        if (h.key) this._key('keyup', h.key);
      }
      this._held.clear();
      this.root.querySelectorAll('.tc-btn.down').forEach((b) => b.classList.remove('down', 'fired'));
      this.input.touch.pitch = 0;
      this.input.touch.roll = 0;
      this.input.touch.yaw = 0;
      if (!this.el.more.classList.contains('hidden')) this._toggleMore(false);
      return;
    }
    const g = this.gyro.on ? this.gyro : null;
    this.input.touch.pitch = clamp(this.stick.pitch + (g ? g.pitch : 0), -1, 1);
    this.input.touch.roll = clamp(this.stick.roll + (g ? g.roll : 0), -1, 1);
    this.input.touch.yaw = this.rud.yaw;

    // First flight of this page load: the chase view reads far better than the
    // cockpit on a phone-sized screen (CAM still cycles freely afterwards).
    if (!this._viewSet && app.aircraft?.mode === 'cockpit') app.aircraft.setMode('chase');
    this._viewSet = true;

    const w = app.weapons;
    if (w && w.ammo) {
      const lbl = (WPN_LABEL[w.selected] || w.selected) + ' ' + Math.round(w.ammo[w.selected] ?? 0);
      if (lbl !== this._lastWpn) { this._lastWpn = lbl; this.el.wpn.textContent = lbl; }
    }

    const f = app.aircraft?.flight;
    if (f) {
      const agl = f.position.y - (app.world?.heightAt?.(f.position.x, f.position.z) ?? 0);
      const low = f.onGround || (agl < LANDING_AGL_M && f.speed < LANDING_SPEED_MS);
      if (low !== this._lastLow) { this._lastLow = low; this.el.landing.classList.toggle('show', low); }
      const t = f.targetThrottle;
      if (t !== this._lastT) {
        this._lastT = t;
        this.el.thrFill.style.height = (t * 100).toFixed(1) + '%';
        this.el.thrKnob.style.bottom = (t * 100).toFixed(1) + '%';
        this.el.thrFill.classList.toggle('ab', t > AB_THRESHOLD);
        this.el.thrVal.textContent = t > AB_THRESHOLD ? 'AB' : Math.round(t * 100) + '%';
      }
      const s = f.throttle;
      if (s !== this._lastS) {
        this._lastS = s;
        this.el.thrSpool.style.bottom = (s * 100).toFixed(1) + '%';
      }
    }
  }

  // --------------------------------------------------------------- settings
  _loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      if (typeof s.invert === 'boolean') this.settings.invert = s.invert;
      if (GYRO_SENS.includes(s.sens)) this.settings.sens = s.sens;
      if (typeof s.gyroPitch === 'boolean') this.settings.gyroPitch = s.gyroPitch;
    } catch { /* ignore */ }
  }

  _saveSettings() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.settings)); } catch { /* ignore */ }
  }
}
