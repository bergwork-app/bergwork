import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const shellPath = fileURLToPath(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url));
const source = (readFileSync(shellPath, 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/pdf-drag-session.js', import.meta.url), 'utf8').replace(/^export /gmu, '')).replace(/\r\n/gu, '\n');
const start = source.indexOf('function finishPdfInteractionDraft(');
// Umbau U5b3: finishPdfInteractionDraft ends interaction/native-drag-composition.js; the slice ends with it.
const end = source.indexOf('\n}\n', start) + 2;
const cancelStart = source.indexOf('function cancelNativeDragComposition(');
assert.ok(start > 0 && end > start && cancelStart > 0 && cancelStart < start);
const functionSource = source.slice(start, end);
const cancelSource = source.slice(cancelStart, start);

function finishInContext(context) {
  vm.runInNewContext(`${cancelSource}\n${functionSource}\nthis.finish = finishPdfInteractionDraft;`, context);
  return context.finish;
}

test('refused, no-op and synchronous release all close an unheld fallback outline', () => {
  for (const pendingCommit of [false, undefined, true]) {
    const events = [];
    const drag = { pageId: 'page', latest: { pageId: 'page' },
      compositionFallbackOutline: { destroy() { events.push('outline-destroy'); } } };
    const context = {
      interactionDraftRuntime: { end() { return { restore() { events.push('restore'); },
        accept() { events.push('accept'); } }; } },
      dragCrossesPage: () => false,
      shownPageRevision: () => 0,
      atomicDragTargetId: () => 'text:1',
      endAtomicDragGesture: () => {},
      heldDragCompositions: () => new Map(),
      attemptAtomicGenerationSwitch: () => {},
      queueMicrotask: callback => callback(),
      uid: () => 'unit',
      Number, Promise,
    };
    finishInContext(context)(1, pendingCommit, drag, reason => events.push(reason));
    assert.equal(events.filter(event => event === 'outline-destroy').length, 1,
      `pendingCommit=${pendingCommit}`);
    assert.ok(events.includes(pendingCommit === false ? 'rejected' : 'painted'));
  }
});

test('a no-op successor restores an older transferred hold instead of destroying its overlay', () => {
  const events = [];
  const overlay = { restore: () => { events.push('restore-held'); return true; },
    destroy: () => { events.push('destroy-held'); } };
  const held = { key: 'text:source', overlay, closed: false,
    drag: { compositionTransferred: true, appearance: { previewKind: 'outline' },
      previewStatus: 'Earlier move is still settling.' }, latest: { x: 10, y: 10 },
    origin: { x: 0, y: 0 } };
  const holds = new Map();
  const drag = { pageId: 'page', latest: { pageId: 'page' },
    compositionKey: held.key, compositionSurface: { isConnected: true },
    compositionOverlay: overlay, transferredHeldComposition: held,
    transferredOverlayState: { x: 1 } };
  const context = {
    interactionDraftRuntime: { end: () => null },
    dragCrossesPage: () => false,
    shownPageRevision: () => 0,
    atomicDragTargetId: () => 'text:source',
    endAtomicDragGesture: () => {},
    heldDragCompositions: () => holds,
    attemptAtomicGenerationSwitch: () => {},
    queueMicrotask: callback => callback(),
    uid: () => 'unit', Number, Promise,
  };
  let restoredAppearance = null;
  let restoredStatus = '';
  finishInContext(context)(1, undefined, drag, (_reason, restoredHold) => {
    restoredAppearance = restoredHold?.drag?.appearance || null;
    restoredStatus = restoredHold?.drag?.previewStatus || '';
  });
  assert.equal(holds.get(held.key), held);
  assert.equal(held.drag.compositionTransferred, false);
  assert.deepEqual(restoredAppearance, held.drag.appearance);
  assert.equal(restoredStatus, held.drag.previewStatus);
  assert.deepEqual(events, ['restore-held']);
});
