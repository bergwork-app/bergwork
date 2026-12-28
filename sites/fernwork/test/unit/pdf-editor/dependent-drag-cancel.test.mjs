import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dependsOnUnconfirmedPdfWork, shouldCancelDependentPdfDrag } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/dependent-drag-policy.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8').replace(/\r\n/gu, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/pdf-drag-session.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/text-item.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');

const pendingFields = [
  'pendingCommits', 'pendingObjectEdits', 'gestureCommits',
  'pendingUiCommitCounts', 'uiDraftTargets',
];

test('prepared gestures depend on every unconfirmed PDF work class', () => {
  assert.equal(dependsOnUnconfirmedPdfWork(null), false);
  for (const field of pendingFields) {
    const runtime = { [field]: new Map([['pending', true]]) };
    assert.equal(dependsOnUnconfirmedPdfWork(runtime), true, field);
    runtime[field].clear();
    assert.equal(dependsOnUnconfirmedPdfWork(runtime), false, field);
  }
});

test('dependent gesture cancellation requires the exact runtime and document', () => {
  const runtime = { documentId: 'doc-a' };
  const drag = { releaseRuntime: runtime, dependsOnUnconfirmed: true, armed: false };
  assert.equal(shouldCancelDependentPdfDrag(drag, { runtime, documentId: 'doc-a' }), true);
  assert.equal(shouldCancelDependentPdfDrag(drag, { runtime, documentId: 'doc-b' }), false);
  assert.equal(shouldCancelDependentPdfDrag(drag, { runtime: { documentId: 'doc-a' }, documentId: 'doc-a' }), false);
  assert.equal(shouldCancelDependentPdfDrag({ ...drag, dependsOnUnconfirmed: false }, { runtime, documentId: 'doc-a' }), false);
  assert.equal(shouldCancelDependentPdfDrag(null, { runtime, documentId: 'doc-a' }), false);
});

test('a queued rejection synchronously cancels a dependent gesture even with no restored target', () => {
  const start = shell.indexOf('function rejectOptimisticUiCommit(');
  const end = shell.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start);
  const order = [];
  const runtime = { documentId: 'doc-a' };
  const rollback = { optimisticId: 'A', targets: [{ key: 'text:one', generation: 2 }] };
  const fakeWindow = { dispatchEvent(event) { order.push(['cancel', event.detail]); } };
  const reject = new Function('markLiveCommitFailure', 'isLatestLiveEditCommit',
    'confirmedUiState', 'rollbackOptimisticUiChange', 'describeLivePdfError',
    'persistRejectedUiWhenIdle', 'window', 'CustomEvent', 'PDF_CANCEL_DEPENDENT_DRAG_EVENT',
    'flushSync', 'interactionDraftRuntime', 'rejectTextObjectSteps',
    `${shell.slice(start, end + 2)}; return rejectOptimisticUiCommit;`)(
    () => ({ exportBlocked: false }),
    () => false,
    () => ({ confirmed: true }),
    () => { order.push(['react-rollback']); return {}; },
    error => String(error),
    () => order.push(['persist']),
    fakeWindow,
    class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    'oo-pdf-cancel-dependent-drag',
    publish => { publish(); applyReactUpdate([{ id: 'doc-a' }]); },
    { hasUnsettledDrafts: () => true },
    () => {},
  );
  let applyReactUpdate;
  reject(runtime, updater => { order.push(['enqueue-react-rollback']); applyReactUpdate = updater; },
    'doc-a', rollback, new Error('predecessor rejected'));
  assert.deepEqual(fakeWindow.__fernworkLastLivePdfRollback.restoredTargets, []);
  assert.equal(order[0][0], 'enqueue-react-rollback');
  assert.deepEqual(order[1], ['cancel', { runtime, documentId: 'doc-a' }]);
  assert.equal(order[2][0], 'react-rollback');
  assert.equal(order[3][0], 'persist');
});

test('rejections without unsettled drafts preserve batched React publication', () => {
  const start = shell.indexOf('function rejectOptimisticUiCommit(');
  const end = shell.indexOf('\n}\n', start);
  const order = [];
  const runtime = { documentId: 'doc-a' };
  const fakeWindow = { dispatchEvent(event) { order.push(['cancel', event.detail]); } };
  const reject = new Function('markLiveCommitFailure', 'isLatestLiveEditCommit',
    'confirmedUiState', 'rollbackOptimisticUiChange', 'describeLivePdfError',
    'persistRejectedUiWhenIdle', 'window', 'CustomEvent', 'PDF_CANCEL_DEPENDENT_DRAG_EVENT',
    'flushSync', 'interactionDraftRuntime', 'rejectTextObjectSteps',
    `${shell.slice(start, end + 2)}; return rejectOptimisticUiCommit;`)(
    () => ({ exportBlocked: false }),
    () => false,
    () => null,
    () => { order.push(['react-rollback']); return {}; },
    error => String(error),
    () => order.push(['persist']),
    fakeWindow,
    class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    'oo-pdf-cancel-dependent-drag',
    () => { throw new Error('ordinary rejection must not force a synchronous React render'); },
    { hasUnsettledDrafts: () => false },
    () => {},
  );
  let applyReactUpdate;
  reject(runtime, updater => { order.push(['enqueue-react-rollback']); applyReactUpdate = updater; },
    'doc-a', { optimisticId: 'A', targets: [] }, new Error('rejected'));
  assert.deepEqual(order.map(([name]) => name), ['enqueue-react-rollback', 'cancel', 'persist']);
  assert.deepEqual(order[1][1], { runtime, documentId: 'doc-a' });
  applyReactUpdate([{ id: 'doc-a' }]);
  assert.equal(order.at(-1)[0], 'react-rollback');
});

test('all seven object drag owners install the dependent-cancel hook', () => {
  const owners = [
    'TextItem', 'TextEditObject', 'ImageRegion', 'ImageEditObject',
    'NativePdfObject', 'AnnotationObject', 'MultiSelectionBox',
  ];
  for (const owner of owners) {
    const start = shell.indexOf(`function ${owner}(`);
    assert.ok(start >= 0, `${owner} exists`);
    const nextOwner = owners.map(name => shell.indexOf(`function ${name}(`, start + 1))
      .filter(index => index > start).sort((a, b) => a - b)[0] || shell.length;
    assert.match(shell.slice(start, nextOwner), /useCancelDependentPdfDrag\(dragRef,\s*cancel\w+Interaction\)/u,
      `${owner} cancels a prepared or armed dependent gesture`);
  }
});
