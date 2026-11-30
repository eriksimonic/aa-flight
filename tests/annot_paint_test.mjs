// Shared mark painter (src/ui/annot_paint.js): loads with no DOM and paints through a
// recording fake 2D context. Used by the F8 annotator and the /__review/ page.
// Run: node tests/annot_paint_test.mjs

import * as paint from '../src/ui/annot_paint.js';

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

// Records every call by name so tests can assert what was drawn, without a canvas.
function fakeCtx() {
  const calls = [];
  const ctx = new Proxy({}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => { calls.push([prop, ...args]); };
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  ctx.calls = calls;
  return ctx;
}
const count = (ctx, name) => ctx.calls.filter((c) => c[0] === name).length;

check('exports paintMarks, outlined, paintDistance',
  typeof paint.paintMarks === 'function' && typeof paint.outlined === 'function' && typeof paint.paintDistance === 'function');

{
  const ctx = fakeCtx();
  paint.paintMarks(ctx, [], 400, 300);
  check('empty marks paint nothing (only save/restore)', count(ctx, 'arc') === 0 && count(ctx, 'stroke') === 0
    && count(ctx, 'save') === 1 && count(ctx, 'restore') === 1);
}
{
  const ctx = fakeCtx();
  paint.paintMarks(ctx, [{ kind: 'pin', points: [[0.5, 0.5]], n: 1, color: '#f00' }], 200, 100);
  const arcs = ctx.calls.filter((c) => c[0] === 'arc');
  check('pin paints ring plus dot at u*W, v*H', arcs.length >= 2 && arcs[0][1] === 100 && arcs[0][2] === 50,
    JSON.stringify(arcs.slice(0, 2)));
  check('pin with n paints a numbered badge', ctx.calls.some((c) => c[0] === 'fillText' && c[1] === '1'));
}
{
  const ctx = fakeCtx();
  paint.paintMarks(ctx, [{ kind: 'box', points: [[0.1, 0.2], [0.5, 0.6]], n: 0 }], 100, 100);
  const rect = ctx.calls.find((c) => c[0] === 'strokeRect');
  check('box strokes min corner and size', rect && Math.abs(rect[1] - 10) < 1e-9 && Math.abs(rect[2] - 20) < 1e-9
    && Math.abs(rect[3] - 40) < 1e-9 && Math.abs(rect[4] - 40) < 1e-9, JSON.stringify(rect));
  check('n === 0 draws no badge', count(ctx, 'fillText') === 0);
}
{
  const ctx = fakeCtx();
  paint.paintMarks(ctx, [{ kind: 'pen', points: [[0, 0], [0.5, 0], [1, 1]], n: 0 }], 10, 10);
  const linesTo = count(ctx, 'lineTo');
  check('pen draws a polyline through every point', linesTo === 2 && count(ctx, 'moveTo') === 1, `lineTo=${linesTo}`);
}
{
  const ctx = fakeCtx();
  paint.paintMarks(ctx, [{ kind: 'arrow', points: [[0.1, 0.1]], n: 0 }], 10, 10);
  check('arrow with one point is skipped (needs tail and head)', count(ctx, 'stroke') === 0);
}
{
  const ctx = fakeCtx();
  let asked = 0;
  paint.paintMarks(ctx, [{ kind: 'pin', points: [[0.5, 0.5]], n: 0 }], 10, 10, 1, {
    distOf: () => { asked++; return { main: '12.3 km', sub: '045' }; },
  });
  check('distOf readout is drawn when supplied', asked === 1 && ctx.calls.some((c) => c[0] === 'strokeText' && c[1] === '12.3 km'));
}
{
  // Without distOf (the review page) no readout text is drawn.
  const ctx = fakeCtx();
  paint.paintMarks(ctx, [{ kind: 'pin', points: [[0.5, 0.5]], n: 2, label: 'x' }], 10, 10);
  check('no distOf -> no distance text', !ctx.calls.some((c) => c[0] === 'strokeText' && c[1] === '12.3 km'));
}

console.log(failures === 0 ? 'annot_paint_test PASSED' : `annot_paint_test FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
