import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PageEpochRegistry,
  RebindStatus,
  createObjectFingerprint,
  rebindStableObject,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/bindings.js';
import {
  serializeRasterKey,
  shouldAcceptRaster,
} from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/revisions.js';

function fingerprint(overrides = {}) {
  return createObjectFingerprint({
    kind: 'image',
    matrix: [1, 0, 0, 1, 10, 20],
    bounds: [10, 20, 110, 220],
    contentHash: 'image-hash',
    resourceHashes: ['resource-hash'],
    formPath: [],
    ...overrides,
  });
}

test('rebind returns an explicit ambiguity for identical twins', () => {
  const expected = fingerprint();
  const result = rebindStableObject(expected, [
    { locator: 'object-1', fingerprint: fingerprint() },
    { locator: 'object-2', fingerprint: fingerprint() },
  ]);
  assert.equal(result.status, RebindStatus.AMBIGUOUS);
  assert.equal(result.locator, null);
  assert.deepEqual(result.candidates, ['object-1', 'object-2']);
});

test('projected text-frame twins fail closed instead of guessing by hidden child text', () => {
  const projectedFrame = text => ({
    locator: text,
    fingerprint: fingerprint({
      kind: 'text',
      matrix: [1, 0, 0, 1, 40, 60],
      bounds: [40, 60, 160, 120],
      // Text-frame fingerprints intentionally use stable Form structure; two
      // overlapping frames can therefore collide after projection.
      contentHash: 'same-text-frame-structure',
      resourceHashes: [],
    }),
  });
  const result = rebindStableObject(projectedFrame('FIRST').fingerprint, [
    projectedFrame('FIRST'),
    projectedFrame('SECOND'),
  ]);
  assert.equal(result.status, RebindStatus.AMBIGUOUS);
  assert.equal(result.locator, null);
  assert.deepEqual(result.candidates, ['FIRST', 'SECOND']);
});

test('rebind selects one uniquely closest compatible object', () => {
  const result = rebindStableObject(fingerprint(), [
    {
      locator: 'near',
      fingerprint: fingerprint({ matrix: [1, 0, 0, 1, 10.01, 20] }),
    },
    {
      locator: 'far',
      fingerprint: fingerprint({ matrix: [1, 0, 0, 1, 10.2, 20] }),
    },
  ]);
  assert.equal(result.status, RebindStatus.BOUND);
  assert.equal(result.locator, 'near');
});

test('page epochs invalidate stale live locators', () => {
  const epochs = new PageEpochRegistry();
  assert.equal(epochs.current('page-1'), 0);
  assert.equal(epochs.isCurrent('page-1', 0), true);
  assert.equal(epochs.invalidate('page-1'), 1);
  assert.equal(epochs.isCurrent('page-1', 0), false);
  assert.equal(epochs.isCurrent('page-1', 1), true);
});

test('stale raster results never replace newer or requested revisions', () => {
  assert.equal(
    shouldAcceptRaster({
      lastShownRevision: 4,
      requestedRevision: 5,
      resultRevision: 4,
    }),
    false,
  );
  assert.equal(
    shouldAcceptRaster({
      lastShownRevision: 4,
      requestedRevision: 5,
      resultRevision: 5,
    }),
    true,
  );
  assert.equal(
    serializeRasterKey({
      pageId: 'page-1',
      revision: 5,
      scale: 1.25,
      tile: { x: 0, y: 0, width: 512, height: 512 },
    }),
    'page-1@5:1.25:0,0,512,512',
  );
  assert.equal(
    serializeRasterKey({
      pageId: 'page-1',
      revision: 5,
      scale: 1.25,
      tile: { x: 0, y: 0, width: 512, height: 512 },
      annotationMode: 'semantic-overlays',
    }),
    'page-1@5:1.25:0,0,512,512:semantic-overlays',
  );
});
