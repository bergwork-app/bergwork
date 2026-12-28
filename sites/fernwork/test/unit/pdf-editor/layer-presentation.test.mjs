import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_LAYER_NAME_LENGTH,
  anyLayerPresentationLocked,
  layerPresentationFor,
  layersWithoutMaterializedMembers,
  mergeExactNativeFrameLayer,
  layerVisibilityRenderTargets,
  normalizeLayerPresentation,
  patchLayerPresentation,
  topLevelLayerStack,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/layer-presentation.js';

test('exact native frame ownership survives stale row merge without upgrading lookalikes', () => {
  const native = { key: 'text:source', pageId: 'p1', type: 'text', item: {
    liveStableId: 'current', nativeLayerTarget: true, textFrame: true, complexText: true,
    richTextFontResources: [{ resourceId: 'exact' }], uniformTextAppearance: true,
    richTextDocument: null, color: '#123456ff', fontSize: 18, x: 10, text: 'Before',
  } };
  const stale = { key: native.key, pageId: native.pageId, type: native.type, item: {
    liveStableId: 'current', nativeLayerTarget: false, textFrame: false, complexText: false,
    richTextFontResources: [], uniformTextAppearance: false, color: '#111111', fontSize: 12,
    x: 20, text: 'After',
  } };
  const snapshot = structuredClone([native, stale]);
  const result = mergeExactNativeFrameLayer(native, stale);
  assert.equal(result.item.nativeLayerTarget, true);
  assert.equal(result.item.uniformTextAppearance, true);
  assert.deepEqual(result.item.richTextFontResources, native.item.richTextFontResources);
  assert.equal(result.item.color, '#123456ff');
  assert.equal(result.item.fontSize, 18);
  assert.equal(result.item.x, 20);
  assert.equal(result.item.text, 'After');
  for (const impostor of [
    { ...stale, item: { ...stale.item, liveStableId: 'different' } },
    { ...stale, item: { ...stale.item, liveStableId: '' } },
    { ...stale, pageId: 'p2' },
    { ...stale, key: 'other-source' },
  ]) assert.equal(mergeExactNativeFrameLayer(native, impostor).item.nativeLayerTarget, false);
  assert.deepEqual([native, stale], snapshot);
});

test('expanded descendants never change page-level layer stack neighbors', () => {
  const front = { key: 'front', item: { objectIndex: 1 } };
  const group = { key: 'group', item: { objectIndex: 0 } };
  const annotation = { key: 'annotation', item: { annotationIndex: 0 } };
  const source = [front, group,
    { key: 'child-native', item: { nested: true } },
    { key: 'child-path', item: { formPath: [0] } },
    { key: 'child-projected', hierarchy: { parentStableId: 'group' }, item: {} },
    { key: 'deleted', deleted: true, item: {} }, annotation];
  assert.deepEqual(topLevelLayerStack(source), [front, group, annotation]);
  assert.deepEqual(topLevelLayerStack([front, group, annotation]), [front, group, annotation]);
  assert.equal(source.length, 7, 'Stack projection must not mutate navigation rows.');
});

test('normalizes persisted layer presentation without admitting unrelated state', () => {
  const normalized = normalizeLayerPresentation({
    ' native:1 ': { name: '  Heading  ', hidden: true, locked: false, deleted: true },
    'annotation:2': { name: 42, hidden: false, locked: true },
    empty: {},
    invalid: null,
  });
  assert.deepEqual(normalized, {
    'native:1': { name: 'Heading', hidden: true },
    'annotation:2': { locked: true },
  });
});

test('returns safe defaults and bounds user-visible names', () => {
  assert.deepEqual(layerPresentationFor({}, 'native:1'), { name: '', hidden: false, locked: false });
  const value = patchLayerPresentation({}, 'native:1', { name: `  ${'x'.repeat(500)}  ` });
  assert.equal(layerPresentationFor(value, 'native:1').name.length, MAX_LAYER_NAME_LENGTH);
});

test('patches immutably and removes default-only records', () => {
  const original = { 'native:1': { name: 'Original' }, 'annotation:2': { hidden: true } };
  const hidden = patchLayerPresentation(original, 'native:1', { hidden: true });
  assert.notEqual(hidden, original);
  assert.deepEqual(original, { 'native:1': { name: 'Original' }, 'annotation:2': { hidden: true } });
  assert.deepEqual(hidden['native:1'], { name: 'Original', hidden: true });
  const cleared = patchLayerPresentation(hidden, 'native:1', { name: '', hidden: false, locked: false });
  assert.equal(cleared['native:1'], undefined);
  assert.deepEqual(cleared['annotation:2'], { hidden: true });
});

test('does not couple lock and hide or mutate another layer', () => {
  const hidden = patchLayerPresentation({}, 'native:1', { hidden: true });
  const locked = patchLayerPresentation(hidden, 'annotation:2', { locked: true });
  assert.deepEqual(layerPresentationFor(locked, 'native:1'), { name: '', hidden: true, locked: false });
  assert.deepEqual(layerPresentationFor(locked, 'annotation:2'), { name: '', hidden: false, locked: true });
  assert.equal(anyLayerPresentationLocked(locked, ['native:1']), false);
  assert.equal(anyLayerPresentationLocked(locked, ['native:1', 'annotation:2']), true);
});

test('separates native page-object and annotation render identities', () => {
  const presentation = {
    'text:text-run': { hidden: true },
    'ann:comment': { hidden: true },
  };
  const targets = layerVisibilityRenderTargets(presentation, [
    { key: 'text:text-run', type: 'text', pageId: 'page-1', item: { liveStableId: 'native-text' } },
    // A native annotation can also carry a liveStableId, but that identity is
    // never valid input to the page-object locator.
    { key: 'ann:comment', type: 'annotation', pageId: 'page-1', item: { liveStableId: 'annotation-binding' } },
  ], [
    { id: 'comment', pageId: 'page-1', liveStableId: 'annotation-binding', annotationObjectNumber: 73 },
  ], 'page-1');
  assert.deepEqual(targets, {
    hiddenNativeStableIds: ['native-text'],
    hiddenAnnotationObjectNumbers: [73],
  });
});

test('stale child visibility preferences never enter the top-level native renderer', () => {
  const rows = [
    { key: 'parent', type: 'nativeObject', pageId: 'p', item: { stableId: 'parent' } },
    { key: 'nested', type: 'nativeObject', pageId: 'p', item: { stableId: 'nested', nested: true } },
    { key: 'path', type: 'text', pageId: 'p', item: { stableId: 'path', formPath: [0] } },
    { key: 'projected', type: 'nativeObject', pageId: 'p', hierarchy: { parentStableId: 'parent' }, item: { stableId: 'projected' } },
  ];
  const presentation = Object.fromEntries(rows.map(row => [row.key, { hidden: true }]));
  assert.deepEqual(layerVisibilityRenderTargets(presentation, rows, [], 'p'), {
    hiddenNativeStableIds: ['parent'], hiddenAnnotationObjectNumbers: [],
  });
  assert.equal(Object.keys(presentation).length, 4, 'Projection does not destroy stored preferences.');
});

test('materialized group removes only exact recorded source rows while its native parent exists', () => {
  const group = { key: 'group-row', pageId: 'p', type: 'nativeObject', item: { stableId: 'group', typeName: 'form' } };
  const member = { key: 'text:exact', pageId: 'p', type: 'text', item: { text: 'same' } };
  const other = { key: 'text:other', pageId: 'p', type: 'text', item: { text: 'same' } };
  const groups = { group: { id: 'group', pageId: 'p', memberLayerKeys: ['text:exact'] } };
  assert.deepEqual(layersWithoutMaterializedMembers([group, member, other], groups, 'p'), [group, other]);
  assert.deepEqual(layersWithoutMaterializedMembers([member, other], groups, 'p'), [member, other]);
  assert.deepEqual(layersWithoutMaterializedMembers([group, member, other], groups, 'another'), [group, member, other]);
  assert.deepEqual(layersWithoutMaterializedMembers([group, member, other], { group: { ...groups.group, memberLayerKeys: null } }, 'p'), [group, member, other]);
});

test('a page without recorded members skips the native layer scan', () => {
  let reads = 0;
  const layers = [{ get deleted() { reads++; return false; }, key: 'path', pageId: 'p' }];
  const other = { id: 'group', pageId: 'other', memberLayerKeys: ['path'] };
  for (const groups of [{}, { other }, { empty: { ...other, pageId: 'p', memberLayerKeys: [] } }]) {
    assert.equal(layersWithoutMaterializedMembers(layers, groups, 'p'), layers);
  }
  assert.equal(reads, 0);
});
