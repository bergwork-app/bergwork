import test from 'node:test';
import assert from 'node:assert/strict';
import {
  caretOffsetAt,
  createPdfiumTextEditPreview,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/pdfium-text-edit-preview.js';
import { turns } from '../../support/turns.mjs';

// PDF-F1: the PDFium-drawn inline editor hands a line to the DOM editor when its drafts are too slow for typing.

globalThis.requestAnimationFrame ??= callback => setTimeout(() => callback(Date.now()), 0);
const layer = { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0 }), append() {} };
const flush = () => turns();

function previewWith(costs) {
  let key = 0;
  const reasons = [];
  const preview = createPdfiumTextEditPreview({
    editId: 'line',
    request: async payload => {
      if (payload.op !== 'render') return { closed: true };
      const writeMs = costs[Math.min(key, costs.length - 1)];
      key += 1;
      return { supported: true, text: payload.text, route: 'substitute', displayWidth: 1, fullWidth: 1, displayHeight: 1,
        fullHeight: 1, caret: { stops: [{ x: 0, y: 0 }], up: { x: 0, y: -1 }, down: { x: 0, y: 1 } },
        timing: { writeMs, renderMs: 4, proofMs: 0 } };
    },
    layer,
    rasters: () => [],
    scale: () => 1,
    zoom: () => 1,
    offscreen: false,
    onUnsupported: reason => reasons.push(reason),
  });
  return { preview, reasons };
}

test('two slow drafts in a row hand the line to the DOM editor', async () => {
  const { preview, reasons } = previewWith([12, 350, 360, 10]);
  for (const text of ['a', 'ab', 'abc']) {
    preview.update(text);
    await flush();
  }
  assert.deepEqual(reasons, ['slow']);
  assert.equal(preview.supported, false);
});

test('one slow draft (the one-off copy for the font retry) and a slow machine keep PDFium drawing', async () => {
  const { preview, reasons } = previewWith([12, 380, 150, 160, 25]);
  for (const text of ['a', 'ab', 'abc', 'abcd', 'abcde']) {
    preview.update(text);
    await flush();
  }
  assert.deepEqual(reasons, []);
  assert.equal(preview.supported, true);
});

test('caret offset: the stop nearest along the baseline', () => {
  const caret = { stops: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }] };
  assert.equal(caretOffsetAt(caret, { x: 1, y: 1 }, 14, 3), 1);
  assert.equal(caretOffsetAt(caret, { x: 2, y: 2 }, 39, 0), 2);
});

test('caret offset in a frame of several lines (PDF-A15 step 2b): the nearest line first, then along it', () => {
  // "ab\ncd": stops a, b, end of line 1 (before the break), c, d, end; lines 20 px apart, glyphs 10 px high.
  const caret = { lines: true, up: { x: 0, y: -10 }, down: { x: 0, y: 2 }, stops: [
    { x: 0, y: 10 }, { x: 8, y: 10 }, { x: 16, y: 10 }, { x: 0, y: 30 }, { x: 8, y: 30 }, { x: 16, y: 30 }] };
  assert.equal(caretOffsetAt(caret, { x: 1, y: 1 }, 9, 6), 1);
  assert.equal(caretOffsetAt(caret, { x: 1, y: 1 }, 9, 26), 4);
  // Past the end of the first line: its end, not the second line's start below.
  assert.equal(caretOffsetAt(caret, { x: 1, y: 1 }, 40, 5), 2);
  assert.equal(caretOffsetAt(caret, { x: 1, y: 1 }, -5, 27), 3);
});

// CAD plan (w14-integrate): Ctrl+Enter right after a key closes the editor before that key's picture is back. The
// worker draws it anyway; the preview takes it as its last picture (the committed text) instead of dropping it.
function lateFinalPreview(answer) {
  const answers = [];
  const missed = [];
  const preview = createPdfiumTextEditPreview({
    editId: 'line',
    request: payload => {
      if (payload.op !== 'render') return Promise.resolve({ closed: true });
      return new Promise(resolve => answers.push(() => resolve(answer(payload))));
    },
    layer,
    rasters: () => [],
    scale: () => 1,
    zoom: () => 1,
    offscreen: false,
    onClosedMiss: () => missed.push(true),
  });
  return { preview, answers, missed };
}
const drawn = payload => ({ supported: true, text: payload.text, displayWidth: 1, fullWidth: 1, displayHeight: 1,
  fullHeight: 1, caret: { stops: [{ x: 0, y: 0 }], up: { x: 0, y: -1 }, down: { x: 0, y: 1 } },
  timing: { writeMs: 5, renderMs: 4, proofMs: 0 } });

test('the last draft answered after close() is the last picture', async () => {
  const { preview, answers, missed } = lateFinalPreview(drawn);
  preview.update('ab');
  answers.shift()();
  await flush();
  preview.update('abc');
  assert.equal(preview.lastText, 'ab');
  assert.equal(preview.pendingText, 'abc');
  preview.close();
  answers.shift()();
  await flush();
  assert.equal(preview.lastText, 'abc');
  assert.equal(preview.pendingText, null);
  assert.deepEqual(missed, []);
});

test('a first picture that comes after close() is shown', async () => {
  const { preview, answers, missed } = lateFinalPreview(drawn);
  layer.style.visibility = 'hidden';
  preview.update('ab');
  assert.equal(preview.painted, false);
  preview.close();
  assert.equal(preview.pendingText, 'ab');
  answers.shift()();
  await flush();
  assert.equal(preview.lastText, 'ab');
  assert.equal(preview.painted, true);
  assert.equal(layer.style.visibility, 'visible');
  assert.deepEqual(missed, []);
});

test('a last draft that comes back without a picture after close() is reported', async () => {
  let key = 0;
  const { preview, answers, missed } = lateFinalPreview(payload => (key++ ? { supported: false, reason: 'x' } : drawn(payload)));
  preview.update('ab');
  answers.shift()();
  await flush();
  preview.update('abc');
  preview.close();
  answers.shift()();
  await flush();
  assert.equal(preview.lastText, 'ab');
  assert.equal(preview.supported, true);
  assert.deepEqual(missed, [true]);
});

// A letter drawn with a stand-in (its face still loading) is drawn again with the right face, unless a later key asked.
function standInPreview() {
  const sent = [];
  const reasons = [];
  const missed = [];
  let load;
  const preview = createPdfiumTextEditPreview({
    editId: 'line',
    request: payload => {
      if (payload.op !== 'render') return Promise.resolve({ closed: true });
      return new Promise(resolve => sent.push({ text: payload.text, answer: resolve,
        standIn: () => resolve({ ...drawn(payload), standIn: true, faceLoading: new Promise(done => { load = done; }) }) }));
    },
    layer, rasters: () => [], scale: () => 1, zoom: () => 1, offscreen: false,
    onUnsupported: reason => reasons.push(reason), onClosedMiss: () => missed.push(true),
  });
  return { preview, sent, reasons, missed, loaded: async value => { load(value); await flush(); } };
}

test('a stand-in picture is drawn again once the face has loaded, but not after a later key', async () => {
  const one = standInPreview();
  one.preview.update('Ü'); one.sent[0].standIn(); await flush();
  await one.loaded({ hash: 'x' });
  assert.deepEqual(one.sent.map(item => item.text), ['Ü', 'Ü']);
  const two = standInPreview();
  two.preview.update('Ü'); two.sent[0].standIn(); await flush();
  two.preview.update('Üb');
  await two.loaded({ hash: 'x' });
  assert.deepEqual(two.sent.map(item => item.text), ['Ü', 'Üb']);
});

test('a face that cannot be loaded hands the line to the DOM editor, as the commit will refuse it', async () => {
  const { preview, sent, reasons, loaded } = standInPreview();
  preview.update('Ü'); sent[0].standIn(); await flush();
  await loaded(null);
  assert.deepEqual(reasons, ['font-substitute-unavailable']);
});

test('committed while the right face is being drawn: the picture of that text stays', async () => {
  const { preview, sent, missed, loaded } = standInPreview();
  preview.update('Ü'); sent[0].standIn(); await flush();
  await loaded({ hash: 'x' });
  preview.close();
  sent[1].answer({ supported: false, reason: 'closed' }); await flush();
  assert.deepEqual(missed, []);
  assert.equal(preview.lastText, 'Ü');
});

// Zoomed while the field is open (hand test 2026-12-27): the first tile stands at 0,0 at every zoom and is not rendered anew at a small one,
// so the picture kept its old size over the page, and every further key was drawn into it.
test('after a zoom the picture is cut for the tiles as they stand now, and once more when they are rendered anew', async t => {
  const overlays = [], sent = [], tile = { width: 512, height: 512, dataset: { renderScale: '1.375', tileX: '0', tileY: '0' }, size: 400 };
  tile.getBoundingClientRect = () => ({ left: 0, top: 0, right: tile.size, bottom: tile.size, width: tile.size, height: tile.size });
  const before = globalThis.document;
  globalThis.document = { createElement: () => { const canvas = { style: {}, dataset: {}, getContext: () => null, remove: () => { canvas.gone = true; } }; overlays.push(canvas); return canvas; } };
  t.after(() => { globalThis.document = before; });
  const shown = () => overlays.filter(canvas => !canvas.gone).map(canvas => `${canvas.width} px as ${canvas.style.width}`);
  const preview = createPdfiumTextEditPreview({ editId: 'line', layer, rasters: () => [tile], scale: () => 1.375, zoom: () => 1, offscreen: false,
    request: async payload => { if (payload.op !== 'render') return { closed: true }; sent.push(payload.text); return drawn(payload); } });
  preview.update('ab');
  await flush();
  assert.deepEqual(shown(), ['512 px as 400px']);
  tile.size = 480;
  preview.refit('ab');
  assert.deepEqual(shown(), ['512 px as 480px'], 'the old picture is gone at once');
  preview.update('abc');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual([shown(), sent], [['512 px as 480px'], ['ab', 'ab', 'abc']], 'nothing is asked for twice');
  tile.width = 640;
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual([shown(), sent.slice(3)], [['640 px as 480px'], ['abc']]);
  preview.close();
});
