// Live tunables registry (src/core/tunables.js) checks: validation, clamping, resolution order,
// atomic applyValues, serialize/commit, A/B, uniform binding, and the dev save plugin's validator.
// Run: node tests/tunables_test.mjs

import assert from 'node:assert/strict';
import {
  defineTunable, getTunable, setTunable, clearOverride, isOverridden, onTunable, bindUniform,
  listTunables, snapshotValues, defaultValues, applyValues, serializeTunables, commitSaved,
  setAbSaved, isAbSaved,
} from '../src/core/tunables.js';
import { validateTunePayload } from '../mcp/tunables_plugin.mjs';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    console.error(`FAIL ${name}\n${err.stack}`);
    process.exitCode = 1;
  }
}

const SPEC = { group: 'test', label: 'Alpha', default: 1, min: 0, max: 2, step: 0.1 };
defineTunable('test.alpha', SPEC);
defineTunable('test.beta', { group: 'test', default: 5, min: 0, max: 10, step: 1 });

check('defineTunable rejects bad ids', () => {
  for (const id of ['', 'Upper.case', '1abc', 'has space', null]) {
    assert.throws(() => defineTunable(id, SPEC), TypeError, String(id));
  }
});

check('defineTunable rejects non-finite fields and bad ranges', () => {
  assert.throws(() => defineTunable('test.nan', { ...SPEC, default: NaN }), TypeError);
  assert.throws(() => defineTunable('test.inf', { ...SPEC, max: Infinity }), TypeError);
  assert.throws(() => defineTunable('test.range', { ...SPEC, default: 9 }), RangeError);
  assert.throws(() => defineTunable('test.step', { ...SPEC, step: 0 }), RangeError);
  assert.throws(() => defineTunable('test.spec', null), TypeError);
});

check('defaults: group/label fallbacks', () => {
  defineTunable('test.gamma', { default: 3, min: 0, max: 4, step: 0.5 });
  const t = listTunables().find((x) => x.id === 'test.gamma');
  assert.equal(t.group, 'misc');
  assert.equal(t.label, 'test.gamma');
  assert.equal(getTunable('test.gamma'), 3);
});

check('getTunable of unknown id throws RangeError', () => {
  assert.throws(() => getTunable('test.nope'), RangeError);
});

check('setTunable clamps to [min, max] and marks overridden', () => {
  assert.equal(setTunable('test.alpha', 9), 2);
  assert.equal(setTunable('test.alpha', -4), 0);
  assert.equal(isOverridden('test.alpha'), true);
  assert.throws(() => setTunable('test.alpha', NaN), TypeError);
  clearOverride('test.alpha');
  assert.equal(isOverridden('test.alpha'), false);
  assert.equal(getTunable('test.alpha'), 1);
});

check('resolution order: override > saved > default; A/B shows saved', () => {
  commitSaved({ 'test.beta': 7 });
  assert.equal(getTunable('test.beta'), 7, 'saved beats default');
  setTunable('test.beta', 2);
  assert.equal(getTunable('test.beta'), 2, 'override beats saved');
  setAbSaved(true);
  assert.equal(isAbSaved(), true);
  assert.equal(getTunable('test.beta'), 7, 'A/B shows saved');
  setAbSaved(false);
  assert.equal(getTunable('test.beta'), 2, 'A/B off restores override');
  commitSaved({});
  clearOverride();
  assert.equal(getTunable('test.beta'), 5, 'no saved and no override falls back to default');
});

check('commitSaved clamps, drops overrides and stale saved entries', () => {
  commitSaved({ 'test.alpha': 99, 'test.unknown': 3 });
  assert.equal(getTunable('test.alpha'), 2);
  assert.equal(listTunables().find((x) => x.id === 'test.alpha').saved, 2);
  setTunable('test.alpha', 0.5);
  commitSaved({});
  assert.equal(isOverridden('test.alpha'), false);
  assert.equal(getTunable('test.alpha'), 1, 'reset-to-default id drops out of saved map');
});

check('applyValues is atomic: unknown id or bad value applies nothing', () => {
  clearOverride();
  assert.throws(() => applyValues({ 'test.alpha': 0.5, 'test.nope': 1 }), RangeError);
  assert.equal(isOverridden('test.alpha'), false);
  assert.throws(() => applyValues({ 'test.alpha': 0.5, 'test.beta': 'x' }), TypeError);
  assert.equal(isOverridden('test.alpha'), false);
  assert.throws(() => applyValues([1, 2]), TypeError);
  assert.equal(applyValues({ 'test.alpha': 0.5, 'test.beta': 3 }), 2);
  assert.equal(getTunable('test.alpha'), 0.5);
  clearOverride();
});

check('snapshotValues and defaultValues cover every tunable', () => {
  const snap = snapshotValues();
  const defs = defaultValues();
  assert.equal(snap['test.alpha'], 1);
  assert.equal(defs['test.beta'], 5);
  assert.equal(Object.keys(snap).length, listTunables().length);
});

check('serializeTunables omits defaults and sorts keys', () => {
  const out = serializeTunables(
    { 'test.beta': 5, 'test.alpha': 0.4, 'test.gamma': 3.5, 'test.nan': NaN },
    { 'test.beta': 5, 'test.alpha': 1, 'test.gamma': 3 },
  );
  assert.deepEqual(out, { 'test.alpha': 0.4, 'test.gamma': 3.5 });
  assert.deepEqual(Object.keys(out), ['test.alpha', 'test.gamma']);
  assert.deepEqual(serializeTunables({ 'x.y': 2 }, {}), { 'x.y': 2 }, 'ids without default kept');
});

check('bindUniform keeps uniform in sync and unbind stops updates', () => {
  const u = { value: 0 };
  const unbind = bindUniform('test.alpha', u);
  assert.equal(u.value, getTunable('test.alpha'));
  setTunable('test.alpha', 1.5);
  assert.equal(u.value, 1.5);
  unbind();
  setTunable('test.alpha', 0.2);
  assert.equal(u.value, 1.5, 'no update after unbind');
  clearOverride();
  assert.throws(() => bindUniform('test.nope', {}), RangeError);
});

check('onTunable fires on effective change only', () => {
  const seen = [];
  const off = onTunable('test.beta', (v) => seen.push(v));
  setTunable('test.beta', 4);
  setTunable('test.beta', 4);
  clearOverride('test.beta');
  off();
  setTunable('test.beta', 1);
  assert.deepEqual(seen, [4, 5]);
  clearOverride();
});

check('validateTunePayload accepts good payloads and rejects bad ones', () => {
  const ok = validateTunePayload({ values: { 'test.alpha': 1 }, defaults: { 'test.alpha': 1 } });
  assert.deepEqual(ok.values, { 'test.alpha': 1 });
  assert.throws(() => validateTunePayload(null));
  assert.throws(() => validateTunePayload({ values: [], defaults: {} }));
  assert.throws(() => validateTunePayload({ values: { 'Bad Id': 1 }, defaults: {} }));
  assert.throws(() => validateTunePayload({ values: { 'test.alpha': 'x' }, defaults: { 'test.alpha': 1 } }));
  assert.throws(() => validateTunePayload({ values: { 'test.alpha': 1 }, defaults: {} }), /unknown tunable/);
});

console.log(`tunables_test: ${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
