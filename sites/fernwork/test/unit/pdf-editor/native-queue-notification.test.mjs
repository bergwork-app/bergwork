import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = source.indexOf('function queuedAfterRejectedEditError(');
const end = source.indexOf('function isLatestLiveEditCommit(', start);
let nextCommitId = 0;
const enqueue = new Function('persistLiveUiBaseline', 'nextFrame', 'uid', 'refreshableBindingError', 'noteFailedChange',
  `${source.slice(start, end)}; return enqueueLiveNativeCommit;`)(
  async () => {}, () => new Promise(resolve => setTimeout(resolve, 0)), () => `test-${++nextCommitId}`, () => false, () => {});

test('native queue notifies again only after durable UI persistence settles', async () => {
  let finishPersistence;
  const durable = new Promise(resolve => { finishPersistence = resolve; });
  const changes = [];
  const runtime = { pendingCommits: new Set(), persistUiState: () => durable,
    onNativeQueueChanged: () => changes.push(runtime.pendingCommits.size) };
  let nativeFinished = false;
  const pending = enqueue(runtime, async () => { nativeFinished = true; return true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nativeFinished, true);
  assert.deepEqual(changes, [1]);
  assert.equal(runtime.pendingCommits.size, 1);
  finishPersistence();
  assert.equal(await pending, true);
  assert.deepEqual(changes, [1, 0]);
  assert.equal(runtime.nativeCommitTail, null);
});

test('native queue failure also releases the busy notification', async () => {
  const changes = [];
  const runtime = { pendingCommits: new Set(), onNativeQueueChanged: () => changes.push(runtime.pendingCommits.size) };
  await assert.rejects(enqueue(runtime, async () => { throw new Error('native failure'); }), /native failure/);
  assert.deepEqual(changes, [1, 0]);
  assert.equal(runtime.nativeCommitTail, null);
});

test('a completed predecessor cannot announce an idle queue with a successor pending', async () => {
  let releaseFirst;
  const firstWait = new Promise(resolve => { releaseFirst = resolve; });
  const changes = [];
  const runtime = { pendingCommits: new Set(), onNativeQueueChanged: () => changes.push(runtime.pendingCommits.size) };
  const first = enqueue(runtime, () => firstWait);
  const second = enqueue(runtime, async () => true);
  assert.deepEqual(changes, [1, 2]);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(changes, [1, 2, 1, 0]);
});

test('failed predecessor cancels its stale optimistic successor but releases both busy entries', async () => {
  const changes = [];
  let successorRan = false;
  const runtime = { pendingCommits: new Set(), onNativeQueueChanged: () => changes.push(runtime.pendingCommits.size) };
  const first = enqueue(runtime, async () => { throw new Error('baseline rejected'); });
  const second = enqueue(runtime, async () => { successorRan = true; });
  const results = await Promise.allSettled([first, second]);
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected']);
  assert.equal(successorRan, false, 'successor projection depends on the rejected optimistic baseline');
  assert.deepEqual(changes, [1, 2, 1, 0]);
  assert.equal(runtime.nativeCommitTail, null);
});

test('a cancelled successor reports its own cancellation, not the predecessor\'s font error', async () => {
  const runtime = { pendingCommits: new Set() };
  const fontError = Object.assign(new Error('The embedded AuditSerif font has no glyph for “ü”.'), {
    code: 'transaction-rejected', details: { requiresExplicitFontChoice: true },
  });
  const first = enqueue(runtime, async () => { throw fontError; });
  const second = enqueue(runtime, async () => true);
  await assert.rejects(first, error => error === fontError);
  await assert.rejects(second, error => {
    assert.equal(error.code, 'queued-predecessor-rejected');
    assert.doesNotMatch(error.message, /glyph|font/u);
    assert.equal(error.details.requiresExplicitFontChoice, undefined);
    assert.equal(error.details.predecessorMessage, fontError.message);
    return true;
  });
});

test('an independent document operation runs after a rejected predecessor', async () => {
  const runtime = { pendingCommits: new Set() };
  const first = enqueue(runtime, async () => { throw new Error('font choice required'); });
  let ranAfterFirst = false;
  const stamp = enqueue(runtime, async refreshBeforePrepare => {
    ranAfterFirst = refreshBeforePrepare === true;
    return 'stamped';
  }, null, { independent: true });
  await assert.rejects(first, /font choice required/u);
  assert.equal(await stamp, 'stamped');
  assert.equal(ranAfterFirst, true);
  assert.equal(runtime.nativeCommitTail, null);
  assert.equal(runtime.pendingCommits.size, 0);
});

test('a session-level failure still stops independent successors with its own reason', async () => {
  const runtime = { pendingCommits: new Set() };
  const taint = new Error('A PDF change had an unknown outcome.');
  const first = enqueue(runtime, async () => { runtime.exportBlocked = true; throw taint; });
  let ran = false;
  const stamp = enqueue(runtime, async () => { ran = true; }, null, { independent: true });
  await assert.rejects(first, error => error === taint);
  await assert.rejects(stamp, error => error === taint);
  assert.equal(ran, false);
});
