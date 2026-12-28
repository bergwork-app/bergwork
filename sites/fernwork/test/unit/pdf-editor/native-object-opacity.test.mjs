import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nativeObjectOpacityInversePayload,
  normalizeNativeObjectOpacityPayload,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-object-opacity.js';

test('scalar opacity intentionally normalizes to both exact native channels', () => {
  assert.deepEqual(normalizeNativeObjectOpacityPayload({ opacity: 0.7 }), {
    fill: 0.7,
    stroke: 0.7,
  });
  assert.deepEqual(normalizeNativeObjectOpacityPayload({ opacity: 0, strokeWidth: 3 }), {
    fill: 0,
    stroke: 0,
  });
  assert.deepEqual(normalizeNativeObjectOpacityPayload({ opacity: 1, fillColor: '#123456' }), {
    fill: 1,
    stroke: 1,
  });
});

test('channel payload preserves distinct exact float values and permits other properties', () => {
  const lower = Math.fround(0.7);
  const upper = Math.fround(lower + 2 ** -23);
  assert.notEqual(lower, upper);
  assert.deepEqual(normalizeNativeObjectOpacityPayload({
    opacityChannels: { fill: lower, stroke: upper },
    active: true,
    pathSegments: [],
  }), { fill: lower, stroke: upper });
});

test('payload without an opacity edit normalizes to null', () => {
  assert.equal(normalizeNativeObjectOpacityPayload(null), null);
  assert.equal(normalizeNativeObjectOpacityPayload(undefined), null);
  assert.equal(normalizeNativeObjectOpacityPayload({}), null);
  assert.equal(normalizeNativeObjectOpacityPayload({ strokeWidth: 2 }), null);
});

test('simultaneous scalar and channel payload is rejected', () => {
  assert.throws(() => normalizeNativeObjectOpacityPayload({
    opacity: 0.5,
    opacityChannels: { fill: 0.4, stroke: 0.6 },
  }), /cannot contain both/u);
});

test('channel pair requires exactly own fill and stroke keys', () => {
  for (const opacityChannels of [
    null,
    [],
    0.5,
    {},
    { fill: 0.4 },
    { stroke: 0.6 },
    { fill: 0.4, stroke: 0.6, alpha: 0.5 },
  ]) {
    assert.throws(() => normalizeNativeObjectOpacityPayload({ opacityChannels }), /opacityChannels/u);
  }
});

test('all opacity values require primitive finite numbers in the closed unit interval', () => {
  const invalid = [-0.001, 1.001, NaN, Infinity, -Infinity, '0.5', null, undefined, new Number(0.5)];
  for (const value of invalid) {
    assert.throws(() => normalizeNativeObjectOpacityPayload({ opacity: value }), /finite number/u);
    assert.throws(() => normalizeNativeObjectOpacityPayload({
      opacityChannels: { fill: value, stroke: 0.5 },
    }), /finite number/u);
    assert.throws(() => normalizeNativeObjectOpacityPayload({
      opacityChannels: { fill: 0.5, stroke: value },
    }), /finite number/u);
  }
});

test('non-object payloads are rejected rather than treated as absence', () => {
  for (const payload of [0, 1, false, true, 'opacity', []]) {
    assert.throws(() => normalizeNativeObjectOpacityPayload(payload), /must be an object/u);
  }
});

test('inverse uses exact descriptor channels and never scalar opacity fallback', () => {
  assert.deepEqual(nativeObjectOpacityInversePayload({
    fillOpacity: Math.fround(0.4),
    strokeOpacity: Math.fround(0.8),
    opacity: 0.4,
  }), {
    opacityChannels: {
      fill: Math.fround(0.4),
      stroke: Math.fround(0.8),
    },
  });
  assert.throws(() => nativeObjectOpacityInversePayload({ opacity: 0.4 }), /fillOpacity/u);
  assert.throws(() => nativeObjectOpacityInversePayload({ fillOpacity: 0.4, opacity: 0.4 }), /strokeOpacity/u);
});

test('inverse descriptor and channel values are validated strictly', () => {
  for (const descriptor of [null, undefined, [], 4, 'descriptor']) {
    assert.throws(() => nativeObjectOpacityInversePayload(descriptor), /descriptor/u);
  }
  for (const value of [-1, 2, NaN, Infinity, '0.5', null]) {
    assert.throws(() => nativeObjectOpacityInversePayload({ fillOpacity: value, strokeOpacity: 0.5 }), /fillOpacity/u);
    assert.throws(() => nativeObjectOpacityInversePayload({ fillOpacity: 0.5, strokeOpacity: value }), /strokeOpacity/u);
  }
});
