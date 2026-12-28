import assert from 'node:assert/strict';
import test from 'node:test';

import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import {
  alphaToMaskRgba,
  backgroundProgress,
} from '../../vendor/build/src/background-removal-core.js';

// The models module takes its list and its maths from the image editor (TypeScript), so bundle it as the page does.
const bundled = await build({
  entryPoints: [new URL('../../vendor/build/src/background-removal-models.js', import.meta.url).pathname],
  bundle: true, format: 'esm', write: false, define: { 'import.meta.env.BASE_URL': '"../image-pro/"' },
});
const { backgroundModel, modelAlpha, modelInput } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`);

test('the fast model comes from this site, the best one from our server with Hugging Face as a fallback', () => {
  const fast = backgroundModel('fast', undefined);
  assert.equal(fast.id, 'u2netp');
  assert.deepEqual(fast.urls, ['../image-pro/models/u2netp.onnx']);
  assert.ok(fast.byteLength < 5_000_000);

  const best = backgroundModel('best', undefined);
  assert.equal(best.id, 'birefnet-lite');
  assert.deepEqual(best.urls.map((url) => new URL(url).host), ['updates.bergwork.app', 'huggingface.co']);
  assert.match(best.urls[1], /\/resolve\/[0-9a-f]{40}\//); // pinned, never a moving branch
  for (const model of [fast, best]) assert.match(model.sha256, /^[0-9a-f]{64}$/);
  assert.throws(() => backgroundModel('unknown', undefined), /Unknown/);
});

test('an override replaces only the given fields of the given quality', () => {
  const overrides = { fast: { byteLength: 5 } };
  assert.equal(backgroundModel('fast', overrides).byteLength, 5);
  assert.equal(backgroundModel('fast', overrides).inputSize, 320);
  assert.equal(backgroundModel('best', overrides).byteLength, backgroundModel('best', undefined).byteLength);
});

test('each quality gets its own input size and output scale', () => {
  for (const quality of ['fast', 'best']) {
    const model = backgroundModel(quality, undefined);
    const pixels = model.inputSize ** 2;
    const input = modelInput(model, new Uint8Array(pixels * 4).fill(255));
    assert.equal(input.length, pixels * 3);
    assert.ok(Math.abs(input[0] - (1 - 0.485) / 0.229) < 1e-5);

    const output = new Float32Array(pixels).fill(quality === 'best' ? -20 : 0); // logits or probabilities
    output[0] = quality === 'best' ? 20 : 0.9;
    const alpha = modelAlpha(model, output);
    assert.equal(alpha.length, pixels);
    assert.equal(alpha[0], 255);
    assert.equal(alpha[1], 0);
    assert.throws(() => modelAlpha(model, new Float32Array(pixels).fill(0.4)), /No foreground/);
    assert.throws(() => modelAlpha(model, new Float32Array(pixels).fill(Number.NaN)), /No foreground/);
  }
});

test('alphaToMaskRgba only fills the alpha channel', () => {
  const rgba = alphaToMaskRgba(new Uint8ClampedArray([0, 200]));
  assert.deepEqual(Array.from(rgba), [0, 0, 0, 0, 0, 0, 0, 200]);
});

test('progress phases map to increasing bar values with the previous wording', () => {
  const phases = [
    backgroundProgress('start'),
    backgroundProgress('engine'),
    backgroundProgress('model', 0.5, { total: 199_681_624 }),
    backgroundProgress('session'),
    backgroundProgress('inference'),
    backgroundProgress('compose'),
  ];
  for (let i = 1; i < phases.length; i += 1) assert.ok(phases[i].value > phases[i - 1].value);
  assert.equal(phases[0].label, 'Loading background removal module...');
  assert.equal(phases[1].label, 'Loading background engine...');
  assert.equal(phases[2].label, 'Downloading background model 50% of 200 MB');
  assert.equal(phases[4].label, 'Removing background...');
  assert.equal(backgroundProgress('model-cached').label, 'Using cached background model');
  assert.ok(phases.every((p) => p.value >= 0 && p.value < 0.98));
});
