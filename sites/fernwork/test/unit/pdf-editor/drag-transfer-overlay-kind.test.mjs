import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { textDragPreviewStatus } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-drag-preview-status.js';

const shellPath = fileURLToPath(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url));
const source = (readFileSync(shellPath, 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '')).replace(/\r\n/gu, '\n');
const start = source.indexOf('function updateNativeDragComposition(');
const end = source.indexOf('\nfunction cancelNativeDragComposition(', start);
assert.ok(start > 0 && end > start);
const functionSource = source.slice(start, end);
function helperSource(name) {
  const first = source.indexOf(`function ${name}(`);
  const last = source.indexOf('\n}\n', first);
  assert.ok(first >= 0 && last > first, `${name} is complete`);
  return source.slice(first, last + 2);
}

for (const previewKind of ['outline', 'raster']) {
  test(`transferring a ${previewKind} hold preserves its actual paint classification`, () => {
    const gestures = [];
    let parked = false;
    const overlay = {
      previewKind,
      snapshot: () => ({ parked }), addStale: () => true,
      park: () => { parked = true; },
      update: () => true, restore: () => true,
      layout: () => true, destroy: () => {},
    };
    const held = {
      key: 'text:source', overlay, baseRevision: 0,
      latest: { x: 10, y: 10 }, origin: { x: 10, y: 10 },
      drag: { compositionOutcome: previewKind === 'outline'
        ? { previewKind, reason: 'unproven-upper-paint' } : { previewKind } },
    };
    const holds = new Map([[held.key, held]]);
    const surface = { pdfReleaseRuntime: { atomicGeneration: {
      canShowComposition: () => true,
    } } };
    const drag = {
      armed: true, pageId: 'source-page', compositionKey: held.key,
      compositionSurface: surface, pendingHeldComposition: held,
      compositionTarget: { targetKind: 'text', sourceId: 'source' },
      latest: { pageId: 'source-page', x: 20, y: 15 },
      appearance: { previewKind: 'outline' },
    };
    const context = {
      dragCrossesPage: () => false,
      heldDragCompositions: () => holds,
      atomicDragTargetId: () => 'text:source',
      setAtomicDragGesture(_drag, usesComposition) { gestures.push(usesComposition); },
      setNativeDragCompositionPrepared(current, prepared) {
        current.compositionDestinationPrepared = prepared;
        return prepared;
      },
      updateDragDestinationOutline: () => {},
      shownPageRevision: () => 0,
      createDragCompositionOverlay: () => { throw new Error('unexpected new preview'); },
      Number, Object,
    };
    vm.runInNewContext(`${helperSource('inheritCompositionPins')}\n` +
      `${helperSource('parkHeldDragComposition')}\n${functionSource}\n` +
      'this.update = updateNativeDragComposition;', context);
    assert.equal(context.update(drag, drag.latest), previewKind === 'raster');
    assert.equal(drag.compositionOverlay.previewKind, previewKind);
    assert.equal(drag.compositionOutcome.previewKind,
      previewKind === 'raster' ? 'raster' : 'outline');
    assert.deepEqual(gestures, [previewKind === 'raster']);
    assert.equal(holds.size, 0);
    assert.equal(parked, previewKind === 'outline');
    const status = textDragPreviewStatus(drag,
      'Complex PDF appearance is shown as an outline while moving.');
    assert.equal(status, previewKind === 'raster' ? ''
      : 'Complex PDF appearance is shown as an outline while moving.');
  });
}
