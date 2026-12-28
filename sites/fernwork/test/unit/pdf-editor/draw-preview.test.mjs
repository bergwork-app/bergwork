import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPdfiumDrawPreview,
  takeHeldDrawPreview,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/draw-preview.js';
import { turns } from '../../support/turns.mjs';

// PDF-A15 step 2e: a shape is drawn by PDFium from its commit's commands while it is drawn; after release the last
// picture is held for the new annotation, which takes it once and ends it.

globalThis.requestAnimationFrame ??= callback => setTimeout(() => callback(Date.now()), 0);
const layer = { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0 }), append() {} };
const flush = () => turns();

function drawPreview() {
  const requests = [];
  const preview = createPdfiumDrawPreview({
    editId: 'draw',
    request: async payload => {
      requests.push(payload);
      if (payload.op !== 'commands' || !payload.commands?.length) return { supported: true, prepared: true };
      return { supported: true, route: 'commands', text: undefined, displayWidth: 100, displayHeight: 100,
        fullWidth: 100, fullHeight: 100, caret: null, timing: {} };
    },
    layer,
    rasters: () => [],
    scale: () => 1,
    zoom: () => 1,
    commandsFor: async draft => [{ type: 'annotation.set', payload: { pageIndex: 0, w: draft.w } }],
  });
  return { preview, requests };
}

test('the copy is prepared at once and every new draft is drawn once, the newest last', async () => {
  const { preview, requests } = drawPreview();
  preview.update({ w: 1 });
  preview.update({ w: 2 });
  preview.update({ w: 2 });
  await flush();
  assert.equal(requests[0].commands.length, 0);
  const drawn = requests.filter(request => request.commands?.length).map(request => request.commands[0].payload.w);
  assert.equal(drawn.at(-1), 2);
  assert.equal(drawn.filter(w => w === 2).length, 1);
  assert.ok(preview.painted);
});

test('a held picture is taken once by its annotation, and ending it shows the browser picture again', async () => {
  const { preview, requests } = drawPreview();
  preview.update({ w: 3 });
  await flush();
  assert.equal(preview.hold('annotation-1'), true);
  // No more drafts after release.
  preview.update({ w: 4 });
  await flush();
  assert.ok(!requests.some(request => request.commands?.[0]?.payload.w === 4));
  const held = takeHeldDrawPreview('annotation-1');
  assert.equal(held, preview);
  assert.equal(takeHeldDrawPreview('annotation-1'), null);
  let shown = false;
  held.hideWhileHeld(() => { shown = true; });
  held.end();
  assert.equal(shown, true);
  // The worker keeps its copy for the next gesture: ending sends no close.
  assert.ok(!requests.some(request => request.op === 'close'));
});

test('a gesture without a picture is not held', async () => {
  const preview = createPdfiumDrawPreview({
    editId: 'refused',
    request: async payload => (payload.commands?.length ? { supported: false, reason: 'commands' } : { supported: true }),
    layer,
    rasters: () => [],
    scale: () => 1,
    zoom: () => 1,
    commandsFor: async () => [{ type: 'annotation.set', payload: { pageIndex: 0 } }],
  });
  preview.update({ w: 1 });
  await flush();
  assert.equal(preview.supported, false);
  preview.hold('annotation-2');
  await flush();
  assert.equal(takeHeldDrawPreview('annotation-2'), null);
});

// XC-9: a stamp is placed by its click, so its first picture is asked for at the hold; it is shown when it comes.
test('a hold that waits for its first picture keeps it until the owner ends it', async () => {
  let answer = null;
  const preview = createPdfiumDrawPreview({
    editId: 'stamp',
    request: payload => {
      if (!payload.commands?.length) return Promise.resolve({ supported: true, prepared: true });
      return new Promise(resolve => { answer = () => resolve({ supported: true, route: 'commands', displayWidth: 100,
        displayHeight: 100, fullWidth: 100, fullHeight: 100, caret: null, timing: {} }); });
    },
    layer,
    rasters: () => [],
    scale: () => 1,
    zoom: () => 1,
    commandsFor: async draft => [{ type: 'annotation.set', payload: { pageIndex: 0, w: draft.w } }],
  });
  preview.update({ w: 5 });
  assert.equal(preview.hold('', { waitForPaint: true }), true);
  await flush();
  // Not painted yet, still held (without waitForPaint the hold would have ended here).
  let shown = false;
  preview.hideWhileHeld(() => { shown = true; });
  assert.equal(shown, false);
  answer?.();
  await flush();
  assert.ok(preview.painted);
  preview.end();
  assert.equal(shown, true);
});
