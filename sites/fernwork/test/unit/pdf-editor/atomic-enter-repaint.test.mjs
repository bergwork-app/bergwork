import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8')
  .replace(/\r\n/gu, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = shell.indexOf('function canSkipAtomicEnterRepaint(');
const end = shell.indexOf('\nfunction setAtomicDragGesture(', start);
assert.ok(start >= 0 && end > start, 'use the real atomic entry predicate');
const canSkip = runInNewContext(`${shell.slice(start, end)}\ncanSkipAtomicEnterRepaint;`);

function sharpRuntime() {
  return {
    engine: { revision: 7 },
    atomicGeneration: { hasBarrier: () => false },
    atomicHoldHandles: new Map(), pendingCommits: new Set(),
    pendingObjectEdits: new Map(), gestureCommits: new Map(),
    atomicOverviewViews: new Map([['page', { rotation: 90 }]]),
    lastShownRevision: new Map([['page:rotation-90', 7]]),
    atomicShownCoverageKeys: new Map([['page', 'tiles:revision-7']]),
  };
}

test('a physically shown sharp page enters atomic ownership without a redundant repaint', () => {
  assert.equal(canSkip(sharpRuntime(), ['page'], {}), true);
});

test('any pending, held, pinned or unproved page keeps the repaint wake', () => {
  const changed = [
    runtime => runtime.atomicGeneration.hasBarrier = () => true,
    runtime => runtime.atomicHoldHandles.set('hold', {}),
    runtime => runtime.pendingCommits.add(Promise.resolve()),
    runtime => runtime.pendingObjectEdits.set('edit', {}),
    runtime => runtime.gestureCommits.set('gesture', {}),
    runtime => runtime.lastShownRevision.set('page:rotation-90', 6),
    runtime => runtime.atomicShownCoverageKeys.delete('page'),
    runtime => runtime.atomicOverviewViews.delete('page'),
  ];
  for (const mutate of changed) {
    const runtime = sharpRuntime();
    mutate(runtime);
    assert.equal(canSkip(runtime, ['page'], {}), false);
  }
  assert.equal(canSkip(sharpRuntime(), ['page'], { compositionPinRevisions: { page: 6 } }), false);
  assert.equal(canSkip(sharpRuntime(), ['page', 'other'], {}), false);
});
