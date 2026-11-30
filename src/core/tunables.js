// Live tunables (docs/features/44-live-tuning-panel.md): every look parameter is a
// named number with a code default, a saved value (src/config/tunables.json, committed)
// and an optional session override (tune panel slider / bridge tune_set, never saved
// until Save). Node-safe: no window/document access at import.
//
// Resolution order for getTunable(id):
//   A/B view on         -> saved value (or default when the file has none)
//   session override    -> override
//   saved value present -> saved
//   otherwise           -> default
// Every value is clamped to [min, max].
import saved from '../config/tunables.json' with { type: 'json' };

const defs = new Map(); // id -> { id, group, label, default, min, max, step }
const savedMap = new Map(); // id -> number, from the committed JSON (or after Save)
const overrides = new Map(); // id -> number, session only
const bound = new Map(); // id -> Set<{ value }>
const listeners = new Map(); // id -> Set<fn>
const lastValue = new Map(); // id -> last notified effective value
let abSaved = false;

for (const [id, v] of Object.entries(saved || {})) {
  if (Number.isFinite(v)) savedMap.set(id, v);
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function requireDef(id) {
  const d = defs.get(id);
  if (!d) throw new RangeError(`unknown tunable: ${id}`);
  return d;
}

function resolve(d) {
  if (abSaved) return clamp(savedMap.has(d.id) ? savedMap.get(d.id) : d.default, d.min, d.max);
  if (overrides.has(d.id)) return clamp(overrides.get(d.id), d.min, d.max);
  if (savedMap.has(d.id)) return clamp(savedMap.get(d.id), d.min, d.max);
  return d.default;
}

// Re-resolve every tunable and push changes to bound uniforms and listeners.
function refreshAll() {
  for (const d of defs.values()) {
    const v = resolve(d);
    if (lastValue.get(d.id) === v) continue;
    lastValue.set(d.id, v);
    for (const u of bound.get(d.id) || []) u.value = v;
    for (const fn of listeners.get(d.id) || []) {
      try {
        fn(v);
      } catch (err) {
        console.warn('[tunables] listener failed', d.id, err);
      }
    }
  }
}

/**
 * Register a tunable. Re-defining an id updates its metadata and keeps its values.
 * spec: { group, label, default, min, max, step }.
 */
export function defineTunable(id, spec) {
  if (typeof id !== 'string' || !/^[a-z][a-zA-Z0-9_.]*$/.test(id)) throw new TypeError(`bad tunable id: ${id}`);
  if (!spec || typeof spec !== 'object') throw new TypeError(`${id}: spec must be an object`);
  const { group, label, min, max, step } = spec;
  const def = spec.default;
  for (const [k, n] of Object.entries({ default: def, min, max, step })) {
    if (!Number.isFinite(n)) throw new TypeError(`${id}: ${k} must be a finite number`);
  }
  if (!(min <= def && def <= max)) throw new RangeError(`${id}: default ${def} outside [${min}, ${max}]`);
  if (!(step > 0)) throw new RangeError(`${id}: step must be > 0`);
  defs.set(id, {
    id,
    group: typeof group === 'string' && group ? group : 'misc',
    label: typeof label === 'string' && label ? label : id,
    default: def,
    min,
    max,
    step,
  });
  refreshAll();
  return getTunable(id);
}

/** Effective value (see resolution order above). */
export function getTunable(id) {
  return resolve(requireDef(id));
}

/** Session override. Clamped; throws on unknown id or non-finite value. */
export function setTunable(id, value) {
  const d = requireDef(id);
  if (!Number.isFinite(value)) throw new TypeError(`${id}: value must be a finite number`);
  overrides.set(id, clamp(value, d.min, d.max));
  refreshAll();
  return getTunable(id);
}

/** Drop the session override of one id (or of all ids when no id is given). */
export function clearOverride(id) {
  if (id === undefined) overrides.clear();
  else overrides.delete(requireDef(id).id);
  refreshAll();
}

export function isOverridden(id) {
  requireDef(id);
  return overrides.has(id);
}

/** Notify fn(value) whenever the effective value changes. Returns an unsubscribe. */
export function onTunable(id, fn) {
  requireDef(id);
  if (typeof fn !== 'function') throw new TypeError('onTunable needs a function');
  if (!listeners.has(id)) listeners.set(id, new Set());
  listeners.get(id).add(fn);
  return () => listeners.get(id)?.delete(fn);
}

/** Keep `uniformObj.value` equal to the effective value. Returns an unbind function. */
export function bindUniform(id, uniformObj) {
  requireDef(id);
  if (!uniformObj || typeof uniformObj !== 'object') throw new TypeError('bindUniform needs a uniform object');
  if (!bound.has(id)) bound.set(id, new Set());
  bound.get(id).add(uniformObj);
  uniformObj.value = getTunable(id);
  return () => bound.get(id)?.delete(uniformObj);
}

/** All registered tunables sorted by group, then id. */
export function listTunables() {
  return [...defs.values()]
    .map((d) => ({
      id: d.id,
      group: d.group,
      label: d.label,
      default: d.default,
      min: d.min,
      max: d.max,
      step: d.step,
      value: resolve(d),
      saved: savedMap.has(d.id) ? clamp(savedMap.get(d.id), d.min, d.max) : d.default,
      overridden: overrides.has(d.id),
    }))
    .sort((a, b) => {
      const ka = `${a.group}\u0000${a.id}`;
      const kb = `${b.group}\u0000${b.id}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
}

/** { id: effective value } for every registered tunable. */
export function snapshotValues() {
  const out = {};
  for (const d of defs.values()) out[d.id] = resolve(d);
  return out;
}

/** { id: default } for every registered tunable. */
export function defaultValues() {
  const out = {};
  for (const d of defs.values()) out[d.id] = d.default;
  return out;
}

/**
 * Apply a { id: value } map as session overrides. Validates every key first and
 * throws RangeError listing unknown ids (nothing is applied in that case).
 * Returns the number of ids applied.
 */
export function applyValues(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new TypeError('applyValues needs an object');
  const ids = Object.keys(obj);
  const unknown = ids.filter((id) => !defs.has(id));
  if (unknown.length) throw new RangeError(`unknown tunable(s): ${unknown.join(', ')}`);
  for (const id of ids) {
    if (!Number.isFinite(obj[id])) throw new TypeError(`${id}: value must be a finite number`);
  }
  for (const id of ids) {
    const d = defs.get(id);
    overrides.set(id, clamp(obj[id], d.min, d.max));
  }
  refreshAll();
  return ids.length;
}

/**
 * Build the committed file content: only ids whose value differs from its default,
 * keys sorted. Ids without a known default are kept as given.
 */
export function serializeTunables(values, defaults) {
  const out = {};
  for (const id of Object.keys(values || {}).sort()) {
    const v = values[id];
    if (!Number.isFinite(v)) continue;
    const hasDefault = !!defaults && Object.prototype.hasOwnProperty.call(defaults, id);
    if (!hasDefault || v !== defaults[id]) out[id] = v;
  }
  return out;
}

/**
 * After a successful Save: the saved map is replaced by the given values (the same
 * subset the file now holds; ids absent from it fall back to their default) and
 * session overrides are dropped.
 */
export function commitSaved(values) {
  savedMap.clear();
  for (const [id, v] of Object.entries(values || {})) {
    const d = defs.get(id);
    if (d && Number.isFinite(v)) savedMap.set(id, clamp(v, d.min, d.max));
  }
  overrides.clear();
  refreshAll();
}

/**
 * Save every current value to src/config/tunables.json through the dev endpoint
 * (mcp/tunables_plugin.mjs). Refused while A/B is on, since A/B shows saved values.
 * On success the saved map is replaced and session overrides are dropped.
 * Returns the endpoint reply { ok, file, count, values }.
 */
export async function saveToDisk(url = '/__dev/tunables/save') {
  if (abSaved) throw new Error('turn A/B off before saving (A/B shows saved values)');
  if (typeof fetch !== 'function') throw new Error('fetch is not available');
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: snapshotValues(), defaults: defaultValues() }),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok || !json || json.ok === false) throw new Error((json && json.error) || `HTTP ${res.status}`);
  commitSaved(json.values);
  return json;
}

/** Saved values as { id: number } (ids not in the file are absent). */
export function snapshotSaved() {
  return Object.fromEntries(savedMap);
}

/** A/B: while on, effective values are the saved ones. */
export function setAbSaved(on) {
  const next = !!on;
  if (next === abSaved) return;
  abSaved = next;
  refreshAll();
}

export function isAbSaved() {
  return abSaved;
}
