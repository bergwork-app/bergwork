import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNativeObjectHierarchy,
  flattenNativeObjectHierarchy,
  projectNativeObjectHierarchyLayers,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-object-hierarchy.js';

// Mirrors pageObjectDescriptor/readFormChildren: nested objectIndex is the
// final formPath entry; parentObjectIndex remains the top-level page index.
const top = (stableId, objectIndex, extra = {}) => ({
  stableId, objectId: `p0:o${objectIndex}`, objectIndex,
  parentObjectId: '', parentObjectIndex: null, formPath: [], nested: false,
  typeName: 'path', nativeTypeName: 'path', ...extra,
});
const child = (stableId, parent, objectIndex, extra = {}) => ({
  stableId, objectId: `${parent.objectId}/f${objectIndex}`, objectIndex,
  parentObjectId: parent.objectId,
  parentObjectIndex: parent.formPath.length ? parent.parentObjectIndex : parent.objectIndex,
  formPath: [...parent.formPath, objectIndex], nested: true,
  typeName: 'path', nativeTypeName: 'path', ...extra,
});

test('native hierarchy preserves worker inspection order for physical Form descendants', () => {
  const imported = top('imported', 1, { typeName: 'form', nativeTypeName: 'form' });
  const owned = top('owned', 2, { typeName: 'form', nativeTypeName: 'form' });
  const result = buildNativeObjectHierarchy([
    top('background', 0), imported,
    child('imported-text', imported, 0, { typeName: 'text', nativeTypeName: 'text' }),
    owned, child('owned-image', owned, 0, { typeName: 'image', nativeTypeName: 'image' }),
    top('foreground', 3),
  ]);
  assert.deepEqual(result.roots.map(node => node.stableId), ['background', 'imported', 'owned', 'foreground']);
  assert.deepEqual(result.roots[1].children.map(node => node.stableId), ['imported-text']);
  assert.deepEqual(result.roots[2].children.map(node => node.stableId), ['owned-image']);
  assert.deepEqual(result.issues, []);
});

test('ordinary worker Form descriptors do not require a logical-type override', () => {
  const group = top('raw-group', 0, { typeName: 'form' });
  const nested = child('raw-child', group, 0, { typeName: 'text' });
  delete group.nativeTypeName;
  delete nested.nativeTypeName;
  const result = buildNativeObjectHierarchy([group, nested]);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.roots[0].children.map(node => node.stableId), ['raw-child']);
  assert.deepEqual(flattenNativeObjectHierarchy(result, ['raw-group']).map(row => row.depth), [1, 2]);
  const nonForm = { ...group, typeName: 'text' };
  assert.deepEqual(buildNativeObjectHierarchy([nonForm, nested]).quarantined.map(item => item.reason),
    ['parent-not-physical-form']);
});

test('missing parents and malformed indexes are quarantined, never promoted', () => {
  const parent = top('parent', 1, { typeName: 'form', nativeTypeName: 'form' });
  const result = buildNativeObjectHierarchy([
    top('safe', 0),
    { ...child('orphan', parent, 0), parentObjectId: 'p0:o9' },
    { ...child('no-parent-id', parent, 1), parentObjectId: '' },
    child('negative-path', parent, 0, { formPath: [-1] }),
    child('bad-index', parent, 1, { objectIndex: -1 }),
  ]);
  assert.deepEqual(result.roots.map(node => node.stableId), ['safe']);
  assert.deepEqual(result.quarantined.map(item => item.reason),
    ['missing-parent', 'missing-parent-identity', 'malformed-identity', 'malformed-identity']);
});

test('nested identity requires a physical Form parent and exact worker indexes', () => {
  const nonForm = top('not-form', 0, { typeName: 'text', nativeTypeName: 'text' });
  const form = top('form', 1, { typeName: 'form', nativeTypeName: 'form' });
  const result = buildNativeObjectHierarchy([
    nonForm, child('non-form-child', nonForm, 0), form,
    child('wrong-child-index', form, 2, { objectIndex: 1 }),
    child('wrong-top-index', form, 3, { parentObjectIndex: 0 }),
  ]);
  assert.deepEqual(result.roots.map(node => node.stableId), ['not-form', 'form']);
  assert.deepEqual(result.quarantined.map(item => item.reason), [
    'parent-not-physical-form', 'form-path-index-mismatch', 'parent-object-index-mismatch',
  ]);
});

test('duplicate stable or physical identities fail closed with explicit ambiguity', () => {
  const result = buildNativeObjectHierarchy([
    top('same', 0), top('same', 1),
    top('third', 2), { ...top('fourth', 3), objectId: 'p0:o2' },
  ]);
  assert.equal(result.roots.length, 0);
  assert.deepEqual(result.quarantined.map(item => item.reason),
    ['ambiguous-identity', 'ambiguous-identity', 'ambiguous-identity', 'ambiguous-identity']);
});

test('validated logical text-frame Form is one opaque leaf', () => {
  const frame = top('frame', 4, {
    typeName: 'text', nativeTypeName: 'form', textFrame: true, textBlock: true,
  });
  const result = buildNativeObjectHierarchy([
    frame,
    child('frame-bounds', frame, 0, { markNames: ['FWTextFrameBounds'] }),
    child('frame-glyph', frame, 1, { typeName: 'text', nativeTypeName: 'text' }),
  ]);
  assert.deepEqual(result.roots.map(node => [node.stableId, node.children.length]), [['frame', 0]]);
  assert.deepEqual(result.quarantined.map(item => item.reason),
    ['opaque-text-frame-child', 'opaque-text-frame-child']);
});

test('configured depth cannot exceed hard recursive projection ceiling', () => {
  const root = top('root', 0, { typeName: 'form', nativeTypeName: 'form' });
  const descriptors = [root];
  let parent = root;
  for (let depth = 1; depth <= 33; depth += 1) {
    const nested = child(`child-${depth}`, parent, 0, { typeName: 'form', nativeTypeName: 'form' });
    descriptors.push(nested);
    parent = nested;
  }
  const result = buildNativeObjectHierarchy(descriptors, { maxDepth: 1000000 });
  assert.equal(result.roots[0].stableId, 'root');
  assert.ok(result.quarantined.some(item => item.descriptor.stableId === 'child-33' &&
    item.reason === 'maximum-depth-exceeded'));
  assert.ok(result.issues.some(issue => issue.code === 'maximum-depth-exceeded' && issue.detail === '32'));
});

test('a lower configured depth remains fail-closed for descendants', () => {
  const root = top('root', 0, { typeName: 'form', nativeTypeName: 'form' });
  const level1 = child('level-1', root, 0, { typeName: 'form', nativeTypeName: 'form' });
  const level2 = child('level-2', level1, 0, { typeName: 'form', nativeTypeName: 'form' });
  const level3 = child('level-3', level2, 0);
  const result = buildNativeObjectHierarchy([root, level1, level2, level3], { maxDepth: 2 });
  assert.ok(result.quarantined.some(item => item.descriptor.stableId === 'level-3' &&
    item.reason === 'maximum-depth-exceeded'));
});

test('navigation exposes descendants only through deliberately expanded physical Forms', () => {
  const root = top('root', 0, { typeName: 'form', nativeTypeName: 'form' });
  const nested = child('nested', root, 0, { typeName: 'form', nativeTypeName: 'form' });
  const leaf = child('leaf', nested, 0);
  const hierarchy = buildNativeObjectHierarchy([root, nested, leaf]);
  assert.deepEqual(flattenNativeObjectHierarchy(hierarchy).map(row => row.node.stableId), ['root']);
  assert.deepEqual(flattenNativeObjectHierarchy(hierarchy, ['root']).map(row => [
    row.node.stableId, row.depth, row.parentStableId,
  ]), [
    ['root', 1, undefined],
    ['nested', 2, undefined],
  ]);
  const expanded = flattenNativeObjectHierarchy(hierarchy, ['root', 'nested']);
  assert.deepEqual(expanded.map(row => [row.node.stableId, row.depth, [...row.ancestorStableIds]]), [
    ['root', 1, []],
    ['nested', 2, ['root']],
    ['leaf', 3, ['root', 'nested']],
  ]);
});

test('navigation does not expose quarantined or opaque text-frame children', () => {
  const frame = top('frame', 0, { typeName: 'text', nativeTypeName: 'form', textFrame: true });
  const malformed = { ...child('malformed', frame, 0), parentObjectId: 'missing' };
  const hierarchy = buildNativeObjectHierarchy([frame, child('glyph', frame, 0), malformed]);
  assert.deepEqual(flattenNativeObjectHierarchy(hierarchy, ['frame']).map(row => row.node.stableId), ['frame']);
  assert.equal(hierarchy.quarantined.length, 2);
});

test('wired layer projection suppresses collapsed and quarantined child rows while preserving unrelated layers', () => {
  const group = top('group', 0, { typeName: 'form', nativeTypeName: 'form' });
  const nested = child('nested-path', group, 0);
  const orphan = { ...child('orphan', group, 1), parentObjectId: 'missing' };
  const unrelated = { key: 'annotation:note', item: { id: 'note' }, label: 'Comment' };
  const layers = [
    { key: 'object:group', item: group, label: 'Form group' },
    { key: 'object:nested', item: nested, label: 'Nested path' },
    { key: 'object:orphan', item: orphan, label: 'Orphan path' },
    unrelated,
  ];
  const options = {
    descriptors: [group, nested, orphan],
    layers,
    identitiesForLayer: layer => [layer.item?.stableId, layer.item?.objectId],
    makeLayer: descriptor => ({ key: `made:${descriptor.stableId}`, item: descriptor, label: descriptor.stableId }),
    labelForLayer: layer => layer.label,
  };
  const collapsed = projectNativeObjectHierarchyLayers(options);
  assert.deepEqual(collapsed.layers.map(layer => layer.key), ['object:group', 'annotation:note']);
  assert.equal(collapsed.quarantinedCount, 1);
  const expanded = projectNativeObjectHierarchyLayers({ ...options, expandedStableIds: ['group'] });
  assert.deepEqual(expanded.layers.map(layer => layer.key), ['object:group', 'object:nested', 'annotation:note']);
});

test('search reveals a matching descendant with its ancestor path without changing stored expansion', () => {
  const group = top('group', 0, { typeName: 'form', nativeTypeName: 'form' });
  const nested = child('nested-path', group, 0);
  const layers = [
    { key: 'object:group', item: group, label: 'Form group' },
    { key: 'object:nested', item: nested, label: 'Needle path' },
  ];
  const result = projectNativeObjectHierarchyLayers({
    descriptors: [group, nested],
    layers,
    expandedStableIds: [],
    query: 'needle',
    identitiesForLayer: layer => [layer.item?.stableId, layer.item?.objectId],
    makeLayer: descriptor => ({ key: `made:${descriptor.stableId}`, item: descriptor, label: descriptor.stableId }),
    labelForLayer: layer => layer.label,
  });
  assert.deepEqual(result.layers.map(layer => [layer.key, layer.hierarchy.depth, layer.hierarchy.expanded]), [
    ['object:group', 1, true],
    ['object:nested', 2, false],
  ]);
});

test('opaque text-frame internals are neither projected nor reported as unsafe', () => {
  const frame = top('frame', 0, { typeName: 'text', nativeTypeName: 'form', textFrame: true });
  const glyph = child('glyph', frame, 0, { typeName: 'text', nativeTypeName: 'text' });
  const result = projectNativeObjectHierarchyLayers({
    descriptors: [frame, glyph],
    layers: [
      { key: 'text:frame', item: frame, label: 'Logical text frame' },
      { key: 'text:glyph', item: glyph, label: 'Internal glyph' },
    ],
    expandedStableIds: ['frame'],
    identitiesForLayer: layer => [layer.item?.stableId, layer.item?.objectId],
    makeLayer: descriptor => ({ key: descriptor.stableId, item: descriptor, label: descriptor.stableId }),
    labelForLayer: layer => layer.label,
  });
  assert.deepEqual(result.layers.map(layer => layer.key), ['text:frame']);
  assert.equal(result.quarantinedCount, 0);
});

test('search preserves matching non-hierarchy rows and hides unrelated legacy rows', () => {
  const group = top('group', 0, { typeName: 'form', nativeTypeName: 'form' });
  const layers = [
    { key: 'object:group', type: 'nativeObject', item: group, label: 'Form group' },
    { key: 'annotation:match', type: 'annotation', item: { id: 'match' }, label: 'Comment needle' },
    { key: 'legacy:match', type: 'legacy', item: {}, label: 'Needle legacy layer' },
    { key: 'annotation:other', type: 'annotation', item: { id: 'other' }, label: 'Unrelated comment' },
  ];
  const result = projectNativeObjectHierarchyLayers({
    descriptors: [group],
    layers,
    query: 'needle',
    identitiesForLayer: layer => [layer.item?.stableId, layer.item?.objectId],
    makeLayer: descriptor => ({ key: descriptor.stableId, item: descriptor, label: descriptor.stableId }),
    labelForLayer: layer => layer.label,
  });
  assert.deepEqual(result.layers.map(layer => layer.key), ['annotation:match', 'legacy:match']);
});

test('editing pin keeps a renamed nested row and its ancestor path but not unrelated rows', () => {
  const group = top('group', 0, { typeName: 'form', nativeTypeName: 'form' });
  const nested = child('nested', group, 0);
  const layers = [
    { key: 'object:group', item: group, label: 'Container' },
    { key: 'object:nested', item: nested, label: 'Renamed away from query' },
    { key: 'legacy:other', item: {}, label: 'Unrelated legacy' },
  ];
  const result = projectNativeObjectHierarchyLayers({
    descriptors: [group, nested],
    layers,
    query: 'original label',
    pinnedLayerKeys: ['object:nested'],
    identitiesForLayer: layer => [layer.item?.stableId, layer.item?.objectId],
    makeLayer: descriptor => ({ key: descriptor.stableId, item: descriptor, label: descriptor.stableId }),
    labelForLayer: layer => layer.label,
  });
  assert.deepEqual(result.layers.map(layer => [layer.key, layer.hierarchy.depth]), [
    ['object:group', 1],
    ['object:nested', 2],
  ]);
});

test('an exact live Stable Binding reuses one progressive text row without merging its identical sibling', () => {
  const first = top('frame-first', 0, { typeName: 'form', nativeTypeName: 'form' });
  const second = top('frame-second', 1, { typeName: 'form', nativeTypeName: 'form' });
  const selectedSource = {
    key: 'text:pdfjs-source-first', type: 'text',
    item: { liveStableId: first.stableId, text: 'identical text' },
    label: 'Text: identical text',
  };
  const siblingSource = {
    key: 'text:pdfjs-source-second', type: 'text',
    item: { liveStableId: second.stableId, text: 'identical text' },
    label: 'Text: identical text',
  };
  const result = projectNativeObjectHierarchyLayers({
    descriptors: [first, second],
    layers: [selectedSource, siblingSource],
    identitiesForLayer: layer => [layer.item?.liveStableId, layer.item?.stableId, layer.item?.objectId],
    makeLayer: descriptor => ({
      key: `native:${descriptor.stableId}`, type: 'nativeObject', item: descriptor,
      label: 'Text: identical text',
    }),
  });
  assert.deepEqual(result.layers.map(layer => layer.key), [
    'text:pdfjs-source-first',
    'text:pdfjs-source-second',
  ]);
  assert.equal(result.layers[0].hierarchy.stableId, first.stableId);
});

test('search projects one committed annotation owner instead of its native image alias', () => {
  const signature = top('pdf-annotation-signature', 1, {
    typeName: 'image', nativeTypeName: 'image',
  });
  const layers = [
    { key: 'text:first', type: 'text', item: {}, label: 'Text: first' },
    {
      key: 'image:native-signature', type: 'imageRegion',
      item: { liveStableId: signature.stableId }, label: 'Image: native-image-3',
    },
    { key: 'text:second', type: 'text', item: {}, label: 'Text: second' },
    {
      key: 'annotation:signature', type: 'annotation', label: 'Signature',
      item: {
        id: 'signature', liveStableId: signature.stableId,
        liveCommitted: true, purpose: 'signature',
      },
    },
    { key: 'text:third', type: 'text', item: {}, label: 'Text: third' },
  ];
  const result = projectNativeObjectHierarchyLayers({
    descriptors: [signature],
    layers,
    query: 'signature',
    identitiesForLayer: layer => [layer.item?.liveStableId, layer.item?.stableId, layer.item?.objectId],
    makeLayer: descriptor => ({ key: `native:${descriptor.stableId}`, item: descriptor, label: 'Native image' }),
    labelForLayer: layer => layer.label,
  });
  assert.deepEqual(result.layers.map(layer => layer.key), ['annotation:signature']);
  assert.equal(result.layers[0].hierarchy.stableId, signature.stableId);
});
