import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNativeTextOpacityMutationTargetCount, nativeTextOpacityPropertyChange, projectedNativeTextOpacity } from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-text-opacity.js';

test('native text opacity produces exact forward and inverse semantic payloads', () => {
  assert.deepEqual(nativeTextOpacityPropertyChange({
    previousDescriptor: { fillOpacity: 0.4, strokeOpacity: 0.8, opacity: 0.4 },
    nextOpacity: 0.7,
    gestureReason: 'text-opacity',
    logicalObjectCount: 1,
    beforeLocator: { sourceText: 'NATIVE FREE TEXT', sourceX: 10 },
    afterLocator: { sourceText: 'NATIVE FREE TEXT', sourceX: 20 },
  }), {
    payload: { opacity: 0.7, sourceText: 'NATIVE FREE TEXT', sourceX: 10 },
    inversePayload: { sourceText: 'NATIVE FREE TEXT', sourceX: 20, opacityChannels: { fill: 0.4, stroke: 0.8 } },
  });
});

test('native text opacity scales a logical group relatively and retains an exact per-member inverse', () => {
  const change = nativeTextOpacityPropertyChange({
    previousDescriptor: {
      logicalTextMemberOpacityChannels: [
        { memberIndex: 0, locator: { objectIndex: 2 }, opacityChannels: { fill: 0.4, stroke: 0.8 } },
        { memberIndex: 1, locator: { objectIndex: 3 }, opacityChannels: { fill: 0.2, stroke: 0.5 } },
      ],
    },
    nextOpacity: 0.2,
    gestureReason: 'text-opacity',
    logicalObjectCount: 2,
  });
  assert.deepEqual(change.inversePayload, { memberOpacityChannels: [
      { memberIndex: 0, locator: { objectIndex: 2 }, opacityChannels: { fill: 0.4, stroke: 0.8 } },
      { memberIndex: 1, locator: { objectIndex: 3 }, opacityChannels: { fill: 0.2, stroke: 0.5 } },
    ] });
  assert.deepEqual(change.payload.memberOpacityChannels.map(member => member.memberIndex), [0, 1]);
  assert.deepEqual(change.payload.memberOpacityChannels.map(member => member.locator.objectIndex), [2, 3]);
  const scaled = change.payload.memberOpacityChannels.map(member => member.opacityChannels);
  assert.ok(Math.abs(scaled[0].fill - 0.2) < 1e-12);
  assert.ok(Math.abs(scaled[0].stroke - 0.4) < 1e-12);
  assert.ok(Math.abs(scaled[1].fill - 0.1) < 1e-12);
  assert.equal(scaled[1].stroke, 0.25);
});

test('a zero-alpha logical group sets every channel to the requested reference alpha', () => {
  const change = nativeTextOpacityPropertyChange({
    previousDescriptor: { logicalTextMemberOpacityChannels: [
      { locator: { objectIndex: 2 }, opacityChannels: { fill: 0, stroke: 0 } },
      { locator: { objectIndex: 3 }, opacityChannels: { fill: 0, stroke: 0 } },
    ] },
    nextOpacity: 0.35,
    gestureReason: 'text-opacity',
    logicalObjectCount: 2,
  });
  assert.deepEqual(change.payload.memberOpacityChannels.map(member => member.opacityChannels), [
    { fill: 0.35, stroke: 0.35 }, { fill: 0.35, stroke: 0.35 },
  ]);
});

test('native text opacity is a no-op only when both native channels equal the request', () => {
  assert.equal(nativeTextOpacityPropertyChange({
    previousDescriptor: { fillOpacity: 0.7, strokeOpacity: 0.7 },
    nextOpacity: 0.7,
    gestureReason: 'text-opacity',
  }), null);
  assert.deepEqual(nativeTextOpacityPropertyChange({
    previousDescriptor: { fillOpacity: 0.7, strokeOpacity: 0.4 },
    nextOpacity: 0.7,
    gestureReason: 'text-opacity',
  }), {
    payload: { opacity: 0.7 },
    inversePayload: { opacityChannels: { fill: 0.7, stroke: 0.4 } },
  });
});

test('native text opacity refuses an inverse without both authoritative channels', () => {
  assert.throws(() => nativeTextOpacityPropertyChange({
    previousDescriptor: { opacity: 0.4, fillColor: { a: 102 } },
    nextOpacity: 0.7,
    gestureReason: 'text-opacity',
  }), /fillOpacity/u);
});

test('worker-side native match cardinality accepts bounded logical groups', () => {
  assert.doesNotThrow(() => assertNativeTextOpacityMutationTargetCount(1));
  assert.doesNotThrow(() => assertNativeTextOpacityMutationTargetCount(4));
  assert.throws(() => assertNativeTextOpacityMutationTargetCount(undefined), /bounded/u);
  assert.throws(() => assertNativeTextOpacityMutationTargetCount(257), /bounded/u);
});

test('native text projection retains PDFium fill alpha until an edit overrides it', () => {
  assert.equal(projectedNativeTextOpacity(null, { fillColor: { r: 0, g: 102, b: 204, a: 102 } }), 0.4);
  assert.equal(projectedNativeTextOpacity({ opacity: 0.7 }, { fillOpacity: 0.4, opacity: 0.4 }), 0.7);
  assert.equal(projectedNativeTextOpacity({ opacityChannels: { fill: 0.25, stroke: 0.8 } }, { fillOpacity: 0.4 }), 0.25);
  assert.equal(projectedNativeTextOpacity(null, { fillOpacity: 0.25, opacity: 0.4 }), 0.25);
  assert.equal(projectedNativeTextOpacity({ opacity: null }, { fillOpacity: 0.25 }), 0.25);
  assert.equal(projectedNativeTextOpacity(null, {
    logicalTextMemberOpacityChannels: [],
    fillOpacity: 0.4,
  }), 0.4);
  assert.equal(projectedNativeTextOpacity(null, { logicalTextMemberOpacityChannels: [
    { locator: {}, opacityChannels: { fill: 0.25, stroke: 0.8 } },
    { locator: {}, opacityChannels: { fill: 0.6, stroke: 0.1 } },
  ] }), 0.6);
});
