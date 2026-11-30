// Dev-only live tuning panel (docs/features/44-live-tuning-panel.md).
// Ctrl+Shift+K toggles it. Every registered tunable gets a slider grouped by its group.
// Session edits take effect immediately; Save writes src/config/tunables.json through the
// Vite dev endpoint; Revert drops session edits; A/B flips to the saved values
// (hold B while the panel has focus, or use the A/B button).
// Mounted from main.js only under import.meta.env.DEV (dynamic import).
import {
  listTunables, setTunable, clearOverride, setAbSaved, isAbSaved,
  snapshotValues, defaultValues, applyValues, saveToDisk,
} from '../core/tunables.js';

const PANEL_CSS = `
#tune-panel{position:fixed;top:56px;right:12px;width:340px;max-height:calc(100vh - 80px);overflow:auto;
background:rgba(10,14,12,.92);color:#cfe3d6;font:12px/1.35 ui-monospace,Menlo,Consolas,monospace;
border:1px solid #3d6b52;border-radius:6px;padding:8px 10px;z-index:9000;box-shadow:0 4px 18px rgba(0,0,0,.5)}
#tune-panel[hidden]{display:none}
#tune-panel h3{margin:0 0 6px;font-size:12px;letter-spacing:.08em;color:#9fe0b8;display:flex;justify-content:space-between}
#tune-panel .tp-bar{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px}
#tune-panel button{background:#1d2e26;color:#cfe3d6;border:1px solid #3d6b52;border-radius:3px;padding:2px 7px;cursor:pointer;font:inherit}
#tune-panel button:hover:not(:disabled){background:#2a4a3b}
#tune-panel button:disabled{opacity:.45;cursor:default}
#tune-panel button.tp-on{background:#8a5a1a;border-color:#c48a3a;color:#ffe6b8}
#tune-panel details{border-top:1px solid #23392f;padding:4px 0}
#tune-panel summary{cursor:pointer;color:#9fe0b8;text-transform:uppercase;letter-spacing:.06em}
#tune-panel .tp-row{display:grid;grid-template-columns:1fr 64px 18px;gap:4px;align-items:center;margin:4px 0}
#tune-panel .tp-lbl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tune-panel .tp-lbl small{color:#6d8c7b}
#tune-panel input[type=number]{width:64px;background:#0d1511;color:#cfe3d6;border:1px solid #2d4a3d;font:inherit;padding:1px 3px}
#tune-panel input[type=range]{grid-column:1 / 3;width:100%}
#tune-panel .tp-mark{color:#e8b64a;text-align:center}
#tune-panel .tp-status{margin-top:6px;color:#9fe0b8;min-height:1.3em;white-space:pre-wrap}
#tune-panel .tp-status.tp-err{color:#ff8a7a}
`;

const GROUP_OPEN_KEY = 'falcon.tune.open';
let panel = null;
let statusEl = null;
let abBtn = null;
let saveBtn = null;
const rows = new Map(); // id -> { input, num, mark, value }
const groupEls = new Map(); // group -> details element
let timer = 0;
let abHeld = false;

function el(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else n.setAttribute(k, v);
  }
  if (text !== undefined) n.textContent = text;
  return n;
}

function setStatus(msg, isErr = false) {
  if (!statusEl) return;
  statusEl.textContent = msg;
  statusEl.classList.toggle('tp-err', !!isErr);
}

function fmt(v, step) {
  const dec = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step)) + 1));
  return Number(v).toFixed(dec).replace(/\.?0+$/, '') || '0';
}

function buildRow(t) {
  const row = el('div', { class: 'tp-row' });
  const lbl = el('div', { class: 'tp-lbl', title: t.id });
  lbl.append(t.label, ' ', el('small', {}, t.id));
  const range = el('input', { type: 'range', min: t.min, max: t.max, step: t.step });
  const num = el('input', { type: 'number', min: t.min, max: t.max, step: t.step });
  const mark = el('button', { title: 'reset to saved value', class: 'tp-mark' }, '•');
  mark.style.background = 'none';
  mark.style.border = 'none';

  const apply = (v) => {
    setTunable(t.id, Number(v));
    refreshRows();
  };
  range.addEventListener('input', () => apply(range.value));
  num.addEventListener('change', () => {
    if (Number.isFinite(Number(num.value))) apply(num.value);
  });
  mark.addEventListener('click', () => {
    clearOverride(t.id);
    refreshRows();
  });
  row.append(lbl, num, mark, range);
  rows.set(t.id, { range, num, mark, lbl, row });
  return row;
}

function ensureGroup(name) {
  if (groupEls.has(name)) return groupEls.get(name);
  const det = el('details', { 'data-group': name });
  const open = sessionStorage.getItem(GROUP_OPEN_KEY + '.' + name);
  if (open === null || open === '1') det.open = true;
  det.addEventListener('toggle', () => {
    sessionStorage.setItem(GROUP_OPEN_KEY + '.' + name, det.open ? '1' : '0');
  });
  det.append(el('summary', {}, name));
  groupEls.set(name, det);
  return det;
}

function rebuildRows() {
  const list = listTunables();
  const body = panel.querySelector('.tp-body');
  const seen = new Set();
  for (const t of list) {
    seen.add(t.id);
    if (!rows.has(t.id)) {
      const det = ensureGroup(t.group);
      if (!det.isConnected) body.append(det);
      det.append(buildRow(t));
    }
    const r = rows.get(t.id);
    r.range.min = r.num.min = t.min;
    r.range.max = r.num.max = t.max;
    r.range.step = r.num.step = t.step;
  }
  for (const id of [...rows.keys()]) {
    if (!seen.has(id)) rows.get(id).row.remove();
  }
  refreshRows();
}

// Sync all widgets to the module state (slider skipped while the user drags it).
function refreshRows() {
  if (!panel) return;
  const abOn = isAbSaved();
  for (const t of listTunables()) {
    const r = rows.get(t.id);
    if (!r) continue;
    const isFocused = document.activeElement === r.range || document.activeElement === r.num;
    if (!isFocused) {
      r.range.value = String(t.value);
      r.num.value = fmt(t.value, t.step);
    }
    const dirty = abOn ? false : t.overridden && t.value !== t.saved;
    r.mark.style.visibility = t.overridden ? 'visible' : 'hidden';
    r.mark.classList.toggle('tp-dirty', dirty);
    r.mark.style.color = dirty ? '#e8b64a' : '#7fa893';
    r.mark.title = t.overridden
      ? `changed in session (saved ${fmt(t.saved, t.step)}, default ${fmt(t.default, t.step)}) - click to reset`
      : 'matches saved value';
  }
  if (abBtn) abBtn.classList.toggle('tp-on', abOn);
  if (saveBtn) saveBtn.disabled = abOn;
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok || !json || json.ok === false) {
    throw new Error((json && json.error) || `HTTP ${res.status}`);
  }
  return json;
}

async function onSave() {
  try {
    const json = await saveToDisk();
    setStatus(`Saved ${json.count} value(s) to ${json.file}.`);
    refreshRows();
  } catch (err) {
    setStatus(`Save failed: ${err.message}`, true);
  }
}

async function onSnapshot() {
  try {
    const json = await postJson('/__dev/tunables/snapshot', { values: snapshotValues() });
    setStatus(`Snapshot written: ${json.file}`);
  } catch (err) {
    setStatus(`Snapshot failed: ${err.message}`, true);
  }
}

function onRevert() {
  clearOverride();
  refreshRows();
  setStatus('Session edits reverted to saved values.');
}

function onResetAll() {
  const defs = defaultValues();
  applyValues(defs);
  setStatus('All tunables set to code defaults (session only; Save to keep).');
  refreshRows();
}

function onAbToggle() {
  setAbSaved(!isAbSaved());
  refreshRows();
}

function buildPanel() {
  const style = el('style', { 'data-tune-panel': '' });
  style.textContent = PANEL_CSS;
  document.head.append(style);

  panel = el('div', { id: 'tune-panel', hidden: '' });
  const title = el('h3', {}, 'TUNABLES');
  title.append(el('small', {}, 'Ctrl+Shift+K'));
  saveBtn = el('button', { title: 'write values to src/config/tunables.json' }, 'Save');
  const revertBtn = el('button', { title: 'drop session edits' }, 'Revert');
  abBtn = el('button', { title: 'show saved values (hold B while focused)' }, 'A/B');
  const snapBtn = el('button', { title: 'write current values to .temp/tunables/' }, 'Snapshot');
  const resetBtn = el('button', { title: 'set everything to code defaults (session)' }, 'Defaults');
  saveBtn.addEventListener('click', onSave);
  revertBtn.addEventListener('click', onRevert);
  abBtn.addEventListener('click', onAbToggle);
  snapBtn.addEventListener('click', onSnapshot);
  resetBtn.addEventListener('click', onResetAll);
  const bar = el('div', { class: 'tp-bar' });
  bar.append(saveBtn, revertBtn, abBtn, snapBtn, resetBtn);
  statusEl = el('div', { class: 'tp-status' });
  const body = el('div', { class: 'tp-body' });
  panel.append(title, bar, body, statusEl);
  document.body.append(panel);
  rebuildRows();
}

function isOpen() {
  return !!panel && !panel.hidden;
}

export function setTunePanelOpen(on) {
  if (!panel) return;
  panel.hidden = !on;
  if (on) {
    rebuildRows();
    clearInterval(timer);
    timer = setInterval(refreshRows, 250);
  } else {
    clearInterval(timer);
    timer = 0;
    if (abHeld) {
      abHeld = false;
      setAbSaved(false);
    }
  }
}

function isTextTarget(t) {
  return !!t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && t.type !== 'range'));
}

/**
 * Mount the panel (dev only). Installs a capture-phase listener so Ctrl+Shift+K and
 * hold-B A/B run before the flight input handlers; B is only taken while the panel
 * has focus so flight brake (B) keeps working otherwise.
 */
export function mountTunePanel() {
  if (typeof document === 'undefined' || panel) return;
  buildPanel();
  // Bridge hook (tune_set { panel }): open/close and query without importing this module.
  window.__tunePanel = { setOpen: setTunePanelOpen, isOpen };
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyK' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      if (e.repeat) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setTunePanelOpen(!isOpen());
      return;
    }
    if (e.code === 'KeyB' && isOpen() && panel.contains(document.activeElement) && !isTextTarget(document.activeElement)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat && !abHeld) {
        abHeld = true;
        setAbSaved(true);
        refreshRows();
      }
    }
  }, true);
  window.addEventListener('keyup', (e) => {
    if (e.code === 'KeyB' && abHeld) {
      e.preventDefault();
      e.stopImmediatePropagation();
      abHeld = false;
      setAbSaved(false);
      refreshRows();
    }
  }, true);
  window.addEventListener('blur', () => {
    if (abHeld) {
      abHeld = false;
      setAbSaved(false);
      refreshRows();
    }
  });
}
