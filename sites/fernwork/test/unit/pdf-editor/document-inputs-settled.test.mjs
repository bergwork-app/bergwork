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
