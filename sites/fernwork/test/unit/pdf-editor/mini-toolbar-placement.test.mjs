// Umbau U3a: the mini toolbar's spot comes from one rule (placeMiniToolbar). PDF-F42 S1 (variant C, 2026-11-30): 8 px
// above the frame with a mouse; below only under the top bars, and then under the line after the selected one; never
// over the Properties panel or out of the window; docked on a phone; pinned per object.
import test from 'node:test';
import assert from 'node:assert/strict';
import { placeMiniToolbar } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/mini-toolbar-placement.js';

const env = (patch = {}) => ({
  fine: true, phone: false, innerWidth: 1400, innerHeight: 1200, visualBottom: 1200, chromeBottom: 116,
  bottomBars: [], menu: null, handles: [], blockers: [], ...patch,
});
const bar = { width: 600, height: 40 };
const object = (key = 'p1:txt:native:7') => ({ reason: 'object', key, touch: false });

test('an object bar sits 8 px above the frame with a mouse and pins the spot for the object', () => {
  const r = placeMiniToolbar(object(), { x: 300, y: 400, bottom: 420 }, bar, env());
  assert.deepEqual(r.position, { left: 300, top: 352 });
  assert.equal(r.pin.key, 'p1:txt:native:7');
});

test('a frame that grows (Bold, larger) keeps the pinned spot; a moved frame takes the bar along', () => {
  const first = placeMiniToolbar(object(), { x: 300, y: 400, bottom: 420 }, bar, env());
  const grown = placeMiniToolbar(object(), { x: 300, y: 400, bottom: 430 }, { width: 640, height: 40 }, env(), first.pin);
  assert.deepEqual(grown.position, { left: 300, top: 352 });
  const moved = placeMiniToolbar(object(), { x: 320, y: 450, bottom: 480 }, bar, env(), grown.pin);
  assert.deepEqual(moved.position, { left: 320, top: 402 });
});

test('the text-selection bar of the same object keeps the object bar\'s spot (one anchor, one pin)', () => {
  const first = placeMiniToolbar(object(), { x: 300, y: 400, bottom: 420 }, bar, env());
  const editing = placeMiniToolbar({ ...object(), reason: 'selection' }, { x: 300, y: 400, bottom: 420 }, bar, env(), first.pin);
  assert.deepEqual(editing.position, first.position);
});

test('another object chooses anew; under the top bars the bar goes below the frame', () => {
  const first = placeMiniToolbar(object(), { x: 300, y: 400, bottom: 420 }, bar, env());
  const other = placeMiniToolbar(object('p1:txt:native:9'), { x: 300, y: 130, bottom: 150 }, bar, env(), first.pin);
  assert.deepEqual(other.position, { left: 300, top: 158 });
  assert.equal(other.pin.key, 'p1:txt:native:9');
});

test('a handle that shows above the frame lifts the bar over it; a phone docks it above the bottom bar', () => {
  const handles = [{ left: 320, right: 330, top: 360, bottom: 370, width: 10, height: 10 }];
  assert.equal(placeMiniToolbar(object(), { x: 300, y: 400, bottom: 420 }, bar, env({ handles })).position.top, 317);
  assert.deepEqual(placeMiniToolbar(object(), { x: 300, y: 400, bottom: 420 }, bar,
    env({ phone: true, bottomBars: [{ top: 1100 }] })).position, { left: 8, top: 1052, docked: true });
});

test('below the text (no room above) the bar covers neither the selected line nor the next one', () => {
  const asked = [];
  const lineAfter = (l, r) => { asked.push([l, r]); return { left: 300, right: 700, top: 152, bottom: 166 }; };
  const r = placeMiniToolbar(object(), { x: 300, y: 130, bottom: 150 }, bar, env({ lineAfter }));
  assert.equal(r.position.top, 170, 'under the next line, 4 px clear');
  assert.deepEqual(asked, [[300, 900]], 'the next line is looked up across the bar\'s width');
  // With room above it is not even looked up.
  asked.length = 0;
  assert.equal(placeMiniToolbar(object(), { x: 300, y: 400, bottom: 420 }, bar, env({ lineAfter })).position.top, 352);
  // A next line far below the bar's spot does not push it.
  const far = () => ({ left: 300, right: 700, top: 260, bottom: 274 });
  assert.equal(placeMiniToolbar(object(), { x: 300, y: 130, bottom: 150 }, bar, env({ lineAfter: far })).position.top, 158);
});

test('in a window with room neither above nor below the bar goes over the top bars, never over the text', () => {
  const r = placeMiniToolbar(object(), { x: 300, y: 100, bottom: 400 }, bar, env({ innerHeight: 440, visualBottom: 440 }));
  assert.equal(r.position.top, 52);
});

test('the bar stays left of the open Properties panel and inside the window', () => {
  const r = placeMiniToolbar(object(), { x: 700, y: 400, bottom: 420 }, bar, env({ panelLeft: 1016 }));
  assert.deepEqual(r.position, { left: 408, top: 352 });
  const edge = placeMiniToolbar(object(), { x: 1300, y: 400, bottom: 420 }, bar, env());
  assert.equal(edge.position.left, 792);
  // Too wide for the room beside the panel: it is held to the room's width and scrolls sideways (from the left edge).
  const narrow = placeMiniToolbar(object(), { x: 100, y: 400, bottom: 420 }, bar, env({ innerWidth: 900, panelLeft: 516 }));
  assert.deepEqual(narrow.position, { left: 8, top: 352, maxWidth: 500 });
  // A bar pinned at the object leaves its spot once the panel opens over it.
  const first = placeMiniToolbar(object(), { x: 700, y: 400, bottom: 420 }, bar, env());
  assert.equal(first.position.left, 700);
  const opened = placeMiniToolbar(object(), { x: 700, y: 400, bottom: 420 }, bar, env({ panelLeft: 1016 }), first.pin);
  assert.equal(opened.position.left, 408);
  // The context bar over the menu of a right click next to the panel stays left of it too.
  const menu = { left: 900, right: 1100, top: 500, bottom: 700 };
  const context = placeMiniToolbar({ reason: 'context', touch: false }, { x: 900, y: 500, bottom: 500 }, bar, env({ panelLeft: 1016, menu }));
  assert.deepEqual(context.position, { left: 408, top: 454 });
});

test('on touch the bar goes below the text and clears the handles there', () => {
  const touch = { ...object(), touch: true };
  const handles = [{ left: 300, right: 330, top: 410, bottom: 445, width: 30, height: 35 }];
  assert.equal(placeMiniToolbar(touch, { x: 300, y: 400, bottom: 420 }, bar, env({ fine: false })).position.top, 436);
  assert.equal(placeMiniToolbar(touch, { x: 300, y: 400, bottom: 420 }, bar, env({ fine: false, handles })).position.top, 453);
});

test('above the text the lower edge of the bar never cuts a line: it moves up over a line it would cut', () => {
  // A tight paragraph: lines every 11 px, the selected one at 400-409; the line above is 389-397, the one above that 378-386.
  const lines = [{ top: 378, bottom: 386 }, { top: 389, bottom: 397 }].map(b => ({ left: 300, right: 800, ...b }));
  const asked = [];
  const textLines = (l, r, t, b) => { asked.push([l, r]); return lines.filter(x => x.top < b && x.bottom > t); };
  const handles = [{ left: 295, right: 304, top: 395, bottom: 404, width: 9, height: 9 }];
  // Unsnapped the edge would be at 392 (8 px over the frame), in the line above: it goes to 2 px over that line, 387,
  // between the two lines (the line above shows whole, the frame and its handles stay free).
  const r = placeMiniToolbar(object(), { x: 300, y: 400, bottom: 409 }, bar, env({ textLines, handles }));
  assert.equal(r.position.top + bar.height, 387);
  assert.deepEqual(asked[0], [300, 900]);
  // Lines with room between them: the bar keeps its 8 px.
  const loose = () => [];
  assert.equal(placeMiniToolbar(object(), { x: 300, y: 400, bottom: 409 }, bar, env({ textLines: loose })).position.top, 352);
});

// BW-UI-1: an annotation's bar (a comment's colours) takes the first spot that covers no text and not the open note.
const lines = boxes => (left, right, top, bottom) => boxes.filter(b => b.left < right && b.right > left && b.top < bottom && b.bottom > top);
const paragraph = [400, 409, 418].map(top => ({ left: 100, right: 900, top, bottom: top + 7 }));
const comment = { reason: 'object', key: 'annotation:c1', touch: false };
const marker = { x: 300, y: 430, bottom: 452 };

test('a comment\'s bar leaves the text above it and goes below the marker', () => {
  const r = placeMiniToolbar(comment, marker, { width: 350, height: 42 }, env({ textLines: lines(paragraph) }));
  assert.equal(r.position.top, 460);
});

test('with the comment note open below it the bar goes under the note', () => {
  const note = { left: 330, right: 600, top: 422, bottom: 572, width: 270, height: 150 };
  const r = placeMiniToolbar(comment, marker, { width: 350, height: 42 }, env({ textLines: lines(paragraph), notes: [note] }));
  assert.equal(r.position.top, 580);
});

test('with text all around the comment\'s bar stays above it, as before; a text object\'s bar never moves for this', () => {
  const dense = [...paragraph, ...[460, 469, 478, 487, 496, 505].map(top => ({ left: 100, right: 900, top, bottom: top + 7 }))];
  const around = placeMiniToolbar(comment, marker, { width: 350, height: 42 }, env({ textLines: lines(dense) }));
  assert.ok(around.position.top + 42 <= marker.y, JSON.stringify(around.position));
  const text = placeMiniToolbar(object(), marker, { width: 350, height: 42 }, env({ textLines: lines(paragraph) }));
  assert.ok(text.position.top + 42 <= marker.y, JSON.stringify(text.position));
});

test('the bar of a text selection in Pan (no key) is placed by the same rule and pins nothing', () => {
  const r = placeMiniToolbar({ reason: 'selection', touch: false }, { x: 480, y: 512, bottom: 519 }, { width: 188, height: 42 },
    env({ textLines: lines([{ left: 479, right: 959, top: 498, bottom: 507 }]) }));
  // 8 px above the line would cut the line above (498–507): the bar moves up to 2 px over it.
  assert.deepEqual(r.position, { left: 480, top: 498 - 2 - 42 });
  assert.equal(r.pin, undefined);
});

test('a comment\'s bar pinned before its note opened leaves the note when it opens (the note counts for the pin)', () => {
  const first = placeMiniToolbar(comment, marker, { width: 350, height: 42 }, env({ textLines: lines([]) }));
  assert.equal(first.position.top, marker.y - 8 - 42);
  // The note opens left of the marker over the bar's spot.
  const note = { left: 150, right: 410, top: 375, bottom: 525, width: 260, height: 150 };
  const again = placeMiniToolbar(comment, marker, { width: 350, height: 42 }, env({ textLines: lines([]), notes: [note] }), first.pin);
  const p = again.position;
  assert.ok(!(p.left < note.right && p.left + 350 > note.left && p.top < note.bottom && p.top + 42 > note.top), JSON.stringify(p));
});

test('in a short window with no spot free of text and note the comment\'s bar keeps the note whole (over it)', () => {
  // 900×700 with Properties open: text above the marker, the note left of it from 483 to 631, the bottom bar at 640.
  const text = [504, 513, 522, 531].map(top => ({ left: 209, right: 516, top, bottom: top + 7 }));
  const note = { left: 122, right: 384, top: 483, bottom: 631, width: 262, height: 148 };
  const r = placeMiniToolbar(comment, { x: 392, y: 540, bottom: 568 }, { width: 348, height: 42 },
    env({ innerWidth: 900, innerHeight: 700, visualBottom: 700, panelLeft: 528, bottomBars: [{ top: 640 }],
      textLines: lines(text), notes: [note] }));
  const p = r.position;
  assert.ok(!(p.left < note.right && p.left + 348 > note.left && p.top < note.bottom && p.top + 42 > note.top), JSON.stringify(p));
  assert.equal(p.top, 483 - 8 - 42);
});

test('phone context bar clears the lower grip, with or without the object menu (BW-UI-15)', () => {
  const handles = [{ left: 250, right: 280, top: 656, bottom: 686, width: 30, height: 30 }];
  for (const menu of [null, { left: 60, top: 710, right: 340, bottom: 780 }]) {
    const { position } = placeMiniToolbar({ reason: 'context', touch: true }, { x: 250, y: 680, bottom: 680 },
      { width: 374, height: 50 }, env({ phone: true, fine: false, innerWidth: 390, innerHeight: 800, visualBottom: 800,
        bottomBars: [{ top: 712 }], menu, handles }));
    assert.ok(position.top >= 116 && position.top + 50 <= handles[0].top, JSON.stringify(position));
  }
});

test('phone path bar leaves the other points hittable when the path spans both edges (BW-UI-15)', () => {
  const handles = [120, 668].map(top => ({ top, bottom: top + 30, left: 64, right: 94, width: 30, height: 30 }));
  const { position } = placeMiniToolbar({ reason: 'path', touch: true, pointX: 79, pointY: 135, pointR: 25 },
    { x: 79, y: 135, bottom: 683 }, { width: 350, height: 50 },
    env({ phone: true, fine: false, innerWidth: 390, innerHeight: 800, visualBottom: 800, bottomBars: [{ top: 712 }], handles }));
  assert.ok(position.top >= 160 && position.top + 50 <= handles[1].top, JSON.stringify(position));
});

test('the bar leaves a message that asks for a decision whole: beside it, else under it, never over the object', () => {
  // Fernwork at 1280 x 720 after a refused text: the message lies over the start of the line that is still selected.
  const notice = { left: 40, right: 480, top: 148, bottom: 304 };
  const line = { x: 404, y: 204, bottom: 230 };
  const wide = env({ innerWidth: 1280, innerHeight: 720, visualBottom: 720, chromeBottom: 122 });
  const before = placeMiniToolbar(object(), line, { width: 625, height: 40 }, wide);
  assert.deepEqual(before.position, { left: 404, top: 156 });
  const after = placeMiniToolbar(object(), line, { width: 625, height: 40 }, { ...wide, notices: [notice] }, before.pin);
  assert.deepEqual(after.position, { left: 488, top: 156 }, 'the message comes up: beside it, at the same height');
  const kept = placeMiniToolbar(object(), line, { width: 625, height: 40 }, wide, after.pin);
  assert.deepEqual(kept.position, after.position, 'the message goes: the bar does not jump back');
  const narrow = placeMiniToolbar(object(), line, { width: 625, height: 40 }, { ...wide, innerWidth: 900, notices: [notice] });
  assert.deepEqual(narrow.position, { left: 267, top: 312 }, 'no room beside it: under it');
  const none = placeMiniToolbar(object(), line, { width: 625, height: 40 }, { ...wide, innerWidth: 900, innerHeight: 340, visualBottom: 340, notices: [notice] });
  assert.equal(none.position.top, 156, 'no free spot: as without a message');
});

test('a shape or an image is turned at its corners: the bar leaves those zones free above and below', () => {
  const turning = { ...object(), turns: true };
  assert.equal(placeMiniToolbar(turning, { x: 300, y: 400, bottom: 460 }, bar, env()).position.top, 332, '28 px above the frame');
  assert.equal(placeMiniToolbar(turning, { x: 300, y: 130, bottom: 190 }, bar, env()).position.top, 218, '28 px below it');
  assert.equal(placeMiniToolbar(object(), { x: 300, y: 130, bottom: 190 }, bar, env()).position.top, 198, 'a text keeps its bar close');
});

test('the bar of a drawn shape leaves a dimension under the shape free, also when the shape is moved over it', () => {
  const shape = { reason: 'object', key: 'annotation:r1', touch: false, turns: true };
  // Text right above the shape, so the bar goes below; a dimension 60 px under the shape.
  const inBand = boxes => (left, right, top, bottom) => boxes.filter(box => box.left < right && box.right > left && box.top < bottom && box.bottom > top);
  const page = env({ textLines: inBand([{ left: 300, right: 800, top: 430, bottom: 470 }]),
    measures: inBand([{ left: 250, right: 900, top: 658, bottom: 674 }]) });
  const without = placeMiniToolbar(shape, { x: 320, y: 500, bottom: 600 }, bar, env({ textLines: page.textLines }));
  assert.equal(without.position.top, 628);
  const placed = placeMiniToolbar(shape, { x: 320, y: 500, bottom: 600 }, bar, page);
  assert.equal(placed.position.top, 682, 'under the dimension');
  const higher = placeMiniToolbar(shape, { x: 320, y: 470, bottom: 570 }, bar, env({ textLines: inBand([{ left: 300, right: 800, top: 400, bottom: 440 }]), measures: page.measures }));
  assert.equal(higher.position.top, 598, 'clear of it already');
  const moved = placeMiniToolbar(shape, { x: 320, y: 510, bottom: 610 }, bar, page, higher.pin);
  assert.equal(moved.position.top, 682, 'a pinned bar does not come to lie on it');
});
