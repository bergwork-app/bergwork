import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const definition = shell.match(
  /function mergeProgressivePageInspection\(previous, incoming\) \{[\s\S]*?\n\}/u,
)?.[0];
assert.ok(definition, 'progressive inspection merge must remain inspectable');
// The merge tags a stale batch with this code (runtime.loadNextPageInspection retries once on it).
const staleCode = shell.match(/const PROGRESSIVE_INSPECTION_STALE = [^\n]*;/u)?.[0];
assert.ok(staleCode, 'the stale batch code must remain a single declaration');
const merge = new Function(`${staleCode}\n${definition}; return mergeProgressivePageInspection;`)();

const batch = (startIndex, endIndex, nextCursor, objects) => ({
  pageId: 'page-1',
  pageEpoch: 0,
  revision: 0,
  objectCount: 7,
  objects,
  inspectionBatch: {
    progressive: true,
    startIndex,
    endIndex,
    nextCursor,
    complete: nextCursor == null,
    batchSize: 2,
    topLevelObjectCount: 7,
    loadedTopLevelObjectCount: endIndex - startIndex,
    nestedDescriptorCount: 0,
    nestedComplete: true,
  },
});

test('successive inspection batches merge without dropping prior editable identities', () => {
  const first = batch(0, 2, 2, [
    { objectId: 'p0:o0', objectIndex: 0, stableId: 'stable-0' },
    { objectId: 'p0:o1', objectIndex: 1, stableId: 'stable-1' },
  ]);
  const merged = merge(first, batch(2, 4, 4, [
    { objectId: 'p0:o2', objectIndex: 2, stableId: 'stable-2' },
    { objectId: 'p0:o3', objectIndex: 3, stableId: 'stable-3' },
  ]));
  assert.deepEqual(merged.objects.map(object => object.stableId), [
    'stable-0', 'stable-1', 'stable-2', 'stable-3',
  ]);
  assert.equal(merged.inspectionBatch.startIndex, 0);
  assert.equal(merged.inspectionBatch.loadedTopLevelObjectCount, 4);
  assert.equal(merged.inspectionBatch.nextCursor, 4);
  assert.equal(merged.inspectionBatch.complete, false);
});

test('a new first batch replaces state and stale epochs or gaps fail closed', () => {
  const previous = batch(0, 4, 4, [{ objectId: 'old', objectIndex: 0, stableId: 'old' }]);
  const restarted = batch(0, 2, 2, [{ objectId: 'new', objectIndex: 0, stableId: 'new' }]);
  assert.equal(merge(previous, restarted), restarted);
  const newEpoch = { ...batch(2, 4, 4, [{ objectId: 'epoch', objectIndex: 2 }]), pageEpoch: 1 };
  assert.throws(() => merge(previous, newEpoch), /could not be read completely/u);
  assert.throws(() => merge(previous, batch(5, 7, null, [])), /could not be read completely/u);
});

test('shell exposes honest progressive status and an explicit load-more action', () => {
  assert.match(shell, /runtime\.loadNextPageInspection =/u);
  assert.match(shell, /recordsOriginalSourceIdentity/u);
  assert.match(shell, /priorCoverage > Number\(inspection\.inspectionBatch\?\.endIndex/u);
  assert.match(shell, /className="oo-pdf-session-notice is-actionable oo-pdf-progressive-inspection"/u);
  assert.match(shell, /The complete page remains visible and exports unchanged\./u);
  assert.match(shell, /Load more editable objects/u);
  assert.match(shell, /truncated: inspection\?\.inspectionBatch\?\.complete === false/u);
});

// ladestale (2026-12-13): a page inspected again from its first batch (after a commit, as many batches as were loaded when it
// started) while a Load more published a further batch of the same revision: the re-inspection, published last, keeps that
// batch. Another revision or page epoch replaces as before.
const keepDefinition = shell.match(
  /function keepLaterProgressiveBatches\(previous, incoming\) \{[\s\S]*?\n\}/u,
)?.[0];
assert.ok(keepDefinition, 'the re-inspection keep step must remain inspectable');
const keepLater = new Function(`${keepDefinition}; return keepLaterProgressiveBatches;`)();

test('a re-inspection of the same revision keeps the batches loaded beyond it; another revision or epoch replaces', () => {
  const loaded = { ...batch(0, 4, 4, [
    { objectId: 'p0:o0', objectIndex: 0, stableId: 'stable-0' },
    { objectId: 'p0:o1', objectIndex: 1, stableId: 'stable-1' },
    { objectId: 'p0:o2', objectIndex: 2, stableId: 'stable-2' },
    { objectId: 'p0:o3', objectIndex: 3, stableId: 'stable-3' },
  ]), revision: 1 };
  loaded.inspectionBatch.loadedTopLevelObjectCount = 4;
  const again = { ...batch(0, 2, 2, [
    { objectId: 'p0:o0', objectIndex: 0, stableId: 'stable-0', moved: true },
    { objectId: 'p0:o1', objectIndex: 1, stableId: 'stable-1' },
  ]), revision: 1 };
  const kept = keepLater(loaded, again);
  assert.deepEqual(kept.objects.map(object => object.stableId), ['stable-0', 'stable-1', 'stable-2', 'stable-3']);
  assert.equal(kept.objects[0].moved, true, 'the re-inspection describes what it covers');
  assert.equal(kept.inspectionBatch.loadedTopLevelObjectCount, 4);
  assert.equal(kept.inspectionBatch.nextCursor, 4);
  assert.equal(kept.inspectionBatch.complete, false);
  assert.equal(keepLater(loaded, { ...again, revision: 2 }).objects.length, 2, 'another revision replaces');
  assert.equal(keepLater(loaded, { ...again, pageEpoch: 1 }).objects.length, 2, 'another page epoch replaces');
  assert.equal(keepLater({ ...loaded, objects: loaded.objects.slice(0, 1),
    inspectionBatch: { ...loaded.inspectionBatch, endIndex: 1, loadedTopLevelObjectCount: 1, nextCursor: 1 } }, again), again,
    'a re-inspection covering more replaces');
});
