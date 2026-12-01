// I-C72 boot/diagnostic overlay. Import FIRST in main.js so it runs before
// every other module evaluates. Shown with ?debug=1 / ?diag=1, and
// automatically on uncaught error / unhandledrejection / webglcontextlost.
const qs = new URLSearchParams(location.search);
const wanted = qs.has('debug') || qs.has('diag');
const state = { stage: 'diag-init', errors: [], texBytes: 0, rbBytes: 0, texCount: 0, caps: null, fps: 0, lost: 0 };
window.__diag = state;
let el = null;

const BPP = { RGBA8: 4, RGB8: 3, RG8: 2, R8: 1, RGBA16F: 8, RGB16F: 6, RG16F: 4, R16F: 2, RGBA32F: 16, RGB32F: 12, RG32F: 8, R32F: 4, DEPTH_COMPONENT24: 4, DEPTH_COMPONENT16: 2, DEPTH_COMPONENT32F: 4, DEPTH24_STENCIL8: 4, R11F_G11F_B10F: 4, SRGB8_ALPHA8: 4, RGBA: 4 };
function bpp(gl, fmt) {
  for (const k in BPP) if (gl[k] === fmt) return BPP[k];
  return 4;
}

function hookGL() {
  const P = window.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
  if (!P) return;
  const wrap = (name, fn) => {
    const o = P[name];
    if (!o) return;
    P[name] = function (...a) { try { fn.call(this, a); } catch (e) { /* diag only */ } return o.apply(this, a); };
  };
  // mip chain ≈ 1.33x on level 0 only
  wrap('texStorage2D', function (a) { state.texBytes += a[1] === 1 ? a[3] * a[4] * bpp(this, a[2]) : a[3] * a[4] * bpp(this, a[2]) * 1.33; state.texCount++; });
  wrap('texStorage3D', function (a) { state.texBytes += a[3] * a[4] * a[5] * bpp(this, a[2]) * (a[1] > 1 ? 1.14 : 1); state.texCount++; });
  wrap('texImage2D', function (a) { if (a[1] === 0 && a.length >= 9 && a[3] && a[4]) { state.texBytes += a[3] * a[4] * bpp(this, a[2]) * 1.33; state.texCount++; } else if (a[1] === 0 && a.length === 6 && a[5] && a[5].width) { state.texBytes += a[5].width * a[5].height * 4 * 1.33; state.texCount++; } });
  wrap('texImage3D', function (a) { if (a[1] === 0) { state.texBytes += a[3] * a[4] * a[5] * bpp(this, a[2]); state.texCount++; } });
  wrap('renderbufferStorage', function (a) { state.rbBytes += a[2] * a[3] * bpp(this, a[1]); });
  wrap('renderbufferStorageMultisample', function (a) { state.rbBytes += a[3] * a[4] * bpp(this, a[2]) * Math.max(1, a[1]); });
  const gc = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...r) {
    const ctx = gc.call(this, type, ...r);
    if (ctx && /webgl/.test(type) && !state.caps) {
      try { collectCaps(ctx, type); } catch (e) { /* ignore */ }
      this.addEventListener('webglcontextlost', () => { state.lost++; state.errors.push('webglcontextlost'); state.send?.('webglcontextlost', 'lost', { mem: { texMB: +mb(state.texBytes), rbMB: +mb(state.rbBytes) } }, true); show(); });
      this.addEventListener('webglcontextrestored', () => { state.errors.push('context restored'); state.send?.('webglcontextrestored', 'restored'); });
    }
    return ctx;
  };
}

function collectCaps(gl, type) {
  const ext = (n) => !!gl.getExtension(n);
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gl2 = type === 'webgl2';
  state.caps = {
    webgl2: gl2,
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?',
    maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    max3D: gl2 ? gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) : 0,
    maxSamples: gl2 ? gl.getParameter(gl.MAX_SAMPLES) : 0,
    colorBufFloat: ext('EXT_color_buffer_float'),
    colorBufHalf: ext('EXT_color_buffer_half_float'),
    floatLinear: ext('OES_texture_float_linear'),
    halfLinear: gl2 || ext('OES_texture_half_float_linear'),
    dpr: window.devicePixelRatio,
    screen: `${screen.width}x${screen.height}`,
  };
}

const mb = (b) => (b / 1048576).toFixed(0);
function render() {
  if (!el) return;
  const c = state.caps || {};
  const heap = performance.memory ? `${mb(performance.memory.usedJSHeapSize)}MB` : 'n/a';
  el.textContent =
    `stage: ${state.stage}\n` +
    `fps: ${state.fps.toFixed(0)}  heap: ${heap}  lost: ${state.lost}\n` +
    `GL: webgl2=${c.webgl2} samples=${c.maxSamples} maxTex=${c.maxTex} max3D=${c.max3D}\n` +
    `    cbFloat=${c.colorBufFloat} cbHalf=${c.colorBufHalf} fLin=${c.floatLinear} hLin=${c.halfLinear}\n` +
    `    ${c.renderer} dpr=${c.dpr} scr=${c.screen}\n` +
    `tex: ${state.texCount} ≈${mb(state.texBytes)}MB  rb(MSAA/depth): ≈${mb(state.rbBytes)}MB\n` +
    (state.errors.length ? 'ERR:\n' + state.errors.slice(-6).join('\n') : '');
}
function show() {
  if (el || !document.body) { if (!el) document.addEventListener('DOMContentLoaded', show, { once: true }); return; }
  el = document.createElement('pre');
  el.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;margin:0;padding:4px 6px;max-width:100vw;box-sizing:border-box;font:10px/1.25 monospace;color:#0f0;background:rgba(0,0,0,.75);white-space:pre-wrap;pointer-events:none';
  document.body.appendChild(el);
  render();
}

export function bootStage(s) { state.stage = s; render(); }
window.__bootStage = bootStage;
state.show = show;

// ---- dev relay (mcp/clientlog_plugin.mjs) ---------------------------------
// Probed once; silently disabled on 404 / network failure (production, Pages).
const T0 = performance.now();
let relay = 'probing'; // 'probing' | 'on' | 'off'
let pending = [];
let sentCaps = false;
let lastStage = '';
function snapshot(kind, msg, extra) {
  let x = null;
  if (kind === 'alive' || kind === 'caps' || kind === 'start') { try { x = window.__diagExtra && window.__diagExtra(); } catch (e) { x = { err: String(e) }; } }
  return Object.assign({
    x,
    t: Date.now(), up: Math.round(performance.now() - T0), ua: navigator.userAgent, href: location.href,
    stage: state.stage, kind, msg: msg == null ? '' : String(msg).slice(0, 600),
  }, extra || {});
}
function post(obj, beacon) {
  const body = JSON.stringify(obj);
  if (beacon && navigator.sendBeacon) { try { navigator.sendBeacon('/__dev/clientlog', body); return; } catch (e) { /* fall through */ } }
  try { fetch('/__dev/clientlog', { method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, keepalive: true }).catch(() => {}); } catch (e) { /* ignore */ }
}
function sendLog(kind, msg, extra, beacon) {
  const o = snapshot(kind, msg, extra);
  if (relay === 'off') return;
  if (relay === 'probing') { if (pending.length < 200) pending.push(o); return; }
  post(o, beacon);
}
function memInfo() {
  return { texMB: +mb(state.texBytes), rbMB: +mb(state.rbBytes), heapMB: performance.memory ? +mb(performance.memory.usedJSHeapSize) : null };
}
try {
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const to = setTimeout(() => { if (ac) ac.abort(); if (relay === 'probing') { relay = 'off'; pending = []; } }, 5000);
  fetch('/__dev/clientlog', { method: 'HEAD', signal: ac ? ac.signal : undefined }).then((r) => {
    clearTimeout(to);
    relay = r.ok ? 'on' : 'off';
    if (relay === 'on') { for (const o of pending) post(o); sendLog('start', 'diag relay on'); }
    pending = [];
  }).catch(() => { relay = 'off'; pending = []; });
} catch (e) { relay = 'off'; }
const origStage = bootStage;
window.__bootStage = (s) => { origStage(s); if (s !== lastStage) { lastStage = s; sendLog('stage', s); } };
const rateWin = [];
for (const lvl of ['error', 'warn']) {
  const orig = console[lvl];
  console[lvl] = function (...a) {
    try {
      const now = performance.now();
      while (rateWin.length && now - rateWin[0] > 1000) rateWin.shift();
      if (rateWin.length < 20) {
        rateWin.push(now);
        sendLog('console.' + lvl, a.map((x) => (x && x.stack) || (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ').slice(0, 200));
      }
    } catch (e) { /* ignore */ }
    return orig.apply(this, a);
  };
}
setInterval(() => {
  if (state.caps && !sentCaps) { sentCaps = true; sendLog('caps', 'gl caps', { caps: state.caps, mem: memInfo() }); }
  sendLog('alive', '', { fps: +state.fps.toFixed(1), mem: memInfo() });
}, 2000);
addEventListener('pagehide', () => sendLog('pagehide', 'pagehide', { mem: memInfo() }, true));
document.addEventListener('visibilitychange', () => sendLog('visibility', document.visibilityState, { mem: memInfo() }, true));
state.send = sendLog;
state.relayHook = true;

hookGL();
addEventListener('error', (e) => {
  const t = e.target;
  if (t && t !== window && t.tagName) { // resource load failure (capture phase)
    const m = `resource error <${t.tagName}> ${(t.currentSrc || t.src || t.href || '').slice(-80)}`;
    state.errors.push(m); sendLog('resource-error', m); return;
  }
  const m = `${e.message} @${(e.filename || '').split('/').pop()}:${e.lineno}:${e.colno}`;
  state.errors.push(m);
  sendLog('error', m, { stack: e.error && e.error.stack, file: e.filename, line: e.lineno, col: e.colno, errType: e.error && e.error.name, hasErr: !!e.error });
  show();
}, true);
addEventListener('unhandledrejection', (e) => { const m = 'rej: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason); state.errors.push(m); sendLog('unhandledrejection', m); show(); });
if (wanted) show();
let frames = 0, t0 = performance.now();
(function tick() {
  frames++;
  const t = performance.now();
  if (t - t0 >= 1000) { state.fps = frames * 1000 / (t - t0); frames = 0; t0 = t; render(); }
  requestAnimationFrame(tick);
})();
