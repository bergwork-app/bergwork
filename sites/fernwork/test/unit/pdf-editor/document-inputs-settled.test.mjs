import test from 'node:test';
import assert from 'node:assert/strict';
import { documentInputsSettled, holdDocumentInput } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

test('a file waits for the inputs held before it, failed ones too, and not for later ones', async () => {
  const runtime = { ready: true }, first = Promise.withResolvers(), second = Promise.withResolvers();
  assert.equal(await documentInputsSettled(runtime), true);
  assert.equal(await documentInputsSettled(null), true);
  holdDocumentInput(runtime, first.promise);
  holdDocumentInput(runtime, second.promise);
  let done = false;
  const waiting = documentInputsSettled(runtime).then(result => { done = true; return result; });
  holdDocumentInput(runtime, new Promise(() => {}));
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  second.reject(new Error('refused'));
  assert.equal(await waiting, true);
});

test('an input that hangs ends the wait with false', async () => {
  const runtime = { ready: true };
  holdDocumentInput(runtime, new Promise(() => {}));
  assert.equal(await documentInputsSettled(runtime, 20), false);
});

test('a late input gets one more wait on the same document without resubmitting it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const runtime = { ready: true }, input = Promise.withResolvers();
  holdDocumentInput(runtime, input.promise);
  let checks = 0;
  const saved = documentInputsSettled(runtime, 100, () => { checks += 1; return true; });
  holdDocumentInput(runtime, new Promise(() => {}));
  t.mock.timers.tick(100);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  input.resolve();
  assert.equal(await saved, true);
});

test('a second timeout or a switch during the second wait stops the save', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const switched of [true, false]) {
    const runtime = { ready: true }, input = Promise.withResolvers();
    holdDocumentInput(runtime, input.promise);
    const saved = documentInputsSettled(runtime, 100, () => runtime.ready);
    t.mock.timers.tick(100);
    await new Promise(resolve => setImmediate(resolve));
    if (switched) { runtime.ready = false; input.resolve(); }
    else t.mock.timers.tick(100);
    assert.equal(await saved, false);
  }
});
