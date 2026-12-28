import test from 'node:test';
import assert from 'node:assert/strict';
import { describeResize, resizedFileName, targetSize } from '../../tools/js/image-resize-core.js';

test('longest side, width and height keep the aspect ratio', () => {
  assert.deepEqual(targetSize(4000, 3000, { mode: 'long-edge', value: 1920 }), { width: 1920, height: 1440 });
  assert.deepEqual(targetSize(3000, 4000, { mode: 'long-edge', value: 1920 }), { width: 1440, height: 1920 });
  assert.deepEqual(targetSize(4000, 3000, { mode: 'width', value: 1000 }), { width: 1000, height: 750 });
  assert.deepEqual(targetSize(4000, 3000, { mode: 'height', value: 600 }), { width: 800, height: 600 });
});

test('small images are not enlarged unless upscaling is allowed', () => {
  assert.deepEqual(targetSize(800, 600, { mode: 'long-edge', value: 1920 }), { width: 800, height: 600 });
  assert.deepEqual(
    targetSize(800, 600, { mode: 'long-edge', value: 1600, allowUpscale: true }),
    { width: 1600, height: 1200 },
  );
});

test('percent and fit-in-box modes', () => {
  assert.deepEqual(targetSize(4000, 3000, { mode: 'percent', value: 25 }), { width: 1000, height: 750 });
  assert.deepEqual(targetSize(4000, 3000, { mode: 'fit', boxWidth: 1920, boxHeight: 1080 }), { width: 1440, height: 1080 });
  assert.deepEqual(targetSize(1, 1, { mode: 'percent', value: 10 }), { width: 1, height: 1 });
});

test('invalid input reports a usable message', () => {
  assert.throws(() => targetSize(4000, 3000, { mode: 'long-edge', value: 0 }), /pixels/);
  assert.throws(() => targetSize(0, 3000, { mode: 'percent', value: 50 }), /unknown/);
});

test('labels and file names', () => {
  assert.equal(describeResize({ mode: 'long-edge', value: 1280 }), 'longest side 1280 px');
  assert.equal(resizedFileName('Urlaub 1.JPG', { width: 1280, height: 960 }, 'jpg'), 'Urlaub 1-1280x960.jpg');
  assert.equal(resizedFileName('', { width: 10, height: 5 }, 'png'), 'image-10x5.png');
});
