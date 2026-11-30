// F8 in-game annotator (dev tool). Freezes the current frame under a drawing
// overlay, lets the developer mark problems (pin / arrow / box / pen) with
// short labels and a note, then POSTs everything to the Vite dev server at
// /__dev/annotation so the AI agent can read it from .temp/annotations/.
//
// Every mark shows its distance from the camera (same probe as note.json, so
// the label matches note.md). The unsent draft (marks, labels, note, frozen
// frame, camera pose) is kept in IndexedDB, debounced, so it survives reloads
// and crashes; F8 after a reload resumes it.
//
// Only active in Vite dev (import.meta.env.DEV) or with ?annotate=1 (wired in
// main.js). In Node, attachAnnotator() is a no-op that returns null, and the
// pure helpers below import nothing browser-only.

import { snapshotCamera, probeScreen } from '../core/world_probe.js';
import { buildTelemetry, viewOf } from '../core/mcp_bridge.js';

const STYLE_ID = 'falcon-annotator-style';
const ROOT_ID = 'falcon-annotator';
const BTN_ID = 'falcon-annotator-btn';
const TOAST_ID = 'falcon-annotator-toast';
const BANNER_ID = 'falcon-annotator-restore';
const COLORS = ['#ff3b30', '#ffd60a', '#40e0ff', '#ffffff'];
const TOOLS = [['pin', 'Pin'], ['arrow', 'Arrow'], ['box', 'Box'], ['pen', 'Pen']];
const MARK_KINDS = ['pin', 'arrow', 'box', 'pen'];
// Pointer/mouse/touch/wheel events stop at the overlay root so the game never sees them.
const PASS_EVENTS = ['pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'mousedown', 'mouseup',
  'mousemove', 'click', 'dblclick', 'wheel', 'touchstart', 'touchend', 'touchmove', 'contextmenu'];
const PNG_PREFIX = /^data:image\/png;base64,/;
const BADGE_HIT_PX = 14;
const NOTE_MAX_LINES = 6;
const TOAST_MS = 3000;
const PROBE_CACHE_MAX = 400;
const DRAFT_VERSION = 1;
const DRAFT_DEBOUNCE_MS = 300;
const DB_NAME = 'falcon-annotator';
const DB_STORE = 'drafts';
const DRAFT_KEY = 'current';

let toastTimer = 0;
let dbPromise = null;

function warn(msg, err) {
  try { console.warn('[annotator] ' + msg, err === undefined ? '' : err); } catch { /* ignore */ }
}

const r4 = (v) => Math.round(v * 10000) / 10000;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const clampRange = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function isTextField(el) {
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable === true);
}

// ---------------------------------------------------------------- pure helpers (Node-testable)

/** Metres -> "840 m" / "1.61 km"; non-finite -> "∞". */
export function formatDistance(m) {
  if (!Number.isFinite(m)) return '∞';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(2)} km`;
}

/** Probe result -> { main, sub } label. Sky / no camera -> "∞ / sky". */
export function distanceLabel(probe) {
  if (!probe || !probe.hit || !probe.fromCamera) return { main: '∞ / sky', sub: '' };
  const sub = Number.isFinite(probe.groundM) ? `elev ${Math.round(probe.groundM)} m` : '';
  return { main: formatDistance(probe.fromCamera.distM), sub };
}

/**
 * The point a mark's distance refers to (also its note.json anchor): arrow head,
 * box centre, pen point nearest the stroke centroid, pin point.
 */
export function anchorFor(kind, pts) {
  if (kind === 'arrow') {
    const b = pts[1] || pts[0];
    return { u: r4(b[0]), v: r4(b[1]) };
  }
  if (kind === 'box') {
    const a = pts[0];
    const b = pts[1] || pts[0];
    return { u: r4((a[0] + b[0]) / 2), v: r4((a[1] + b[1]) / 2) };
  }
  if (kind === 'pen') {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let best = pts[0];
    let bestD = Infinity;
    for (const p of pts) {
      const dd = Math.hypot(p[0] - cx, p[1] - cy);
      if (dd < bestD) {
        bestD = dd;
        best = p;
      }
    }
    return { u: r4(best[0]), v: r4(best[1]) };
  }
  return { u: r4(pts[0][0]), v: r4(pts[0][1]) };
}

function validMark(m) {
  return !!m && typeof m === 'object' && MARK_KINDS.includes(m.kind)
    && Array.isArray(m.points) && m.points.length > 0
    && m.points.every((p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    && !!m.anchor && Number.isFinite(m.anchor.u) && Number.isFinite(m.anchor.v);
}

function cloneMark(m) {
  return {
    n: m.n,
    kind: m.kind,
    label: typeof m.label === 'string' ? m.label : '',
    color: typeof m.color === 'string' ? m.color : COLORS[0],
    points: m.points.map(([u, v]) => [u, v]),
    anchor: { u: m.anchor.u, v: m.anchor.v },
  };
}

/** True when a draft is worth keeping: at least one mark or some note text. */
export function draftHasContent(state) {
  return !!state && ((Array.isArray(state.marks) && state.marks.length > 0)
    || (typeof state.note === 'string' && state.note.trim().length > 0));
}

/**
 * Builds the JSON-safe draft record. state: { marks, note, color, snap }
 * where snap = { cam, view, telemetry }. rawBlob is stored as-is (opaque here).
 */
export function serialiseDraft(state, rawBlob = null, savedAt = null) {
  return {
    version: DRAFT_VERSION,
    savedAt: savedAt || new Date().toISOString(),
    note: typeof state.note === 'string' ? state.note : '',
    color: typeof state.color === 'string' ? state.color : COLORS[0],
    marks: (state.marks || []).filter(validMark).map(cloneMark),
    snap: state.snap && typeof state.snap === 'object'
      ? { cam: state.snap.cam || null, view: state.snap.view || null, telemetry: state.snap.telemetry || null }
      : null,
    rawBlob,
  };
}

/** Validates a stored draft record. Returns the session state, or null if unusable. */
export function restoreDraft(rec) {
  if (!rec || typeof rec !== 'object' || rec.version !== DRAFT_VERSION) return null;
  const marks = (Array.isArray(rec.marks) ? rec.marks : []).filter(validMark).map(cloneMark);
  marks.forEach((m, i) => { m.n = i + 1; });
  return {
    marks,
    note: typeof rec.note === 'string' ? rec.note : '',
    color: COLORS.includes(rec.color) ? rec.color : COLORS[0],
    snap: rec.snap && typeof rec.snap === 'object' ? rec.snap : null,
    savedAt: typeof rec.savedAt === 'string' ? rec.savedAt : null,
  };
}

/**
 * Paints marks onto ctx. Positions are normalised (u*W, v*H); sizes scale by k.
 * Marks with n === 0 are previews and get no badge. opts.distOf(mark) returns
 * { main, sub } to draw a distance readout at the mark's anchor, or null.
 */
export function paintMarks(ctx, marks, W, H, k = 1, opts = {}) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const m of marks) {
    const color = m.color || '#ffffff';
    const pts = (m.points || []).map(([u, v]) => [u * W, v * H]);
    if (pts.length === 0) continue;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 3 * k;
    if (m.kind === 'pin') {
      const [x, y] = pts[0];
      ctx.beginPath();
      ctx.arc(x, y, 9 * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 2 * k, 0, Math.PI * 2);
      ctx.fill();
    } else if (m.kind === 'arrow' && pts.length >= 2) {
      const [tx, ty] = pts[0];
      const [hx, hy] = pts[1];
      const ang = Math.atan2(hy - ty, hx - tx);
      const len = 16 * k;
      const spread = 0.45;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx - len * Math.cos(ang - spread), hy - len * Math.sin(ang - spread));
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx - len * Math.cos(ang + spread), hy - len * Math.sin(ang + spread));
      ctx.stroke();
    } else if (m.kind === 'box' && pts.length >= 2) {
      const [ax, ay] = pts[0];
      const [bx, by] = pts[1];
      ctx.strokeRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
    } else if (m.kind === 'pen' && pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
    }

    // Distance anchor: the point the readout refers to (matches note.json anchor).
    let ax;
    let ay;
    if (m.anchor) {
      ax = m.anchor.u * W;
      ay = m.anchor.v * H;
    } else {
      [ax, ay] = pts[0];
    }
    // Label/badge sit on the anchor for pin and pen, at the tail for arrow, top-left for box.
    const labelOnAnchor = m.kind === 'pin' || m.kind === 'pen';

    if (m.n) {
      let bx;
      let by;
      if (m.kind === 'arrow' || m.kind === 'box') {
        [bx, by] = pts[0];
      } else {
        bx = ax;
        by = ay;
      }
      const r = 10 * k;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.5 * k;
      ctx.strokeStyle = '#000';
      ctx.stroke();
      ctx.fillStyle = '#000';
      ctx.font = `bold ${Math.round(12 * k)}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(m.n), bx, by + 0.5 * k);

      if (m.label) {
        const tx = bx + 14 * k;
        const ty = by + 4 * k;
        ctx.font = `${Math.round(13 * k)}px monospace`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.lineWidth = 3 * k;
        ctx.strokeStyle = '#000';
        ctx.strokeText(m.label, tx, ty);
        ctx.fillStyle = color;
        ctx.fillText(m.label, tx, ty);
      }
    }

    const dist = opts.distOf ? opts.distOf(m) : null;
    if (dist) {
      const labelShown = !!(m.n && m.label && labelOnAnchor);
      paintDistance(ctx, dist, ax + 14 * k, ay + 4 * k + (labelShown ? 16 * k : 0), color, k);
    }
  }
  ctx.restore();
}

function outlined(ctx, text, x, y, color, lw) {
  ctx.lineWidth = lw;
  ctx.strokeStyle = '#000';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function paintDistance(ctx, d, x, y, color, k) {
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `bold ${Math.round(13 * k)}px monospace`;
  outlined(ctx, d.main, x, y, color, 3 * k);
  if (d.sub) {
    ctx.font = `${Math.round(10 * k)}px monospace`;
    outlined(ctx, d.sub, x, y + 13 * k, '#e0e0e0', 2.5 * k);
  }
}

function wrapText(ctx, text, maxW, maxLines) {
  const out = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const test = line ? line + ' ' + word : word;
      if (line && ctx.measureText(test).width > maxW) {
        out.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  if (out.length > maxLines) {
    out.length = maxLines;
    out[maxLines - 1] = out[maxLines - 1].replace(/\s*$/, '') + '…';
  }
  return out;
}

function drawNoteStrip(ctx, note, W, H, k) {
  ctx.save();
  ctx.font = `${Math.round(16 * k)}px monospace`;
  const pad = 12 * k;
  const stripW = W * 0.6;
  const lines = wrapText(ctx, note.trim(), stripW - pad * 2, NOTE_MAX_LINES);
  const lh = 22 * k;
  const stripH = lines.length * lh + pad * 2;
  const x = 16 * k;
  const y = H - 16 * k - stripH;
  ctx.fillStyle = 'rgba(0,0,0,0.72)';
  ctx.fillRect(x, y, stripW, stripH);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  lines.forEach((ln, i) => ctx.fillText(ln, x + pad, y + pad + i * lh));
  ctx.restore();
}

function safeProbe(app, cam, u, v) {
  try {
    return probeScreen(app, cam, u, v);
  } catch (err) {
    warn('probe failed', err);
    return { u: r4(u), v: r4(v), hit: false, reason: 'probe error' };
  }
}

// ---------------------------------------------------------------- DOM helpers

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  (document.head || document.documentElement).appendChild(style);
}

function toast(msg) {
  try {
    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, TOAST_MS);
  } catch (err) {
    warn('toast failed', err);
  }
}

function copyCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d');
  if (ctx) ctx.drawImage(src, 0, 0);
  return c;
}

function encodeBlob(canvas) {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b || null), 'image/png');
    } catch (err) {
      warn('frame encode failed', err);
      resolve(null);
    }
  });
}

// ---------------------------------------------------------------- IndexedDB draft store

function openDb() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined' || !indexedDB) {
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    warn('IndexedDB unavailable; drafts will not persist', err);
    return null;
  });
  return dbPromise;
}

function idbRun(mode, fn) {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      const req = fn(tx.objectStore(DB_STORE));
      tx.oncomplete = () => resolve(req ? req.result : null);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  });
}

const idbPut = (rec) => idbRun('readwrite', (s) => s.put(rec, DRAFT_KEY));
const idbGet = () => idbRun('readonly', (s) => s.get(DRAFT_KEY));
const idbDelete = () => idbRun('readwrite', (s) => s.delete(DRAFT_KEY));

// ---------------------------------------------------------------- annotator

const CSS = `
#${BTN_ID}{position:fixed;left:12px;bottom:12px;width:30px;height:30px;border-radius:50%;
  border:1px solid rgba(255,255,255,.4);background:rgba(0,0,0,.6);color:#fff;font:16px/28px monospace;
  text-align:center;padding:0;cursor:pointer;opacity:.45;z-index:9000;transition:opacity .15s}
#${BTN_ID}:hover{opacity:1}
#${BTN_ID}.fa-hidden{display:none}
#${ROOT_ID}{position:fixed;inset:0;z-index:99999;font:12px/1.35 ui-monospace,Menlo,Consolas,monospace;color:#e8e8e8;touch-action:none}
#${ROOT_ID} .fa-frame{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:fill;display:block}
#${ROOT_ID} .fa-draw{position:absolute;left:0;top:0;width:100%;height:100%;cursor:crosshair}
#${ROOT_ID} .fa-labels{position:absolute;inset:0;pointer-events:none}
#${ROOT_ID} .fa-label-input{position:absolute;pointer-events:auto;width:170px;font:12px monospace;
  background:rgba(0,0,0,.85);color:#fff;border:1px solid #999;border-radius:3px;padding:2px 4px;user-select:text}
#${ROOT_ID} .fa-toolbar{position:absolute;top:10px;left:50%;transform:translateX(-50%);display:flex;gap:6px;
  align-items:center;flex-wrap:wrap;justify-content:center;background:rgba(10,12,16,.85);padding:6px 8px;
  border-radius:6px;border:1px solid rgba(255,255,255,.15);max-width:calc(100vw - 20px);box-sizing:border-box}
#${ROOT_ID} .fa-panel{position:absolute;left:12px;bottom:12px;width:min(460px,calc(100vw - 24px));
  background:rgba(10,12,16,.85);border:1px solid rgba(255,255,255,.15);border-radius:6px;padding:8px;
  display:flex;flex-direction:column;gap:6px;box-sizing:border-box}
#${ROOT_ID} .fa-prompt{white-space:pre-wrap;color:#ffd60a;max-height:8em;overflow:auto}
#${ROOT_ID} .fa-prompt:empty{display:none}
#${ROOT_ID} textarea{font:12px/1.35 monospace;color:#fff;background:rgba(0,0,0,.6);border:1px solid #556;
  border-radius:4px;padding:6px;resize:vertical;min-height:3.5em;box-sizing:border-box;width:100%;user-select:text}
#${ROOT_ID} .fa-status{color:#ff8a80;min-height:1em;white-space:pre-wrap}
#${ROOT_ID} .fa-status.fa-ok{color:#9be89b}
#${ROOT_ID} button{font:inherit;color:#eee;background:#222a33;border:1px solid #556;border-radius:4px;
  padding:3px 8px;cursor:pointer}
#${ROOT_ID} button[disabled]{opacity:.5;cursor:default}
#${ROOT_ID} button.fa-on{outline:2px solid #fff;outline-offset:1px}
#${ROOT_ID} button.fa-sw{width:18px;height:18px;padding:0;border-radius:50%;border:2px solid #222}
#${ROOT_ID} button.fa-sw.fa-on{border-color:#fff}
#${ROOT_ID} button.fa-send{background:#1f5f2f;border-color:#3c9a50}
#${TOAST_ID}{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:rgba(0,0,0,.85);
  color:#9be89b;padding:8px 14px;border-radius:6px;font:13px monospace;z-index:100000;pointer-events:none;display:none}
#${BANNER_ID}{position:fixed;right:12px;top:12px;z-index:9500;display:flex;gap:8px;align-items:center;
  background:rgba(0,0,0,.85);color:#ffd60a;padding:6px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.2);
  font:12px ui-monospace,Menlo,Consolas,monospace}
#${BANNER_ID} button{font:inherit;color:#eee;background:#222a33;border:1px solid #556;border-radius:4px;padding:2px 8px;cursor:pointer}
`;

class Annotator {
  constructor(app, opts) {
    this.app = app;
    this.opts = opts || {};
    this.isOpen = false;
    this.marks = [];
    this.tool = 'pin';
    this.color = COLORS[0];
    this.drag = null;
    this.editor = null;
    this.snap = null;
    this.rawCanvas = null;
    this.rawBlobPromise = null;
    this.root = null;
    this.drawCanvas = null;
    this.dctx = null;
    this.labelsEl = null;
    this.textarea = null;
    this.sendBtn = null;
    this.statusEl = null;
    this.button = null;
    this.posting = false;
    this.prompt = '';
    this.probeCache = new Map();
    this.pendingDraft = null;
    this._draftTimer = 0;
    this._draftChain = Promise.resolve();
    this._cleanups = [];
    this._onHotkey = this._onHotkey.bind(this);
    this._onKey = this._onKey.bind(this);
  }

  installHotkey() {
    window.addEventListener('keydown', this._onHotkey, { capture: true });
  }

  installButton() {
    if (document.getElementById(BTN_ID)) return;
    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.tabIndex = -1;
    btn.textContent = '✎';
    btn.title = 'Annotate for the agent (F8)';
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.open();
    });
    document.body.appendChild(btn);
    this.button = btn;
  }

  _setButtonHidden(hidden) {
    if (this.button) this.button.classList.toggle('fa-hidden', !!hidden);
  }

  _onHotkey(e) {
    if (e.key !== 'F8' && e.code !== 'F8') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat && !this.isOpen) this.open();
  }

  // Swallows every key while open. Only keydown carries logic; typing still
  // reaches text fields because the default action is not prevented.
  _onKey(e) {
    if (!this.isOpen) return;
    e.stopImmediatePropagation();
    if (e.type !== 'keydown') return;
    const key = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && key === 'Enter') {
      e.preventDefault();
      this.send();
      return;
    }
    if (key === 'Escape') {
      e.preventDefault();
      if (this.editor) this.closeEditor(false);
      else this.close();
      return;
    }
    if (key === 'Enter' && this.editor && e.target === this.editor.input) {
      e.preventDefault();
      this.closeEditor(true);
      return;
    }
    if (mod && (key === 'z' || key === 'Z') && !isTextField(e.target)) {
      e.preventDefault();
      this.undo();
    }
  }

  _addListener(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._cleanups.push(() => target.removeEventListener(type, fn, opts));
  }

  // Renders once and copies the WebGL canvas plus HUD/tactical overlays at full
  // drawing-buffer resolution (same sources as McpBridge.captureScreenshot).
  _captureFrame() {
    const app = this.app;
    const source = app.canvas || (app.renderer && app.renderer.domElement) || document.getElementById('scene');
    if (!source || !source.width || !source.height) throw new Error('no WebGL canvas to capture');
    try {
      if (app.postfx && typeof app.postfx.render === 'function') app.postfx.render(app.scene, app.camera);
      else app.renderer.render(app.scene, app.camera);
    } catch (err) {
      warn('render failed; capturing the last drawn frame', err);
    }
    const w = source.width;
    const h = source.height;
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('no 2D context for frame capture');
    ctx.drawImage(source, 0, 0, w, h);
    const overlays = [document.getElementById('hud') || (app.hud && app.hud.canvas), document.getElementById('tactical')];
    for (const el of overlays) {
      if (el && el.width && el.height) {
        try { ctx.drawImage(el, 0, 0, w, h); } catch (err) { warn('overlay copy failed', err); }
      }
    }
    return out;
  }

  _snapshot() {
    const app = this.app;
    let cam = null;
    let view = null;
    let telemetry = null;
    try {
      if (app.camera && typeof app.camera.updateMatrixWorld === 'function') app.camera.updateMatrixWorld(true);
    } catch (err) { warn('updateMatrixWorld failed', err); }
    try { cam = snapshotCamera(app.camera); } catch (err) { warn('camera snapshot failed', err); }
    try { view = viewOf(app); } catch (err) { warn('view snapshot failed', err); }
    try { telemetry = buildTelemetry(app); } catch (err) { warn('telemetry snapshot failed', err); telemetry = null; }
    return { cam, view, telemetry };
  }

  // Probe cache for one frozen camera snapshot. Labels and note.json both use it,
  // so the readout and the note always agree.
  _probeAt(u, v) {
    const key = r4(u) + ',' + r4(v);
    let probe = this.probeCache.get(key);
    if (!probe) {
      if (this.probeCache.size >= PROBE_CACHE_MAX) this.probeCache.clear();
      probe = safeProbe(this.app, this.snap ? this.snap.cam : null, r4(u), r4(v));
      this.probeCache.set(key, probe);
    }
    return probe;
  }

  _labelFor(m) {
    if (!m || !m.anchor) return null;
    return distanceLabel(this._probeAt(m.anchor.u, m.anchor.v));
  }

  open(opts = {}) {
    if (this.isOpen) return true;
    if (typeof document === 'undefined' || !document.body) return false;
    const app = this.app;
    const pending = this.pendingDraft;
    const fromDraft = !!(pending && pending.source);
    let root = null;
    try {
      this.prompt = opts && typeof opts.prompt === 'string' ? opts.prompt : '';
      this.probeCache = new Map();
      if (fromDraft) {
        // Resume the saved frame and snapshot exactly; no re-capture.
        this.rawCanvas = copyCanvas(pending.source);
        this.snap = pending.state.snap;
        this.marks = pending.state.marks;
        this.color = pending.state.color;
        this.rawBlobPromise = pending.blobP;
      } else {
        this.rawCanvas = this._captureFrame();
        this.snap = this._snapshot();
        this.marks = pending ? pending.state.marks : [];
        this.color = pending ? pending.state.color : this.color;
        this.rawBlobPromise = null;
      }
      const restoredNote = pending ? pending.state.note : '';
      this.pendingDraft = null;
      this._hideBanner();
      this.tool = 'pin';
      app._annotatorFreeze = true;
      try { document.exitPointerLock?.(); } catch { /* ignore */ }
      try { app.input?.down?.clear?.(); } catch { /* ignore */ }
      root = this._build();
      this.root = root;
      this.isOpen = true;
      this.textarea.value = restoredNote;
      this._setButtonHidden(true);
      this._installOverlayListeners();
      this._sizeDraw();
      this._redraw();
      if (pending && !fromDraft) {
        this._status('Saved frame unavailable: marks restored onto a fresh capture', false);
      }
      this.textarea.focus();
      return true;
    } catch (err) {
      warn('open failed', err);
      app._annotatorFreeze = false;
      if (root) root.remove();
      this.root = null;
      this.pendingDraft = pending;
      this._setButtonHidden(false);
      return false;
    }
  }

  _build() {
    const root = document.createElement('div');
    root.id = ROOT_ID;
    const toolBtns = TOOLS.map(([t, label]) =>
      `<button type="button" data-tool="${t}">${label}</button>`).join('');
    const swatches = COLORS.map((c) =>
      `<button type="button" class="fa-sw" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
    root.innerHTML = `
      <div class="fa-labels"></div>
      <div class="fa-toolbar">
        <span class="fa-tools">${toolBtns}</span>
        <span class="fa-swatches">${swatches}</span>
        <button type="button" data-act="undo" title="Ctrl+Z">Undo</button>
        <button type="button" data-act="clear">Clear</button>
        <button type="button" data-act="discard" title="Delete this annotation and its saved draft">Discard</button>
        <button type="button" data-act="cancel" title="Esc (keeps the draft)">Cancel</button>
        <button type="button" data-act="send" class="fa-send" title="Ctrl+Enter">Send</button>
      </div>
      <div class="fa-panel">
        <div class="fa-prompt"></div>
        <textarea rows="3" placeholder="What's wrong? (Ctrl+Enter to send, Esc to cancel)"></textarea>
        <div class="fa-status"></div>
      </div>`;
    this.rawCanvas.className = 'fa-frame';
    root.insertBefore(this.rawCanvas, root.firstChild);
    this.drawCanvas = document.createElement('canvas');
    this.drawCanvas.className = 'fa-draw';
    root.insertBefore(this.drawCanvas, root.querySelector('.fa-labels'));
    this.dctx = this.drawCanvas.getContext('2d');
    this.labelsEl = root.querySelector('.fa-labels');
    this.textarea = root.querySelector('textarea');
    this.sendBtn = root.querySelector('[data-act="send"]');
    this.statusEl = root.querySelector('.fa-status');
    root.querySelector('.fa-prompt').textContent = this.prompt;
    document.body.appendChild(root);
    this._syncToolbar();
    return root;
  }

  _installOverlayListeners() {
    const root = this.root;
    for (const type of PASS_EVENTS) {
      this._addListener(root, type, (e) => e.stopPropagation());
    }
    for (const type of ['keydown', 'keyup', 'keypress']) {
      this._addListener(window, type, this._onKey, { capture: true });
    }
    this._addListener(window, 'resize', () => {
      this._sizeDraw();
      this._redraw();
    });
    const canvas = this.drawCanvas;
    this._addListener(canvas, 'pointerdown', (e) => this._pointerDown(e));
    this._addListener(canvas, 'pointermove', (e) => this._pointerMove(e));
    this._addListener(canvas, 'pointerup', (e) => this._pointerUp(e));
    this._addListener(canvas, 'pointercancel', () => {
      this.drag = null;
      this._redraw();
    });
    this._addListener(this.textarea, 'input', () => this._scheduleDraftSave());
    this._addListener(this.root.querySelector('.fa-toolbar'), 'click', (e) => this._onToolbarClick(e));
  }

  _onToolbarClick(e) {
    const b = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.dataset.tool) {
      this.tool = b.dataset.tool;
      this._syncToolbar();
    } else if (b.dataset.color) {
      this.color = b.dataset.color;
      this._syncToolbar();
      this._scheduleDraftSave();
    } else {
      switch (b.dataset.act) {
        case 'undo': this.undo(); break;
        case 'clear': this.clear(); break;
        case 'discard': this.discard(); break;
        case 'cancel': this.close(); break;
        case 'send': this.send(); break;
        default: break;
      }
    }
  }

  _syncToolbar() {
    if (!this.root) return;
    this.root.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('fa-on', b.dataset.tool === this.tool));
    this.root.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('fa-on', b.dataset.color === this.color));
  }

  _sizeDraw() {
    if (!this.drawCanvas || !this.dctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.drawCanvas.width = Math.round(w * dpr);
    this.drawCanvas.height = Math.round(h * dpr);
    this.dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _redraw() {
    const ctx = this.dctx;
    if (!ctx) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const distOf = (m) => this._labelFor(m);
    ctx.clearRect(0, 0, W, H);
    paintMarks(ctx, this.marks, W, H, 1, { distOf });
    if (this.drag) {
      const d = this.drag;
      const pts = d.kind === 'pen' ? d.pts : [d.pts[0], d.pts[1] || d.pts[0]];
      const preview = { n: 0, kind: d.kind, color: this.color, points: pts, anchor: anchorFor(d.kind, pts) };
      paintMarks(ctx, [preview], W, H, 1, { distOf });
    }
  }

  _badgeAt(x, y) {
    const W = window.innerWidth;
    const H = window.innerHeight;
    for (let i = this.marks.length - 1; i >= 0; i--) {
      const m = this.marks[i];
      const [u, v] = (m.kind === 'arrow' || m.kind === 'box') ? m.points[0] : [m.anchor.u, m.anchor.v];
      if (Math.hypot(u * W - x, v * H - y) <= BADGE_HIT_PX) return m;
    }
    return null;
  }

  _addMark(kind, points, anchor) {
    const m = { n: this.marks.length + 1, kind, label: '', color: this.color, points, anchor };
    this.marks.push(m);
    this._redraw();
    this._scheduleDraftSave();
    return m;
  }

  _pointerDown(e) {
    if (!this.isOpen || e.button > 0) return;
    e.preventDefault();
    const x = e.clientX;
    const y = e.clientY;
    const hit = this._badgeAt(x, y);
    if (hit) {
      this.openEditor(hit);
      return;
    }
    const u = clamp01(x / window.innerWidth);
    const v = clamp01(y / window.innerHeight);
    if (this.tool === 'pin') {
      const m = this._addMark('pin', [[r4(u), r4(v)]], { u: r4(u), v: r4(v) });
      this.openEditor(m, '');
      return;
    }
    this.drag = { pointerId: e.pointerId, kind: this.tool, pts: [[u, v]] };
    try { this.drawCanvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  _pointerMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const u = clamp01(e.clientX / window.innerWidth);
    const v = clamp01(e.clientY / window.innerHeight);
    if (d.kind === 'pen') {
      const last = d.pts[d.pts.length - 1];
      if (Math.hypot(u - last[0], v - last[1]) * window.innerWidth > 2) d.pts.push([u, v]);
    } else {
      d.pts[1] = [u, v];
    }
    this._redraw();
  }

  _pointerUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.drag = null;
    try { this.drawCanvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (d.kind === 'pen') {
      if (d.pts.length < 2) {
        this._redraw();
        return;
      }
      const points = d.pts.map(([u, v]) => [r4(u), r4(v)]);
      this._addMark('pen', points, anchorFor('pen', d.pts));
      return;
    }
    const a = d.pts[0];
    const b = d.pts[1] || d.pts[0];
    if (Math.hypot((b[0] - a[0]) * W, (b[1] - a[1]) * H) < 6) {
      this._redraw();
      return;
    }
    if (d.kind === 'arrow') {
      this._addMark('arrow', [[r4(a[0]), r4(a[1])], [r4(b[0]), r4(b[1])]], anchorFor('arrow', [a, b]));
    } else {
      const minU = Math.min(a[0], b[0]);
      const maxU = Math.max(a[0], b[0]);
      const minV = Math.min(a[1], b[1]);
      const maxV = Math.max(a[1], b[1]);
      this._addMark('box', [[r4(minU), r4(minV)], [r4(maxU), r4(maxV)]], anchorFor('box', [a, b]));
    }
  }

  // Inline label input. Enter (or blur) commits, Esc leaves the label unchanged.
  openEditor(mark, initial) {
    if (!this.labelsEl) return;
    this.closeEditor(true);
    const W = window.innerWidth;
    const H = window.innerHeight;
    const [u, v] = (mark.kind === 'arrow' || mark.kind === 'box') ? mark.points[0] : [mark.anchor.u, mark.anchor.v];
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'fa-label-input';
    input.maxLength = 120;
    input.placeholder = 'label (Enter)';
    input.value = typeof initial === 'string' ? initial : (mark.label || '');
    input.style.left = clampRange(u * W + 16, 4, Math.max(4, W - 180)) + 'px';
    input.style.top = clampRange(v * H - 12, 4, Math.max(4, H - 34)) + 'px';
    const ed = { mark, input };
    this.editor = ed;
    input.addEventListener('blur', () => {
      if (this.editor === ed) this.closeEditor(true);
    });
    this.labelsEl.appendChild(input);
    input.focus();
    input.select();
  }

  closeEditor(commit) {
    const ed = this.editor;
    if (!ed) return;
    this.editor = null;
    if (commit) {
      ed.mark.label = ed.input.value.trim().slice(0, 120);
      this._scheduleDraftSave();
    }
    ed.input.remove();
    this._redraw();
  }

  undo() {
    if (!this.isOpen || this.marks.length === 0) return;
    const last = this.marks[this.marks.length - 1];
    if (this.editor && this.editor.mark === last) this.closeEditor(false);
    this.marks.pop();
    this._redraw();
    this._scheduleDraftSave();
  }

  clear() {
    if (!this.isOpen) return;
    this.closeEditor(false);
    this.marks = [];
    this._redraw();
    this._scheduleDraftSave();
  }

  // Deletes the annotation and its saved draft (confirms when there is content).
  discard() {
    if (!this.isOpen) return;
    if (draftHasContent(this._currentState())
      && !window.confirm('Discard this annotation? Marks and note will be deleted.')) return;
    this.close({ discard: true });
    toast('Annotation discarded');
  }

  _status(msg, ok) {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg || '';
    this.statusEl.classList.toggle('fa-ok', !!ok);
  }

  _compose(raw, marks, note) {
    const W = raw.width;
    const H = raw.height;
    const k = W / Math.max(1, window.innerWidth);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    ctx.drawImage(raw, 0, 0);
    paintMarks(ctx, marks, W, H, k, { distOf: (m) => this._labelFor(m) });
    if (note && note.trim()) drawNoteStrip(ctx, note, W, H, k);
    return c.toDataURL('image/png').replace(PNG_PREFIX, '');
  }

  // ---- draft persistence

  _currentState() {
    return {
      marks: this.marks,
      note: this.textarea ? this.textarea.value : '',
      color: this.color,
      snap: this.snap,
    };
  }

  _rawBlob() {
    if (!this.rawBlobPromise) this.rawBlobPromise = encodeBlob(this.rawCanvas);
    return this.rawBlobPromise;
  }

  // Writes are serialised through one chain so a delete can never overtake a put.
  _queueDraft(fn) {
    this._draftChain = this._draftChain
      .then(fn)
      .catch((err) => warn('draft save failed', err));
    return this._draftChain;
  }

  // Captures the state synchronously (so close() can tear the session down
  // right after), then writes it. Empty drafts are deleted.
  _persistNow() {
    if (!this.rawCanvas) return this._draftChain;
    const state = this._currentState();
    if (!draftHasContent(state)) return this._queueDraft(() => idbDelete());
    const record = serialiseDraft(state, null);
    const blobP = this._rawBlob();
    return this._queueDraft(async () => {
      record.rawBlob = await blobP;
      await idbPut(record);
    });
  }

  _scheduleDraftSave() {
    if (!this.isOpen) return;
    clearTimeout(this._draftTimer);
    this._draftTimer = setTimeout(() => {
      this._draftTimer = 0;
      if (this.isOpen) this._persistNow();
    }, DRAFT_DEBOUNCE_MS);
  }

  // Boot: look for a draft left by a previous page (reload, HMR, crash).
  async _loadDraft() {
    try {
      const rec = await idbGet();
      if (!rec) return;
      const state = restoreDraft(rec);
      if (!state || !draftHasContent(state)) {
        await idbDelete();
        return;
      }
      if (this.isOpen) return;
      const blob = rec.rawBlob instanceof Blob ? rec.rawBlob : null;
      let source = null;
      if (blob && typeof createImageBitmap === 'function') {
        try { source = await createImageBitmap(blob); } catch (err) { warn('frame decode failed', err); }
      }
      this.pendingDraft = { state, source, blobP: blob ? Promise.resolve(blob) : null };
      this._showBanner();
    } catch (err) {
      warn('draft restore failed', err);
    }
  }

  _showBanner() {
    if (typeof document === 'undefined' || !document.body) return;
    this._hideBanner();
    const el = document.createElement('div');
    el.id = BANNER_ID;
    const text = document.createElement('span');
    text.textContent = 'Unsent annotation restored — F8 to continue';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Discard';
    btn.addEventListener('click', () => this.discardDraft());
    el.append(text, btn);
    document.body.appendChild(el);
  }

  _hideBanner() {
    if (typeof document === 'undefined') return;
    document.getElementById(BANNER_ID)?.remove();
  }

  discardDraft() {
    this.pendingDraft = null;
    this._hideBanner();
    this._queueDraft(() => idbDelete());
    toast('Unsent annotation discarded');
  }

  async send() {
    if (!this.isOpen || this.posting) return;
    if (this.editor) this.closeEditor(true);
    const note = this.textarea ? this.textarea.value : '';
    const snap = this.snap || { cam: null, view: null, telemetry: null };
    this.posting = true;
    if (this.sendBtn) this.sendBtn.disabled = true;
    this._status('Sending…', false);
    try {
      const marks = this.marks.map((m) => ({
        n: m.n,
        kind: m.kind,
        label: m.label || '',
        color: m.color,
        points: m.points.map(([u, v]) => [r4(u), r4(v)]),
        anchor: { u: r4(m.anchor.u), v: r4(m.anchor.v) },
        probe: this._probeAt(m.anchor.u, m.anchor.v),
      }));
      const rawPng = this.rawCanvas.toDataURL('image/png').replace(PNG_PREFIX, '');
      const annotatedPng = this._compose(this.rawCanvas, this.marks, note);
      const body = {
        version: 1,
        note,
        createdAt: new Date().toISOString(),
        href: window.location.pathname + window.location.search,
        client: (window.__falconMcp && window.__falconMcp.clientId) || null,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        camera: snap.cam,
        view: snap.view,
        telemetry: snap.telemetry,
        marks,
        annotatedPng,
        rawPng,
      };
      const res = await fetch('/__dev/annotation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      let json = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (!res.ok || !json || json.ok !== true) {
        const msg = (json && json.error && (json.error.message || json.error)) || ('HTTP ' + res.status);
        throw new Error(String(msg));
      }
      const id = json.id;
      this.posting = false;
      this.close({ discard: true });
      toast('Sent to agent · ' + id);
    } catch (err) {
      warn('send failed', err);
      this._status('Send failed: ' + (err && err.message ? err.message : String(err)) + ' (draft kept, try again)', false);
      this._persistNow();
    } finally {
      this.posting = false;
      if (this.sendBtn) this.sendBtn.disabled = false;
    }
  }

  // close({discard: true}) deletes the draft (sent / discarded). Otherwise a
  // non-empty session is kept for the next F8 and an empty one is dropped.
  close(opts = {}) {
    if (!this.isOpen) return;
    clearTimeout(this._draftTimer);
    this._draftTimer = 0;
    const state = this._currentState();
    if (!opts.discard && draftHasContent(state)) {
      this._persistNow();
      this.pendingDraft = {
        state: restoreDraft(serialiseDraft(state, null)),
        source: this.rawCanvas,
        blobP: this._rawBlob(),
      };
    } else {
      this.pendingDraft = null;
      this._queueDraft(() => idbDelete());
    }
    this.isOpen = false;
    this.editor = null;
    this.drag = null;
    for (const fn of this._cleanups.splice(0)) {
      try { fn(); } catch { /* ignore */ }
    }
    if (this.root) this.root.remove();
    this.root = null;
    this.rawCanvas = null;
    this.rawBlobPromise = null;
    this.snap = null;
    this.marks = [];
    this.probeCache = new Map();
    this.drawCanvas = null;
    this.dctx = null;
    this.labelsEl = null;
    this.textarea = null;
    this.sendBtn = null;
    this.statusEl = null;
    this._setButtonHidden(false);
    const app = this.app;
    app._annotatorFreeze = false;
    app.last = performance.now();
  }
}

// Installs the F8 hotkey and the ✎ button, and offers any saved draft. Returns
// null outside a browser DOM.
export function attachAnnotator(app, opts = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  if (!app) return null;
  try {
    if (app.__annotator instanceof Annotator) return app.__annotator;
    ensureStyle();
    const ann = new Annotator(app, opts || {});
    app.__annotator = ann;
    window.__falconAnnotator = ann;
    ann.installHotkey();
    if ((opts || {}).button !== false) ann.installButton();
    ann._loadDraft();
    return ann;
  } catch (err) {
    warn('attach failed', err);
    return null;
  }
}
