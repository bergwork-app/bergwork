import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('onnxruntime-web/webgpu');
  vi.resetModules();
});

it.each([['gpu-buffer', 2], ['gpu-buffer', 4], ['cpu', 2]] as const)(
  'accepts a real probe only from GPU memory (result in %s, %i×)', async (location, scale) => {
  const device = { lost: new Promise(() => {}), destroy: vi.fn() };
  const requestDevice = vi.fn(async () => device);
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info: { isFallbackAdapter: false }, requestDevice }) } });
  const dispose = vi.fn();
  const side = 16 * scale;
  const run = vi.fn(async () => ({ out: { location, dims: [1, 3, side, side],
    getData: async () => Float32Array.from({ length: 3 * side * side }, (_, i) => i % 2), dispose } }));
  const create = vi.fn(async () => ({ inputNames: ['input'], outputNames: ['out'], run }));
  const env = { wasm: {}, webgpu: {} };
  vi.doMock('onnxruntime-web/webgpu', () => ({ env, Tensor: class { dispose = dispose; }, InferenceSession: { create } }));
  const scope = { onmessage: null as unknown as (e: unknown) => void, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  await import('../../src/workers/upscaleGpuWorker');
  scope.onmessage({ data: { modelUrl: 'test', scale } });
  await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalled());
  expect(requestDevice).toHaveBeenCalledOnce();
  expect(env.wasm).toMatchObject({ wasmPaths: { wasm: expect.stringContaining('.asyncify.wasm'), mjs: expect.stringContaining('.asyncify.mjs') } });
  expect(create).toHaveBeenCalledWith('test', expect.objectContaining({ executionProviders: [
    expect.objectContaining({ name: 'webgpu', device, storageBufferCacheMode: 'simple', ...(scale === 4 && { preferredLayout: 'NCHW' }) })], preferredOutputLocation: 'gpu-buffer' }));
  expect(run).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledTimes(2);
  expect(scope.postMessage.mock.calls[0]![0]).toBe(location === 'gpu-buffer' ? true : null);
});

it.each([true, undefined])('rejects fallback and unidentified adapters before opening a device (%s)', async (isFallbackAdapter) => {
  const requestDevice = vi.fn();
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info: { isFallbackAdapter }, requestDevice }) } });
  vi.doMock('onnxruntime-web/webgpu', () => ({}));
  const scope = { onmessage: null as unknown as (e: unknown) => void, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  await import('../../src/workers/upscaleGpuWorker');
  await scope.onmessage({ data: { modelUrl: 'test', scale: 2 } });
  expect(requestDevice).not.toHaveBeenCalled();
  expect(scope.postMessage).toHaveBeenCalledWith(null);
});
