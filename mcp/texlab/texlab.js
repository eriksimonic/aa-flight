// Falcon Texture Lab (dev only, served by mcp/texlab.mjs at /__texlab/).
// Tabs: Seam (3x3 tiling), Scale (world-size repetition at a camera distance),
// Compare (texgen tile next to a game ortho tile), Meta (sidecar JSON).

const API = '/__texlab';
// Preset -> landuse class used by the game (tg2 section 3).
const PRESET_CLASS = {
  wheat_field_ripe: 'farmland', ploughed_soil: 'farmland', maize_field: 'farmland', fallow_field: 'farmland',
  meadow_mown: 'meadow', meadow_wild: 'meadow', wet_meadow_reeds: 'meadow',
  vineyard_rows: 'vineyard', orchard: 'orchard', scrub_maquis: 'scrub',
  karst_grassland: 'rock', gravel_bar: 'rock',
};
const FOV_DEG = 60;
const SCREEN_H = 1080;
const ORTHO_PX_M = 8000 / 960; // ~8.33 m per interior texel

const $ = (id) => document.getElementById(id);
const state = { runs: [], outDir: '', tiles: [], idx: 0, tab: 'seam', ortho: null, orthoSrc: '' };

function setStatus(msg, bad = false) {
  const el = $('status');
  el.textContent = msg;
  el.style.color = bad ? '#e07a7a' : '';
}

function current() {
  return state.tiles[state.idx] || null;
}

function fileUrl(run, file) {
  return `${API}/file/${encodeURIComponent(run)}/${encodeURIComponent(file)}`;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load ${src}`));
    img.src = src;
  });
}

async function loadRuns() {
  const res = await fetch(`${API}/api/runs`, { cache: 'no-store' });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'runs failed');
  state.runs = data.runs;
  state.outDir = data.outDir;
  const sel = $('run');
  sel.innerHTML = '';
  for (const r of state.runs) {
    const o = document.createElement('option');
    o.value = r.run;
    o.textContent = `${r.run} (${r.tiles.length})`;
    sel.appendChild(o);
  }
  const presets = [...new Set(state.runs.map((r) => r.preset))].sort();
  const pf = $('presetFilter');
  pf.innerHTML = '<option value="">all presets</option>';
  for (const p of presets) {
    const o = document.createElement('option');
    o.value = p;
    o.textContent = p;
    pf.appendChild(o);
  }
  if (!state.runs.length) {
    $('current').textContent = `No texgen runs under ${state.outDir || '(none)'}. Run scripts/texgen.sh first.`;
    setStatus('0 runs');
    return;
  }
  setStatus(`${state.runs.length} runs in ${state.outDir}`);
  selectRun(state.runs[0].run);
}

function selectRun(run) {
  $('run').value = run;
  state.tiles = [];
  const r = state.runs.find((x) => x.run === run);
  if (r) {
    for (const t of r.tiles) state.tiles.push({ ...t, run: r.run, runPreset: r.preset });
  }
  state.idx = 0;
  renderList();
  show();
}

function visibleTiles() {
  const pf = $('presetFilter').value;
  return state.tiles.filter((t) => !pf || t.preset === pf);
}

function renderList() {
  const box = $('tileList');
  box.innerHTML = '';
  state.tiles.forEach((t, i) => {
    const d = document.createElement('div');
    d.className = `tile-item${i === state.idx ? ' sel' : ''}${t.rating ? ' ' + t.rating : ''}`;
    d.dataset.idx = String(i);
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = fileUrl(t.run, t.file512 || t.file);
    img.alt = t.file;
    const cap = document.createElement('small');
    cap.textContent = `s${t.seed} ${t.rating || '-'}`;
    d.append(img, cap);
    d.addEventListener('click', () => { state.idx = i; show(); });
    box.appendChild(d);
  });
  const selEl = box.querySelector('.sel');
  if (selEl) selEl.scrollIntoView({ block: 'nearest' });
}

function show() {
  const t = current();
  if (!t) {
    $('current').textContent = 'No tiles in this run.';
    return;
  }
  const rate = t.rating ? t.rating : 'unrated';
  $('current').textContent = `${t.run} · ${t.file} · ${t.preset} · seed ${t.seed} · ${rate}`;
  $('rateState').textContent = t.rating ? `saved: ${t.rating}` : '';
  document.querySelectorAll('.rate').forEach((b) => b.classList.toggle('on', b.dataset.rate === t.rating));
  $('note').value = t.note || '';
  $('cls').value = PRESET_CLASS[t.preset] || 'meadow';
  $('cmdOut').textContent = '';
  renderTab();
}

function renderTab() {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${state.tab}`));
  const t = current();
  if (!t) return;
  if (state.tab === 'seam') drawSeam(t);
  if (state.tab === 'scale') drawScale(t);
  if (state.tab === 'compare') drawCompare(t);
  if (state.tab === 'meta') drawMeta(t);
}

async function drawSeam(t) {
  const img = await loadImage(fileUrl(t.run, t.file));
  const c = $('seamCanvas');
  const ctx = c.getContext('2d');
  const cell = c.width / 3;
  ctx.clearRect(0, 0, c.width, c.height);
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) ctx.drawImage(img, i * cell, j * cell, cell, cell);
  ctx.strokeStyle = 'rgba(255,0,255,0.6)';
  ctx.lineWidth = 1;
  for (const k of [1, 2]) {
    ctx.beginPath(); ctx.moveTo(k * cell, 0); ctx.lineTo(k * cell, c.height); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, k * cell); ctx.lineTo(c.width, k * cell); ctx.stroke();
  }
  const score = t.meta && typeof t.meta.seam_score === 'number' ? t.meta.seam_score : null;
  const verdict = score === null ? 'no score' : score <= 1.2 ? 'seamless' : score <= 1.5 ? 'borderline' : 'visible seam';
  $('seamInfo').innerHTML = `
    <table>
      <tr><td>seam_score</td><td>${score === null ? '—' : score.toFixed(3)} (${verdict})</td></tr>
      <tr><td>size</td><td>${img.naturalWidth}×${img.naturalHeight}</td></tr>
      <tr><td>tile covers</td><td>${t.scaleM ? t.scaleM + ' m × ' + t.scaleM + ' m' : '—'}</td></tr>
    </table>
    <p class="dim">Magenta lines are the tile edges. Look for a visible line or a repeated blob along them.</p>`;
}

function drawScale(t) {
  const d = Number($('dist').value);
  $('distVal').textContent = `${d} m`;
  const c = $('scaleCanvas');
  const ctx = c.getContext('2d');
  const scaleM = t.scaleM || 20;
  // Screen px per metre at distance d, vertical fov 60 over 1080 px.
  const pxPerM = SCREEN_H / (2 * d * Math.tan((FOV_DEG * Math.PI) / 360));
  const tilePx = scaleM * pxPerM;
  const texelM = scaleM / 1024;
  const texelPx = texelM * pxPerM;
  const token = (state.scaleToken = (state.scaleToken || 0) + 1);
  loadImage(fileUrl(t.run, t.file)).then((img) => {
    if (token !== state.scaleToken) return; // a newer slider value already drew
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    // Tile grid centred on the canvas, drawn as one repeating pattern.
    const pattern = ctx.createPattern(img, 'repeat');
    const originX = c.width / 2 - tilePx / 2;
    const originY = c.height / 2 - tilePx / 2;
    if (pattern) {
      pattern.setTransform(new DOMMatrix().translate(originX, originY).scale(tilePx / img.naturalWidth));
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.strokeStyle = 'rgba(255,255,0,0.8)';
    ctx.strokeRect(originX, originY, tilePx, tilePx);
  });
  $('scaleInfo').innerHTML = `
    <table>
      <tr><td>tile size</td><td>${scaleM} m</td></tr>
      <tr><td>distance</td><td>${d} m (fov ${FOV_DEG}°, ${SCREEN_H} px tall)</td></tr>
      <tr><td>one tile on screen</td><td>${tilePx.toFixed(0)} px</td></tr>
      <tr><td>one texel</td><td>${texelM.toFixed(4)} m = ${texelPx.toFixed(2)} screen px</td></tr>
      <tr><td>texel 1 screen px at</td><td>${((texelM * SCREEN_H) / (2 * Math.tan((FOV_DEG * Math.PI) / 360))).toFixed(1)} m</td></tr>
    </table>
    <p class="dim">The yellow box is one tile. Repetition is visible when the same blob shows up in neighbouring boxes. Texels finer than one screen pixel are wasted detail. Coarser texels show as mush.</p>`;
}

async function loadOrtho() {
  const col = Number($('ortC').value) || 0;
  const row = Number($('ortR').value) || 0;
  let meta = null;
  try {
    const r = await fetch('/media/vipava_ortho_tiles.json', { cache: 'no-store' });
    if (r.ok) meta = await r.json();
  } catch { meta = null; }
  if (meta && meta.urlPattern) {
    const src = `/media/${meta.urlPattern.replace('{c}', col).replace('{r}', row).replace(/^\.\/media\//, '')}`;
    try {
      const img = await loadImage(src);
      state.ortho = img;
      state.orthoSrc = `tile ${col}_${row} (${src})`;
      return;
    } catch { /* fall through to the HD image */ }
  }
  try {
    state.ortho = await loadImage('/media/vipava_ortho_hd.jpg');
    state.orthoSrc = 'vipava_ortho_hd.jpg (whole area, tile fetch failed)';
  } catch {
    state.ortho = null;
    state.orthoSrc = 'none found: public/media/ortho_tiles and vipava_ortho_hd.jpg both missing in this checkout';
  }
}

async function drawCompare(t) {
  if (!state.ortho) await loadOrtho();
  const c = $('cmpCanvas');
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, c.width, c.height);
  const half = c.width / 2;
  const ortho = state.ortho;
  if (ortho) {
    // Show the 960 px interior, 1:1 with the game's ortho texels, centred on the 1024 px tile.
    const src = ortho.naturalWidth >= 1024 ? 32 : 0;
    const side = Math.min(960, ortho.naturalWidth - 2 * src);
    ctx.drawImage(ortho, src, src, side, side, 0, 0, Math.min(half, c.height), Math.min(half, c.height));
  } else {
    ctx.fillStyle = '#333';
    ctx.fillRect(0, 0, half, c.height);
  }
  const img = await loadImage(fileUrl(t.run, t.file));
  // Texgen tile repeated so one tile spans scaleM metres at the ortho's texel size.
  const scaleM = t.scaleM || 20;
  const ox = half;
  const oy = 0;
  const view = Math.min(half, c.height);
  const scale = view / 960; // canvas px per ortho interior texel
  const tileScreen = (scaleM / ORTHO_PX_M) * scale; // canvas px per texgen tile
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, view, view);
  ctx.clip();
  ctx.translate(ox, oy);
  const pattern = ctx.createPattern(img, 'repeat');
  if (pattern) {
    pattern.setTransform(new DOMMatrix().scale(tileScreen / img.naturalWidth));
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, view, view);
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,0,0.8)';
  ctx.strokeRect(ox, oy, view, view);
  ctx.fillStyle = '#fff';
  ctx.font = '14px sans-serif';
  ctx.fillText('game ortho (960 px interior)', 8, 18);
  ctx.fillText(`texgen tiled at ${scaleM} m per tile`, ox + 8, 18);
  $('cmpInfo').innerHTML = `
    <table>
      <tr><td>ortho source</td><td>${state.orthoSrc || '…'}</td></tr>
      <tr><td>ortho texel</td><td>${ORTHO_PX_M.toFixed(2)} m</td></tr>
      <tr><td>tile on ortho scale</td><td>${(scaleM / ORTHO_PX_M).toFixed(1)} px</td></tr>
    </table>
    <p class="dim">Left: game ortho at native texel size. Right: this tile repeated at the same scale. Check whether the colour and grain fit the ortho, and whether the repeat is obvious.</p>`;
}

async function drawMeta(t) {
  const m = t.meta;
  if (!m) {
    $('metaInfo').innerHTML = '<p class="dim">No JSON sidecar for this tile.</p>';
    return;
  }
  const rows = Object.entries(m)
    .filter(([k]) => k !== 'prompt' && k !== 'negative_prompt')
    .map(([k, v]) => `<tr><td>${k}</td><td>${typeof v === 'object' ? JSON.stringify(v) : String(v)}</td></tr>`)
    .join('');
  $('metaInfo').innerHTML = `
    <table>${rows}</table>
    <h4>prompt</h4><pre>${escapeHtml(m.prompt || '')}</pre>
    <h4>negative prompt</h4><pre>${escapeHtml(m.negative_prompt || '')}</pre>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

async function rate(value) {
  const t = current();
  if (!t) return;
  const note = $('note').value;
  try {
    const res = await fetch(`${API}/api/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run: t.run, file: t.file, rating: value, note }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);
    t.rating = value;
    t.note = note;
    setStatus(`saved ${t.file}: ${value}`);
    renderList();
    show();
  } catch (err) {
    setStatus(`rating failed: ${err.message}`, true);
  }
}

async function openInGame() {
  const t = current();
  if (!t) return;
  const cls = $('cls').value;
  const arg = JSON.stringify({ file: `${t.run}/${t.file}`, cls });
  const cmd = `node scripts/dev/falcon.mjs texlab_preview '${arg}'`;
  $('cmdOut').textContent = cmd;
  try {
    await navigator.clipboard.writeText(cmd);
    setStatus('command copied to clipboard');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = cmd;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    setStatus('command shown below (clipboard blocked)');
  }
}

function move(delta) {
  const list = visibleTiles();
  if (!list.length) return;
  const cur = current();
  const pos = Math.max(0, list.indexOf(cur));
  const next = list[(pos + delta + list.length) % list.length];
  state.idx = state.tiles.indexOf(next);
  renderList();
  show();
}

function wire() {
  $('run').addEventListener('change', (e) => selectRun(e.target.value));
  $('presetFilter').addEventListener('change', () => {
    const list = visibleTiles();
    if (list.length && !list.includes(current())) state.idx = state.tiles.indexOf(list[0]);
    renderList();
    show();
  });
  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; renderTab(); }));
  document.querySelectorAll('.rate').forEach((b) => b.addEventListener('click', () => rate(b.dataset.rate)));
  $('dist').addEventListener('input', () => { if (current()) drawScale(current()); });
  $('ortLoad').addEventListener('click', async () => { state.ortho = null; await loadOrtho(); drawCompare(current()); });
  $('openGame').addEventListener('click', openInGame);
  $('note').addEventListener('change', () => {
    const t = current();
    if (t && t.rating) rate(t.rating);
  });
  window.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
    else if (e.key === '1') rate('keep');
    else if (e.key === '2') rate('maybe');
    else if (e.key === '3') rate('reject');
  });
}

wire();
loadRuns().catch((err) => {
  $('current').textContent = `Failed to load runs: ${err.message}`;
  setStatus('error', true);
});
