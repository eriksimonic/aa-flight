// Node tests for the F8 annotator's pure helpers: distance labels, anchors,
// draft (de)serialisation for IndexedDB persistence, and distance painting.
// The browser IndexedDB round-trip is not covered here (no DOM in Node).

import {
  formatDistance,
  distanceLabel,
  anchorFor,
  draftHasContent,
  serialiseDraft,
  restoreDraft,
  paintMarks,
} from '../src/ui/annotator.js';

let failures = 0;
let passes = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passes++;
  } else {
    failures++;
    console.error(`FAIL: ${name}${detail ? ' — ' + detail : ''}`);
  }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- formatDistance
check('formatDistance 840 m', formatDistance(840) === '840 m', formatDistance(840));
check('formatDistance 1610 m -> 1.61 km', formatDistance(1610) === '1.61 km', formatDistance(1610));
check('formatDistance rounds metres', formatDistance(839.6) === '840 m', formatDistance(839.6));
check('formatDistance NaN -> ∞', formatDistance(NaN) === '∞');
check('formatDistance Infinity -> ∞', formatDistance(Infinity) === '∞');

// ---- distanceLabel
const hitProbe = {
  u: 0.5, v: 0.5, hit: true, groundM: 412.4,
  fromCamera: { distM: 1610.2, rangeM: 1600, bearingDeg: 90, dyM: 10 },
};
const lbl = distanceLabel(hitProbe);
check('distanceLabel hit main', lbl.main === '1.61 km', JSON.stringify(lbl));
check('distanceLabel hit sub elev', lbl.sub === 'elev 412 m', JSON.stringify(lbl));
const noElev = distanceLabel({ hit: true, fromCamera: { distM: 840 } });
check('distanceLabel without groundM has empty sub', noElev.main === '840 m' && noElev.sub === '', JSON.stringify(noElev));
const sky = distanceLabel({ u: 0.1, v: 0.1, hit: false, reason: 'sky / beyond range' });
check('distanceLabel sky', eq(sky, { main: '∞ / sky', sub: '' }), JSON.stringify(sky));
check('distanceLabel null probe', eq(distanceLabel(null), { main: '∞ / sky', sub: '' }));

// ---- anchorFor
check('anchor pin = first point', eq(anchorFor('pin', [[0.2, 0.3]]), { u: 0.2, v: 0.3 }));
check('anchor arrow = head (second point)',
  eq(anchorFor('arrow', [[0.1, 0.1], [0.4, 0.6]]), { u: 0.4, v: 0.6 }));
check('anchor arrow single point falls back to first',
  eq(anchorFor('arrow', [[0.1, 0.1]]), { u: 0.1, v: 0.1 }));
check('anchor box = centre',
  eq(anchorFor('box', [[0.2, 0.2], [0.6, 0.4]]), { u: 0.4, v: 0.3 }));
check('anchor pen = point nearest centroid',
  eq(anchorFor('pen', [[0.0, 0.0], [0.5, 0.5], [1.0, 1.0]]), { u: 0.5, v: 0.5 }));
check('anchor values rounded to 4 dp',
  eq(anchorFor('pin', [[0.123456, 0.987654]]), { u: 0.1235, v: 0.9877 }));

// ---- draftHasContent
check('empty state has no content', !draftHasContent({ marks: [], note: '   ' }));
check('null state has no content', !draftHasContent(null));
check('marks count as content', draftHasContent({ marks: [{}], note: '' }));
check('note text counts as content', draftHasContent({ marks: [], note: 'x' }));

// ---- serialiseDraft -> restoreDraft round trip
const marksIn = [
  { n: 1, kind: 'pin', label: 'a', color: '#ff3b30', points: [[0.5, 0.5]], anchor: { u: 0.5, v: 0.5 } },
  { n: 2, kind: 'arrow', label: '', color: '#40e0ff', points: [[0.1, 0.1], [0.3, 0.2]], anchor: { u: 0.3, v: 0.2 } },
  { n: 3, kind: 'pen', label: 'pen', color: '#ffd60a', points: [[0.2, 0.2], [0.25, 0.3]], anchor: { u: 0.2, v: 0.2 } },
];
const snap = { cam: { position: { x: 1, y: 2, z: 3 } }, view: { heading: 90 }, telemetry: { kts: 300 } };
const rec = serialiseDraft({ marks: marksIn, note: 'the note', color: '#40e0ff', snap }, 'BLOB', '2026-11-30T00:00:00.000Z');
check('serialiseDraft version = 1', rec.version === 1);
check('serialiseDraft keeps rawBlob opaque', rec.rawBlob === 'BLOB');
check('serialiseDraft keeps savedAt', rec.savedAt === '2026-11-30T00:00:00.000Z');
const rebuilt = JSON.parse(JSON.stringify(rec));
const restored = restoreDraft(rebuilt);
check('restoreDraft returns a session', restored !== null);
check('restore keeps note', restored.note === 'the note');
check('restore keeps colour', restored.color === '#40e0ff');
check('restore keeps snap', eq(restored.snap, snap), JSON.stringify(restored.snap));
check('restore keeps marks exactly', eq(restored.marks.map(({ n, ...r }) => r), marksIn.map(({ n, ...r }) => r)),
  JSON.stringify(restored.marks));
check('restore renumbers marks 1..n', eq(restored.marks.map((m) => m.n), [1, 2, 3]));
check('restore keeps savedAt', restored.savedAt === '2026-11-30T00:00:00.000Z');

// ---- restoreDraft rejects wrong version / bad input
check('restoreDraft rejects version 2', restoreDraft({ ...rebuilt, version: 2 }) === null);
check('restoreDraft rejects missing version', restoreDraft({ note: 'x', marks: [] }) === null);
check('restoreDraft rejects null', restoreDraft(null) === null);
check('restoreDraft rejects string', restoreDraft('draft') === null);

// ---- restoreDraft drops invalid marks
const dirty = {
  ...rebuilt,
  marks: [
    marksIn[0],
    { n: 9, kind: 'star', points: [[0.1, 0.1]], anchor: { u: 0.1, v: 0.1 } },          // unknown kind
    { n: 9, kind: 'box', points: [], anchor: { u: 0.1, v: 0.1 } },                      // no points
    { n: 9, kind: 'pin', points: [[NaN, 0.1]], anchor: { u: 0.1, v: 0.1 } },            // non-finite point
    { n: 9, kind: 'pin', points: [[0.1, 0.1]] },                                        // no anchor
    null,
    marksIn[2],
  ],
  color: '#notacolour',
  note: 42,
};
const cleaned = restoreDraft(dirty);
check('invalid marks dropped (2 valid remain)', cleaned.marks.length === 2, String(cleaned.marks.length));
check('valid marks renumbered 1..2', eq(cleaned.marks.map((m) => m.n), [1, 2]));
check('unknown colour falls back to first palette colour', cleaned.color === '#ff3b30', cleaned.color);
check('non-string note becomes empty', cleaned.note === '');

// ---- paintMarks distance readout with a stub 2D context
function stubCtx() {
  const texts = [];
  const noop = () => {};
  return {
    texts,
    save: noop, restore: noop, beginPath: noop, moveTo: noop, lineTo: noop, arc: noop,
    stroke: noop, fill: noop, strokeRect: noop, strokeText: noop,
    fillText(t) { texts.push(t); },
    font: '', textAlign: '', textBaseline: '', lineWidth: 0, strokeStyle: '', fillStyle: '',
    lineJoin: '', lineCap: '',
  };
}
const ctx = stubCtx();
const pinMark = { n: 1, kind: 'pin', label: '', color: '#ff3b30', points: [[0.5, 0.5]], anchor: { u: 0.5, v: 0.5 } };
paintMarks(ctx, [pinMark], 800, 600, 1, {
  distOf: () => distanceLabel({ hit: true, groundM: 120, fromCamera: { distM: 1610 } }),
});
check('paintMarks draws distance main text', ctx.texts.includes('1.61 km'), JSON.stringify(ctx.texts));
check('paintMarks draws elevation sub text', ctx.texts.includes('elev 120 m'), JSON.stringify(ctx.texts));

const ctx2 = stubCtx();
paintMarks(ctx2, [pinMark], 800, 600, 1, { distOf: () => distanceLabel(null) });
check('paintMarks draws sky label', ctx2.texts.includes('∞ / sky'), JSON.stringify(ctx2.texts));

const ctx3 = stubCtx();
paintMarks(ctx3, [pinMark], 800, 600, 1);
check('paintMarks without distOf draws no distance', !ctx3.texts.some((t) => t.includes('km') || t.includes('sky')));

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) {
  console.error('ANNOTATOR DRAFT TESTS FAILED');
  process.exit(1);
}
console.log('ANNOTATOR DRAFT CHECKS PASSED');
