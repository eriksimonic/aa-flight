// Free Cam LAYERS panel: one toggle per render layer, plus a FREEZE switch.
// The panel is a view over RenderLayers (src/app/layers.js); it holds no
// state of its own, so bridge calls and clicks stay in agreement.

const GROUP_ORDER = ['SKY', 'POST', 'WORLD', 'OBJECTS'];

export class FreeCamLayerPanel {
  /**
   * @param {object} o
   * @param {HTMLElement} o.root     #freecam-layers (the panel container)
   * @param {HTMLElement} o.toggle   #freecam-layers-btn (opens/closes the panel)
   * @param {import('../app/layers.js').RenderLayers} o.layers
   */
  constructor({ root, toggle, layers }) {
    this.root = root;
    this.toggleBtn = toggle;
    this.layers = layers;
    this._timer = 0;
    this._build();
    this.toggleBtn?.addEventListener('click', () => this.setOpen(!this.isOpen()));
    this.setOpen(false);
  }

  isOpen() {
    return !!this.root && !this.root.classList.contains('hidden');
  }

  setOpen(open) {
    if (!this.root) return;
    this.root.classList.toggle('hidden', !open);
    this.toggleBtn?.classList.toggle('on', !!open);
    clearInterval(this._timer);
    if (open) {
      this.refresh();
      // Keeps the switches honest when a bridge call changes a layer.
      this._timer = setInterval(() => this.refresh(), 400);
    }
  }

  _build() {
    if (!this.root) return;
    this.root.textContent = '';

    const head = document.createElement('div');
    head.className = 'fl-head';
    const title = document.createElement('span');
    title.className = 'fl-title';
    title.textContent = 'RENDER LAYERS';
    this.freezeBtn = this._button('FREEZE TIME', () => {
      this.layers.setFrozen(!this.layers.frozen);
      this.refresh();
    });
    this.freezeBtn.classList.add('fl-freeze');
    const reset = this._button('ALL ON', () => {
      this.layers.reset();
      this.refresh();
    });
    head.append(title, this.freezeBtn, reset);
    this.root.append(head);

    this._rows = new Map();
    const body = document.createElement('div');
    body.className = 'fl-body';
    const byGroup = new Map();
    for (const item of this.layers.list()) {
      if (!byGroup.has(item.group)) byGroup.set(item.group, []);
      byGroup.get(item.group).push(item);
    }
    for (const g of GROUP_ORDER) {
      const items = byGroup.get(g);
      if (!items) continue;
      const col = document.createElement('div');
      col.className = 'fl-group';
      const h = document.createElement('div');
      h.className = 'fl-group-title';
      h.textContent = g;
      col.append(h);
      for (const item of items) {
        const b = this._button(item.label, () => {
          this.layers.set(item.id, !this.layers.get().layers[item.id]);
          this.refresh();
        });
        b.classList.add('fl-layer');
        b.dataset.layer = item.id;
        this._rows.set(item.id, b);
        col.append(b);
      }
      body.append(col);
    }
    this.root.append(body);
  }

  _button(text, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  /** Sync switch styles with the registry. */
  refresh() {
    if (!this.root) return;
    const state = this.layers.get();
    const avail = new Map(this.layers.list().map((i) => [i.id, i.available]));
    for (const [id, b] of this._rows) {
      const on = !!state.layers[id];
      b.classList.toggle('on', on);
      b.classList.toggle('off', !on);
      const ok = avail.get(id);
      b.disabled = !ok;
      b.title = ok ? '' : 'Not present in this theater';
    }
    this.freezeBtn.classList.toggle('on', !!state.frozen);
    this.freezeBtn.textContent = state.frozen ? 'FROZEN' : 'FREEZE TIME';
  }
}
