import test from 'node:test';
import assert from 'node:assert/strict';
import { inPageOrder } from '../../../../../packages/pdf-editor/src/pdf-editor/text/reading-order.js';

const line = (name, objectIndex) => ({ name, objectIndex, textSource: 'pdfium' }), frame = (name, objectIndex) => ({ name, objectIndex, textFrame: true });
const names = items => inPageOrder(items).map(item => item.name).join(' ');

test('a changed paragraph is read where the page writes it, not before the heading', () => {
  assert.equal(names([frame('paragraph', 2), line('heading', 0), line('subtitle', 1), line('closing', 3)]), 'heading subtitle paragraph closing');
  assert.equal(names([frame('b', 3), frame('a', 1), line('x', 0), line('y', 2), line('z', 4)]), 'x a y b z');
  assert.equal(names([frame('last', 9), line('x', 0), line('y', 2)]), 'x y last');
});
test('the order of the lines themselves is kept, also where they are not written from the top', () => {
  assert.equal(names([frame('f', 5), line('right column', 7), line('left column', 1), line('foot', 8)]), 'f right column left column foot');
  assert.equal(names([line('a', 3), line('b', null)]), 'a b');
  assert.equal(names([frame('no place', null), line('a', 3)]), 'a no place');
});
