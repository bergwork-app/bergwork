import assert from 'node:assert/strict';
import test from 'node:test';
import { planHistoryInspections, transitionTouchedPageIds } from '../../../../../packages/pdf-editor/src/pdf-editor/model/history-page-inspections.js';

test('ordinary history commits refresh exactly their dirty pages', () => {
  const plan = planHistoryInspections({ dirtyPageIds: ['p2'], restoredSnapshot: false, inspectedPageIds: ['p1', 'p2'], priorityPageIds: ['p1'] });
  assert.deepEqual([...plan.immediate], ['p2']);
  assert.equal(plan.deferred.size, 0);
});

test('a snapshot restore refreshes priority pages now and forgets other inspected pages', () => {
  const dirty = Array.from({ length: 286 }, (_, index) => `p${index}`);
  const plan = planHistoryInspections({
    dirtyPageIds: dirty,
    restoredSnapshot: true,
    inspectedPageIds: ['p0', 'p1', 'p2', 'p40'],
    priorityPageIds: ['p0', 'p1', 'missing'],
  });
  assert.deepEqual([...plan.immediate], ['p0', 'p1']);
  assert.deepEqual([...plan.deferred], ['p2', 'p40']);
});

test('an empty priority set never falls back to inspecting every page', () => {
  const plan = planHistoryInspections({ dirtyPageIds: ['p0', 'p1'], restoredSnapshot: true, inspectedPageIds: ['p0'], priorityPageIds: [] });
  assert.equal(plan.immediate.size, 0);
  assert.deepEqual([...plan.deferred], ['p0']);
});

test('transition pages come from changed edits and annotations only', () => {
  const transition = {
    before: { textEdits: { 'p3:txt:a': { text: 'x' }, 'p4:txt:b': { text: 'same' } }, annotations: [{ id: 'n1', pageId: 'p9', x: 1 }] },
    after: { textEdits: { 'p3:txt:a': { text: 'y' }, 'p4:txt:b': { text: 'same' } }, imageEdits: { 'p5:img:c': { w: 1 } }, annotations: [{ id: 'n1', pageId: 'p9', x: 2 }] },
  };
  const pageIdForSource = (sourceId, type) => sourceId.split(`:${type === 'image' ? 'img' : type === 'object' ? 'object' : 'txt'}:`)[0];
  const pages = transitionTouchedPageIds(transition, pageIdForSource, annotation => annotation.pageId);
  assert.deepEqual([...pages].sort(), ['p3', 'p5', 'p9']);
});

test('a wide ordinary commit defers like a snapshot restore', () => {
  const dirty = Array.from({ length: 300 }, (_, index) => `p${index}`);
  const plan = planHistoryInspections({
    dirtyPageIds: dirty,
    restoredSnapshot: false,
    inspectedPageIds: ['p0', 'p1', 'p2', 'p250'],
    priorityPageIds: ['p1', 'p2'],
  });
  assert.deepEqual([...plan.immediate], ['p1', 'p2']);
  assert.deepEqual([...plan.deferred], ['p0', 'p250']);
});

test('a narrow ordinary commit still inspects every dirty page', () => {
  const plan = planHistoryInspections({ dirtyPageIds: ['p0', 'p1', 'p2'], restoredSnapshot: false, inspectedPageIds: ['p0'], priorityPageIds: [] });
  assert.deepEqual([...plan.immediate], ['p0', 'p1', 'p2']);
  assert.equal(plan.deferred.size, 0);
});
