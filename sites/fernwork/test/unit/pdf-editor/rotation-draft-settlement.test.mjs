import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { InteractionDraftRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/draft-runtime.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8')
  .replace(/\r\n/gu, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/object-rotation-handle.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');

test('an armed rotation returned to zero settles its draft on pointer release', () => {
  const componentStart = shell.indexOf('function ObjectRotationHandle(');
  const finishStart = shell.indexOf('  const finish = event => {', componentStart);
  const finishEnd = shell.indexOf('\n  const keyDown = event => {', finishStart);
  assert.ok(componentStart >= 0 && finishStart > componentStart && finishEnd > finishStart);

  const runtime = new InteractionDraftRuntime();
  const target = {
    style: { left: '10px', top: '20px', width: '24px', height: '24px',
      transform: '', transformOrigin: '' },
    dataset: {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 24, height: 24 }),
  };
  const pointerId = 88;
  runtime.begin(pointerId, target);
  runtime.updateRotation(pointerId, 1);
  runtime.updateRotation(pointerId, 0);
  assert.equal(runtime.hasUnsettledDrafts(), true);
  assert.equal(target.dataset.interactionDraft, 'active');

  const gestureRef = { current: { pointerId, target, element: {
    hasPointerCapture: () => false,
  }, active: true, delta: 0 } };
  let rotations = 0;
  // Umbau U2d3: the owner's draft of the turn (a text's rotation draft in the store) is dropped with it.
  const drafts = [];
  const finish = new Function('gestureRef', 'interactionDraftRuntime', 'onRotate', 'onDraft', 'queueMicrotask',
    `${shell.slice(finishStart, finishEnd)}; return finish;`)(
    gestureRef, runtime, () => { rotations += 1; }, (...args) => drafts.push(args), queueMicrotask,
  );
  finish({ pointerId, preventDefault() {}, stopPropagation() {} });
  assert.equal(rotations, 0);
  assert.deepEqual(drafts, [[null, 'cancel']]);
  assert.equal(gestureRef.current, null);
  assert.equal(runtime.hasUnsettledDrafts(), false);
  assert.equal(target.dataset.interactionDraft, undefined);
  assert.equal(target.style.transform, '');
});

test('an accepted turn keeps the transform the page has rendered meanwhile, else takes back its own', () => {
  const node = () => ({ style: { left: '0px', top: '0px', width: '20px', height: '20px', transform: '', transformOrigin: '' },
    dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }) });
  const [turned, line] = [node(), node()];
  const runtime = new InteractionDraftRuntime();
  runtime.begin(7, [turned, line]);
  runtime.updateGroupTransform(7, 'rotate(90deg)', { x: 40, y: 40 });
  const draft = runtime.end(7, { commit: true });
  turned.style.transform = 'rotate(1.5708rad)'; // the committed shape's own turn, rendered before the draft settles
  draft.accept();
  assert.equal(turned.style.transform, 'rotate(1.5708rad)');
  assert.equal(line.style.transform, ''); // a line turns by its ends, its box has no transform
});

test('a turned shape scaled with a selection keeps its own pivot', () => {
  const shape = { style: { left: '0px', top: '0px', width: '20px', height: '20px', transform: 'rotate(0.5rad)', transformOrigin: 'center center' },
    dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }) };
  const runtime = new InteractionDraftRuntime();
  runtime.begin(9, [shape]);
  runtime.updateGroupTransform(9, 'scale(0.8, 0.8)', { x: 200, y: 200 });
  runtime.end(9, { commit: true }).accept(); // the turn did not change, so the page renders no new transform
  assert.equal(shape.style.transform, 'rotate(0.5rad)');
  assert.equal(shape.style.transformOrigin, 'center center');
});
