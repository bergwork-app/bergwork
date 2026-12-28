import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearZoomInteractionTransform,
  recordZoomAnchorScroll,
  rebaseZoomInteractionAfterScroll,
  syncZoomAnchorBeforeCommit,
  syncZoomAnchorToViewportScroll,
  zoomInteractionTransform,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/zoom-transaction.js';
import { ZoomCommitSnapshot } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/zoom-commit-snapshot.js';

const projectedAnchor = (state, localX, localY) => ({
  x: state.baseLeft + state.translateX + localX * state.scale,
  y: state.baseTop + state.translateY + localY * state.scale,
});

test('successive compositor zoom steps retain the pointer anchor exactly', () => {
  const base = { baseLeft: -720, baseTop: -360 };
  const local = { x: 1180.25, y: 712.75 };
  let state = { ...base, scale: 1, translateX: 0, translateY: 0 };
  for (const [nextScale, targetClientX, targetClientY] of [
    [1.2, 460, 352],
    [1.55, 472, 348],
    [2.94, 488, 360],
  ]) {
    const currentAnchor = projectedAnchor(state, local.x, local.y);
    state = {
      ...base,
      ...zoomInteractionTransform({
        ...state,
        currentScale: state.scale,
        anchorClientX: currentAnchor.x,
        anchorClientY: currentAnchor.y,
        nextScale,
        targetClientX,
        targetClientY,
      }),
    };
    const actual = projectedAnchor(state, local.x, local.y);
    assert.ok(Math.abs(actual.x - targetClientX) < 1e-9);
    assert.ok(Math.abs(actual.y - targetClientY) < 1e-9);
  }
});

test('clearing a zoom transaction restores the page stack inline styles', () => {
  const attributes = new Set(['data-zoom-interaction']);
  const stack = {
    style: { transform: 'draft', transformOrigin: '0 0', willChange: 'transform' },
    removeAttribute(name) { attributes.delete(name); },
  };
  clearZoomInteractionTransform({
    stack,
    previousTransform: 'rotate(1deg)',
    previousTransformOrigin: 'center',
    previousWillChange: 'opacity',
  });
  assert.deepEqual(stack.style, {
    transform: 'rotate(1deg)',
    transformOrigin: 'center',
    willChange: 'opacity',
  });
  assert.equal(attributes.has('data-zoom-interaction'), false);
});

test('scrolling during a zoom transaction makes the newly visible page the settle anchor', () => {
  const interaction = {
    scale: 1.25,
    translateX: -40,
    translateY: -90,
    baseLeft: 120,
    baseTop: 80,
    pageIndex: 0,
    pageOffsetX: 16,
    pageOffsetY: 16,
    anchor: { kind: 'page', pageIndex: 0, pageX: 100, pageY: 200, x: 400, y: 300 },
  };

  rebaseZoomInteractionAfterScroll(interaction, {
    stackRect: { left: -240, top: -1160 },
    sheetRect: { left: -220, top: 180 },
    pageAnchor: { kind: 'page', pageIndex: 1, pageX: 300, pageY: 240 },
    x: 400,
    y: 300,
  });

  assert.deepEqual(interaction.anchor, {
    kind: 'page', pageIndex: 1, pageX: 300, pageY: 240, x: 400, y: 300,
  });
  assert.equal(interaction.pageIndex, 1);
  assert.equal(interaction.baseLeft, -200);
  assert.equal(interaction.baseTop, -1070);
  assert.equal(interaction.pageOffsetX, 16);
  assert.equal(interaction.pageOffsetY, 1072);
});

test('zoom anchor sync rebases one unobserved scroll and ignores its own settled scroll', () => {
  const viewport = { scrollLeft: 0, scrollTop: 749 };
  const interaction = { anchor: { pageIndex: 0 } };
  recordZoomAnchorScroll(interaction, viewport);
  let rebases = 0;
  const rebase = () => {
    rebases += 1;
    interaction.anchor = { pageIndex: 1 };
    return true;
  };
  assert.equal(syncZoomAnchorToViewportScroll(interaction, viewport, rebase), false);
  viewport.scrollTop = 1888;
  assert.equal(syncZoomAnchorToViewportScroll(interaction, viewport, rebase), true);
  assert.deepEqual(interaction.anchor, { pageIndex: 1 });
  assert.equal(syncZoomAnchorToViewportScroll(interaction, viewport, rebase), false);
  assert.equal(rebases, 1);
  viewport.scrollTop = 1915;
  recordZoomAnchorScroll(interaction, viewport); // Layout effect applied this scroll itself.
  assert.equal(syncZoomAnchorToViewportScroll(interaction, viewport, rebase), false);
  assert.equal(rebases, 1);
});

test('zoom anchor sync does not consume a scroll when the visible page cannot be rebased yet', () => {
  const viewport = { scrollLeft: 0, scrollTop: 100 };
  const interaction = {};
  recordZoomAnchorScroll(interaction, viewport);
  viewport.scrollTop = 900;
  assert.equal(syncZoomAnchorToViewportScroll(interaction, viewport, () => false), false);
  assert.equal(interaction.observedScrollTop, 100);
  assert.equal(syncZoomAnchorToViewportScroll(interaction, viewport, () => true), true);
  assert.equal(interaction.observedScrollTop, 900);
});

test('before-mutation zoom snapshot only rebases a changed-scroll zoom commit', () => {
  const viewport = { scrollLeft: 0, scrollTop: 749 };
  const interaction = { anchor: { pageIndex: 0 } };
  recordZoomAnchorScroll(interaction, viewport);
  let rebases = 0;
  const rebase = () => { rebases += 1; interaction.anchor = { pageIndex: 1 }; return true; };
  viewport.scrollTop = 1888;
  assert.equal(syncZoomAnchorBeforeCommit(1, 1, interaction, viewport, rebase), false);
  assert.equal(rebases, 0);
  assert.equal(syncZoomAnchorBeforeCommit(1, 1.2, interaction, viewport, rebase), true);
  assert.deepEqual(interaction.anchor, { pageIndex: 1 });
  assert.equal(syncZoomAnchorBeforeCommit(1, 1.2, interaction, viewport, rebase), false);
  assert.equal(rebases, 1);
});

test('the actual before-mutation component invokes only the state-free changed-zoom callback', () => {
  const calls = [];
  const snapshot = new ZoomCommitSnapshot({ zoom: 1, onBeforeZoomCommit: (...args) => calls.push(args) });
  snapshot.setState = () => { throw new Error('before-mutation hook must not set state'); };
  snapshot.props = { zoom: 1, onBeforeZoomCommit: (...args) => calls.push(args) };
  assert.equal(snapshot.getSnapshotBeforeUpdate({ zoom: 1 }), null);
  snapshot.props = { zoom: 1.2, onBeforeZoomCommit: (...args) => calls.push(args) };
  assert.equal(snapshot.getSnapshotBeforeUpdate({ zoom: 1 }), null);
  assert.deepEqual(calls, [[1, 1.2]]);
  assert.equal(snapshot.render(), null);
});
