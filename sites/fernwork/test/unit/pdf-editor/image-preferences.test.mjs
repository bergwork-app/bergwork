import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { normalizeLayerPresentation } from '../../../../../packages/pdf-editor/src/pdf-editor/model/layer-presentation.js';
import { normalizeLayoutGuides, normalizePageGuides } from '../../../../../packages/pdf-editor/src/pdf-editor/model/layout-guides.js';
import { normalizeFormDesignerWidgets } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-designer.js';
import { normalizeFormValues } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';
import { normalizeBookmarks } from '../../../../../packages/pdf-editor/src/pdf-editor/model/bookmarks.js';
import {
  normalizeRecoveredTextEdits,
  persistedImageEdit,
  persistedTextEdit,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/ui-transition-recovery.js';
import { stampWorkspaceDoc } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/workspace-version.js';
// Umbau U5a1: these helpers moved from the shell into the live-commit runtime module.
import {
  annotationLayerKey, clonePlain, editableDocSnapshot, imageLayerKey, imagePreferencePatch, kernelUiTransition,
  normalizedImagePreferences, normalizedObjectAspectRatios, objectLayerKey, textLayerKey,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const shellSource = await readFile(new URL(
  '../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx',
  import.meta.url,
), 'utf8') + '\n' + (await readFile(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8')).replace(/^export /gmu, '');

function extract(startMarker, endMarker) {
  const start = shellSource.indexOf(startMarker);
  const end = shellSource.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Could not extract ${startMarker}.`);
  assert.equal(shellSource.indexOf(startMarker, start + startMarker.length), -1);
  return shellSource.slice(start, end);
}

function loadImagePreferenceModel() {
  const byteConversion = extract(
    'function asUint8Array(value) {',
    '\nfunction imagePreferencesForItem(',
  );
  const cloneAndSnapshot = extract(
    'function imagePreferencesForItem(doc, sourceId, item = {}) {',
    '\nfunction snapshotArrayHasStableIds(',
  );
  // Umbau U5b3: objectAspectRatioForItem moved out of that range into model/text-frame-geometry.js (read above).
  const aspectRatio = extract(
    'function objectAspectRatioForItem(doc, sourceId, item = {}, defaultValue = false) {',
    '\nfunction coversMostOfPage(',
  );
  const snapshotHistory = extract(
    'function applyEditableSnapshot(doc, snapshot, historyPatch = {}) {',
    '\nfunction recoveredEditableSnapshot(',
  );
  const serialization = extract(
    'function serializePdfDoc(doc) {',
    '\nlet pdfWorkspaceSaveTail =',
  );
  const sourcePageId = extract(
    'function sourcePageIdFromLayerSource(sourceId, type) {',
    '\nasync function readPdfMetadata(',
  );
  const editPlan = extract(
    'function editEntriesForDoc(doc = {}) {',
    '\nfunction createPdfExportReport(',
  );
  const sourcePredicates = extract(
    'function docHasVisiblePatchLayers(doc) {',
    '\nfunction sourceEditLayerOrder(',
  );
  const uiOnlyGuard = extract(
    'function requireUiOnlyPdfEdit(kind, patch) {',
    '\nfunction annotationPatchValueMatches(',
  );
  const pageOwnership = extract(
    'function sourceEditBelongsToPage(sourceId, edit, pageId, type) {',
    '\nfunction withoutEditLayerKeys(',
  );
  const pageRenderMemo = extract(
    'function samePdfPageModelExceptTopology(previous, next) {',
    '\nconst MemoPdfPageContent =',
  );
  const load = new Function(
    'MAX_DOC_HISTORY',
    'FERNWORK_PDF_PROJECT_VERSION',
    'PDF_TRUE_EDIT_PLAN_VERSION',
    'PDF_TRUE_EDIT_PRIMARY_ENGINE',
    'PDF_TRUE_EDIT_FIDELITY',
    'trueEditImplementationPlan',
    'openPdfJsDocument',
    'progressivePdfScene',
    'uid',
    'normalizeLayerPresentation',
    'normalizeLayoutGuides',
    'normalizePageGuides',
    'normalizeFormValues',
    'normalizeFormDesignerWidgets',
    'normalizeBookmarks',
    'normalizeRecoveredTextEdits',
    'persistedTextEdit',
    'persistedImageEdit',
    'stampWorkspaceDoc',
    'clonePlain', 'imagePreferencePatch', 'normalizedImagePreferences', 'normalizedObjectAspectRatios',
    'editableDocSnapshot', 'kernelUiTransition', 'textLayerKey', 'imageLayerKey', 'objectLayerKey', 'annotationLayerKey',
    `${byteConversion}\n${cloneAndSnapshot}\n${aspectRatio}\n${snapshotHistory}\n${serialization}\n${sourcePageId}\n` +
      `${editPlan}\n${sourcePredicates}\n${uiOnlyGuard}\n${pageOwnership}\n${pageRenderMemo}\n` +
      `return {
        editableDocSnapshot,
        applyEditableSnapshot,
        normalizedObjectAspectRatios,
        objectAspectRatioForItem,
        persistedHistorySnapshot,
        serializePdfWorkspaceDoc,
        rehydratePdfDoc,
        withoutPageOwnedState,
        withDuplicatedPageState,
        samePageOwnedDocRenderState,
        docHasVisiblePatchLayers,
        docHasSourceEdits,
        sourceEditedPageIds,
        buildPdfEditExportPlan,
        requireUiOnlyPdfEdit,
      };`,
  );
  let nextId = 0;
  return load(
    100,
    1,
    1,
    'pdfium',
    Object.freeze({ TRUE_OBJECT_EDIT: 'true-object-edit', UNSUPPORTED: 'unsupported' }),
    () => Object.freeze({}),
    async bytes => ({ numPages: 1, byteLength: bytes.byteLength }),
    pages => ({ pages, pdfiumObjectIndex: {} }),
    () => `duplicate-page-${++nextId}`,
    normalizeLayerPresentation,
    normalizeLayoutGuides,
    normalizePageGuides,
    normalizeFormValues,
    normalizeFormDesignerWidgets,
    normalizeBookmarks,
    normalizeRecoveredTextEdits,
    persistedTextEdit,
    persistedImageEdit,
    stampWorkspaceDoc,
    clonePlain, imagePreferencePatch, normalizedImagePreferences, normalizedObjectAspectRatios,
    editableDocSnapshot, kernelUiTransition, textLayerKey, imageLayerKey, objectLayerKey, annotationLayerKey,
  );
}

const model = loadImagePreferenceModel();

test('page guides survive exact UI snapshots, project restore, page duplication and removal without PDF edits', async () => {
  const doc = { ...baseDoc(), pages: [{ id: 'page-a', sourceId: 'source-a', sourceIndex: 0, width: 600, height: 800 }],
    layoutGuides: { 'page-a': [{ id: 'guide-a', axis: 'x', position: 120 }] } };
  const snapshot = model.editableDocSnapshot(doc);
  doc.layoutGuides['page-a'][0].position = 160;
  assert.equal(snapshot.layoutGuides['page-a'][0].position, 120);
  const restored = model.applyEditableSnapshot(doc, snapshot);
  assert.equal(restored.layoutGuides['page-a'][0].position, 120);
  const record = model.serializePdfWorkspaceDoc({ ...restored,
    sources: [{ id: 'source-a', name: 'source.pdf', bytes: Uint8Array.of(37, 80, 68, 70), pdf: { numPages: 1 } }],
    bytes: Uint8Array.of(37, 80, 68, 70), pdf: { numPages: 1 },
  });
  const reopened = await model.rehydratePdfDoc(record);
  assert.deepEqual(reopened.layoutGuides, restored.layoutGuides);
  const duplicate = model.withDuplicatedPageState(restored, 0);
  const nextId = duplicate.pages[1].id;
  assert.deepEqual(duplicate.layoutGuides[nextId], restored.layoutGuides['page-a']);
  assert.notEqual(duplicate.layoutGuides[nextId], restored.layoutGuides['page-a']);
  const removed = model.withoutPageOwnedState(duplicate, 'page-a');
  assert.equal(removed.layoutGuides['page-a'], undefined);
  assert.deepEqual(removed.layoutGuides[nextId], restored.layoutGuides['page-a']);
  assert.equal(model.docHasSourceEdits(restored), false);
  assert.equal(model.docHasVisiblePatchLayers(restored), false);
});

test('removing another page does not invalidate the surviving page render state', () => {
  const retainedEdit = { pageId: 'page-b', x: 12 };
  const removedEdit = { pageId: 'page-a', x: 24 };
  const guide = [{ id: 'guide-b', axis: 'x', position: 40 }];
  const before = {
    ...baseDoc(),
    pages: [{ id: 'page-a' }, { id: 'page-b' }],
    textEdits: { 'page-a:txt:0': removedEdit, 'page-b:txt:0': retainedEdit },
    layoutGuides: { 'page-b': guide },
  };
  const after = model.withoutPageOwnedState(before, 'page-a');
  after.pages = [{ id: 'page-b' }];
  assert.notStrictEqual(after.textEdits, before.textEdits);
  assert.equal(model.samePageOwnedDocRenderState(before, after, 'page-b'), true);

  const changed = { ...after, textEdits: { ...after.textEdits,
    'page-b:txt:0': { ...retainedEdit, x: 16 } } };
  assert.equal(model.samePageOwnedDocRenderState(after, changed, 'page-b'), false);
});

test('form value and opening-session queue changes invalidate the page render state', () => {
  const before = { ...baseDoc(), formValues: {}, pendingFormValues: undefined };
  const filled = { ...before, formValues: { delivery: 'Yes' } };
  assert.equal(model.samePageOwnedDocRenderState(before, filled, 'page-a'), false);

  const queued = { ...before, pendingFormValues: [{ name: 'delivery', value: 'Yes' }] };
  assert.equal(model.samePageOwnedDocRenderState(before, queued, 'page-a'), false);
});

function baseDoc() {
  return {
    id: 'document-1',
    pages: [{ id: 'page-a', sourceId: 'source-a', sourceIndex: 0 }],
    annotations: [],
    textEdits: {},
    imageEdits: {},
    imagePreferences: {},
    objectAspectRatios: {},
    objectEdits: {},
    nativeObjectDuplications: {},
    nativeGroups: {},
    nativePathDetachments: {},
    layerOrder: {},
    metadata: {},
    historyPast: [],
    historyFuture: [],
  };
}

test('editable history snapshots own and restore image preferences without aliasing live state', () => {
  const doc = {
    ...baseDoc(),
    runtimeOnly: { retained: true },
    imagePreferences: {
      'page-a:img:7': {
        keepAspectRatio: false,
        x: 20,
        dataUrl: 'data:image/png;base64,must-not-enter-history',
        liveStableId: 'must-not-enter-history',
      },
      'page-a:img:invalid': { keepAspectRatio: 'false', dataUrl: 'discard-me' },
    },
  };
  const snapshot = model.editableDocSnapshot(doc);
  doc.imagePreferences['page-a:img:7'].keepAspectRatio = true;
  assert.deepEqual(snapshot.imagePreferences, {
    'page-a:img:7': { keepAspectRatio: false },
  });

  const restored = model.applyEditableSnapshot(doc, snapshot, {
    historyPast: ['previous'],
  });
  assert.deepEqual(restored.imagePreferences, snapshot.imagePreferences);
  assert.deepEqual(restored.runtimeOnly, { retained: true });
  assert.deepEqual(restored.historyPast, ['previous']);
  assert.notStrictEqual(restored.imagePreferences, snapshot.imagePreferences);

  const sanitizedRestore = model.applyEditableSnapshot(doc, {
    ...snapshot,
    imagePreferences: {
      'page-a:img:7': { keepAspectRatio: true, dataUrl: 'discard-me', x: 99 },
      'page-a:img:invalid': { keepAspectRatio: null, liveStableId: 'discard-me' },
    },
  });
  assert.deepEqual(sanitizedRestore.imagePreferences, {
    'page-a:img:7': { keepAspectRatio: true },
  });

  const persisted = model.persistedHistorySnapshot({
    ...snapshot,
    __historyTransition: { kernelBacked: false, optimisticId: 'preference-toggle' },
  });
  assert.deepEqual(persisted.imagePreferences, snapshot.imagePreferences);
  assert.deepEqual(persisted.__historyTransition, {
    kernelBacked: false,
    optimisticId: 'preference-toggle',
  });
});

test('non-image aspect-ratio preferences are isolated, sanitized and history-owned', () => {
  const doc = {
    ...baseDoc(),
    objectAspectRatios: {
      'page-a:txt:0': { keepAspectRatio: true, pageId: 'page-a', kind: 'text', text: 'discard' },
      'page-a:obj:1': { keepAspectRatio: false, pageId: 'page-a', kind: 'object', matrix: [1, 0, 0, 1, 0, 0] },
      invalid: { keepAspectRatio: 'true', pageId: 'page-a' },
    },
  };
  const snapshot = model.editableDocSnapshot(doc);
  assert.deepEqual(snapshot.objectAspectRatios, {
    'page-a:txt:0': { keepAspectRatio: true, pageId: 'page-a', kind: 'text' },
    'page-a:obj:1': { keepAspectRatio: false, pageId: 'page-a', kind: 'object' },
  });
  doc.objectAspectRatios['page-a:txt:0'].keepAspectRatio = false;
  assert.equal(model.objectAspectRatioForItem(snapshot, 'page-a:txt:0'), true);
  assert.equal(model.objectAspectRatioForItem(snapshot, 'page-a:txt:missing'), false);
  assert.deepEqual(model.applyEditableSnapshot(doc, snapshot).objectAspectRatios, snapshot.objectAspectRatios);
});

test('non-image aspect-ratio preferences follow page removal and exact page duplication', () => {
  const doc = {
    ...baseDoc(),
    textEdits: {
      'page-a:txt:0': { sourceId: 'page-a:txt:0', pageId: 'page-a', x: 1 },
    },
    objectAspectRatios: {
      'page-a:txt:0': { keepAspectRatio: true, pageId: 'page-a', kind: 'text' },
      retained: { keepAspectRatio: false, pageId: 'page-b', kind: 'object' },
    },
  };
  const duplicated = model.withDuplicatedPageState(doc, 0);
  const duplicatePageId = duplicated.pages[1].id;
  assert.deepEqual(duplicated.objectAspectRatios[`${duplicatePageId}:txt:0`], {
    keepAspectRatio: true, pageId: duplicatePageId, kind: 'text',
  });
  assert.deepEqual(model.withoutPageOwnedState(doc, 'page-a').objectAspectRatios, {
    retained: { keepAspectRatio: false, pageId: 'page-b', kind: 'object' },
  });
});

test('workspace serialization and rehydration retain current and historical preferences', async () => {
  const doc = {
    ...baseDoc(),
    bytes: Uint8Array.of(37, 80, 68, 70),
    pdf: { numPages: 1 },
    sources: [{
      id: 'source-a',
      name: 'source.pdf',
      bytes: Uint8Array.of(37, 80, 68, 70),
      pdf: { numPages: 1 },
    }],
    imagePreferences: { 'page-a:img:7': { keepAspectRatio: false } },
    objectAspectRatios: { 'page-a:txt:0': { keepAspectRatio: true, pageId: 'page-a', kind: 'text' } },
    objectAspectRatios: { 'page-a:txt:0': { keepAspectRatio: true, pageId: 'page-a', kind: 'text' } },
    historyPast: [{
      ...model.editableDocSnapshot(baseDoc()),
      imagePreferences: { 'page-a:img:7': { keepAspectRatio: true } },
      objectAspectRatios: { 'page-a:txt:0': { keepAspectRatio: false, pageId: 'page-a', kind: 'text' } },
    }],
    historyFuture: [{
      ...model.editableDocSnapshot(baseDoc()),
      imagePreferences: { 'page-a:img:7': { keepAspectRatio: false } },
      objectAspectRatios: { 'page-a:txt:0': { keepAspectRatio: true, pageId: 'page-a', kind: 'text' } },
    }],
    scene: { pages: ['transient'], pdfiumObjectIndex: { stale: true }, durable: 'kept' },
  };
  const serialized = model.serializePdfWorkspaceDoc(doc);
  assert.deepEqual(serialized.imagePreferences, doc.imagePreferences);
  assert.deepEqual(serialized.objectAspectRatios, doc.objectAspectRatios);
  assert.deepEqual(serialized.objectAspectRatios, doc.objectAspectRatios);
  assert.deepEqual(serialized.historyPast[0].imagePreferences, doc.historyPast[0].imagePreferences);
  assert.deepEqual(serialized.historyPast[0].objectAspectRatios, doc.historyPast[0].objectAspectRatios);
  assert.equal(serialized.scene.durable, 'kept');
  assert.equal('pdfiumObjectIndex' in serialized.scene, false);

  const maliciousRecord = structuredClone(serialized);
  maliciousRecord.imagePreferences['page-a:img:7'] = {
    keepAspectRatio: false,
    dataUrl: 'malicious-persisted-preview',
    objectId: 'malicious-native-id',
    x: 500,
  };
  maliciousRecord.imagePreferences['page-a:img:invalid'] = { dataUrl: 'discard-me' };
  const rehydrated = await model.rehydratePdfDoc(maliciousRecord);
  assert.deepEqual(rehydrated.imagePreferences, doc.imagePreferences);
  assert.deepEqual(rehydrated.objectAspectRatios, doc.objectAspectRatios);
  assert.deepEqual(rehydrated.objectAspectRatios, doc.objectAspectRatios);
  assert.deepEqual(rehydrated.historyPast[0].imagePreferences, doc.historyPast[0].imagePreferences);
  assert.deepEqual(rehydrated.historyPast[0].objectAspectRatios, doc.historyPast[0].objectAspectRatios);
  assert.deepEqual(rehydrated.historyFuture[0].imagePreferences, doc.historyFuture[0].imagePreferences);
  assert.deepEqual(rehydrated.historyFuture[0].objectAspectRatios, doc.historyFuture[0].objectAspectRatios);
});

test('page removal deletes preferences owned by that page, including untouched source images', () => {
  const doc = {
    ...baseDoc(),
    pages: [
      { id: 'page-a', sourceId: 'source-a', sourceIndex: 0 },
      { id: 'page-b', sourceId: 'source-a', sourceIndex: 1 },
    ],
    imageEdits: {
      'opaque-edited-id': { pageId: 'page-a', x: 1 },
    },
    imagePreferences: {
      'page-a:img:untouched': { keepAspectRatio: false },
      'opaque-edited-id': { keepAspectRatio: true },
      'page-b:img:retained': { keepAspectRatio: false },
    },
  };
  const next = model.withoutPageOwnedState(doc, 'page-a');
  assert.deepEqual(next.imagePreferences, {
    'page-b:img:retained': { keepAspectRatio: false },
  });
  assert.deepEqual(next.imageEdits, {});
});

test('page duplication maps edited and untouched preferences to new source IDs and sanitizes them', () => {
  const doc = {
    ...baseDoc(),
    imageEdits: {
      'page-a:img:edited': {
        sourceId: 'page-a:img:edited',
        pageId: 'page-a',
        x: 10,
        dataUrl: 'data:image/png;base64,preview',
        liveStableId: 'native-image-7',
      },
    },
    imagePreferences: {
      'page-a:img:untouched': {
        keepAspectRatio: false,
        dataUrl: 'must-not-copy',
        nativeObjectId: 'must-not-copy',
      },
      'page-a:img:edited': {
        keepAspectRatio: true,
        dataUrl: 'must-not-copy',
        liveStableId: 'must-not-copy',
      },
    },
  };
  const original = structuredClone(doc);
  const duplicated = model.withDuplicatedPageState(doc, 0);
  const duplicatePageId = duplicated.pages[1].id;

  assert.deepEqual(duplicated.imagePreferences[`${duplicatePageId}:img:untouched`], {
    keepAspectRatio: false,
  });
  assert.deepEqual(duplicated.imagePreferences[`${duplicatePageId}:img:edited`], {
    keepAspectRatio: true,
  });
  assert.equal(duplicated.imageEdits[`${duplicatePageId}:img:edited`].pageId, duplicatePageId);
  assert.deepEqual(doc, original, 'duplicating a page must not mutate its source state');
});

test('preference-only state remains outside source edits, patch layers and export operations', () => {
  const doc = {
    ...baseDoc(),
    imagePreferences: {
      'page-a:img:untouched': { keepAspectRatio: false },
    },
  };
  assert.equal(model.docHasVisiblePatchLayers(doc), false);
  assert.equal(model.docHasSourceEdits(doc), false);
  assert.deepEqual([...model.sourceEditedPageIds(doc)], []);
  const plan = model.buildPdfEditExportPlan(doc);
  assert.equal(plan.summary.operationCount, 0);
  assert.equal(plan.summary.imageEdits, 0);
  assert.deepEqual(plan.operations, []);
});

test('ui-only image updates accept gesture preference and reject document mutations', () => {
  assert.doesNotThrow(() => model.requireUiOnlyPdfEdit('image', { keepAspectRatio: false }));
  assert.throws(
    () => model.requireUiOnlyPdfEdit('image', { x: 20 }),
    /cannot bypass the native edit session/,
  );
  assert.throws(
    () => model.requireUiOnlyPdfEdit('image', { dataUrl: 'data:image/png;base64,AA==' }),
    /cannot bypass the native edit session/,
  );
});
