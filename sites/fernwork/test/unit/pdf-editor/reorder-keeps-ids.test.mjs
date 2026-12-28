// After a change of the paint order every Stable ID names the annotation it named before (2026-12-26: Delete took another shape).
import test from 'node:test';
import assert from 'node:assert/strict';
import { movedAnnotationBindings } from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-group.js';

test('the Stable IDs go with their annotations when the order changes', () => {
  const names = [...'Rabc'], bindings = [...names.map((stableId, annotationIndex) => ({ stableId, kind: 'annotation', pageIndex: 0, locator: { annotationIndex } })),
    { stableId: 'other', kind: 'annotation', pageIndex: 1, locator: { annotationIndex: 0 } }, { stableId: 'path', kind: 'path', pageIndex: 0, locator: { objectIndex: 0 } }];
  for (const moves of [[{ fromIndex: 0, toIndex: 3 }], [{ fromIndex: 3, toIndex: 0 }], [{ fromIndex: 1, toIndex: 2 }], [{ fromIndex: 3, toIndex: 1 }, { fromIndex: 0, toIndex: 2 }]]) {
    const order = moves.reduce((list, { fromIndex, toIndex }) => { const next = [...list], [moved] = next.splice(fromIndex, 1); next.splice(toIndex, 0, moved); return next; }, names);
    const after = movedAnnotationBindings(bindings, 0, moves);
    for (const { stableId, locator } of after.slice(0, 4)) assert.equal(order[locator.annotationIndex], stableId, JSON.stringify(moves));
    assert.deepEqual(after.slice(4), bindings.slice(4));
  }
});
