// Headless acceptance tests for the shared on-screen message queue:
//   src/ui/toasts.js (ToastQueue)
// Pure logic, no DOM. Run with `node tests/toasts_test.mjs`.

import { ToastQueue, TOAST_MAX, TOAST_LIFETIME_MS, TOAST_FADE_MS } from '../src/ui/toasts.js';

let checks = 0;
const failures = [];
function ok(cond, msg, detail = '') {
  checks++;
  if (!cond) failures.push(msg + (detail ? ' - ' + detail : ''));
}


// ---- defaults -------------------------------------------------------------
{
  ok(TOAST_MAX === 2, 'default cap is 2', String(TOAST_MAX));
  ok(TOAST_LIFETIME_MS === 3500, 'default lifetime is 3.5 s', String(TOAST_LIFETIME_MS));
  ok(TOAST_FADE_MS === 200, 'fade is 200 ms', String(TOAST_FADE_MS));
}

// ---- cap: at most 2 active; oldest fades when a 3rd arrives ----------------
{
  const q = new ToastQueue();
  q.push('ONE', { now: 0 });
  q.push('TWO', { now: 100 });
  ok(q.active.length === 2, 'two messages both active');

  q.push('THREE', { now: 200 });
  ok(q.active.length === 2, 'third message keeps active count at 2', String(q.active.length));
  ok(q.active.map((it) => it.text).join(',') === 'TWO,THREE', 'oldest (ONE) is the one evicted',
    q.active.map((it) => it.text).join(','));
  const one = q.items.find((it) => it.text === 'ONE');
  ok(one && one.fadeAt === 200 + TOAST_FADE_MS, 'evicted message fades over 200 ms',
    String(one && one.fadeAt));

  // Once the fade finishes the entry is gone from the list entirely.
  q.tick(200 + TOAST_FADE_MS - 1);
  ok(q.items.some((it) => it.text === 'ONE'), 'fading entry still present mid-fade');
  q.tick(200 + TOAST_FADE_MS);
  ok(!q.items.some((it) => it.text === 'ONE'), 'fading entry removed after fade');
  ok(q.items.length === 2, 'two entries remain after eviction completes');
}

// ---- many rapid pushes never exceed the cap -------------------------------
{
  const q = new ToastQueue();
  for (let i = 0; i < 5; i++) q.push('MSG ' + i, { now: i * 10 });
  ok(q.active.length === 2, 'five rapid messages leave exactly 2 active', String(q.active.length));
  ok(q.active.map((it) => it.text).join(',') === 'MSG 3,MSG 4', 'newest two survive',
    q.active.map((it) => it.text).join(','));
}

// ---- duplicates collapse into one line with ×N and reset the timer ---------
{
  const q = new ToastQueue();
  q.push('WEATHER · CLEAR', { now: 0 });
  q.push('WEATHER · CLEAR', { now: 1000 });
  q.push('WEATHER · CLEAR', { now: 2000 });
  ok(q.items.length === 1, 'identical repeats do not stack', String(q.items.length));
  ok(q.items[0].count === 3, 'collapsed count is 3', String(q.items[0].count));
  ok(ToastQueue.label(q.items[0]) === 'WEATHER · CLEAR ×3', 'label shows ×3', ToastQueue.label(q.items[0]));
  ok(q.items[0].expiresAt === 2000 + TOAST_LIFETIME_MS, 'repeat resets the lifetime');

  // Still alive at original expiry, because the timer was reset.
  q.tick(TOAST_LIFETIME_MS + 100);
  ok(q.items.length === 1 && q.items[0].fadeAt === null, 'collapsed line outlives its first lifetime');
  q.tick(2000 + TOAST_LIFETIME_MS);
  ok(q.items[0].fadeAt !== null, 'collapsed line expires after the reset lifetime');
}

// ---- a duplicate does not take a second slot -----------------------------
{
  const q = new ToastQueue();
  q.push('A', { now: 0 });
  q.push('B', { now: 10 });
  q.push('A', { now: 20 });
  ok(q.active.length === 2, 'collapsed repeat keeps two slots', String(q.active.length));
  ok(q.active.map((it) => it.text).join(',') === 'A,B', 'no eviction on collapse',
    q.active.map((it) => it.text).join(','));
}

// ---- after a message fades, the same text starts a new line --------------
{
  const q = new ToastQueue();
  q.push('X', { now: 0 });
  q.dismiss(q.items[0].id, 0);
  q.push('X', { now: 10 });
  ok(q.active.length === 1 && q.active[0].count === 1, 'fading text is not collapsed into');
  ok(q.items.length === 2, 'new X gets its own entry while old one fades');
}

// ---- expiry ----------------------------------------------------------------
{
  const q = new ToastQueue();
  q.push('SHORT', { ms: 1000, now: 0 });
  q.push('DEFAULT', { now: 0 });
  q.tick(999);
  ok(q.active.length === 2, 'nothing expires before its lifetime');
  q.tick(1000);
  ok(q.active.length === 1 && q.active[0].text === 'DEFAULT', 'custom ms honoured, default kept');
  q.tick(TOAST_LIFETIME_MS);
  ok(q.active.length === 0, 'default lifetime is 3500 ms');
  q.tick(TOAST_LIFETIME_MS + TOAST_FADE_MS);
  ok(q.items.length === 0, 'expired entries are removed after the fade');
}

// ---- sticky: no timer expiry, still counts toward the cap -----------------
{
  const q = new ToastQueue();
  q.push('EJECTED · PRESS R', { sticky: true, now: 0 });
  q.tick(60000);
  ok(q.active.length === 1, 'sticky message survives its lifetime');
  q.push('B', { now: 60000 });
  q.push('C', { now: 60010 });
  ok(q.active.length === 2, 'sticky still counts toward cap of 2');
  ok(q.active.map((it) => it.text).join(',') === 'B,C', 'oldest sticky is evicted by the cap',
    q.active.map((it) => it.text).join(','));
}

// ---- dismiss and clear -----------------------------------------------------
{
  const q = new ToastQueue();
  const a = q.push('A', { now: 0 });
  q.push('B', { now: 0 });
  q.dismiss(a.id, 5);
  ok(q.active.length === 1 && q.active[0].text === 'B', 'dismiss fades one entry');
  q.dismiss(9999, 5);
  ok(q.active.length === 1, 'dismissing an unknown id is a no-op');
  q.clear();
  ok(q.items.length === 0, 'clear empties the queue');
}

// ---- empty input ignored ---------------------------------------------------
{
  const q = new ToastQueue();
  ok(q.push('', { now: 0 }) === null, 'empty text rejected');
  ok(q.push(null, { now: 0 }) === null, 'null text rejected');
  ok(q.items.length === 0, 'nothing queued for empty text');
}

const total = checks;
if (failures.length) {
  console.error(`toasts_test: ${failures.length} failure(s) of ${total} checks`);
  for (const f of failures) console.error('  FAIL ' + f);
  process.exit(1);
}
console.log(`toasts_test: ${total} checks passed`);
