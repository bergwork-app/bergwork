import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
function implementation(name, nextName, dependencies = {}) {
  const start = source.indexOf(`function ${name}(`);
  let end = source.indexOf(`function ${nextName}(`, start + 1);
  if (source.slice(end - 6, end) === 'async ') end -= 6;
  assert.ok(start >= 0 && end > start);
  return new Function(...Object.keys(dependencies), `${source.slice(start, end)}; return ${name};`)(...Object.values(dependencies));
}
const checkpoint = implementation('checkpointBindingRecords', 'restoreBindingSeeds');
const restore = implementation('restoreBindingSeeds', 'localDescriptorFingerprintPayload', {
  sessionPageId: (session, index) => session.pageIds[index], RebindStatus: { BOUND: 'bound' },
});
const remove = implementation('adjustAnnotationBindingsAfterRemoval', 'annotationRemovalClosure');
const validateTrustedSnapshotFreeTextOwners = implementation(
  'validateTrustedSnapshotFreeTextOwners',
  'restoreSessionDocumentSnapshot',
  {
    pdfEngineError: (_code, message) => new Error(message),
    EngineErrorCode: { TRANSACTION_REJECTED: 'transaction-rejected' },
  },
);
const restoreSnapshot = implementation('restoreSessionDocumentSnapshot', 'exportDocumentWithAppliedRedactions', {
  mallocBytes: (_pdfium, bytes) => ({ ptr: 100, byteLength: bytes.byteLength }),
  pdfEngineError: (_code, message) => new Error(message),
  EngineErrorCode: { TRANSACTION_REJECTED: 'transaction-rejected' },
  CONTENT_REGENERATION_PROBE_LIMITS: { maxDocumentBytes: 1024 },
  restoreBindingSeeds: restore,
  disposeDetachedDeletedObjects: () => {},
  sessionPageId: (state, index) => state.pageIds[index],
  validateTrustedSnapshotFreeTextOwners,
});

function session() {
  return { pageCount: 2, pageIds: ['one', 'two'], bindings: new Map(), semanticBindings: new Map(),
    complexTexts: new Map(), annotationBindings: new Map(), standardFreeTextObjectNumbers: new Set() };
}

test('snapshot annotation bindings round-trip exactly and cannot retain a later pasted target', () => {
  const state = session();
  state.annotationBindings.set('original', { pageIndex: 0, annotationIndex: 0 });
  const beforePaste = checkpoint(state);
  state.annotationBindings.set('copy', { pageIndex: 0, annotationIndex: 1 });
  const afterPaste = checkpoint(state);
  state.annotationBindings.clear();
  restore(state, beforePaste);
  assert.deepEqual([...state.annotationBindings], [['original', { pageIndex: 0, annotationIndex: 0 }]]);
  assert.equal(state.annotationBindings.has('copy'), false, 'Redo must create the copy, not open its removed index');
  state.annotationBindings.clear();
  restore(state, afterPaste);
  assert.deepEqual([...state.annotationBindings], [
    ['original', { pageIndex: 0, annotationIndex: 0 }], ['copy', { pageIndex: 0, annotationIndex: 1 }],
  ]);
  Object.assign(state, {
    approvedComplexFrames: new Map([['0:0:1', 'approval-for-the-later-copy']]),
    imageOpacityBases: new Map(), sourceTransparentTargets: new Set(),
    sourceTransparentPages: new Set(), contentGenerationSafety: new Map(), pageEpochs: new Map(),
  });
  const pdfium = {
    FPDF_LoadMemDocument: () => 200,
    FPDF_GetPageCount: () => 2,
    FPDF_CloseDocument: () => {},
    pdfium: { wasmExports: { free: () => {} } },
  };
  const epochs = restoreSnapshot(pdfium, state, {
    kind: 'pdf-snapshot', bytes: new Uint8Array([37, 80, 68, 70]), bindings: beforePaste,
  });
  assert.deepEqual([...state.annotationBindings], [['original', { pageIndex: 0, annotationIndex: 0 }]]);
  assert.equal(state.approvedComplexFrames.size, 0, 'Frame approvals belong to the prior live document, not the restored snapshot');
  assert.deepEqual(epochs, { one: 1, two: 1 });
});

test('annotation deletion shifts only the affected page and rejects invalid snapshot locators', () => {
  const state = session();
  state.annotationBindings.set('deleted', { pageIndex: 0, annotationIndex: 0 });
  state.annotationBindings.set('later', { pageIndex: 0, annotationIndex: 2 });
  state.annotationBindings.set('other-page', { pageIndex: 1, annotationIndex: 0 });
  remove(state, 0, [0, 1]);
  assert.deepEqual([...state.annotationBindings], [
    ['later', { pageIndex: 0, annotationIndex: 0 }], ['other-page', { pageIndex: 1, annotationIndex: 0 }],
  ]);
  restore(state, [
    { stableId: 'invalid-page', kind: 'annotation', pageIndex: 2, locator: { annotationIndex: 0 } },
    { stableId: 'invalid-index', kind: 'annotation', pageIndex: 0, locator: { annotationIndex: -1 } },
  ]);
  assert.equal(state.annotationBindings.size, 2);
});
