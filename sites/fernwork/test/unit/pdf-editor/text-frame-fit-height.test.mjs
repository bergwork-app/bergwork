import assert from 'node:assert/strict';
import test from 'node:test';
import { fittedTextFrameHeight } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-fit-height.js';

test('offers the verified native content height without changing frame policy', () => {
  const item = { textFrame: false, block: { height: 20, contentHeight: 20 } };
  const descriptor = {
    textFrame: true,
    fontSize: 18,
    block: { height: 20, contentHeight: 67.5, overflow: 'clip', fontSize: 18 },
  };
  assert.equal(fittedTextFrameHeight(item, descriptor), 67.5);
  assert.equal(descriptor.fontSize, 18);
  assert.equal(descriptor.block.overflow, 'clip');
});

test('keeps manual height when content fits or native metadata is unavailable', () => {
  assert.equal(fittedTextFrameHeight({
    textFrame: true,
    block: { height: 42, contentHeight: 42, overflow: 'visible' },
  }), null);
  assert.equal(fittedTextFrameHeight({
    textFrame: true,
    block: { height: 42, contentHeight: Number.NaN },
  }), null);
  assert.equal(fittedTextFrameHeight({
    textFrame: false,
    block: { height: 20, contentHeight: 80 },
  }), null);
});

test('prefers the latest verified descriptor over stale projected metadata', () => {
  assert.equal(fittedTextFrameHeight(
    { textFrame: true, block: { height: 20, contentHeight: 40 } },
    { textFrame: true, block: { height: 30, contentHeight: 90 } },
  ), 90);
});
