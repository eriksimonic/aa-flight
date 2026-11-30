// Texture Lab panel (task I-C30): a TEXLAB button in the Free Cam bar (before
// MAP) that opens a floating panel driving src/app/texlab_preview.js. All DOM
// work happens inside mountTexLabPanel, so importing this module is Node-safe.
import { setTexLabPreview, texLabState, onTexLabChange, TEXLAB_CLASSES, TEXLAB_MODES } from '../app/texlab_preview.js';

const PANEL_CSS = [
  'position:fixed', 'right:16px', 'bottom:70px', 'z-index:27', 'display:none',
  'width:300px', 'padding:10px 12px', 'box-sizing:border-box',
  'font:11px/1.4 monospace', 'letter-spacing:0.04em', 'color:#d7ffe5',
  'background:rgba(8,16,12,0.86)', 'border:1px solid rgba(141,255,180,0.35)',
  'border-radius:4px', 'backdrop-filter:blur(6px)',
].join(';');
const ROW_CSS = 'display:flex;align-items:center;gap:6px;margin:5px 0;';
const LABEL_CSS = 'width:74px;flex:none;color:#8ea298;';
const INPUT_CSS = 'flex:1;min-width:0;font:inherit;color:#d7ffe5;background:rgba(141,255,180,0.08);border:1px solid rgba(141,255,180,0.25);border-radius:3px;padding:2px 4px;';
const BTN_CSS = 'font:inherit;color:#d7ffe5;background:rgba(141,255,180,0.1);border:1px solid rgba(141,255,180,0.35);border-radius:3px;padding:4px 8px;cursor:pointer;';

function el(tag, css, text) {
  const n = document.createElement(tag);
  if (css) n.style.cssText = css;
  if (text !== undefined) n.textContent = text;
  return n;
}

function row(label, control) {
  const r = el('div', ROW_CSS);
  r.appendChild(el('span', LABEL_CSS, label));
  r.appendChild(control);
  return r;
}

function slider(min, max, step, onInput) {
  const s = el('input', 'flex:1;min-width:0;');
  s.type = 'range';
  s.min = String(min);
  s.max = String(max);
  s.step = String(step);
  s.addEventListener('input', () => onInput(Number(s.value)));
  return s;
}

function select(options, onChange) {
  const s = el('select', INPUT_CSS);
  for (const name of options) {
    const o = el('option', '', name);
    o.value = name;
    s.appendChild(o);
  }
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

/**
 * Mount the TEXLAB button into the Free Cam bar and build the panel.
 * `bar` is #freecam-bar; the button is inserted before #freecam-map.
 * Ctrl+Shift+L toggles the panel in any camera mode.
 * Returns { refresh, setOpen, toggle, isOpen, root }.
 */
export function mountTexLabPanel(bar) {
  if (!bar || typeof document === 'undefined') return null;

  const btn = el('button', '', 'TEXLAB');
  btn.id = 'freecam-texlab-btn';
  btn.title = 'Texture Lab: live tile preview over the terrain (Ctrl+Shift+L anywhere)';
  const mapBtn = document.getElementById('freecam-map');
  if (mapBtn && mapBtn.parentNode === bar) bar.insertBefore(btn, mapBtn);
  else bar.appendChild(btn);

  const root = el('div', PANEL_CSS);
  root.id = 'texlab-panel';
  document.body.appendChild(root);

  const head = el('div', 'display:flex;align-items:center;gap:8px;margin-bottom:6px;');
  head.appendChild(el('span', 'flex:1;color:#8dffb4;letter-spacing:0.2em;', 'TEXTURE LAB'));
  const abBtn = el('button', BTN_CSS, 'A/B');
  abBtn.title = 'Toggle the tile preview on and off';
  head.appendChild(abBtn);
  root.appendChild(head);

  const urlIn = el('input', INPUT_CSS);
  urlIn.type = 'text';
  urlIn.placeholder = 'tile URL, e.g. /__texlab/file/run/name';
  urlIn.addEventListener('change', () => apply({ url: urlIn.value.trim(), on: true }));
  root.appendChild(row('URL', urlIn));

  const fileIn = el('input', 'font:inherit;color:#d7ffe5;max-width:100%;');
  fileIn.type = 'file';
  fileIn.accept = 'image/png,image/jpeg,image/webp';
  fileIn.addEventListener('change', () => {
    const f = fileIn.files && fileIn.files[0];
    if (!f) return;
    const objUrl = URL.createObjectURL(f);
    urlIn.value = f.name;
    apply({ url: objUrl, on: true });
  });
  root.appendChild(row('File', fileIn));

  const clsSel = select(Object.keys(TEXLAB_CLASSES), (v) => apply({ cls: v }));
  root.appendChild(row('Class', clsSel));

  const modeSel = select(Object.keys(TEXLAB_MODES), (v) => apply({ mode: v }));
  root.appendChild(row('Mode', modeSel));

  const scaleS = slider(2, 80, 1, (v) => apply({ scale: v }));
  root.appendChild(row('Scale m', scaleS));
  const scaleReadout = el('span', 'color:#8ea298;', '');
  root.appendChild(scaleReadout);

  const strS = slider(0, 1.5, 0.05, (v) => apply({ strength: v }));
  root.appendChild(row('Strength', strS));

  const antiS = slider(0, 1, 0.05, (v) => apply({ antiTile: v }));
  root.appendChild(row('Anti-tile', antiS));

  const fadeS = slider(200, 20000, 100, (v) => apply({ fade: v }));
  root.appendChild(row('Fade m', fadeS));

  const status = el('div', 'margin-top:6px;color:#8ea298;white-space:normal;');
  root.appendChild(status);

  function apply(patch) {
    try {
      setTexLabPreview(patch);
    } catch (err) {
      status.textContent = 'error: ' + err.message;
      return;
    }
    refresh();
  }

  function refresh() {
    const s = texLabState();
    abBtn.style.background = s.on ? 'rgba(141,255,180,0.35)' : 'rgba(141,255,180,0.1)';
    btn.classList.toggle('on', s.on);
    if (document.activeElement !== urlIn && !s.url.startsWith('blob:')) urlIn.value = s.url;
    clsSel.value = s.cls;
    modeSel.value = s.mode;
    scaleS.value = String(s.scale);
    strS.value = String(s.strength);
    antiS.value = String(s.antiTile);
    fadeS.value = String(s.fade);
    scaleReadout.textContent = `${s.scale} m/tile · shader ${s.shaderOn ? 'on' : 'off'}`;
    status.textContent = s.error ? s.error : s.url ? (s.loaded ? 'tile loaded' : 'loading tile…') : 'no tile set (neutral grey)';
  }

  function setOpen(open) {
    root.style.display = open ? 'block' : 'none';
    if (open) refresh();
  }

  const isOpen = () => root.style.display !== 'none';
  const toggle = () => setOpen(!isOpen());

  btn.addEventListener('click', toggle);
  abBtn.addEventListener('click', () => apply({ on: !texLabState().on }));

  // Ctrl+Shift+L opens the panel from anywhere (flight, chase or Free Cam): the
  // Free Cam bar that holds the TEXLAB button is hidden outside Free Cam.
  // Capture phase + stopImmediatePropagation so plain L (wingman) never fires.
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyL' || !e.ctrlKey || !e.shiftKey || e.altKey || e.repeat) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toggle();
  }, true);

  // Async tile load finished/failed: update the status line if the panel is visible.
  onTexLabChange(() => { if (isOpen()) refresh(); });

  refresh();
  return { refresh, setOpen, toggle, isOpen, root };
}
