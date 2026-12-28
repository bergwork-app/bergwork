import test from 'node:test';
import assert from 'node:assert/strict';
import { NATIVE_IMAGE_OPACITY_MODE, nativeImageOpacityPropertyChange, nativeImageOpacityControlValue } from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-image-opacity.js';

test('explicit image opacity uses native pairs and restores independent source channels', () => {
  const descriptor = { fillOpacity: Math.fround(.4), strokeOpacity: Math.fround(.8), opacity: .4 };
  const change = nativeImageOpacityPropertyChange({ descriptor, nextOpacity: .35, gestureReason: 'image-opacity' });
  assert.deepEqual(change.payload, { opacityChannels: { fill: .35, stroke: .35 } });
  assert.deepEqual(change.inversePayload, { opacityChannels: { fill: descriptor.fillOpacity, stroke: descriptor.strokeOpacity } });
  assert.equal(nativeImageOpacityPropertyChange({ descriptor: { fillOpacity: 0, strokeOpacity: 0 }, nextOpacity: 0, gestureReason: 'image-opacity' }), null);
});

test('move, resize, rotation and replacement never reinterpret inherited legacy opacity', () => {
  for (const gestureReason of ['image-drop', 'image-resize', 'image-rotate-handle', 'image-replace', undefined]) {
    assert.equal(nativeImageOpacityPropertyChange({ descriptor: { fillOpacity: 1, strokeOpacity: 1 }, nextOpacity: .35, gestureReason }), null);
  }
});

test('new image opacity fails closed without exact descriptor channels and validates endpoints', () => {
  for (const descriptor of [null, {}, { opacity: .4 }, { fillOpacity: .4 }]) {
    assert.throws(() => nativeImageOpacityPropertyChange({ descriptor, nextOpacity: .5, gestureReason: 'image-opacity' }));
  }
  for (const nextOpacity of [-1, 1.1, NaN, Infinity, '.4']) {
    assert.throws(() => nativeImageOpacityPropertyChange({ descriptor: { fillOpacity: 1, strokeOpacity: 1 }, nextOpacity, gestureReason: 'image-opacity' }));
  }
  for (const nextOpacity of [0, 1]) {
    assert.deepEqual(nativeImageOpacityPropertyChange({ descriptor: { fillOpacity: .4, strokeOpacity: .8 }, nextOpacity, gestureReason: 'image-opacity' }).payload,
      { opacityChannels: { fill: nextOpacity, stroke: nextOpacity } });
  }
});

test('legacy UI scalar cannot double-dim a cold baked image; explicit new drafts remain visible', () => {
  assert.equal(nativeImageOpacityControlValue({ opacity: .35 }, { fillOpacity: 1 }), 1);
  assert.equal(nativeImageOpacityControlValue({ opacity: 0 }, { fillOpacity: .4 }), .4);
  assert.equal(nativeImageOpacityControlValue({ opacity: .35, opacityMode: NATIVE_IMAGE_OPACITY_MODE }, { fillOpacity: 1 }), .35);
  assert.equal(nativeImageOpacityControlValue({ opacity: 0, opacityMode: NATIVE_IMAGE_OPACITY_MODE }, { fillOpacity: 1 }), 0);
});
