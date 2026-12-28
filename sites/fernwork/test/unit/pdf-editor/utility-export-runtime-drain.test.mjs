import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const definition = source.match(/async function waitForLiveRuntimeCommits\(runtime, options = \{\}\) \{[\s\S]*?\n\}/u)?.[0];
assert.ok(definition, 'utility export and page topology must retain their queue-drain dependency');
const flushDefinition = source.match(/function flushPendingLiveObjectEdits\(runtime, exceptKey = ''\) \{[\s\S]*?\n\}/u)?.[0];
assert.ok(flushDefinition, 'the runtime drain must retain the pending object-edit flush barrier');
const safetyDefinition = source.match(/function liveRuntimeSafetyState\(runtime, documentId = ''\) \{[\s\S]*?\n\}/u)?.[0];
assert.ok(safetyDefinition);
let rollbackWaits = 0;
let propertyGestureFlushes = 0;
const flushPendingLiveObjectEdits = new Function(`return (${flushDefinition});`)();
const drain = new Function('waitForRejectedEditRollback', 'flushPendingLiveObjectEdits', 'flushPropertyGestures', `${safetyDefinition}; return (${definition});`)(
  async () => { rollbackWaits += 1; },
  flushPendingLiveObjectEdits,
  () => { propertyGestureFlushes += 1; },
);

test('the drain collects waiting Inspector gestures, which Save does not blur', async () => {
  const before = propertyGestureFlushes;
  await drain({ pendingObjectEdits: new Map(), pendingCommits: new Set(), gestureCommits: new Map() });
  assert.equal(propertyGestureFlushes, before + 1);
});

test('utility export forces and awaits every pending coalesced object edit', async () => {
  let finish;
  const promise = new Promise(resolve => { finish = resolve; });
  const runtime = {
    pendingObjectEdits: new Map(),
    pendingCommits: new Set(),
    gestureCommits: new Map(),
  };
  let flushOptions = null;
  runtime.pendingObjectEdits.set('object:one', {
    promise,
    flush: options => {
      flushOptions = options;
      runtime.pendingObjectEdits.delete('object:one');
      finish();
      return promise;
    },
  });

  await drain(runtime);

  assert.deepEqual(flushOptions, { force: true });
  assert.equal(runtime.pendingObjectEdits.size, 0);
});

test('utility export drain waits for gesture-enqueued successor commits', async () => {
  const runtime = { pendingCommits: new Set(), gestureCommits: new Map() };
  let finishFirst;
  let finishSecond;
  const first = new Promise(resolve => { finishFirst = resolve; });
  const second = new Promise(resolve => { finishSecond = resolve; });
  runtime.gestureCommits.set('first', { promise: first });
  first.then(() => {
    runtime.gestureCommits.delete('first');
    runtime.pendingCommits.add(second);
  });
  second.then(() => runtime.pendingCommits.delete(second));
  let completed = false;
  const result = drain(runtime).then(() => { completed = true; });
  finishFirst();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(completed, false);
  finishSecond();
  await result;
  assert.equal(completed, true);
});

function rejectedEntry(runtime, error) {
  const failure = Promise.reject(error);
  runtime.pendingCommits.add(failure);
  failure.catch(() => {}).finally(() => runtime.pendingCommits.delete(failure));
  return failure;
}

test('utility export drain accepts an idle runtime', async () => {
  await drain({ pendingCommits: new Set(), gestureCommits: new Map() });
  await drain(null);
});

test('a rejected edit is its own failure: the drain waits for its rollback instead of rethrowing it', async () => {
  const runtime = { pendingCommits: new Set(), gestureCommits: new Map() };
  rejectedEntry(runtime, new Error('The embedded font has no glyph for “ü”.'));
  rollbackWaits = 0;
  await drain(runtime);
  assert.equal(rollbackWaits, 1);
  assert.equal(runtime.pendingCommits.size, 0);
});

test('an export boundary rejects instead of silently serializing after a failed edit', async () => {
  const runtime = { pendingCommits: new Set(), gestureCommits: new Map() };
  const failure = new Error('The committed text could not be applied.');
  rejectedEntry(runtime, failure);
  await assert.rejects(
    drain(runtime, { rejectOnFailure: true }),
    error => error === failure,
  );
});

test('an export boundary flushes and awaits edit-owned deferred reinspections', async () => {
  let resolveInspection;
  let forced = false;
  const inspection = new Promise(resolve => { resolveInspection = resolve; });
  const runtime = {
    pendingCommits: new Set(),
    gestureCommits: new Map(),
    pendingDeferredInspections: new Set([inspection]),
    deferredPageInspectionTasks: new Map([['page-1', {
      start(force) {
        forced = force;
        runtime.pendingDeferredInspections.delete(inspection);
        resolveInspection();
      },
    }]]),
  };
  await drain(runtime, { rejectOnFailure: true });
  assert.equal(forced, true);
});

test('a session-level failure still stops the waiting operation with the session reason', async () => {
  const runtime = { pendingCommits: new Set(), gestureCommits: new Map(),
    mutationBlockedReason: 'A PDF change had an unknown outcome. Reopen the PDF before editing or exporting.' };
  const failure = rejectedEntry(runtime, new Error('native edit tainted'));
  failure.catch(() => { runtime.exportBlocked = true; });
  await assert.rejects(drain(runtime), /unknown outcome/u);
});
