import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const dir = process.env.FERNWORK_GENAI_MODEL_DIR ?? '/tmp/fernwork-genai-models';

for (const scale of [2, 4]) test(`Real-ESRGAN ${scale}× dispatches both probe and tile on WebGPU`, async ({ page }) => {
  const model = `${dir}/RealESRGAN_x${scale}plus.onnx`;
  test.skip(!existsSync(model) && !process.env.FERNWORK_REQUIRE_WEBGPU, 'Requires the optional Real-ESRGAN fixture.');
  expect(existsSync(model)).toBe(true);
  await page.goto('/?harness=ui');
  await page.setContent('<input type="file">');
  await page.locator('input').setInputFiles(model);
  // The worker needs an HTTP base URL to load the WASM assets served by Vite.
  await page.route('**/count-upscale.js', route => route.fulfill({
    contentType: 'application/javascript', headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' },
    body: `
      let calls = 0;
      const dispatch = GPUComputePassEncoder.prototype.dispatchWorkgroups;
      GPUComputePassEncoder.prototype.dispatchWorkgroups = function(...args) {
        calls++;
        return dispatch.apply(this, args);
      };
      const send = self.postMessage.bind(self);
      self.postMessage = data => {
        send({ calls, ok: data === true || data instanceof Float32Array });
        calls = 0;
      };
      await import('/src/workers/upscaleGpuWorker.ts');
      send('ready');
    `,
  }));
  const calls = await page.evaluate(async scale => {
    const modelUrl = URL.createObjectURL(document.querySelector('input')!.files![0]!);
    const worker = new Worker('/count-upscale.js', { type: 'module' });
    const read = () => new Promise<{ calls: number; ok: boolean }>((resolve, reject) => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => reject(new Error(event.message));
    });
    try {
      await read();
      worker.postMessage({ modelUrl, scale });
      const probe = await read();
      if (!probe.ok) throw new Error('The WebGPU probe failed.');
      worker.postMessage({ input: new Float32Array(3 * 64 * 64).fill(0.5), width: 64, height: 64 });
      const tile = await read();
      return [probe.calls, tile.ok ? tile.calls : 0];
    } finally { worker.terminate(); URL.revokeObjectURL(modelUrl); }
  }, scale);
  expect(calls[0]).toBeGreaterThan(0);
  expect(calls[1]).toBeGreaterThan(0);
});
