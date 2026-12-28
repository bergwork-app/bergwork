import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  grabAreaLength, limitMoveToGrabArea, limitOffsetsToGrabArea, placedAtWithinGrabArea, positionWithinGrabArea,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-page-geometry.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/page-drop-target.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = shell.indexOf('function snapViewportBoxToPage(');
const end = shell.indexOf('\nfunction ', start + 1);
assert.ok(start >= 0 && end > start);
function snap(zoom, width, height, left, top) {
  const page = { pageId: 'page', width: 600 * zoom, height: 800 * zoom, rect: { left: 0, top: 0 } };
  return new Function('bestPageDropTarget', 'positionWithinGrabArea', `${shell.slice(start, end)}; return snapViewportBoxToPage;`)(
    () => page, positionWithinGrabArea,
  )({ width: width * zoom, height: height * zoom, left: left * zoom, top: top * zoom }, zoom);
}

test('far-edge moves retain a 24 CSS-pixel grab area at every supported zoom', () => {
  for (const zoom of [0.25, 0.46, 1, 2, 12]) {
    const negative = snap(zoom, 200, 200, -10000, -10000);
    assert.ok((negative.x + negative.w) * zoom >= 24 - 1e-8);
    assert.ok((negative.y + negative.h) * zoom >= 24 - 1e-8);
    const positive = snap(zoom, 200, 200, 10000, 10000);
    assert.ok((600 - positive.x) * zoom >= 24 - 1e-8);
    assert.ok((800 - positive.y) * zoom >= 24 - 1e-8);
    assert.equal(negative.w, 200); assert.equal(negative.h, 200);
  }
});

test('a line lower than the grab area may cross the page edge with half its height', () => {
  const placed = snap(1, 200, 14, 50, -100);
  assert.equal(placed.y, -7);
  assert.equal(snap(1, 200, 14, 50, 1000).y, 793);
  assert.equal(snap(1, 200, 14, 50, -5).y, -5, 'inside the limit it lands where it is');
  assert.equal(snap(1, 14, 200, -100, 50).x, -7);
});

test('tiny objects remain wholly visible and interior moves are unchanged', () => {
  for (const zoom of [0.25, 1, 3]) {
    assert.deepEqual(snap(zoom, 1, 0.5, -100, -100), { pageId: 'page', x: 0, y: 0, w: 1, h: 0.5 });
    assert.deepEqual(snap(zoom, 1, 0.5, 100, 200), { pageId: 'page', x: 100, y: 200, w: 1, h: 0.5 });
  }
});

test('the grab area keeps at least 4 px and never exceeds the object or the page', () => {
  assert.equal(grabAreaLength(6, 300, 800, 1), 4);
  assert.equal(grabAreaLength(3, 300, 800, 1), 3);
  assert.equal(grabAreaLength(30, 300, 800, 1), 15);
  assert.equal(grabAreaLength(100, 300, 800, 1), 24);
  assert.equal(grabAreaLength(900, 900, 800, 1), 90, 'huge objects keep 10 % of their shorter side');
  assert.equal(grabAreaLength(100, 300, 10, 1), 10);
});

test('relative moves stop at the grab area and may always head back', () => {
  const page = { width: 600, height: 800 };
  const line = { x: 500, y: 790, w: 200, h: 14 };
  assert.deepEqual(limitMoveToGrabArea(line, 10, 0, page, 1), { dx: 10, dy: 0 });
  assert.deepEqual(limitMoveToGrabArea(line, 500, 500, page, 1), { dx: 76, dy: 3 });
  assert.deepEqual(limitMoveToGrabArea({ ...line, x: 900 }, 10, 0, page, 1), { dx: 0, dy: 0 }, 'no further out');
  assert.deepEqual(limitMoveToGrabArea({ ...line, x: 900 }, -10, 0, page, 1), { dx: -10, dy: 0 }, 'no jump on the way back');
});

test('per-object offsets (shared X/Y fields, Arrange) stop each object at its own grab area', () => {
  const page = { width: 600, height: 800 };
  const offsets = new Map([['a', { dx: 5000, dy: 0 }], ['b', { dx: 0, dy: -5000 }], ['c', { dx: 3, dy: 4 }], ['gone', { dx: 9, dy: 9 }]]);
  const limited = limitOffsetsToGrabArea(offsets, [
    { key: 'a', rect: { x: 100, y: 100, w: 100, h: 80 } },
    { key: 'b', rect: { x: 100, y: 300, w: 100, h: 80 } },
    { key: 'c', rect: { x: 100, y: 300, w: 100, h: 80 } },
  ], page, 1);
  assert.deepEqual(limited.get('a'), { dx: 476, dy: 0 }, 'x stops 24 px inside the right edge');
  assert.deepEqual(limited.get('b'), { dx: 0, dy: -356 }, 'y stops with 24 px below the top edge');
  assert.deepEqual(limited.get('c'), { dx: 3, dy: 4 }, 'a move on the page is unchanged');
  assert.deepEqual(limited.get('gone'), { dx: 9, dy: 9 }, 'an offset without a frame passes');
  assert.deepEqual(limitOffsetsToGrabArea(offsets, [{ key: 'a', rect: { x: 100, y: 100, w: 100, h: 80 } }], page, 2).get('a'),
    { dx: 488, dy: 0 }, '24 CSS px at 200 %');
});

test('copies placed at a point (Paste here, Alt+drag, Ctrl+D) keep the grab area of the group on the page', () => {
  const page = { width: 600, height: 800 };
  const rects = [{ x: 100, y: 100, w: 100, h: 80 }, { x: 150, y: 200, w: 50, h: 40 }];
  assert.deepEqual(placedAtWithinGrabArea(rects, { x: 300, y: 300 }, page, 1), { x: 200, y: 200 }, 'on the page: exactly there');
  assert.deepEqual(placedAtWithinGrabArea(rects, { x: 596, y: 796 }, page, 1), { x: 476, y: 676 }, 'at the corner: 24 px stay');
  assert.deepEqual(placedAtWithinGrabArea(rects, { x: 5000, y: -5000 }, page, 1), { x: 476, y: -216 }, 'far past: the grab area');
  assert.deepEqual(placedAtWithinGrabArea([{ x: 10, y: 20 }], { x: 5000, y: 0 }, page, 1), { x: 4990, y: -20 },
    'without a size nothing to keep');
});

function tracker(snapResult) {
  const start = shell.indexOf('function trackDropPage(');
  const end = shell.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && end > start);
  return new Function('dragOriginPageId', 'snapPageItemToBestPage', 'interactionDraftRuntime',
    `${shell.slice(start, end)}; return trackDropPage;`)(drag => drag.pageId, snapResult, { refreshPageEdges: () => true });
}
const dragOnPage = () => {
  const toggles = [];
  return { toggles, pageId: 'p1', pageAnchor: { pageWidth: 600, pageHeight: 400 },
    sheet: { pdfCrossDragFits: true, classList: { toggle: (name, on) => toggles.push(on) } } };
};
const line = { w: 200, h: 20 };

test('a move inside its page reads no layout', () => {
  const drag = dragOnPage();
  tracker(() => assert.fail('no layout read inside the page'))(drag, { ...line, x: 300, y: 380 }, 1);
  assert.equal(Boolean(drag.destinationOffPage), false);
});

test('a box partly past its own page stays this page\'s preview', () => {
  const drag = dragOnPage();
  tracker(() => ({ pageId: 'p1' }))(drag, { ...line, x: 500, y: 390 }, 1);
  assert.equal(Boolean(drag.destinationOffPage), false);
  assert.deepEqual(drag.toggles, [], 'the page keeps clipping');
});

test('a box the drop gives to another page, or with nothing on the page, leaves the preview', () => {
  const drag = dragOnPage();
  tracker(() => ({ pageId: 'p2' }))(drag, { ...line, x: 100, y: 390 }, 1);
  assert.equal(drag.destinationOffPage, true);
  assert.deepEqual(drag.toggles, [true]);
  tracker(() => ({ pageId: 'p1' }))(drag, { ...line, x: 100, y: 100 }, 1);
  assert.equal(drag.destinationOffPage, false);
  const beside = dragOnPage();
  tracker(() => ({ pageId: 'p1' }))(beside, { ...line, x: 700, y: 100 }, 1);
  assert.equal(beside.destinationOffPage, true);
});

function holder(snapResult) {
  const start = shell.indexOf('function heldDropPosition(');
  const end = shell.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && end > start);
  return new Function('dragOriginPageId', 'snapPageItemToBestPage',
    `${shell.slice(start, end)}\n; return heldDropPosition;`)(drag => drag.pageId, snapResult);
}

test('a held box the drop keeps on its page stops at the grab area, so the release does not move it (PDF-A12)', () => {
  const drag = dragOnPage();
  assert.deepEqual(holder(() => assert.fail('no layout read inside the page'))(drag, { ...line, x: 300, y: 300 }, 1),
    { x: 300, y: 300 });
  assert.deepEqual(holder(() => ({ pageId: 'p1', x: 576, y: 100 }))(drag, { ...line, x: 900, y: 100 }, 1),
    { x: 576, y: 100 }, 'held where the drop puts it');
  assert.deepEqual(holder(() => ({ pageId: 'p2', x: 100, y: -10 }))(drag, { ...line, x: 100, y: 420 }, 1),
    { x: 100, y: 420 }, 'a box for another page follows the pointer');
  assert.deepEqual(holder(() => null)(drag, { ...line, x: 900, y: 100 }, 1), { x: 900, y: 100 });
});
