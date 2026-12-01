// Mouse as a virtual joystick (pure, node-safe). Mouse movement integrates into a
// stick position like a real stick; a spring pulls it back to centre. The output
// passes through deadzone + expo. Merge rule with keyboard / gamepad / touch:
// the axes ADD and the sum is clamped to [-1, 1] (see mergeAxis).
import { defineTunable, getTunable } from './tunables.js';

const G = 'mouse';
defineTunable('mouse.sensitivity', { group: G, label: 'Stick sensitivity (deflection per 1000 px)', default: 1.6, min: 0.2, max: 8, step: 0.1 });
defineTunable('mouse.centring', { group: G, label: 'Spring return (1/s, 0 = off)', default: 0.6, min: 0, max: 8, step: 0.1 });
defineTunable('mouse.deadzone', { group: G, label: 'Deadzone', default: 0.04, min: 0, max: 0.4, step: 0.01 });
defineTunable('mouse.expo', { group: G, label: 'Expo (0 linear, 1 cubic)', default: 0.35, min: 0, max: 1, step: 0.05 });
defineTunable('mouse.invert', { group: G, label: 'Invert Y (1 = on)', default: 0, min: 0, max: 1, step: 1 });
defineTunable('mouse.throttleWheelStep', { group: G, label: 'Wheel throttle per notch', default: 0.05, min: 0.01, max: 0.25, step: 0.01 });
defineTunable('mouse.panSensitivity', { group: G, label: 'Right-button pan sensitivity', default: 1, min: 0.2, max: 4, step: 0.1 });
defineTunable('mouse.panReturn', { group: G, label: 'Pan return speed (1/s)', default: 1.8, min: 0.3, max: 8, step: 0.1 });
defineTunable('mouse.showStick', { group: G, label: 'Show stick indicator (1 = on)', default: 1, min: 0, max: 1, step: 1 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function shape(p, deadzone, expo) {
  const a = Math.abs(p);
  if (a <= deadzone) return 0;
  const x = Math.min(1, (a - deadzone) / (1 - deadzone));
  return Math.sign(p) * ((1 - expo) * x + expo * x * x * x);
}

export function mergeAxis(...v) {
  return clamp(v.reduce((s, x) => s + (x || 0), 0), -1, 1);
}

export class MouseStick {
  /** @param {(id:string)=>number} [get] tunable reader (override in tests) */
  constructor(get = getTunable) {
    this.get = get;
    this.enabled = false;
    this.px = 0; // raw integrated position, roll (+ = left, like KeyA)
    this.py = 0; // raw integrated position, pitch (+ = nose up, like KeyS)
    this.pitch = 0;
    this.roll = 0;
    this.panning = false;
  }

  reset() {
    this.px = 0;
    this.py = 0;
    this.pitch = 0;
    this.roll = 0;
    this.panning = false;
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!on) this.reset();
  }

  /**
   * @param {number} dt seconds
   * @param {{dx:number,dy:number,rightHeld:boolean}} m raw mouse deltas this frame
   * @param {boolean} [active] false (menus, free cam, photo mode) => stick forced to 0
   */
  update(dt, m, active = true) {
    this.panning = !!(this.enabled && active && m.rightHeld);
    if (!this.enabled || !active) {
      this.reset();
      return this;
    }
    if (!this.panning) {
      const k = this.get('mouse.sensitivity') / 1000;
      const inv = this.get('mouse.invert') >= 0.5 ? -1 : 1;
      this.px = clamp(this.px - (m.dx || 0) * k, -1, 1);
      this.py = clamp(this.py + (m.dy || 0) * k * inv, -1, 1);
    }
    const c = this.get('mouse.centring');
    if (c > 0 && dt > 0) {
      const f = Math.exp(-c * dt);
      this.px *= f;
      this.py *= f;
    }
    const dz = this.get('mouse.deadzone');
    const ex = this.get('mouse.expo');
    this.roll = shape(this.px, dz, ex);
    this.pitch = shape(this.py, dz, ex);
    return this;
  }
}
