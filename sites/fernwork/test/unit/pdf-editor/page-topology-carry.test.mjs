import assert from 'node:assert/strict';
import test from 'node:test';
import {
  carriedTopologyInspections,
  pageLocalObjectId,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/page-topology-carry.js';

test('an object is compared by its page-local ID, whatever index its page had when it was described', () => {
  assert.equal(pageLocalObjectId('p1:o42'), 'o42');
  assert.equal(pageLocalObjectId('p12:o3/f7'), 'o3/f7');
  assert.equal(pageLocalObjectId('p0:o3/f7'), pageLocalObjectId('p5:o3/f7'));
  assert.equal(pageLocalObjectId('annotation-7'), 'annotation-7');
  assert.equal(pageLocalObjectId(undefined), undefined);
});

test('only inspections of preserved pages at their epoch are carried, to the committed index', () => {
  const objects = [{ objectId: 'p1:o0', stableId: 's0' }];
  const inspections = new Map([
    ['map', { pageId: 'map', pageIndex: 1, pageEpoch: 4, revision: 7, objects }],
    ['stale', { pageId: 'stale', pageIndex: 2, pageEpoch: 1, revision: 7, objects: [] }],
    ['hit', { pageId: 'hit', pageIndex: 3, pageEpoch: 2, revision: 7, objects: [], hitInspection: true }],
    ['gone', { pageId: 'gone', pageIndex: 0, pageEpoch: 3, revision: 7, objects: [] }],
  ]);
  const pages = new Map(['map', 'stale', 'hit'].map((id, sourceIndex) => [id, { id, sourceIndex }]));
  const result = {
    committedRevision: 8,
    pageIds: ['map', 'stale', 'hit'],
    preservedPages: ['map', 'stale', 'hit'],
    pageEpochs: { map: 4, stale: 2, hit: 2 },
  };
  const carried = carriedTopologyInspections(inspections, result, pages);
  assert.deepEqual([...carried.keys()], ['map']);
  const map = carried.get('map');
  assert.equal(map.pageIndex, 0);
  assert.equal(map.revision, 8);
  assert.equal(map.pageEpoch, 4);
  // The shell keeps its objects (and with them its scene objects and the IDs it knows them by).
  assert.equal(map.objects, objects);
  // A result without preserved pages (any other restore) carries nothing.
  assert.equal(carriedTopologyInspections(inspections, { ...result, preservedPages: undefined }, pages).size, 0);
});
