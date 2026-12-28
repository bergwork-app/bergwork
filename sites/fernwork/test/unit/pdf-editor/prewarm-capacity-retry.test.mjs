import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrewarmCapacityRetry, releaseDragCompositionReservation } from
  '../../../../../packages/pdf-editor/src/pdf-editor/interaction/prewarm-capacity-retry.js';

const identity = Object.freeze({ sessionId: 'session-A', revision: 4, pageEpoch: 7,
  pageId: 'page-1', sourceId: 'path-11', targetKind: 'native-path' });

test('a recorded capacity refusal retries exactly once after reservation settlement', () => {
  const retry = createPrewarmCapacityRetry();
  assert.equal(retry.version, 0);
  assert.equal(retry.recordRefusal(identity, retry.version), true);
  assert.equal(retry.claim(identity), false, 'cancel acknowledgement alone did not release bytes');
  assert.equal(retry.capacityReleased(), true, 'settled predecessor makes one retry eligible');
  assert.equal(retry.version, 1);
  assert.equal(retry.claim(identity), true);
  assert.equal(retry.claim(identity), false, 'the same event cannot start a second request');
  assert.equal(retry.capacityReleased(), false, 'successful claim consumes the refusal');
  assert.equal(retry.claim(identity), false);
});

test('capacity events without a recorded refusal never start preparation', () => {
  const retry = createPrewarmCapacityRetry();
  assert.equal(retry.capacityReleased(), false);
  assert.equal(retry.capacityReleased(), false);
  assert.equal(retry.version, 2);
  assert.equal(retry.claim(identity), false);
});

test('a repeated refusal waits for a new capacity event instead of looping', () => {
  const retry = createPrewarmCapacityRetry();
  retry.recordRefusal(identity, retry.version);
  retry.capacityReleased();
  assert.equal(retry.claim(identity), true);
  retry.recordRefusal(identity, retry.version);
  assert.equal(retry.claim(identity), false, 'a failed retry cannot immediately call itself');
  assert.equal(retry.capacityReleased(), true);
  assert.equal(retry.claim(identity), true);
  assert.equal(retry.claim(identity), false);
});

test('stale selection, revision, page epoch, page and runtime cannot claim capacity', () => {
  const mutations = { sessionId: 'session-B', revision: 5, pageEpoch: 8,
    pageId: 'page-2', sourceId: 'text-12', targetKind: 'native-text' };
  for (const [field, next] of Object.entries(mutations)) {
    const retry = createPrewarmCapacityRetry();
    retry.recordRefusal(identity, retry.version);
    retry.capacityReleased();
    assert.equal(retry.claim({ ...identity, [field]: next }), false, field);
    assert.equal(retry.claim(identity), false,
      `a stale ${field} refusal must not revive after returning to the old identity`);
  }
});

test('an active gesture defers the same refusal until that gesture ends', () => {
  const retry = createPrewarmCapacityRetry();
  retry.recordRefusal(identity, retry.version);
  assert.equal(retry.capacityReleased(), true);
  assert.equal(retry.claim(identity, { gestureActive: true }), false);
  assert.equal(retry.claim(identity, { gestureActive: true }), false);
  assert.equal(retry.claim(identity, { gestureActive: false }), true);
  assert.equal(retry.claim(identity), false);
});

test('a capacity release racing an asynchronous refusal is not lost', () => {
  const retry = createPrewarmCapacityRetry();
  assert.equal(retry.capacityReleased(), false);
  assert.equal(retry.recordRefusal(identity, 0), true);
  assert.equal(retry.claim(identity), true,
    'the refusal observed version zero and capacity was released at version one');
});

test('clearing a document or selection discards pending refusal without resetting capacity', () => {
  const retry = createPrewarmCapacityRetry();
  retry.recordRefusal(identity, retry.version);
  retry.clear();
  assert.equal(retry.capacityReleased(), false);
  assert.equal(retry.version, 1);
  assert.equal(retry.claim(identity), false);
  assert.equal(retry.recordRefusal(null), false);
});

test('admission of another object does not clear this selection capacity refusal', () => {
  const retry = createPrewarmCapacityRetry();
  retry.recordRefusal(identity, retry.version);
  retry.clear({ ...identity, sourceId: 'another-object' });
  assert.equal(retry.capacityReleased(), true);
  assert.equal(retry.claim(identity), true);

  retry.recordRefusal(identity, retry.version);
  retry.clear(identity);
  assert.equal(retry.capacityReleased(), false);
  assert.equal(retry.claim(identity), false);
});

test('cancellation retains reservation until render settles, then releases and notifies once', async () => {
  const bytes = 48 * 1024 * 1024;
  const runtime = { compositionReservedBytes: bytes };
  const entry = { reservedBytes: bytes, cancelled: false };
  let notifications = 0;
  let settleRender;
  const render = new Promise(resolve => { settleRender = resolve; });
  const completion = render.finally(() => releaseDragCompositionReservation(runtime, entry,
    () => { notifications += 1; }));
  entry.cancelled = true;
  assert.equal(runtime.compositionReservedBytes, bytes,
    'cancel acknowledgement does not prove the render released its transfer buffers');
  assert.equal(notifications, 0);
  settleRender();
  await completion;
  assert.equal(runtime.compositionReservedBytes, 0);
  assert.equal(entry.reservedBytes, 0);
  assert.equal(notifications, 1);
  assert.equal(releaseDragCompositionReservation(runtime, entry,
    () => { notifications += 1; }), 0);
  assert.equal(notifications, 1, 'the same reservation cannot emit another capacity event');
});

test('failed render also releases once; accounting clamps malformed or overlapping totals', async () => {
  const runtime = { compositionReservedBytes: 2 * 1024 * 1024 };
  const entry = { reservedBytes: 4 * 1024 * 1024 };
  const events = [];
  await Promise.reject(new Error('cancelled')).finally(() =>
    releaseDragCompositionReservation(runtime, entry, () => events.push('settled')))
    .catch(() => {});
  assert.equal(runtime.compositionReservedBytes, 0, 'accounting cannot become negative');
  assert.deepEqual(events, ['settled']);
  assert.equal(releaseDragCompositionReservation(runtime, entry, () => events.push('duplicate')), 0);
  assert.deepEqual(events, ['settled']);
  const invalid = { reservedBytes: NaN };
  assert.equal(releaseDragCompositionReservation(runtime, invalid,
    () => events.push('invalid')), 0);
  assert.equal(runtime.compositionReservedBytes, 0);
  assert.deepEqual(events, ['settled']);
});
