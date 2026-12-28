// Undo with nothing selected picked a logo on page 1 after a step on page 2 (LaTeX report and GeoTopo on the live site,
// 2026-12-24): the view had moved, so everything had "moved".
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedObjectKey, objectFramesByPage } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/history-changed-object.js';

/** Sheets as the browser shows them: `{ id, top, objects: { key: [x, y, w, h] } }`, places on the page in points. */
const view = (sheets, zoom = 1) => ({
  querySelectorAll: () => sheets.map(({ id, top, objects }) => ({
    getAttribute: () => id,
    getBoundingClientRect: () => ({ left: 100, top }),
    querySelectorAll: () => Object.entries(objects).map(([key, [x, y, w, h]]) => ({
      getAttribute: () => key,
      getBoundingClientRect: () => ({ left: 100 + x * zoom, top: top + y * zoom, width: w * zoom, height: h * zoom }),
    })),
  })),
});
const logo = { logo: [40, 20, 50, 50] };

test('a scroll or another zoom during the step changes nothing: only the moved object is found', () => {
  const before = objectFramesByPage(view([{ id: 'p1', top: -700, objects: logo }, { id: 'p2', top: 100, objects: { a: [10, 10, 80, 12], b: [10, 40, 80, 12] } }]), 1);
  const after = objectFramesByPage(view([{ id: 'p1', top: 30, objects: logo }, { id: 'p2', top: 830, objects: { a: [10, 10, 80, 12], b: [10, 90, 80, 12] } }], 1.37), 1.37);
  assert.equal(changedObjectKey(before, after, ['p2']), 'b');
  assert.equal(changedObjectKey(before, after, []), '', 'a step without a page picks nothing');
});

test('a page that only now came into view is not what the step brought back', () => {
  const before = objectFramesByPage(view([{ id: 'p1', top: -900, objects: {} }, { id: 'p2', top: 100, objects: { a: [10, 10, 80, 12] } }]), 1);
  const after = objectFramesByPage(view([{ id: 'p1', top: 30, objects: logo }, { id: 'p2', top: 830, objects: { a: [10, 10, 80, 12] } }]), 1);
  assert.equal(changedObjectKey(before, after, ['p2']), '');
  assert.equal(changedObjectKey(before, after, ['p1', 'p2']), '', 'nor when the step touched it too');
});

test('an object that came back on the touched page is found, a deleted one leaves nothing to select', () => {
  const both = { a: [10, 10, 80, 12], b: [10, 40, 80, 12] };
  const one = { a: [10, 10, 80, 12] };
  const at = objects => objectFramesByPage(view([{ id: 'p1', top: 0, objects }]), 1);
  assert.equal(changedObjectKey(at(one), at(both), ['p1']), 'b');
  assert.equal(changedObjectKey(at(both), at(one), ['p1']), '');
});

test('the object the step names is found although it stands where it stood, not a line that only looks new', () => {
  const at = objects => objectFramesByPage(view([{ id: 'p1', top: 0, objects }]), 1);
  const before = at({ 'text:p1:txt:native:a': [10, 10, 80, 12] });
  const after = at({ 'object:p1:rule': [10, 60, 200, 1], 'text:p1:txt:native:a': [10, 10, 80, 12] });
  assert.equal(changedObjectKey(before, after, ['p1'], ['p1:txt:native:a']), 'text:p1:txt:native:a');
  assert.equal(changedObjectKey(before, after, ['p1'], ['p1:txt:native:gone']), '', 'a text step never picks a rule');
  assert.equal(changedObjectKey(before, after, ['p1'], ['p1:image:4']), 'object:p1:rule', 'another kind of step does as before');
  const renamed = at({ 'object:p1:rule': [10, 60, 200, 1], 'text:p1:txt:native:b': [10, 10, 80, 12] });
  assert.equal(changedObjectKey(before, renamed, ['p1'], ['p1:txt:native:a']), 'text:p1:txt:native:b');
  assert.equal(changedObjectKey(before, after, ['p2'], ['p1:txt:native:a']), '');
});
