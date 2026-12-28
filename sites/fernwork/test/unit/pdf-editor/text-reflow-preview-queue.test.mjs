import assert from 'node:assert/strict';
import test from 'node:test';

import { createTextReflowPreviewQueue } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-reflow-preview-queue.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise(resolve => setImmediate(resolve));

test('one in-flight request coalesces B into C while accepting completed A', async () => {
  const gates = new Map([['A', deferred()], ['C', deferred()]]);
  const requested = [], accepted = [];
  const queue = createTextReflowPreviewQueue({
    request(input) { requested.push(input); return gates.get(input).promise; },
    accept(result, input) { accepted.push([input, result]); },
    reject() { assert.fail('request must not reject'); },
  });
  queue.schedule('A'); queue.schedule('B'); queue.schedule('C');
  await settle(); assert.deepEqual(requested, ['A']);
  gates.get('A').resolve('preview-A'); await settle();
  assert.deepEqual(accepted, [['A', 'preview-A']]);
  assert.deepEqual(requested, ['A', 'C']);
  gates.get('C').resolve('preview-C'); await settle();
  assert.deepEqual(accepted, [['A', 'preview-A'], ['C', 'preview-C']]);
});

test('cancel before or during work suppresses callbacks and queued requests', async () => {
  const before = createTextReflowPreviewQueue({ request() { assert.fail('cancelled queue must not start'); }, accept() {}, reject() {} });
  before.cancel(); assert.equal(before.schedule('A'), false); await settle();

  const gate = deferred(); const requested = [], callbacks = [];
  const during = createTextReflowPreviewQueue({
    request(input) { requested.push(input); return gate.promise; },
    accept() { callbacks.push('accept'); }, reject() { callbacks.push('reject'); },
  });
  during.schedule('A'); during.schedule('B'); await settle(); during.cancel();
  gate.reject(new Error('late')); await settle();
  assert.deepEqual(requested, ['A']); assert.deepEqual(callbacks, []);
  assert.equal(during.schedule('C'), false);
});

test('a rejected request reports once and recovers directly to the latest input', async () => {
  const first = deferred(); const last = deferred(); const requested = [], rejected = [], accepted = [];
  const queue = createTextReflowPreviewQueue({
    request(input) { requested.push(input); return input === 'A' ? first.promise : last.promise; },
    accept(result, input) { accepted.push([input, result]); },
    reject(error, input) { rejected.push([input, error.message]); },
  });
  queue.schedule('A'); queue.schedule('B'); queue.schedule('C'); await settle();
  first.reject(new Error('A failed')); await settle();
  assert.deepEqual(rejected, [['A', 'A failed']]); assert.deepEqual(requested, ['A', 'C']);
  last.resolve('C result'); await settle();
  assert.deepEqual(accepted, [['C', 'C result']]);
});

test('callback failures are contained and inputs are passed through without mutation', async () => {
  const input = Object.freeze({ text:'immutable', geometry:Object.freeze({ width:12 }) });
  const seen = [];
  const queue = createTextReflowPreviewQueue({
    request(value) { seen.push(value); return 'ok'; },
    accept() { throw new Error('consumer failed'); },
    reject() { throw new Error('unused'); },
  });
  assert.equal(queue.schedule(input), true); await settle(); await settle();
  assert.equal(seen[0], input);
  assert.deepEqual(input, { text:'immutable', geometry:{ width:12 } });
  assert.equal(queue.schedule(Object.freeze({ text:'next' })), true); await settle();
});

test('synchronous request and reject callback failures cannot escape as unhandled promises', async () => {
  const queue = createTextReflowPreviewQueue({
    request() { throw new Error('sync request failure'); },
    accept() { assert.fail('must not accept'); },
    reject() { throw new Error('reject observer failure'); },
  });
  queue.schedule('A'); await settle(); await settle();
  assert.equal(queue.schedule('B'), true); await settle();
});
