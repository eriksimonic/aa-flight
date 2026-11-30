// Dev-only "Review ready" banner for the game tab. Injected by reviewDevPlugin's
// transformIndexHtml (apply: 'serve', never in dist). Listens for the Vite HMR custom event
// 'falcon:review-ready' {batch, title, url} sent by POST /__review/notify (make_review --open).
// It tries window.open straight away; popup blockers usually refuse that without a click, and
// then a banner (Open / Later) is shown instead. Banners stack, survive reloads (localStorage)
// and stay until Open or Later is clicked. Docs: docs/features/45-review-page.md.

const EVENT = 'falcon:review-ready';
const STORE = 'falcon.review.pending';
const BOX_ID = 'falcon-review-banners';

function loadPending() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || '[]');
    return Array.isArray(v) ? v.filter((p) => p && typeof p.batch === 'string') : [];
  } catch {
    return [];
  }
}

function savePending(list) {
  try {
    localStorage.setItem(STORE, JSON.stringify(list.slice(-12)));
  } catch {
    /* storage full or disabled: banners still work for this page view */
  }
}

function pageUrl(item) {
  return typeof item.url === 'string' && item.url.startsWith('/__review/')
    ? item.url
    : `/__review/${encodeURIComponent(item.batch)}`;
}

function openReview(item) {
  const w = window.open(pageUrl(item), '_blank');
  if (w) {
    try {
      w.opener = null;
    } catch {
      /* cross-origin guard */
    }
  }
  return Boolean(w);
}

function container() {
  let box = document.getElementById(BOX_ID);
  if (box) return box;
  box = document.createElement('div');
  box.id = BOX_ID;
  box.setAttribute('role', 'status');
  Object.assign(box.style, {
    position: 'fixed',
    top: '12px',
    right: '12px',
    zIndex: '2147483000',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    maxWidth: '420px',
    font: '13px/1.35 system-ui, sans-serif',
    pointerEvents: 'none',
  });
  document.body.appendChild(box);
  return box;
}

function button(label, primary) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  Object.assign(b.style, {
    font: 'inherit',
    fontWeight: '600',
    padding: '5px 12px',
    borderRadius: '5px',
    cursor: 'pointer',
    border: primary ? '1px solid #4b8cff' : '1px solid #4a5160',
    background: primary ? '#2f6fe4' : '#2a2f3a',
    color: '#fff',
  });
  return b;
}

function dismiss(batch) {
  savePending(loadPending().filter((p) => p.batch !== batch));
  render();
}

function render() {
  const box = container();
  box.replaceChildren();
  for (const item of loadPending()) {
    const card = document.createElement('div');
    card.dataset.batch = item.batch;
    Object.assign(card.style, {
      pointerEvents: 'auto',
      background: 'rgba(18, 22, 30, 0.95)',
      color: '#e8ecf4',
      border: '1px solid #3d6fd8',
      borderLeft: '4px solid #4b8cff',
      borderRadius: '7px',
      padding: '10px 12px',
      boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
    });
    const head = document.createElement('div');
    head.style.fontWeight = '700';
    head.textContent = `Review ready: ${item.title || item.batch}`;
    const sub = document.createElement('div');
    Object.assign(sub.style, { opacity: '0.65', fontSize: '11px', margin: '2px 0 8px', wordBreak: 'break-all' });
    sub.textContent = pageUrl(item);
    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', gap: '8px' });
    const open = button('Open', true);
    open.addEventListener('click', () => {
      openReview(item);
      dismiss(item.batch);
    });
    const later = button('Later', false);
    later.addEventListener('click', () => dismiss(item.batch));
    row.append(open, later);
    card.append(head, sub, row);
    box.appendChild(card);
  }
  if (!box.childElementCount) box.remove();
}

function onReady(data) {
  if (!data || typeof data.batch !== 'string') return;
  const item = { batch: data.batch, title: String(data.title || data.batch), url: data.url, at: Date.now() };
  const rest = loadPending().filter((p) => p.batch !== item.batch);
  // Usually popup-blocked without a user gesture; then the banner stays until Open / Later.
  if (openReview(item)) savePending(rest);
  else savePending([...rest, item]);
  render();
}

if (import.meta.hot) {
  import.meta.hot.on(EVENT, onReady);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render, { once: true });
  else render();
}
