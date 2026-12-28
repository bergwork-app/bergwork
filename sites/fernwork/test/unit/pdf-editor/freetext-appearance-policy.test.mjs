import test from 'node:test';
import assert from 'node:assert/strict';
import {
  annotationRotationPayload,
  classifyFreeTextAppearanceMutation,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/freetext-appearance-policy.js';

const previousBounds = { left: 72, bottom: 600, right: 312, top: 660 };

test('annotation drops omit object rotation in forward and inverse payloads', () => {
  for (const nativeRotation of [0, 45.5]) {
    const current = nativeRotation * Math.PI / 180;
    assert.deepEqual(annotationRotationPayload(current, { gestureReason: 'annotation-drop' }), {});
    assert.deepEqual(annotationRotationPayload(current, {
      gestureReason: 'annotation-drop', previousAngle: current, inverse: true,
    }), {});
  }
});

test('explicit annotation rotation retains typed forward and inverse angles', () => {
  assert.deepEqual(annotationRotationPayload(Math.PI / 2, {
    gestureReason: 'annotation-rotate-handle',
  }), { rotation: 90 });
  assert.deepEqual(annotationRotationPayload(Math.PI / 2, {
    gestureReason: 'annotation-rotate-handle', previousAngle: 45.5 * Math.PI / 180, inverse: true,
  }), { rotation: 45.5 });
});

test('preserves a same-size FreeText translation without rebuilding AP', () => {
  assert.deepEqual(classifyFreeTextAppearanceMutation({
    previousBounds,
    nextBounds: { left: 108, bottom: 576, right: 348, top: 636 },
  }), { action: 'preserve', reason: 'translation' });
});

test('routes an opacity-only custom AP update through the preserving wrapper', () => {
  assert.deepEqual(classifyFreeTextAppearanceMutation({
    previousBounds,
    nextBounds: previousBounds,
    opacityChanged: true,
  }), { action: 'preserve-opacity', reason: 'opaque-appearance-wrapper' });
});

test('rejects complex FreeText text, style, rotation and resize before mutation', () => {
  for (const mutation of [
    { contentsChanged: true },
    { styleChanged: true },
    { rotationChanged: true },
    { nextBounds: { ...previousBounds, right: 340 } },
  ]) {
    assert.deepEqual(classifyFreeTextAppearanceMutation({
      previousBounds,
      nextBounds: previousBounds,
      ...mutation,
    }), { action: 'reject', reason: 'complex-appearance' });
  }
});

test('allows the same edits for a proven simple reconstructible Base-14 appearance', () => {
  assert.deepEqual(classifyFreeTextAppearanceMutation({
    previousBounds,
    nextBounds: { ...previousBounds, right: 340 },
    contentsChanged: true,
    simpleReconstructibleAppearance: true,
  }), { action: 'regenerate', reason: 'simple-appearance' });
});

test('regenerates opacity for a proven simple appearance instead of relying on ineffective annotation CA', () => {
  assert.deepEqual(classifyFreeTextAppearanceMutation({
    previousBounds,
    nextBounds: previousBounds,
    opacityChanged: true,
    simpleReconstructibleAppearance: true,
  }), { action: 'regenerate', reason: 'simple-appearance' });
});

test('rejects imported AP regeneration when no trusted writer provenance exists', () => {
  assert.deepEqual(classifyFreeTextAppearanceMutation({
    previousBounds,
    nextBounds: { ...previousBounds, right: 340 },
    simpleReconstructibleAppearance: false,
  }), { action: 'reject', reason: 'complex-appearance' });
});

test('undoing the first turn of an annotation turns it back to zero', () => {
  assert.deepEqual(annotationRotationPayload(Math.PI / 2, {
    gestureReason: 'annotation-rotate-handle', inverse: true,
  }), { rotation: 0 });
  assert.deepEqual(annotationRotationPayload(0, { gestureReason: 'annotation-rotate-handle', inverse: true }), {});
});
