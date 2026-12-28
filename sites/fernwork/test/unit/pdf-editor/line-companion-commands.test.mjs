import assert from 'node:assert/strict';
import test from 'node:test';
import { exactMarkCommandInput, lineCompanionCommandInputs, marksOnParts, textNearLine, withExactMarks, withPartsMoved }
  from '../../../../../packages/pdf-editor/src/pdf-editor/model/line-companion-commands.js';

const plan = { annotations: [
  { index: 2, objectNumber: 9, subtype: 9, rect: [10, 80, 60, 92], quadPoints: [10, 92, 60, 92, 10, 80, 60, 80], redraw: true },
] };
const mark = { id: 'm', pageId: 'p', type: 'highlight', annotationObjectNumber: 9, color: '#ff0', x: 10, y: 8, w: 57, h: 12,
  quads: [{ x: 0, y: 0, w: 57, h: 12 }] };
// A page 100 high: y turns around.
const toDisplay = point => ({ x: point.x, y: 100 - point.y });

test('removals go from the last annotation to the first', () => {
  const inputs = lineCompanionCommandInputs({ annotations: [
    { index: 0, subtype: 11, removed: true }, { index: 3, subtype: 11, removed: true }] }, { pageIndex: 0, prefix: 'x' });
  assert.deepEqual(inputs.map(input => input.payload.annotationIndex), [3, 0]);
});

test('a mark is written where the engine puts it, under the name the editor knows, without its colour', () => {
  const command = { commandId: 'c', type: 'annotation.set', targetId: 'pdf-annotation-m',
    payload: { pageIndex: 0, annotationObjectNumber: 9, semanticSourceId: 'm', color: '#ff0', quadPoints: [0] } };
  const exact = exactMarkCommandInput(command, plan);
  assert.equal(exact.targetId, 'pdf-annotation-m');
  assert.deepEqual(exact.payload, { pageIndex: 0, annotationObjectNumber: 9, semanticSourceId: 'm', redrawAppearance: true,
    bounds: { left: 10, bottom: 80, right: 60, top: 92 }, quadPoints: plan.annotations[0].quadPoints });
  const other = { ...command, payload: { ...command.payload, annotationObjectNumber: 5 } };
  assert.equal(exactMarkCommandInput(other, plan), other);
  const deletion = { ...command, payload: { ...command.payload, deleted: true } };
  assert.equal(exactMarkCommandInput(deletion, plan), deletion);
});

test('the editor takes over the exact place, but not for a mark moved meanwhile', () => {
  const [placed] = withExactMarks([mark], plan, 'p', toDisplay);
  assert.deepEqual([placed.x, placed.y, placed.w, placed.h, placed.color], [10, 8, 50, 12, '#ff0']);
  assert.deepEqual(placed.quads, [{ x: 0, y: 0, w: 50, h: 12 }]);
  const moved = [{ ...mark, x: 30 }];
  assert.equal(withExactMarks(moved, plan, 'p', toDisplay, [mark]), moved);
  const elsewhere = [{ ...mark, pageId: 'q' }];
  assert.equal(withExactMarks(elsewhere, plan, 'p', toDisplay), elsewhere);
});

test('text right at an end of the line or between its letters is near it; the next line, its own letters and a column are not', () => {
  const text = (left, right, bottom = 100, top = 110, extra = {}) => ({ typeName: 'text', pageQuad: [
    { x: left, y: bottom }, { x: right, y: bottom }, { x: right, y: top }, { x: left, y: top }], ...extra });
  const bounds = { left: 40, right: 90, bottom: 100, top: 110 };
  const near = object => textNearLine([object], bounds);
  assert.deepEqual([text(92, 120), text(91, 94, 105, 112), text(10, 37)].map(near), [true, true, true]);
  // Between its letters stands a raised digit; the letters of the line themselves are no part beside it.
  assert.equal(near(text(60, 64, 105, 112)), true);
  assert.equal(textNearLine([text(40, 70, undefined, undefined, { stableId: 'a' }), text(74, 90, undefined, undefined, { stableId: 'b' })], bounds, new Set(['a', 'b'])), false);
  assert.deepEqual([text(110, 150), text(40, 120, 86, 98), text(92, 120, 100, 110, { typeName: 'path' })].map(near),
    [false, false, false]);
  // A line that runs upwards goes on above.
  assert.equal(textNearLine([text(100, 110, 92, 120)], { left: 100, right: 110, bottom: 40, top: 90 }), true);
});

test('a part changed before goes to its new place in the editor too, on a turned page as well', () => {
  const edit = { pageId: 'p', liveStableId: 's1', x: 10, y: 20, targetSourceX: 10, targetSourceY: 20, targetSourceBaselineX: 10,
    targetSourceBaselineY: 28, text: 'wide', liveCommitted: { text: 'wide', x: 10, y: 20 } };
  const edits = { a: edit, b: { ...edit, liveStableId: 's2' }, c: { ...edit, pageId: 'q' } };
  const parts = { paths: [{ kind: 'text', stableId: 's1', shift: { x: 7, y: 0 } }, { kind: 'underline', stableId: 's2' }] };
  const toSource = point => ({ x: point.x, y: 100 - point.y });
  const moved = withPartsMoved(edits, parts, 'p', toDisplay, toSource);
  assert.deepEqual(moved.a, { ...edit, x: 17, targetSourceX: 17, targetSourceBaselineX: 17, liveCommitted: { text: 'wide', x: 17, y: 20 } });
  assert.equal(moved.b, edits.b);
  assert.equal(moved.c, edits.c);
  // Turned by 90 degrees the line runs down on the screen.
  const turned = withPartsMoved(edits, parts, 'p', point => ({ x: point.y, y: point.x }), toSource).a;
  assert.deepEqual([turned.x, turned.y, turned.targetSourceX, turned.targetSourceY], [10, 27, 17, 20]);
  assert.equal(withPartsMoved(edits, { paths: [] }, 'p', toDisplay, toSource), edits);
});

test("the editor's marks on the parts behind a line move, not those the change carries already, locked ones or a link", () => {
  const annotations = [9, 10, 12, 9, 2].map((subtype, index) => ({ subtype, index, objectNumber: index + 1, quadPoints: [0] }));
  const parts = [{ kind: 'text', stableId: 's' }];
  assert.deepEqual(marksOnParts({ paths: parts, annotations }, [1], number => number === 3).map(item => item.objectNumber), [2, 4]);
  // Without a moved part everything stays with the UI's own transition.
  assert.deepEqual(marksOnParts({ paths: [], annotations }, []), []);
  assert.deepEqual(marksOnParts(null, []), []);
});
