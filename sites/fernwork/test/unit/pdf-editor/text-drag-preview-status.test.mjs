import assert from 'node:assert/strict';
import test from 'node:test';
import { textDragPreviewStatus } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-drag-preview-status.js';

const outline = 'Complex PDF appearance is shown as an outline while moving.';
const base = () => ({ armed: true, compositionTarget: { targetKind: 'form' },
  appearance: { previewKind: 'outline' }, edit: { pageId: 'a' }, latest: { pageId: 'a' } });

test('an unresolved native lease does not announce a determined outline', () => {
  const drag = { ...base(), compositionLease: { cancelled: false } };
  assert.equal(textDragPreviewStatus(drag, outline), '');
  drag.compositionOutcome = { previewKind: 'outline', reason: 'unproven-annotation-appearance' };
  assert.equal(textDragPreviewStatus(drag, outline), outline);
});

test('prepared native ink clears stale legacy outline status on each update', () => {
  const drag = { ...base(), compositionLease: { cancelled: false },
    compositionOutcome: { previewKind: 'raster' }, compositionOverlay: { previewKind: 'raster' },
    compositionDestinationPrepared: true };
  assert.equal(textDragPreviewStatus(drag, outline), '');
  drag.compositionDestinationPrepared = false;
  assert.equal(textDragPreviewStatus(drag, outline), outline);
  drag.compositionDestinationPrepared = true;
  assert.equal(textDragPreviewStatus(drag, outline), '');
});

test('cold cross-page drag announces destination outline while a prepared source remains separate', () => {
  const drag = { ...base(), compositionOverlay: {}, compositionDestinationPrepared: false,
    compositionCrossPageCold: false, latest: { pageId: 'b' } };
  assert.equal(textDragPreviewStatus(drag, outline),
    'Text crossing pages is shown as an outline while moving.');
  drag.compositionCrossPageCold = true;
  assert.equal(textDragPreviewStatus(drag, outline),
    'Text crossing pages is shown as an outline while moving.');
});

test('move-shaped text without edit still recognizes a cross-page destination', () => {
  const drag = { ...base(), edit: undefined, pageId: 'a', item: { pageId: 'a' },
    latest: { pageId: 'b' }, compositionOverlay: { previewKind: 'raster' },
    compositionDestinationPrepared: false };
  assert.equal(textDragPreviewStatus(drag, outline),
    'Text crossing pages is shown as an outline while moving.');
});

test('transferred prepared outline retains its determined reason while a raster transfer is quiet', () => {
  const drag = { ...base(), compositionOverlay: { previewKind: 'outline' },
    compositionDestinationPrepared: true,
    compositionOutcome: { previewKind: 'outline', reason: 'unproven-upper-paint' } };
  assert.equal(textDragPreviewStatus(drag, outline),
    'Overlapping PDF layers are shown as an outline while moving.');
  drag.compositionOverlay = { previewKind: 'raster' };
  drag.compositionOutcome = { previewKind: 'raster' };
  assert.equal(textDragPreviewStatus(drag, outline), '');
});

test('an unresolved transferred hold stays quiet until a fallback is determined', () => {
  const drag = { ...base(), pendingHeldComposition: {} };
  assert.equal(textDragPreviewStatus(drag, outline), '');
  drag.compositionTransferDenied = true;
  assert.equal(textDragPreviewStatus(drag, outline), outline);
});

test('a determined upper-paint fallback names the overlap instead of generic appearance', () => {
  const drag = { ...base(), compositionOutcome: {
    previewKind: 'outline', reason: 'unproven-upper-paint',
  } };
  assert.equal(textDragPreviewStatus(drag, outline),
    'Overlapping PDF layers are shown as an outline while moving.');
});

test('non-native resize preserves its independent reflow status', () => {
  const drag = { ...base(), handle: 'e' };
  assert.equal(textDragPreviewStatus(drag, 'Exact reflow is shown after release.'),
    'Exact reflow is shown after release.');
  drag.armed = false;
  assert.equal(textDragPreviewStatus(drag, outline), '');
});

test('a non-live frame-only drag has no native composition announcement', () => {
  const drag = { armed: true, appearance: {
    nativeTextFrameDragPreview: true, previewKind: 'outline', reason: 'dom-frame-only',
  } };
  assert.equal(textDragPreviewStatus(drag, ''), '');
});
