// Node tests for the pure helpers in src/ui/dom_capture.js: text truncation,
// element records for marks, hit picking, and screen ids. The DOM rasteriser
// itself needs a browser and is covered by the headless repro, not here.

import {
  truncateText,
  makeElementRecord,
  pickHit,
  screenId,
} from '../src/ui/dom_capture.js';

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

// truncateText: whitespace collapsed, capped at 60 characters including the ellipsis.
check('short text unchanged', truncateText('Start mission') === 'Start mission');
check('whitespace collapsed', truncateText('  Resume\n\t  flight  ') === 'Resume flight');
check('null becomes empty', truncateText(null) === '');
const long = 'x'.repeat(200);
const cut = truncateText(long);
check('long text cut to 60', cut.length === 60, 'length ' + cut.length);
check('long text ends with ellipsis', cut.endsWith('…'));
check('max respected', truncateText('abcdefghij', 5).length === 5);

// makeElementRecord: id kept when a string, tag lower-cased, text truncated.
check('record keeps id', eq(makeElementRecord({ id: 'btn-fly', tag: 'BUTTON', text: 'Fly' }), { id: 'btn-fly', tag: 'button', text: 'Fly' }));
check('record id null when empty', makeElementRecord({ id: '', tag: 'DIV', text: 'x' }).id === null);
check('record text truncated', makeElementRecord({ id: null, tag: 'P', text: long }).text.length === 60);
check('record null for junk', makeElementRecord(null) === null);
check('record tag null when missing', makeElementRecord({ id: 'a', text: 'b' }).tag === null);

// pickHit: first hit that is not annotator UI; null when all are own UI.
const hits = [
  { own: true, id: 'falcon-annotator', tag: 'DIV', text: 'toolbar' },
  { own: false, id: 'menu', tag: 'DIV', text: 'menu' },
  { own: false, id: 'pause', tag: 'DIV', text: 'pause' },
];
check('pickHit skips own UI', pickHit(hits).id === 'menu');
check('pickHit null when only own UI', pickHit([{ own: true }]) === null);
check('pickHit handles empty', pickHit([]) === null && pickHit(undefined) === null);

// screenId: element id, else 'screen'.
check('screenId uses id', screenId({ id: 'menu' }) === 'menu');
check('screenId fallback', screenId({ id: '' }) === 'screen');
check('screenId null safe', screenId(null) === 'screen');

console.log(`annotator_dom_capture_test: ${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
