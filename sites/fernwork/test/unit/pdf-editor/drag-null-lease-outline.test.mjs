import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { hasLivePdfCompositionRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-composition-identity.js';

const shellPath = fileURLToPath(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url));
const source = (readFileSync(shellPath, 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '')).replace(/\r\n/gu, '\n');
const start = source.indexOf('function startNativeDragComposition(');
const end = source.indexOf('\nfunction setNativeDragCompositionPrepared(', start);
const updateStart = source.indexOf('function updateNativeDragComposition(', end);
const updateEnd = source.indexOf('\nfunction cancelNativeDragComposition(', updateStart);
assert.ok(start > 0 && end > start);
const functionSource = source.slice(start, end);
const updateSource = source.slice(updateStart, updateEnd);

test('a null composition loader still keeps a stable page, origin and target for the fallback', () => {
  const calls = [];
  const surface = { pdfReleaseRuntime: { engine: {} }, pdfDragCompositionLoader(sourceId, targetKind) {
    calls.push([sourceId, targetKind]);
    return null;
  } };
  const drag = { element: { closest: selector => {
    assert.equal(selector, '.oo-pdf-page-surface');
    return surface;
  } } };
  const context = {
    hasLivePdfCompositionRuntime,
    heldDragCompositions: () => new Map(),
    dragCrossesPage: () => false,
    setNativeDragCompositionPrepared(current, prepared) {
      current.compositionDestinationPrepared = prepared;
      return prepared;
    },
    updateDragDestinationOutline(current, next) {
      assert.equal(current.compositionSurface, surface);
      assert.equal(next.pageId, 'page');
      calls.push('outline');
      return true;
    },
  };
  vm.runInNewContext(`${functionSource}\n${updateSource}\nthis.start = startNativeDragComposition; this.update = updateNativeDragComposition;`, context);
  context.start(drag, 'form', { pageId: 'page', x: 27, y: 19 }, 'text:37');
  assert.deepEqual(calls, [['text:37', 'form']]);
  assert.equal(drag.compositionSurface, surface);
  assert.equal(drag.compositionKey, 'form:text:37');
  assert.deepEqual({ ...drag.compositionOrigin }, { x: 27, y: 19 });
  assert.equal(drag.compositionTarget.sourceId, 'text:37');
  assert.equal(drag.compositionLease, undefined);
  drag.armed = true;
  context.update(drag, { pageId: 'page', x: 36, y: 25 });
  assert.equal(calls.at(-1), 'outline');
});
