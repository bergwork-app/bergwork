import assert from 'node:assert/strict';
import test from 'node:test';
import { continueWaitingGestures, withStartPlace } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-coalescer.js';
import { coalescedTransformMatrix } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';

// drag-behind-a-waiting-change-jumps: a line nobody had edited, dragged by 40 points while another change was on its way to
// the file, moved by its whole place on the page as well (120 to the right and 190 down).
const page = { width: 612, height: 420, viewBox: [0, 0, 612, 420] };
const line = { matrix: { a: 1, b: 0, c: 0, d: 1, e: 80, f: 230 } };
const source = { sourceX: 80, sourceY: 172, sourceW: 129, sourceH: 18 };
const dropped = { ...source, x: 120, y: 172, w: 129, h: 18, targetSourceX: 120, targetSourceY: 172, targetSourceW: 129, targetSourceH: 18 };
const moved = previous => coalescedTransformMatrix(line, page, [{ gestureKind: 'move', previous, next: { ...previous, ...dropped } }]);

test('a line without an edit starts at its place in the PDF', () => {
  assert.deepEqual(moved(withStartPlace({}, dropped)), [1, 0, 0, 1, 120, 230]);
  assert.deepEqual(moved(withStartPlace({}, { x: 120 }, { x: 80, y: 172, w: 129, h: 18 })), [1, 0, 0, 1, 120, 230], 'from what was pressed');
});

test('a place the edit has stays as it is', () => {
  const edited = { targetSourceX: 90, targetSourceY: 172, targetSourceW: 129, targetSourceH: 18 };
  assert.equal(withStartPlace(edited, dropped), edited);
  const shown = { x: 90, y: 172, w: 129, h: 18, sourceX: 80 };
  assert.equal(withStartPlace(shown, dropped), shown);
  assert.equal(withStartPlace({ liveCommitted: { x: 95, y: 172, w: 129, h: 18 } }, dropped).targetSourceX, 95);
});

test('no start at all: refused, not taken as the corner of the page', () => {
  assert.equal(moved({}), null);
});

// undo-while-the-same-line-is-dragged: moved by 40 points, Undo, and before that has landed dragged on by 30 from where it
// still stands. The file has the line at its first place when the drag is written; the user dropped it at 150.
test('a gesture that waited for the Undo of the same line ends where the user dropped it', () => {
  const place = x => ({ ...source, targetSourceX: x, targetSourceY: 172, targetSourceW: 129, targetSourceH: 18 });
  const waiting = () => ({ kind: 'text', sourceId: 'line', steps: [{ gestureKind: 'move', previous: place(120), next: place(150) }] });
  const during = (before, after, from) => {
    const gesture = waiting();
    continueWaitingGestures(new Set([gesture]), before, after);
    return coalescedTransformMatrix({ matrix: { ...line.matrix, e: from } }, page, gesture.steps);
  };
  assert.deepEqual(during({ textEdits: { line: place(120) } }, { textEdits: {} }, 80), [1, 0, 0, 1, 150, 230], 'back to a line without an edit');
  assert.deepEqual(during({ textEdits: { line: place(120) } }, { textEdits: { line: place(100) } }, 100), [1, 0, 0, 1, 150, 230]);
  assert.deepEqual(during({ textEdits: { other: place(10) } }, { textEdits: {} }, 120), [1, 0, 0, 1, 150, 230], 'the Undo of another line');
});
