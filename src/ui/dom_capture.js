// Dev annotator helper: rasterises the visible DOM screens (menu, pause, controls
// overlay, crash, inspector map) into a transparent canvas the same size as the
// WebGL frame, so an F8 capture shows what the pilot saw, not only the 3D scene.
//
// Method: each visible `.screen` is cloned with its computed styles inlined,
// placed at its on-screen rectangle inside an SVG <foreignObject>, and drawn
// onto a canvas as an SVG image. Form values, checkboxes, selects and canvases
// are copied explicitly. Anything that cannot be drawn (external images or
// fonts that taint the canvas, pseudo-elements, backdrop-filter) is left out.
//
// Fails soft: captureDomScreens() never throws. On failure it returns
// canvas: null and a status string, and the annotator keeps the WebGL frame.
//
// The top of this file is pure (Node-testable); DOM access is inside functions.

export const SCREEN_SELECTOR = '.screen';
const DRAW_TIMEOUT_MS = 2500;
const TEXT_MAX = 60;
const OWN_SELECTOR = '#falcon-annotator, #falcon-annotator-btn, #falcon-annotator-toast, #falcon-annotator-restore';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE']);

/** Collapses whitespace and cuts to `max` characters (with an ellipsis). */
export function truncateText(text, max = TEXT_MAX) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

/**
 * Normalises a raw hit ({ id, tag, text }) into the element record stored per mark.
 * `id` is the element's own id or its closest id'd ancestor's id, or null.
 */
export function makeElementRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : null,
    tag: typeof raw.tag === 'string' ? raw.tag.toLowerCase() : null,
    text: truncateText(raw.text, TEXT_MAX),
  };
}

/** Picks the first hit that is not part of the annotator's own UI. */
export function pickHit(hits) {
  for (const h of hits || []) {
    if (h && !h.own) return h;
  }
  return null;
}

/** Element record for the topmost non-annotator element at a point (browser only). */
export function hitElementRecord(doc, x, y, ownRoot = null) {
  let list = [];
  const prevDisplay = ownRoot ? ownRoot.style.display : '';
  if (ownRoot) ownRoot.style.display = 'none';
  try {
    list = doc.elementsFromPoint(x, y) || [];
  } catch {
    list = [];
  } finally {
    if (ownRoot) ownRoot.style.display = prevDisplay;
  }
  const hits = list
    .filter((el) => el && el !== doc.documentElement && el !== doc.body)
    .map((el) => ({
      own: !!el.closest(OWN_SELECTOR),
      id: (el.closest('[id]') || {}).id || null,
      tag: el.tagName,
      text: el.textContent,
    }));
  return makeElementRecord(pickHit(hits));
}

/** Stable label for a screen in note.json: its id, or 'screen' when it has none. */
export function screenId(el) {
  return (el && el.id) || 'screen';
}

/** Visible `.screen` elements, lowest z-index first (DOM order breaks ties). */
export function visibleScreens(doc = document) {
  const out = [];
  doc.querySelectorAll(SCREEN_SELECTOR).forEach((el, order) => {
    if (el.classList.contains('hidden')) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return;
    const z = parseInt(cs.zIndex, 10);
    out.push({ el, order, z: Number.isFinite(z) ? z : 0 });
  });
  out.sort((a, b) => (a.z - b.z) || (a.order - b.order));
  return out.map((s) => s.el);
}

const SKIP_PROP = /^(animation|transition)/;

function inlineComputed(src, dst) {
  const cs = getComputedStyle(src);
  let css = '';
  for (let i = 0; i < cs.length; i++) {
    const p = cs[i];
    if (SKIP_PROP.test(p)) continue;
    css += `${p}:${cs.getPropertyValue(p)};`;
  }
  dst.setAttribute('style', css);
  return css;
}

function cloneTree(doc, src) {
  if (src.nodeType === 3) return doc.createTextNode(src.nodeValue);
  if (src.nodeType !== 1 || SKIP_TAGS.has(src.tagName)) return null;
  if (src.tagName === 'CANVAS') {
    // Pixels do not survive cloning; copy the bitmap as an image instead.
    const img = doc.createElement('img');
    img.setAttribute('src', src.toDataURL('image/png'));
    inlineComputed(src, img);
    return img;
  }
  const dst = doc.createElementNS(src.namespaceURI, src.localName);
  for (const a of Array.from(src.attributes)) {
    if (/^on/i.test(a.name) || a.name === 'style' || a.name.includes(':')) continue;
    dst.setAttribute(a.name, a.value);
  }
  inlineComputed(src, dst);
  if (src.tagName === 'INPUT') {
    if (src.type === 'checkbox' || src.type === 'radio') {
      if (src.checked) dst.setAttribute('checked', '');
    } else {
      dst.setAttribute('value', src.value);
    }
  } else if (src.tagName === 'TEXTAREA') {
    dst.textContent = src.value;
  } else if (src.tagName === 'SELECT') {
    if (src.selectedIndex >= 0) dst.options[src.selectedIndex]?.setAttribute('selected', '');
  }
  for (const child of Array.from(src.childNodes)) {
    if (src.tagName === 'TEXTAREA') break;
    const c = cloneTree(doc, child);
    if (c) dst.appendChild(c);
  }
  return dst;
}

function svgMarkup(doc, screens, W, H) {
  const XHTML = 'http://www.w3.org/1999/xhtml';
  const wrap = doc.createElementNS(XHTML, 'div');
  wrap.setAttribute('style', `position:relative;width:${W}px;height:${H}px;overflow:hidden;`);
  for (const screen of screens) {
    const r = screen.getBoundingClientRect();
    const node = cloneTree(doc, screen);
    if (!node) continue;
    // Keep the screen where it was on the page (it is position:fixed in the live page).
    node.setAttribute('style', (node.getAttribute('style') || '') +
      `;position:absolute;inset:auto;margin:0;transform:none;left:${r.left}px;top:${r.top}px;` +
      `width:${r.width}px;height:${r.height}px;`);
    wrap.appendChild(node);
  }
  const xml = new XMLSerializer().serializeToString(wrap);
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '">' +
    '<foreignObject x="0" y="0" width="' + W + '" height="' + H + '">' + xml + '</foreignObject></svg>';
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => reject(new Error('svg image timed out')), DRAW_TIMEOUT_MS);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); reject(new Error('svg image failed to load')); };
    img.src = src;
  });
}

/**
 * Draws the visible DOM screens onto a new transparent canvas of `width` x `height`
 * pixels (the WebGL frame size). Returns { canvas, screens, status }:
 *   canvas   HTMLCanvasElement, or null when nothing was drawn
 *   screens  ids of the screens included ([] when none were visible)
 *   status   'ok' | 'none' | 'failed: <reason>'
 */
export async function captureDomScreens(width, height, doc = document, win = window) {
  let screens = [];
  try {
    screens = visibleScreens(doc);
    const ids = screens.map(screenId);
    if (screens.length === 0) return { canvas: null, screens: [], status: 'none' };
    const W = Math.max(1, Math.round(win.innerWidth));
    const H = Math.max(1, Math.round(win.innerHeight));
    const svg = svgMarkup(doc, screens, W, H);
    const img = await loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
    const canvas = doc.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2D context');
    ctx.drawImage(img, 0, 0, width, height);
    // A tainted canvas (external resource in the SVG) throws here; treat it as a failed capture.
    ctx.getImageData(0, 0, 1, 1);
    return { canvas, screens: ids, status: 'ok' };
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    return { canvas: null, screens: screens.map(screenId), status: 'failed: ' + reason };
  }
}
