import { paintMarks } from '../../src/ui/annot_paint.js';

// Review page (dev only, served at /__review/). Gallery at /__review/, one batch at /__review/<id>.
// Batch data: GET /__review/api/batch/<id>. Images: /__review/file/<id>/<rel>. Send: POST /__review/api/send/<id>.
// Text is always set with textContent (titles, hints and notes come from files and users).

const BASE = '/__review';
const VERDICTS = ['keep', 'reject', 'comment'];
const MODES = ['side', 'wipe', 'flick', 'diff'];
const MODE_LABEL = { side: 'Side by side', wipe: 'Wipe', flick: 'Flick', diff: 'Diff' };
const MODE_HELP = {
  side: 'Side by side: before left, after right.',
  wipe: 'Wipe: move the pointer to slide between before and after.',
  flick: 'Flick: one image at a time, in place.',
  diff: 'Diff: bright pixels changed.',
};
const KEYS_HELP = 'Space: flick before/after. Click: 4x zoom (in draw mode, click or drag to mark). Keys: ← → navigate · K R C verdict · M mode · G golden · D draw, 1 pin 2 arrow 3 box 4 pen · Ctrl+Z or Backspace undo mark · Enter send · ? help';
const ZOOM = 4; // screen px per image px in the zoom overlay (nearest neighbour)
// Marks: same limits as mcp/review/plugin.mjs (the server refuses anything beyond them).
const MARK_KINDS = ['pin', 'arrow', 'box', 'pen'];
const TOOLS = [
  { id: 'pin', key: '1', label: 'Pin' },
  { id: 'arrow', key: '2', label: 'Arrow' },
  { id: 'box', key: '3', label: 'Box' },
  { id: 'pen', key: '4', label: 'Pen' },
];
const MARKS_MAX = 50;
const MARK_TEXT_MAX = 500;
const PEN_MAX = 500;
const MARK_COLOR = '#ffd21f';

const app = document.getElementById('app');
const statusEl = document.getElementById('status');
const crumb = document.getElementById('crumb');
const helpEl = document.getElementById('help');

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = kind;
}

function fileUrl(id, rel) {
  return `${BASE}/file/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
}

async function getJson(url, opts) {
  const r = await fetch(url, opts);
  let body = null;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  if (!r.ok) throw new Error((body && body.error) || `HTTP ${r.status}`);
  return body;
}

function fmtMean(v) {
  return v === null || v === undefined ? 'n/a' : Number(v).toFixed(2);
}

function fmtPct(v) {
  return v === null || v === undefined ? 'n/a' : `${Number(v).toFixed(2)}%`;
}

function fmtTime(iso) {
  return iso ? iso.replace('T', ' ').slice(0, 16) : '';
}

// ---------- gallery ----------

function batchLink(b) {
  return el('a', { href: `${BASE}/${encodeURIComponent(b.id)}` }, b.title);
}

function driftTag(b) {
  return b.driftCount ? el('span', { class: 'tag drift', text: `golden drift ${b.driftCount}` }) : null;
}

async function showGallery() {
  crumb.textContent = '';
  app.replaceChildren(el('p', { class: 'muted', text: 'Loading batches…' }));
  let data;
  try {
    data = await getJson(`${BASE}/api/batches`);
  } catch (e) {
    app.replaceChildren(el('p', { class: 'error-text', text: `Could not list batches: ${e.message}` }));
    return;
  }
  if (!data.batches.length) {
    app.replaceChildren(
      el('p', { class: 'muted' }, 'No batches yet. Build one with scripts/review/make_review.mjs (see docs/features/45-review-page.md).'),
    );
    return;
  }
  // The API already returns newest first.
  const pending = data.batches.filter((b) => !b.sent);
  const pendingSec = el('section', { class: 'pending' },
    el('h2', { text: pending.length ? `Pending review (${pending.length})` : 'Pending review' }),
    pending.length
      ? el('div', { class: 'pcards' }, pending.map((b) => el('a', { class: 'pcard', href: `${BASE}/${encodeURIComponent(b.id)}` },
        el('div', { class: 'ptitle', text: b.title }),
        b.summary ? el('div', { class: 'psum', text: b.summary }) : null,
        el('div', { class: 'pmeta' },
          b.issues.map((i) => el('span', { class: 'tag', text: i })),
          driftTag(b),
          el('span', { class: 'muted', text: [`${b.pairs} view(s)`, b.worker ? `worker ${b.worker}` : '', fmtTime(b.created)].filter(Boolean).join(' · ') })))))
      : el('p', { class: 'muted', text: 'Nothing waiting: every batch has been sent.' }));

  const rows = data.batches.map((b) =>
    el('tr', { class: b.sent ? 'done' : 'open' },
      el('td', {}, b.sent ? el('span', { class: 'tag sent', text: 'reviewed' }) : el('span', { class: 'tag pending', text: 'pending' })),
      el('td', {}, batchLink(b), b.summary ? el('div', { class: 'muted small', text: b.summary.split('\n')[0] }) : null),
      el('td', {}, b.issues.map((i) => el('span', { class: 'tag', text: i }))),
      el('td', { text: b.worker || '–' }),
      el('td', { text: String(b.pairs) }),
      el('td', { text: fmtMean(b.maxMeanDiff) }),
      el('td', {}, driftTag(b) || el('span', { class: 'muted', text: 'no drift' })),
      el('td', { class: 'muted nowrap', text: fmtTime(b.created) }),
    ),
  );
  app.replaceChildren(
    pendingSec,
    el('h2', { text: 'All batches (newest first)' }),
    el('table', { class: 'batches' },
      el('thead', {}, el('tr', {},
        ...['Status', 'Batch', 'Issues', 'Worker', 'Views', 'Max mean diff', 'Golden', 'Created'].map((h) => el('th', { text: h })))),
      el('tbody', {}, rows)),
  );
  setStatus(`${data.batches.length} batch(es), ${pending.length} pending`);
}

// ---------- batch ----------

function buildItems(manifest, saved) {
  const savedMap = new Map(((saved && saved.items) || []).map((i) => [i.name, i]));
  const hints = manifest.hints || {};
  const hintFor = (name) => hints[String(name).replace(/\.png$/i, '')] || '';
  const items = [];
  for (const p of manifest.pairs || []) {
    items.push({
      name: p.name, group: 'Pairs', before: p.before, after: p.after, diff: p.diff,
      mean: p.meanAll, pct: p.pctChanged, status: p.status, hint: p.hint || hintFor(p.name),
    });
  }
  for (const g of manifest.golden || []) {
    if (!g.reference) continue;
    items.push({
      name: g.name, group: 'Golden', before: g.reference, after: `after/${g.name}.png`, diff: null,
      mean: g.meanAll, pct: g.pctOver, status: g.status, quote: g.quote, hint: g.hint || hintFor(g.name),
      golden: g,
    });
  }
  for (const it of items) {
    const s = savedMap.get(it.name);
    it.verdict = s ? s.verdict : null;
    it.comment = s ? s.comment || '' : '';
    it.marks = cleanMarks(s && s.marks);
  }
  return items;
}

const state = {
  id: null,
  manifest: null,
  items: [],
  cur: 0,
  mode: 'side',
  flickA: true,
  wipe: 50,
  zoom: null, // {nx, ny} in [0,1] image coordinates while the zoom overlay is open
  u: 0.5,
  v: 0.5,
  goldenOpen: false,
  refs: null,
  draw: false, // draw mode: pointer drags add marks instead of zooming
  tool: 'pin',
  drag: null, // in-progress mark: {tool, r (image rect), pts}
  pending: null, // mark whose label the label box is editing
};

function sentNote(saved) {
  if (!saved || !saved.updated) return 'not sent yet';
  return `last sent ${fmtTime(saved.updated)}`;
}

async function showBatch(id) {
  crumb.textContent = `/ ${id}`;
  app.replaceChildren(el('p', { class: 'muted', text: 'Loading batch…' }));
  let data;
  try {
    data = await getJson(`${BASE}/api/batch/${encodeURIComponent(id)}`);
  } catch (e) {
    app.replaceChildren(el('p', { class: 'error-text' }, `Batch "${id}": ${e.message}. `, el('a', { href: `${BASE}/` }, 'back to list')));
    return;
  }
  state.id = id;
  state.manifest = data.manifest;
  state.items = buildItems(data.manifest, data.verdicts);
  // Browser copy of the marks wins over verdicts.json (it is written on every change).
  const local = loadLocalMarks(id);
  for (const it of state.items) {
    if (Array.isArray(local[it.name])) it.marks = cleanMarks(local[it.name]);
  }
  state.pending = null;
  state.drag = null;
  state.cur = 0;
  state.zoom = null;
  state.savedAt = sentNote(data.verdicts);
  state.goldenOpen = false;
  document.title = `Review: ${data.manifest.title || id}`;
  crumb.textContent = `/ ${data.manifest.title || id}`;
  if (!state.items.length) {
    app.replaceChildren(batchHead(data.manifest), el('p', { class: 'muted', text: 'This batch has no pairs.' }));
    return;
  }
  buildBatchDom();
  paintAll();
  setStatus(state.savedAt);
}

// Batch header: what is being reviewed (title, summary, issues, worker, created, numbers).
function batchHead(m) {
  const drift = (m.golden || []).filter((g) => g.drift);
  const meta = el('div', { class: 'bmeta' },
    (m.issues || []).map((i) => el('span', { class: 'tag', text: i })),
    m.worker ? el('span', { text: `worker ${m.worker}` }) : null,
    m.created ? el('span', { text: `created ${fmtTime(m.created)}` }) : null,
    el('span', { text: `${(m.pairs || []).length} view(s)` }),
    m.maxMeanDiff !== null && m.maxMeanDiff !== undefined ? el('span', { text: `max mean diff ${fmtMean(m.maxMeanDiff)}` }) : null,
    drift.length ? el('span', { class: 'tag drift', text: `golden drift: ${drift.map((g) => g.name).join(', ')}` }) : null);
  return el('div', { class: 'bhead' },
    el('h1', { text: m.title || state.id }),
    m.summary ? el('p', { class: 'bsum', text: m.summary }) : null,
    meta);
}

// Static layout: header, list, bar, hint, viewer, golden panel, verdict box, send bar. Updated by paintAll().
function buildBatchDom() {
  const name = el('span', { class: 'name', id: 'curname' });
  const stats = el('span', { class: 'stats', id: 'curstats' });
  const modeBtns = MODES.map((md) => el('button', { type: 'button', 'data-mode': md, onclick: () => setMode(md) }, MODE_LABEL[md]));
  const zoomBtn = el('button', { type: 'button', id: 'zoombtn', onclick: () => toggleZoom() }, 'Zoom 4x');
  const goldBtn = el('button', { type: 'button', id: 'goldbtn', onclick: () => toggleGolden() }, 'Golden');
  const bar = el('div', { class: 'bar' }, name, stats, ...modeBtns, zoomBtn, goldBtn);
  const drawBtn = el('button', { type: 'button', id: 'drawbtn', onclick: () => toggleDraw() }, 'Draw (D)');
  const toolBtns = TOOLS.map((t) => el('button', { type: 'button', 'data-tool': t.id, onclick: () => setTool(t.id) }, `${t.key} ${t.label}`));
  const undoBtn = el('button', { type: 'button', onclick: () => undoMark() }, 'Undo (Ctrl+Z)');
  const clearBtn = el('button', { type: 'button', id: 'clearmarks', onclick: () => clearMarks() }, 'Clear marks');
  const markCount = el('span', { class: 'stats', id: 'markcount' });
  const labelIn = el('input', {
    type: 'text', id: 'marklabel', maxlength: String(MARK_TEXT_MAX), 'aria-label': 'Mark label',
    placeholder: 'Label for the new mark: Enter confirms, Esc leaves it empty',
  });
  labelIn.addEventListener('input', () => {
    if (!state.pending) return;
    state.pending.text = labelIn.value.slice(0, MARK_TEXT_MAX);
    saveLocalMarks();
    paintOverlays();
  });
  labelIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finishLabel(false); }
    else if (e.key === 'Escape') { e.preventDefault(); finishLabel(true); }
  });
  const drawBar = el('div', { class: 'bar drawbar', id: 'drawbar' }, drawBtn, ...toolBtns, undoBtn, clearBtn, markCount, labelIn);
  const viewHint = el('div', { class: 'vhint', id: 'vhint' });
  const viewer = el('div', { class: 'viewer', id: 'viewer' });
  viewer.addEventListener('pointermove', (e) => {
    const r = viewer.getBoundingClientRect();
    state.u = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    state.v = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    state.px = e.clientX;
    state.py = e.clientY;
    updatePointer();
    onDrawMove(e);
  });
  viewer.addEventListener('pointerdown', onDrawDown);
  viewer.addEventListener('pointerup', onDrawUp);
  viewer.addEventListener('pointercancel', () => {
    state.drag = null;
    paintOverlays();
  });
  viewer.addEventListener('click', (e) => {
    if (state.draw) return; // draw mode: the pointer drag already did the work
    if (state.zoom) closeZoom();
    else openZoomAt(e.clientX, e.clientY);
  });
  const keys = el('div', { class: 'hint', id: 'keyshelp' });
  const golden = el('div', { class: 'panel golden hidden', id: 'golden' });
  const verdictBox = el('div', { class: 'box verdict-box', id: 'verdict' });
  const sendNote = el('textarea', { id: 'note', placeholder: 'Overall note (optional)', 'aria-label': 'Overall note' });
  sendNote.value = '';
  const sendBtn = el('button', { type: 'button', class: 'send', id: 'sendbtn', onclick: () => send() }, 'Send review');
  const sendMeta = el('div', { class: 'meta', id: 'sendmeta' });
  const sendBar = el('div', { class: 'box sendbar' }, el('h4', { text: 'Send' }), sendNote, sendBtn, sendMeta);
  const sideCol = el('div', { class: 'side', id: 'list' });
  const mainCol = el('div', { class: 'main' }, bar, drawBar, viewHint, viewer, keys, golden, el('div', { class: 'panel' }, verdictBox, sendBar));
  app.replaceChildren(el('div', { class: 'batch-wrap' }, batchHead(state.manifest), el('div', { class: 'batch' }, sideCol, mainCol)));
  state.refs = {
    list: sideCol, name, stats, viewHint, viewer, keys, golden, verdictBox, sendNote, sendMeta, sendBtn, zoomBtn, goldBtn, modeBtns,
    drawBar, drawBtn, toolBtns, undoBtn, clearBtn, markCount, labelIn,
  };
}

// A marked item with no verdict counts as rated 'comment' (see send()).
function itemDot(it) {
  const cls = it.verdict || (it.marks.length ? 'comment' : '') || (it.status === 'drift' ? 'drift' : '');
  return el('span', { class: `dot ${cls}` });
}

function paintList() {
  const { list } = state.refs;
  const groups = [...new Set(state.items.map((i) => i.group))];
  const nodes = [];
  groups.forEach((g) => {
    nodes.push(el('h4', { text: g }));
    state.items.forEach((it, idx) => {
      if (it.group !== g) return;
      nodes.push(el('div', {
        class: `item${idx === state.cur ? ' cur' : ''}`,
        onclick: () => gotoItem(idx),
        title: it.hint ? `${it.name}\n${it.hint}` : it.name,
      },
        itemDot(it),
        it.marks.length ? el('span', { class: 'mc', title: 'marks on this item', text: `✎${it.marks.length}` }) : null,
        el('span', { class: 'txt' },
          el('span', { class: 'nm', text: it.name }),
          it.hint ? el('span', { class: 'ih', text: it.hint }) : null),
        el('span', { class: 'mean', text: it.golden ? `${fmtMean(it.mean)} · ${fmtPct(it.pct)}` : fmtMean(it.mean) })));
    });
  });
  list.replaceChildren(...nodes);
  const cur = list.querySelector('.item.cur');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

// Golden numbers: both criteria shown; the one that tripped is highlighted.
function goldenStats(it) {
  const m = state.manifest;
  const g = it.golden;
  const meanLim = m.driftThreshold ?? 0.5;
  const pctLim = m.localPct ?? 0.5;
  const thr = m.localThreshold ?? 24;
  return [
    el('span', { class: g.meanDrift ? 'trip' : '', text: `mean ${fmtMean(g.meanAll)} (limit ${meanLim})` }),
    ' · ',
    el('span', { class: g.localDrift ? 'trip' : '', text: `px>${thr}/255 ${fmtPct(g.pctOver)} (limit ${pctLim}%)` }),
    ' · ',
    el('span', { class: g.drift ? 'trip' : 'okv', text: g.drift ? 'DRIFT' : 'ok' }),
  ];
}

function paintHeader() {
  const it = state.items[state.cur];
  state.refs.name.textContent = it.name;
  if (it.golden) {
    state.refs.stats.replaceChildren('golden vs after · ', ...goldenStats(it));
  } else {
    const parts = [`mean ${fmtMean(it.mean)}`];
    if (it.pct !== null && it.pct !== undefined) parts.push(`changed px ${fmtPct(it.pct)}`);
    if (it.status && it.status !== 'ok') parts.push(it.status);
    state.refs.stats.textContent = parts.join(' · ');
  }
  const hintKids = [];
  if (it.hint) hintKids.push(el('b', { text: 'Look at: ' }), it.hint);
  if (it.quote) hintKids.push(el('span', { class: 'quote', text: `${it.hint ? '  ·  ' : ''}golden note: "${it.quote}"` }));
  state.refs.viewHint.replaceChildren(...hintKids);
  state.refs.viewHint.classList.toggle('hidden', !hintKids.length);
  state.refs.modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
  state.refs.zoomBtn.setAttribute('aria-pressed', String(Boolean(state.zoom)));
  state.refs.goldBtn.setAttribute('aria-pressed', String(state.goldenOpen));
  state.refs.golden.classList.toggle('hidden', !state.goldenOpen);
}

function imgEl(src, cls, alt) {
  return el('img', { src, alt, class: cls, draggable: 'false' });
}

// Builds the viewer for the current item and mode. Pointer moves only call updatePointer().
function paintViewer() {
  const it = state.items[state.cur];
  const { viewer, keys } = state.refs;
  if (keys) keys.textContent = `${MODE_HELP[state.mode] || ''} ${KEYS_HELP}`;
  const url = (rel) => (rel ? fileUrl(state.id, rel) : null);
  const stage = el('div', { class: 'stage', id: 'stage' });
  const before = url(it.before);
  const after = url(it.after);
  const diff = url(it.diff);
  const bLabel = it.golden ? 'GOLDEN' : 'BEFORE';
  state.refs.wipeLine = null;
  state.refs.wipeClip = null;

  if (state.mode === 'side') {
    const row = el('div', { class: 'stage-row' });
    const l = el('div', { class: 'pane' }, imgEl(before, '', 'before'), el('span', { class: 'label l', text: bLabel }));
    const r = el('div', { class: 'pane' }, imgEl(after, '', 'after'), el('span', { class: 'label l', text: 'AFTER' }));
    row.append(l, r);
    stage.append(row);
  } else if (state.mode === 'wipe') {
    const a = imgEl(before, '', 'before');
    const b = imgEl(after, '', 'after');
    const clip = el('div', { class: 'clip' }, b);
    stage.append(a, clip, el('span', { class: 'label l', text: bLabel }), el('span', { class: 'label r', text: 'AFTER' }));
    const line = el('div', { class: 'wipe-line' });
    stage.append(line);
    state.refs.wipeLine = line;
    state.refs.wipeClip = clip;
  } else if (state.mode === 'flick') {
    stage.append(imgEl(state.flickA ? before : after, '', state.flickA ? 'before' : 'after'),
      el('span', { class: `label l flick ${state.flickA ? 'a' : 'b'}`, text: `${state.flickA ? bLabel : 'AFTER'}  (Space to flip)` }));
  } else {
    if (diff) stage.append(imgEl(diff, '', 'diff'), el('span', { class: 'label l', text: 'DIFF' }));
    else stage.append(el('p', { class: 'muted', style: 'padding:14px;', text: 'No diff image for this item (golden items and batches built without --diff have none).' }));
  }
  viewer.replaceChildren(stage);
  state.refs.stage = stage;
  state.refs.zoomBox = null;
  if (state.zoom) paintZoom();
  updatePointer();
  // Mark layers need each image's laid-out size: repaint when images load and after this frame.
  stage.querySelectorAll('img').forEach((img) => {
    if (!img.complete) img.addEventListener('load', paintOverlays, { once: true });
  });
  requestAnimationFrame(paintOverlays);
}

// Wipe position follows the pointer.
function updatePointer() {
  const { wipeLine, wipeClip } = state.refs;
  if (state.mode === 'wipe' && wipeClip && !state.zoom) {
    const pct = state.u * 100;
    wipeClip.style.clipPath = `inset(0 0 0 ${pct}%)`;
    wipeLine.style.left = `calc(${pct}% - 1px)`;
  }
}

// Rectangle an object-fit: contain image actually occupies inside its element box.
function containedRect(img) {
  const r = img.getBoundingClientRect();
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh) return null;
  const s = Math.min(r.width / nw, r.height / nh);
  const w = nw * s;
  const h = nh * s;
  return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
}

// Opens the zoom at a screen point: finds the image under it (either pane in side view) and
// converts to normalised image coordinates, so both before and after zoom on the same pixel.
function openZoomAt(cx, cy) {
  const imgs = [...state.refs.stage.querySelectorAll('img')];
  for (const img of imgs) {
    const r = containedRect(img);
    if (!r) continue;
    if (cx < r.left || cx > r.left + r.width || cy < r.top || cy > r.top + r.height) continue;
    state.zoom = { nx: (cx - r.left) / r.width, ny: (cy - r.top) / r.height };
    paintHeader();
    paintViewer();
    return;
  }
}

function closeZoom() {
  state.zoom = null;
  paintHeader();
  paintViewer();
}

function toggleZoom() {
  if (state.zoom) closeZoom();
  else {
    const vr = state.refs.viewer.getBoundingClientRect();
    openZoomAt(state.px ?? vr.left + vr.width / 2, state.py ?? vr.top + vr.height / 2);
    if (!state.zoom) {
      state.zoom = { nx: 0.5, ny: 0.5 };
      paintHeader();
      paintViewer();
    }
  }
}

// Zoom overlay: before | after, each ZOOM screen px per image px, nearest neighbour, centred on the point.
function paintZoom() {
  const it = state.items[state.cur];
  const { viewer } = state.refs;
  const z = state.zoom;
  const pane = (rel, label) => {
    const img = el('img', { src: fileUrl(state.id, rel), alt: label, draggable: 'false', class: 'zimg' });
    const box = el('div', { class: 'zpane' }, img, el('span', { class: 'label l', text: label }), el('div', { class: 'zmark' }));
    const place = () => {
      const bw = box.clientWidth;
      const bh = box.clientHeight;
      const w = img.naturalWidth * ZOOM;
      const h = img.naturalHeight * ZOOM;
      img.style.width = `${w}px`;
      img.style.height = `${h}px`;
      img.style.left = `${Math.round(bw / 2 - z.nx * w)}px`;
      img.style.top = `${Math.round(bh / 2 - z.ny * h)}px`;
    };
    if (img.complete && img.naturalWidth) requestAnimationFrame(place);
    else img.addEventListener('load', place, { once: true });
    return box;
  };
  const px = (it.golden ? 'GOLDEN' : 'BEFORE');
  const box = el('div', { class: 'zoombox' },
    pane(it.before, `${px} 4x`),
    pane(it.after, 'AFTER 4x'),
    el('div', { class: 'zinfo', text: `x ${(z.nx * 100).toFixed(1)}% · y ${(z.ny * 100).toFixed(1)}% · click or Esc to close` }));
  viewer.append(box);
  state.refs.zoomBox = box;
}

function paintVerdict() {
  const it = state.items[state.cur];
  const { verdictBox } = state.refs;
  const commentArea = el('textarea', { id: 'comment', 'aria-label': `Comment on ${it.name}`, placeholder: 'Comment (C focuses this box)' });
  commentArea.value = it.comment;
  // Typing does not rebuild the box (that would drop focus); send() treats a comment-only item as 'comment'.
  commentArea.addEventListener('input', () => {
    it.comment = commentArea.value;
    paintList();
    paintSendMeta();
  });
  const btns = VERDICTS.map((v) => el('button', {
    type: 'button',
    class: `${v}${it.verdict === v ? ' on' : ''}`,
    'aria-pressed': String(it.verdict === v),
    onclick: () => setVerdict(it, v === it.verdict ? null : v),
  }, v === 'keep' ? 'Keep (K)' : v === 'reject' ? 'Reject (R)' : 'Comment (C)'));
  verdictBox.replaceChildren(
    el('h4', { text: `Verdict · ${it.name}` }),
    el('div', { class: 'bar' }, ...btns),
    commentArea,
    el('div', { class: 'hint', text: it.verdict ? `Marked: ${it.verdict}` : 'Not rated yet' }),
  );
}

function setVerdict(it, verdict, focusComment = false) {
  it.verdict = verdict;
  paintAll();
  if (focusComment) {
    const box = document.getElementById('comment');
    if (box) box.focus();
  }
}

function paintGolden() {
  const { golden } = state.refs;
  const m = state.manifest;
  const entries = m.golden || [];
  if (!entries.length) {
    golden.replaceChildren(el('div', { class: 'box muted', text: 'No golden views in this batch.' }));
    return;
  }
  golden.replaceChildren(...entries.map((g) => {
    const after = g.status === 'missing-after' ? null : fileUrl(state.id, `after/${g.name}.png`);
    const ref = g.reference ? fileUrl(state.id, g.reference) : null;
    const status = g.status === 'drift' ? el('span', { class: 'tag drift', text: 'drift' }) : el('span', { class: 'tag', text: g.status });
    const nums = g.meanAll === null || g.meanAll === undefined ? null
      : el('div', { class: 'gnums' }, ...goldenStats({ golden: g }));
    return el('div', { class: 'box' },
      el('h4', {}, g.name, ' ', status),
      nums,
      g.hint ? el('div', { class: 'ghint', text: g.hint }) : null,
      g.quote ? el('div', { class: 'quote', text: `"${g.quote}"` }) : null,
      el('div', { class: 'panel' },
        el('div', {}, el('div', { class: 'muted', text: 'golden reference' }), ref ? el('img', { src: ref, alt: 'golden' }) : el('div', { class: 'muted', text: 'none' })),
        el('div', {}, el('div', { class: 'muted', text: 'this batch' }), after ? el('img', { src: after, alt: 'after' }) : el('div', { class: 'muted', text: 'not in this batch' }))));
  }));
}

function paintAll() {
  paintList();
  paintHeader();
  paintViewer();
  paintGolden();
  paintVerdict();
  paintDrawBar();
  paintSendMeta();
}

function isRated(i) {
  return Boolean(i.verdict || (i.comment || '').trim() || i.marks.length);
}

function paintSendMeta() {
  const rated = state.items.filter(isRated).length;
  const counts = VERDICTS.map((v) => `${v} ${state.items.filter((i) => i.verdict === v).length}`).join(' · ');
  const marks = state.items.reduce((n, i) => n + i.marks.length, 0);
  state.refs.sendMeta.textContent = `${rated}/${state.items.length} rated (${counts}) · ${marks} mark(s) · ${state.savedAt}`;
}

function gotoItem(idx) {
  if (idx < 0 || idx >= state.items.length) return;
  state.cur = idx;
  state.pending = null;
  state.drag = null;
  paintAll();
}

function setMode(m) {
  state.mode = m;
  paintAll();
}

function flick() {
  if (state.mode !== 'flick') {
    state.mode = 'flick';
    state.flickA = false; // first press shows the change (after); the next goes back to before
    paintAll();
    return;
  }
  state.flickA = !state.flickA;
  paintViewer();
}

function toggleGolden() {
  state.goldenOpen = !state.goldenOpen;
  paintHeader();
}

// Payload per item: {name, verdict, comment, marks: [{kind, pts, text}], markedPng?}.
// markedPng (a PNG data URL) is sent only for items with marks.
async function send() {
  const rated = state.items.filter(isRated);
  const note = state.refs.sendNote.value;
  if (!rated.length && !note.trim()) {
    setStatus('Rate an item or write a note first', 'err');
    return;
  }
  state.refs.sendBtn.disabled = true;
  try {
    const items = [];
    for (const i of rated) {
      const item = {
        name: i.name,
        verdict: i.verdict || 'comment',
        comment: i.comment || '',
        marks: i.marks.map((m) => ({ kind: m.kind, pts: m.pts, text: m.text || '' })),
      };
      if (i.marks.length) {
        setStatus(`Rendering marked PNG for ${i.name}…`);
        item.markedPng = await renderMarkedPng(i);
      }
      items.push(item);
    }
    setStatus('Sending…');
    const r = await getJson(`${BASE}/api/send/${encodeURIComponent(state.id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note, items }),
    });
    state.savedAt = `sent ${new Date().toLocaleTimeString()} → inbox ${r.id}`;
    setStatus(`Sent: ${r.id} (${r.items} rated)`, 'ok');
    paintSendMeta();
  } catch (e) {
    setStatus(`Send failed: ${e.message}`, 'err');
  } finally {
    state.refs.sendBtn.disabled = false;
  }
}

// ---------- marks ----------
// Mark model: {kind, pts: [[u,v]...], text} in normalised image coordinates (top-left origin).
// The painter reads `points` and a badge number `n`; markView() maps one to the other.

function markView(m, i) {
  return { kind: m.kind, points: m.pts, n: i + 1, label: m.text || '', color: MARK_COLOR };
}

function cleanMarks(list) {
  return (Array.isArray(list) ? list : [])
    .filter((m) => m && MARK_KINDS.includes(m.kind) && Array.isArray(m.pts) && m.pts.length > 0)
    .map((m) => ({ kind: m.kind, pts: m.pts.map((p) => [Number(p[0]), Number(p[1])]), text: String(m.text || '') }));
}

const storeKey = (id) => `falcon-review:marks:${id}`;

function loadLocalMarks(id) {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(id)) || 'null');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

// Every item is written (empty lists too) so a cleared item does not fall back to verdicts.json marks.
function saveLocalMarks() {
  const map = {};
  for (const it of state.items) map[it.name] = it.marks;
  try {
    localStorage.setItem(storeKey(state.id), JSON.stringify(map));
  } catch {
    // Storage full or disabled: the marks stay in memory for this page.
  }
}

function refreshMarks() {
  paintList();
  paintDrawBar();
  paintOverlays();
  paintSendMeta();
}

// Marks to paint for an item, plus the in-progress drag (no badge).
function viewsFor(it) {
  const views = it.marks.map(markView);
  const d = state.drag;
  if (d && d.pts.length) {
    views.push({ kind: d.tool, points: d.tool === 'pin' ? [d.pts[0]] : d.pts, n: 0, color: MARK_COLOR });
  }
  return views;
}

// Images that carry marks: side shows both panes, wipe only the after image, flick the shown one, diff the diff image.
function markImages() {
  const stage = state.refs && state.refs.stage;
  if (!stage) return [];
  return [...stage.querySelectorAll('img')].filter((img) => !(state.mode === 'wipe' && img.alt === 'before'));
}

// Overlay canvas per image, sized to the image's contained rectangle, painted at the same u,v on each.
function paintOverlays() {
  const stage = state.refs && state.refs.stage;
  if (!stage || !state.id) return;
  stage.querySelectorAll('canvas.mark-layer').forEach((c) => c.remove());
  const it = state.items[state.cur];
  if (!it || state.zoom) return;
  const views = viewsFor(it);
  if (!views.length) return;
  const dpr = window.devicePixelRatio || 1;
  for (const img of markImages()) {
    const r = containedRect(img);
    if (!r) continue;
    const parent = img.parentElement;
    const pr = parent.getBoundingClientRect();
    const canvas = el('canvas', { class: 'mark-layer', 'aria-hidden': 'true' });
    canvas.style.left = `${r.left - pr.left}px`;
    canvas.style.top = `${r.top - pr.top}px`;
    canvas.style.width = `${r.width}px`;
    canvas.style.height = `${r.height}px`;
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintMarks(ctx, views, r.width, r.height, 1);
    parent.append(canvas);
  }
}

function hitImage(cx, cy) {
  for (const img of markImages()) {
    const r = containedRect(img);
    if (!r) continue;
    if (cx >= r.left && cx <= r.left + r.width && cy >= r.top && cy <= r.top + r.height) return { img, r };
  }
  return null;
}

// Pointer position as normalised image coordinates, clamped to the image.
function normAt(r, cx, cy) {
  const clamp = (x) => Math.min(1, Math.max(0, x));
  const round = (x) => Math.round(x * 10000) / 10000;
  return [round(clamp((cx - r.left) / r.width)), round(clamp((cy - r.top) / r.height))];
}

function onDrawDown(e) {
  if (!state.draw || state.zoom || !state.id || e.button !== 0) return;
  const hit = hitImage(e.clientX, e.clientY);
  if (!hit) return;
  state.drag = { tool: state.tool, r: hit.r, pts: [normAt(hit.r, e.clientX, e.clientY)] };
  state.refs.viewer.setPointerCapture(e.pointerId);
  e.preventDefault();
  paintOverlays();
}

function onDrawMove(e) {
  const d = state.drag;
  if (!d) return;
  const [u, v] = normAt(d.r, e.clientX, e.clientY);
  if (d.tool === 'pen') {
    const last = d.pts[d.pts.length - 1];
    const moved = Math.hypot((u - last[0]) * d.r.width, (v - last[1]) * d.r.height);
    if (d.pts.length < PEN_MAX && moved >= 2) d.pts.push([u, v]);
  } else if (d.tool === 'arrow' || d.tool === 'box') {
    d.pts = [d.pts[0], [u, v]]; // the press point is the tail (arrow) or one corner (box)
  }
  paintOverlays();
}

// A drag that is too short (a few screen px) is dropped: an arrow or box needs a visible extent.
function onDrawUp(e) {
  const d = state.drag;
  if (!d) return;
  state.drag = null;
  try {
    state.refs.viewer.releasePointerCapture(e.pointerId);
  } catch {
    // Capture already gone.
  }
  let pts = null;
  if (d.tool === 'pin') pts = [d.pts[0]];
  else if (d.tool === 'pen') pts = d.pts.length >= 2 ? d.pts : null;
  else if (d.pts.length >= 2) {
    const [a, b] = d.pts;
    if (Math.hypot((b[0] - a[0]) * d.r.width, (b[1] - a[1]) * d.r.height) >= 4) pts = [a, b];
  }
  const it = state.items[state.cur];
  if (!pts || !it) {
    paintOverlays();
    return;
  }
  if (it.marks.length >= MARKS_MAX) {
    setStatus(`At most ${MARKS_MAX} marks per item`, 'err');
    paintOverlays();
    return;
  }
  const mark = { kind: d.tool, pts: pts.map((p) => [p[0], p[1]]), text: '' };
  it.marks.push(mark);
  state.pending = mark; // the label box now edits this mark
  saveLocalMarks();
  refreshMarks();
  state.refs.labelIn.focus();
}

// Enter keeps the typed label; Esc leaves the mark's label empty. Either way the box is released.
function finishLabel(clear) {
  const m = state.pending;
  if (m) m.text = clear ? '' : state.refs.labelIn.value.trim().slice(0, MARK_TEXT_MAX);
  state.pending = null;
  state.refs.labelIn.blur();
  saveLocalMarks();
  refreshMarks();
}

function undoMark() {
  const it = state.items[state.cur];
  if (!it || !it.marks.length) return;
  it.marks.pop();
  if (state.pending && !it.marks.includes(state.pending)) state.pending = null;
  saveLocalMarks();
  refreshMarks();
}

function clearMarks() {
  const it = state.items[state.cur];
  if (!it || !it.marks.length) return;
  it.marks = [];
  state.pending = null;
  saveLocalMarks();
  refreshMarks();
}

function toggleDraw() {
  state.draw = !state.draw;
  if (!state.draw) state.drag = null;
  refreshMarks();
}

function setTool(id) {
  state.tool = id;
  state.draw = true;
  state.drag = null;
  refreshMarks();
}

function paintDrawBar() {
  const r = state.refs;
  if (!r || !r.drawBar) return;
  const it = state.items[state.cur];
  const n = it ? it.marks.length : 0;
  r.drawBtn.setAttribute('aria-pressed', String(state.draw));
  r.toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === state.tool)));
  r.viewer.classList.toggle('drawing', state.draw);
  r.labelIn.disabled = !state.pending;
  r.labelIn.value = state.pending ? state.pending.text : '';
  r.markCount.textContent = `${n} mark${n === 1 ? '' : 's'} on this item`;
  r.undoBtn.disabled = !n;
  r.clearBtn.disabled = !n;
}

// The after image with this item's marks, at its natural size. Marks scale up only on large images
// (k = short side / 600), so badges stay readable.
function renderMarkedPng(it) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const W = img.naturalWidth;
      const H = img.naturalHeight;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, W, H);
      paintMarks(ctx, it.marks.map(markView), W, H, Math.max(1, Math.min(W, H) / 600));
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error(`could not load ${it.after}`));
    img.src = fileUrl(state.id, it.after);
  });
}

// ---------- keys ----------

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
  if (!state.id || !state.refs) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault();
    undoMark();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (k === 'Escape') {
    if (!helpEl.hidden) helpEl.hidden = true;
    else if (state.zoom) closeZoom();
    return;
  }
  if (k === '?') { helpEl.hidden = !helpEl.hidden; return; }
  if (!helpEl.hidden) return;
  const it = state.items[state.cur];
  if (k === 'ArrowLeft' || k === '[') gotoItem(state.cur - 1);
  else if (k === 'ArrowRight' || k === ']') gotoItem(state.cur + 1);
  else if (k === ' ' || k === 'Spacebar') {
    // A focused button would also "click" on Space; drop focus so Space only flicks.
    if (t && t.tagName === 'BUTTON') t.blur();
    flick();
  } else if (k === 'k' || k === 'K') setVerdict(it, it.verdict === 'keep' ? null : 'keep');
  else if (k === 'r' || k === 'R') setVerdict(it, it.verdict === 'reject' ? null : 'reject');
  else if (k === 'c' || k === 'C') {
    it.verdict = 'comment';
    paintAll();
    const box = document.getElementById('comment');
    if (box) box.focus();
    e.preventDefault();
    return;
  } else if (k === 'm' || k === 'M') setMode(MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]);
  else if (k === 'z' || k === 'Z') toggleZoom();
  else if (k === 'g' || k === 'G') toggleGolden();
  else if (k === 'Enter') send();
  else if (k === 'Backspace') undoMark();
  else if (k === 'd' || k === 'D') toggleDraw();
  else if (/^[1-4]$/.test(k)) setTool(TOOLS[Number(k) - 1].id);
  else return;
  e.preventDefault();
});

// ---------- start ----------

function route() {
  const path = location.pathname.replace(/\/+$/, '');
  if (path === BASE || path === '') {
    state.id = null;
    document.title = 'Falcon review';
    showGallery();
    return;
  }
  const id = decodeURIComponent(path.slice(BASE.length + 1));
  showBatch(id);
}

// Test/screenshot hooks (dev page only): open the zoom or flick without synthesising input.
window.__review = { state, openZoomAt, closeZoom, flick, setMode, gotoItem, toggleDraw, setTool, undoMark, clearMarks };

window.addEventListener('resize', () => paintOverlays());

route();
