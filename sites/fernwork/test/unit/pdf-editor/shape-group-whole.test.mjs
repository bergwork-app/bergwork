// A group is chosen whole however the selection came about, and several layers change their order together (click test 2026-12-26, B5 and B6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { stackMoves, withWholeShapeGroups } from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-group.js';

const shape = (id, shapeGroup, pageId = 'p1', type = 'rect') => ({ id, type, pageId, ...(shapeGroup ? { shapeGroup } : {}) });
const annotations = [shape('a', 'g'), shape('b', 'g'), shape('c', 'g'), shape('d'), shape('e', 'h'), shape('f', 'h'), shape('g2', 'g', 'p2'), shape('lone', 'x')];
const one = (id, more = {}) => ({ type: 'annotation', id, pageId: 'p1', ...more });
const ids = selection => (selection.type === 'multi' ? selection.items.map(item => item.id) : [selection.id]);

test('one shape of a group brings the others with it, except inside the group and from Layers', () => {
  assert.deepEqual(ids(withWholeShapeGroups(annotations, one('b'))), ['b', 'a', 'c']);
  for (const same of [one('b', { inside: true }), one('b', { selectionOrigin: 'layers' }), one('d'), one('lone'), null, { type: 'text', sourceId: 'x', pageId: 'p1' }]) {
    assert.equal(withWholeShapeGroups(annotations, same), same);
  }
});

test('several with parts of two groups get both whole; whole ones stay the very same selection', () => {
  const part = { type: 'multi', pageId: 'p1', items: [one('d'), one('a'), one('e'), { type: 'text', sourceId: 't', pageId: 'p1' }] };
  assert.deepEqual(new Set(ids(withWholeShapeGroups(annotations, part))), new Set(['d', 'a', 'e', undefined, 'b', 'c', 'f']));
  const whole = { type: 'multi', pageId: 'p1', items: [one('a'), one('b'), one('c')] };
  assert.equal(withWholeShapeGroups(annotations, whole), whole);
});

const after = (stack, moves) => moves.reduce((now, { from, to }) => { const at = now.indexOf(to), next = now.filter(key => key !== from); next.splice(at, 0, from); return next; }, [...stack]);
test('several layers go to the front, to the back and one step on, in their own order', () => {
  const stack = [...'1a2b34'], keys = ['b', 'a'];
  const cases = { front: 'ab1234', back: '1234ab', '-1': 'ab1234', 1: '123ab4' };
  for (const [dir, wanted] of Object.entries(cases)) {
    const moves = stackMoves(stack, keys, /^-?1$/u.test(dir) ? Number(dir) : dir);
    assert.equal(after(stack, moves).join(''), wanted, dir);
    assert.ok(moves.length <= 3, `${dir}: ${moves.length} moves`);
  }
  assert.equal(after([...'12ab3'], stackMoves([...'12ab3'], ['a', 'b'], -1)).join(''), '1ab23');
  assert.deepEqual(stackMoves([...'ab12'], ['a', 'b'], 'front'), []);
  assert.deepEqual(stackMoves([...'ab12'], ['a', 'b'], -1), []);
  assert.deepEqual(stackMoves([...'12ab'], ['a', 'b'], 1), []);
  assert.deepEqual(stackMoves([...'12'], ['a'], 'front'), []);
});
