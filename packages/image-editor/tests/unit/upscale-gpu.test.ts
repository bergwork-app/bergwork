import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('onnxruntime-web/wasm');
  vi.resetModules();
});

it.each([false, true])('uses GPU tiles and retries only a failed tile after terminating the GPU worker (loss %s)', async (loss) => {
  const events: string[] = [];
  class GpuWorker {
    onmessage!: (e: { data: unknown }) => void;
    onerror!: (e: Event) => void;
    postMessage(message: { modelUrl?: string; width: number; height: number; input: Float32Array }) {
      if (message.modelUrl) {
        events.push('probe');
        this.onmessage({ data: true });
        return;
      }
      events.push(`gpu-${message.width}x${message.height}-${message.input[0]}`);
      if (loss && events.length === 3) this.onerror(new Event('error'));
      else this.onmessage({ data: new Float32Array(128 * 8 * 12).fill(0.5) });
    }
    terminate() { events.push('terminate'); }
  }
  vi.stubGlobal('Worker', GpuWorker);
  vi.stubGlobal('navigator', { gpu: {} });
  vi.doMock('onnxruntime-web/wasm', () => ({
    env: { wasm: {} }, Tensor: class { dispose() {} },
    InferenceSession: { create: async () => {
      events.push('cpu');
      return { inputNames: ['img'], outputNames: ['out'], run: async () => ({
        out: { data: new Float32Array(128 * 8 * 12).fill(0.75), dims: [1, 3, 16, 256], dispose() {} },
      }) };
    } },
  }));
  const scope = { onmessage: null as unknown as (e: unknown) => void, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  await import('../../src/workers/genAiWorker');
  // Both paths must pad odd 2× inputs, extend edge colour under transparent pixels and crop the result.
  const rgba = new Uint8Array(224 * 7 * 4).fill(255);
  for (let y = 0; y < 7; y++) rgba.fill(0, y * 224 * 4, (y * 224 + 12) * 4);
  scope.onmessage({ data: { op: 'upscale', id: 1, scale: 2, width: 224, height: 7, strength: 1, modelUrl: 'test', rgba } });
  await vi.waitFor(() => expect(scope.postMessage.mock.calls.some(([m]) => m.type !== 'progress')).toBe(true));
  expect(events).toEqual(['probe', 'gpu-128x8-1', 'gpu-128x8-1', 'terminate', ...(loss ? ['cpu'] : [])]);
  const result = scope.postMessage.mock.calls.at(-1)![0];
  expect(result.backend).toBe(loss ? 'wasm' : 'webgpu');
  expect(result.rgba.length).toBe(448 * 14 * 4);
  expect([...result.rgba.slice(0, 4)]).toEqual([0, 0, 0, 0]);
  expect(result.rgba[32 * 4]).toBe(128);
  expect(result.rgba.at(-4)).toBe(loss ? 191 : 128);
});

it('terminates an unresponsive probe and never posts an image to it', async () => {
  const postMessage = vi.fn(), terminate = vi.fn();
  vi.stubGlobal('navigator', { gpu: {} });
  vi.stubGlobal('Worker', class { postMessage = postMessage; terminate = terminate; });
  const { tryUpscaleGpu } = await import('../../src/workers/upscaleGpu');
  vi.useFakeTimers();
  try {
    const probe = tryUpscaleGpu('test', 2);
    await vi.runAllTimersAsync();
    expect(await probe).toBeNull();
    expect(terminate).toHaveBeenCalledOnce();
    expect(postMessage.mock.calls).toEqual([[{ modelUrl: 'test', scale: 2 }]]);
  } finally { vi.useRealTimers(); }
});

it('probes the GPU again only when switching to another model', async () => {
  const events: string[] = [];
  vi.stubGlobal('Worker', class {
    onmessage!: (e: { data: unknown }) => void;
    postMessage() { events.push('probe'); this.onmessage({ data: null }); }
    terminate() {}
  });
  vi.stubGlobal('navigator', { gpu: {} });
  vi.doMock('onnxruntime-web/wasm', () => ({
    env: { wasm: {} }, Tensor: class { dispose() {} },
    InferenceSession: { create: async (url: string) => {
      events.push(url);
      return { inputNames: ['img'], outputNames: ['out'], release: async () => { events.push(`${url} released`); }, run: async () => ({
        out: { data: new Float32Array(8 * 8 * 12).fill(0.75), dims: [1, 3, 16, 16], dispose() {} },
      }) };
    } },
  }));
  const scope = { onmessage: null as unknown as (e: unknown) => void, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  await import('../../src/workers/genAiWorker');
  const run = async (data: object) => {
    scope.postMessage.mockClear();
    scope.onmessage({ data: { width: 8, height: 8, rgba: new Uint8Array(256).fill(255), ...data } });
    await vi.waitFor(() => expect(scope.postMessage.mock.calls.some(([m]) => m.type !== 'progress')).toBe(true));
  };
  await run({ op: 'upscale', id: 1, scale: 2, strength: 1, modelUrl: 'first' });
  await run({ op: 'upscale', id: 2, scale: 2, strength: 1, modelUrl: 'esrgan' });
  await run({ op: 'upscale', id: 3, scale: 2, strength: 1, modelUrl: 'esrgan' });
  expect(events).toEqual(['probe', 'first', 'first released', 'probe', 'esrgan']);
});
