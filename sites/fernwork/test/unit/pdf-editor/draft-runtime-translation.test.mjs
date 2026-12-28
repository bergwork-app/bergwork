import test from 'node:test';
import assert from 'node:assert/strict';
import { InteractionDraftRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/draft-runtime.js';

function fakeElement(transform = 'none') {
  return {
    style: { left: '0px', top: '0px', width: '10px', height: '10px', transform, transformOrigin: '' },
    dataset: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10 }),
  };
}

test('translating a rotated element keeps its rotation in the preview', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeElement('rotate(30deg)');
  runtime.begin(1, element);
  runtime.updateTranslation(1, 12, -8);
  // Screen-space translate is applied last (leftmost), the original rotation
  // is preserved, so a rotated image no longer snaps upright mid-drag.
  assert.equal(element.style.transform, 'translate(12px, -8px) rotate(30deg)');
});

test('translating a quad-projected (matrix) element keeps its matrix', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeElement('matrix(1, 0.2, -0.2, 1, 0, 0)');
  runtime.begin(2, element);
  runtime.updateTranslation(2, 5, 5);
  assert.equal(element.style.transform, 'translate(5px, 5px) matrix(1, 0.2, -0.2, 1, 0, 0)');
});

test('translating an unrotated element is a plain translate (no regression)', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeElement('none');
  runtime.begin(3, element);
  runtime.updateTranslation(3, 7, 3);
  assert.equal(element.style.transform, 'translate(7px, 3px)');
});

test('an acknowledgement can identify the selection whose pointer draft is active', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeElement();
  element.dataset.selectionKey = 'text:page-a:txt:0';
  runtime.begin(4, element);
  assert.equal(runtime.hasActiveSelectionKey('text:page-a:txt:0'), true);
  assert.equal(runtime.hasActiveSelectionKey('text:page-a:txt:1'), false);
  runtime.end(4);
  assert.equal(runtime.hasActiveSelectionKey('text:page-a:txt:0'), false);
});
