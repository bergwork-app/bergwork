import test from 'node:test';
import assert from 'node:assert/strict';

import { subscribeQueueFullRetry } from
  '../../../../../packages/pdf-editor/src/pdf-editor/rendering/queue-full-retry.js';

function fakeEngine(initialSequence = 0) {
  let sequence = initialSequence;
  const listeners = new Set();
  return {
    get completedWorkSequence() { return sequence; },
    onWorkCompleted(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    complete() {
      sequence += 1;
      for (const listener of [...listeners]) listener(sequence);
    },
    get listeners() { return listeners.size; },
  };
}

test('queue-full retry ignores all completions before the refusal baseline', async () => {
  const engine = fakeEngine();
  engine.complete();
  engine.complete();
  engine.complete();
  let wakes = 0;
  const stop = subscribeQueueFullRetry(engine, () => { wakes += 1; });
  await Promise.resolve();
  assert.equal(wakes, 0, 'earlier worker progress must not wake an immediate retry');
  assert.equal(engine.listeners, 1);
  engine.complete();
  assert.equal(wakes, 1);
  assert.equal(engine.listeners, 0, 'the retry listener removes itself after progress');
  engine.complete();
  assert.equal(wakes, 1, 'one refusal admits only one retry');
  stop();
});

test('completion between baseline read and subscription is not lost', async () => {
  const engine = fakeEngine(7);
  const subscribe = engine.onWorkCompleted.bind(engine);
  engine.onWorkCompleted = listener => {
    engine.complete();
    return subscribe(listener);
  };
  let wakes = 0;
  subscribeQueueFullRetry(engine, () => { wakes += 1; });
  assert.equal(wakes, 0, 'the recheck wakes outside registration');
  await Promise.resolve();
  assert.equal(wakes, 1);
  assert.equal(engine.listeners, 0);
});

test('cancelling a queue-full wait prevents a late retry', () => {
  const engine = fakeEngine(3);
  let wakes = 0;
  const stop = subscribeQueueFullRetry(engine, () => { wakes += 1; });
  stop();
  engine.complete();
  assert.equal(wakes, 0);
  assert.equal(engine.listeners, 0);
});
