import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeTextOpacityPropertyChange } from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-text-opacity.js';

const descriptor = { fillOpacity:.4, strokeOpacity:.8, opacityChannelsSupported:true };

test('non-opacity text gestures never flatten inherited split alpha channels', () => {
  for (const gestureReason of ['text-move','text-resize','text-rotation','text-style',undefined]) {
    assert.equal(nativeTextOpacityPropertyChange({ previousDescriptor:descriptor, nextOpacity:.4, gestureReason }), null);
  }
});

test('explicit text opacity emits scalar forward and exact channel inverse', () => {
  assert.deepEqual(nativeTextOpacityPropertyChange({
    previousDescriptor:descriptor,
    nextOpacity:.6,
    gestureReason:'text-opacity',
    beforeLocator:{objectIndex:2},
    afterLocator:{objectIndex:3},
  }), {
    payload:{objectIndex:2,opacity:.6},
    inversePayload:{objectIndex:3,opacityChannels:{fill:.4,stroke:.8}},
  });
});
