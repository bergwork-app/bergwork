import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookmarkWithTitle,
  bookmarksWithout,
  changeBookmarkDepth,
  moveBookmark,
  normalizeBookmarks,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/bookmarks.js';

const pages = [{ id: 'p1' }, { id: 'p2' }];
const items = [
  { id: 'a', title: 'A', pageId: 'p1', depth: 0 },
  { id: 'b', title: 'B', pageId: 'p2', depth: 1 },
  { id: 'c', title: 'C', pageId: 'p2', depth: 1 },
];

test('normalization keeps valid stable destinations and bounded hierarchy', () => {
  assert.deepEqual(normalizeBookmarks([
    { id: 'a', title: '', pageId: 'p1', depth: 5 },
    { id: 'b', title: 'B', pageId: 'missing', depth: 1 },
    { id: 'c', title: 'C', pageId: 'p2', depth: 9 },
  ], pages), [
    { id: 'a', title: 'Bookmark 1', pageId: 'p1', depth: 0 },
    { id: 'c', title: 'C', pageId: 'p2', depth: 1 },
  ]);
});

test('rename, reorder, delete, indent and outdent are immutable', () => {
  assert.equal(bookmarkWithTitle(items, 'b', 'Renamed')[1].title, 'Renamed');
  assert.deepEqual(moveBookmark(items, 'c', -1).map(item => item.id), ['a', 'c', 'b']);
  assert.equal(changeBookmarkDepth(items, 'c', -1)[2].depth, 0);
  assert.equal(changeBookmarkDepth(items, 'a', 1)[0].depth, 0);
  assert.deepEqual(bookmarksWithout(items, 'a').map(item => [item.id, item.depth]), [['b', 0], ['c', 0]]);
  assert.equal(items[1].title, 'B');
});

test('reordering and depth changes keep descendant subtrees together', () => {
  const trees = [
    { id: 'a', title: 'A', pageId: 'p1', depth: 0 },
    { id: 'a1', title: 'A1', pageId: 'p1', depth: 1 },
    { id: 'b', title: 'B', pageId: 'p2', depth: 0 },
    { id: 'b1', title: 'B1', pageId: 'p2', depth: 1 },
  ];
  assert.deepEqual(moveBookmark(trees, 'b', -1).map(item => item.id), ['b', 'b1', 'a', 'a1']);
  assert.deepEqual(changeBookmarkDepth(trees, 'a', 1).map(item => item.depth), [0, 1, 0, 1]);
  assert.deepEqual(changeBookmarkDepth(trees, 'b', 1).map(item => item.depth), [0, 1, 1, 2]);
  assert.deepEqual(bookmarksWithout(trees, 'a').map(item => [item.id, item.depth]), [
    ['a1', 0], ['b', 0], ['b1', 1],
  ]);
});
