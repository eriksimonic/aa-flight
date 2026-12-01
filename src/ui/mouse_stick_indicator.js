// Small square + dot showing the mouse-flight virtual stick (bottom centre-left).
let el = null;
let dot = null;

export function updateStickIndicator(stick, show) {
  if (typeof document === 'undefined') return;
  const on = !!(stick.enabled && show);
  if (!el) {
    if (!on) return;
    el = document.createElement('div');
    el.id = 'mouse-stick';
    el.style.cssText = 'position:fixed;left:38%;bottom:26px;width:64px;height:64px;'
      + 'border:1px solid rgba(120,255,160,.7);pointer-events:none;z-index:20;box-sizing:border-box';
    dot = document.createElement('div');
    dot.style.cssText = 'position:absolute;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;'
      + 'background:#7dffa0;left:50%;top:50%';
    el.appendChild(dot);
    document.body.appendChild(el);
  }
  el.style.display = on ? 'block' : 'none';
  if (!on) return;
  // roll + = left; pitch + = nose up (stick back = down on screen)
  dot.style.left = (50 - stick.roll * 50) + '%';
  dot.style.top = (50 + stick.pitch * 50) + '%';
  el.style.borderColor = stick.panning ? 'rgba(255,200,80,.8)' : 'rgba(120,255,160,.7)';
}
