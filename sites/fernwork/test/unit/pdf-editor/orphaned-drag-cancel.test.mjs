// An orphaned drag (interne Notiz orphaned-drag-keeps-line-picture): pressed and moved, its release never came.
// It kept its picture on the page and, with another pointer id than the next drag, kept the editor busy for good. The
// window losing focus, or the next press of the same kind of pointer, cancels it as Escape does, and its pointer is
// freed even when no object hears the cancel any more. Several fingers on a touch screen are not orphans.
import assert from 'node:assert/strict';
import test from 'node:test';

const cancels = [];
const fakeWindow = new EventTarget();
fakeWindow.setTimeout = setTimeout;
fakeWindow.clearTimeout = clearTimeout;
globalThis.window = fakeWindow;
fakeWindow.addEventListener('oo-pdf-cancel-interaction', () => cancels.push('cancel'));
const { preparePdfDrag, releasePreparedPdfDrag } =
  await import('../../../../../packages/pdf-editor/src/pdf-editor/interaction/pdf-drag-session.js');

function surface() {
  const idle = [];
  return { idle, pdfActiveDragPointers: new Set(), getBoundingClientRect: () => ({ x: 0, y: 0, width: 600, height: 800 }),
    dispatchEvent: event => idle.push(event.type) };
}
function press(pointerId, pointerType, sheet) {
  const element = { closest: () => sheet, setPointerCapture() {} };
  return { pointerId, pointerType, clientX: 10, clientY: 10, currentTarget: element };
}

test('a press with another mouse pointer id cancels the open drag and frees its pointer', () => {
  cancels.length = 0;
  const sheet = surface();
  const orphan = preparePdfDrag(press(7, 'mouse', sheet));
  assert.deepEqual([...sheet.pdfActiveDragPointers], [7]);
  const next = preparePdfDrag(press(1, 'mouse', sheet));
  assert.deepEqual(cancels, ['cancel']);
  assert.equal(orphan.cancelled, true);
  assert.deepEqual([...sheet.pdfActiveDragPointers], [1]);
  releasePreparedPdfDrag(next);
  assert.equal(sheet.pdfActiveDragPointers.size, 0);
  preparePdfDrag(press(1, 'mouse', sheet));
  assert.deepEqual(cancels, ['cancel'], 'a released drag is no orphan');
});

test('one press preparing twice and a second finger are not orphans', () => {
  const sheet = surface();
  const event = press(3, 'mouse', sheet);
  cancels.length = 0;
  window.dispatchEvent(new Event('blur'));
  cancels.length = 0;
  const first = preparePdfDrag(event);
  const again = preparePdfDrag(event);
  assert.deepEqual(cancels, []);
  releasePreparedPdfDrag(first);
  releasePreparedPdfDrag(again);
  const finger = preparePdfDrag(press(20, 'touch', sheet));
  preparePdfDrag(press(21, 'touch', sheet));
  assert.deepEqual(cancels, []);
  assert.equal(finger.cancelled, undefined);
});

test('the window losing focus cancels every open drag', () => {
  const sheet = surface();
  cancels.length = 0;
  const finger = preparePdfDrag(press(30, 'touch', sheet));
  window.dispatchEvent(new Event('blur'));
  assert.ok(cancels.length >= 1);
  assert.equal(finger.cancelled, true);
  assert.equal(sheet.pdfActiveDragPointers.size, 0);
  cancels.length = 0;
  window.dispatchEvent(new Event('blur'));
  assert.deepEqual(cancels, [], 'nothing open, nothing to cancel');
});

test('a selected text line captures touch before the first move, without arming a drag (PDF-T1)', () => {
  const sheet = surface();
  for (const [captureTouch, requiresLongPress, expected] of [[true, false, 1], [true, true, 0], [false, false, 0]]) {
    const event = press(12, 'touch', sheet);
    const captures = [];
    event.currentTarget.setPointerCapture = id => captures.push(id);
    const drag = preparePdfDrag(event, { captureTouch, requiresLongPress });
    releasePreparedPdfDrag(drag);
    assert.deepEqual(captures, expected ? [12] : []);
    assert.equal(drag.armed, false);
  }
});
