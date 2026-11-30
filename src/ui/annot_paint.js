// Mark painting shared by the F8 annotator and the /__review/ page.
// DOM-free: operates only on a 2D canvas context passed in by the caller.
// Keep this file free of imports so Node tests can load it directly.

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

export function outlined(ctx, text, x, y, color, lw) {
  ctx.lineWidth = lw;
  ctx.strokeStyle = '#000';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export function paintDistance(ctx, d, x, y, color, k) {
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `bold ${Math.round(13 * k)}px monospace`;
  outlined(ctx, d.main, x, y, color, 3 * k);
  if (d.sub) {
    ctx.font = `${Math.round(10 * k)}px monospace`;
    outlined(ctx, d.sub, x, y + 13 * k, '#e0e0e0', 2.5 * k);
  }
}
