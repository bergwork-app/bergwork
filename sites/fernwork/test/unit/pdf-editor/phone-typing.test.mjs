// Writing on a phone (packages/pdf-editor/src/pdf-editor/interaction/phone-typing.js): the keyboard resizes the layout
// only on a phone, and the field being written in is scrolled into the free part above the typing bar (sideways a
// phone with the keyboard open has about 70 px for line and bar).
import assert from 'node:assert/strict';
import test from 'node:test';
import { isPhoneScreen, keyboardResizesLayout, typingFieldScroll, writtenFontSize, writtenPart } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/phone-typing.js';

const box = (left, top, right, bottom) => ({ left, top, right, bottom });

test('a field already in the free region is left where it is', () => {
  assert.deepEqual(typingFieldScroll(box(40, 100, 300, 124), box(0, 60, 412, 400)), { dx: 0, dy: 0 });
});

test('a field under the typing bar comes up into the free region, whole when it fits', () => {
  // Sideways: the window ends at 71 px, the bar takes 31–71; the field (27 px) lies at 137–164.
  const { dy } = typingFieldScroll(box(128, 137, 574, 164), box(0, 0, 866, 31), { line: 27 });
  const top = 137 - dy;
  assert.ok(top >= 0 && top + 27 <= 31 + 1, `field at ${top}…${top + 27}`);
});

test('a field taller than the region shows its caret line just above the bar', () => {
  // A multiline field of 130 px, caret at the end, 60 px free.
  const { dy } = typingFieldScroll(box(8, 300, 400, 430), box(0, 0, 412, 60), { line: 20, caretAtEnd: true });
  assert.equal(430 - dy, 56);
  // Caret at the start: the first line is the one that has to be seen.
  const first = typingFieldScroll(box(8, 300, 400, 430), box(0, 0, 412, 60), { line: 20, caretAtEnd: false });
  assert.ok(300 - first.dy >= 0 && 300 - first.dy + 20 <= 60);
});

test('a field cut off at the side comes in: centred when it fits, else its start', () => {
  assert.equal(typingFieldScroll(box(380, 20, 460, 40), box(0, 0, 412, 200)).dx, 214);
  assert.equal(typingFieldScroll(box(-200, 20, 600, 40), box(0, 0, 412, 200)).dx, -208);
});

function fakeWindow({ width, height, coarse = true }) {
  return { screen: { width, height }, matchMedia: query => ({ matches: query === '(pointer: coarse)' ? coarse : false }) };
}
function fakeDocument(content) {
  const meta = { content, getAttribute: () => meta.content, setAttribute: (_, value) => { meta.content = value; } };
  return { meta, querySelector: () => meta };
}

test('the keyboard resizes the layout on a phone, sideways too, and the change can be undone', () => {
  for (const size of [{ width: 412, height: 915 }, { width: 915, height: 412 }, { width: 360, height: 640 }]) {
    const doc = fakeDocument('width=device-width, initial-scale=1.0');
    const undo = keyboardResizesLayout(/** @type {any} */ (doc), /** @type {any} */ (fakeWindow(size)));
    assert.equal(doc.meta.content, 'width=device-width, initial-scale=1.0, interactive-widget=resizes-content');
    undo();
    assert.equal(doc.meta.content, 'width=device-width, initial-scale=1.0');
  }
});

test('a tablet, a mouse and a page that chose its own keyboard mode keep their viewport', () => {
  assert.equal(isPhoneScreen(/** @type {any} */ (fakeWindow({ width: 800, height: 1280 }))), false);
  for (const [win, content] of [
    [fakeWindow({ width: 800, height: 1280 }), 'width=device-width'],
    [fakeWindow({ width: 412, height: 915, coarse: false }), 'width=device-width'],
    [fakeWindow({ width: 412, height: 915 }), 'width=device-width, interactive-widget=overlays-content'],
  ]) {
    const doc = fakeDocument(content);
    keyboardResizesLayout(/** @type {any} */ (doc), /** @type {any} */ (win));
    assert.equal(doc.meta.content, content);
  }
});

test('a known caret line is the one placed (two lines typed at the top of a tall multiline field)', () => {
  // Field 0–134, caret line 22–42, 32 px free above the bar: the caret line comes into the free part.
  const { dy } = typingFieldScroll(box(128, 0, 574, 134), box(0, 0, 866, 32), { line: 20, caretTop: 22 });
  assert.ok(22 - dy >= 0 && 42 - dy <= 32, `caret line at ${22 - dy}…${42 - dy}`);
});

test('centred text in a field wider than the window comes into view with its letters, not with the left edge', () => {
  const wide = box(-600, 100, 1000, 130), region = box(0, 0, 412, 300);
  assert.equal(typingFieldScroll(wide, region).dx, -608, 'by the edge the letters in the middle stay outside');
  const letters = writtenPart(wide, { align: 'center', textWidth: 160 });
  assert.deepEqual(letters, box(120, 100, 280, 130));
  assert.equal(typingFieldScroll(letters, region).dx, 0);
  assert.deepEqual(writtenPart(wide, { align: 'right', textWidth: 160 }), box(840, 100, 1000, 130));
  assert.deepEqual(writtenPart(wide, { align: 'left', textWidth: 160 }), wide);
  assert.deepEqual(writtenPart(box(0, 0, 100, 20), { align: 'center', textWidth: 400 }), box(0, 0, 100, 20));
});

test('the size of the written text comes from its object, else from the field itself', () => {
  const field = (own, px) => ({ closest: () => (own ? { dataset: { fontSize: own } } : null), px });
  const win = { getComputedStyle: node => ({ fontSize: `${node.px}px` }) };
  assert.equal(writtenFontSize(/** @type {any} */ (field('12', 5)), 0.5, /** @type {any} */ (win)), 12);
  assert.equal(writtenFontSize(/** @type {any} */ (field('', 7)), 0.5, /** @type {any} */ (win)), 14);
});
