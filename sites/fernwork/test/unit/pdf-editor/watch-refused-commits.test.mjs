import test from 'node:test';
import assert from 'node:assert/strict';
import { documentInputsSettled, enqueueLiveNativeCommit, holdDocumentInput, watchRefusedCommits } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const runtime = () => ({ ready: true, documentId: 'd', engine: { revision: 0 }, pendingCommits: new Set(), pageOrder: [] });

test('a refusal the input handles itself is seen by who waits for a file', async () => {
  const live = runtime(), watch = watchRefusedCommits(live), other = watchRefusedCommits(live);
  other.stop();
  let refuse;
  holdDocumentInput(live, enqueueLiveNativeCommit(live, () => new Promise((_, reject) => { refuse = reject; })).catch(() => true));
  await new Promise(resolve => setImmediate(resolve));
  const settled = documentInputsSettled(live);
  refuse(new Error('no letter'));
  assert.equal(await settled, true);
  assert.equal(live.pendingCommits.size, 0, 'the queue shows nothing of it any more');
  assert.deepEqual(watch.errors.map(error => error.message), ['no letter']);
  assert.deepEqual(other.errors, []);
  watch.stop();
  await enqueueLiveNativeCommit(live, async () => { throw new Error('later'); }).catch(() => {});
  assert.equal(watch.errors.length, 1);
  assert.deepEqual(watchRefusedCommits(null).errors, []);
});
