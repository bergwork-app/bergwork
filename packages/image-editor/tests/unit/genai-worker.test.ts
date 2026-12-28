import { expect, it, vi } from 'vitest';

it.each([[2, 256, null], [4, 128, true], [2, 256, false]] as const)('uses the CPU without nested workers and blends smaller tiles for %i× upscale (%i px, fallback adapter %s)', async (scale, size, fallback) => {
  const width = size + 8, height = 6, widths: number[] = [];
  const dispose = vi.fn();
  const cpu = { env: { wasm: {}, webgpu: {} }, Tensor: class {
    constructor(public type: string, public data: Float32Array, public dims: number[]) {}
    dispose = dispose;
  }, InferenceSession: { create: vi.fn(async () => ({
    inputNames: ['image'], outputNames: ['out'],
    async run({ image }: { image: { dims: number[] } }) {
      const w = image.dims[3]!, h = image.dims[2]!;
      widths.push(w);
      return { out: { data: new Float32Array(w * h * 3 * scale * scale).fill(0.5), dims: [1, 3, h * scale, w * scale], dispose } };
    },
  })) } };
  const gpu = vi.fn(() => cpu);
  vi.doMock('onnxruntime-web/webgpu', gpu);
  vi.doMock('onnxruntime-web/wasm', () => cpu);
  const scope = { onmessage: null as unknown as (event: unknown) => void, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  vi.stubGlobal('Worker', undefined);
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => fallback === null ? null : { info: { isFallbackAdapter: fallback } } } });
  try {
    await import('../../src/workers/genAiWorker');
    scope.onmessage({ data: { op: 'upscale', id: 1, scale, width, height, strength: 1, modelUrl: 'test',
      rgba: new Uint8Array(width * height * 4).fill(255) } });
    await vi.waitFor(() => expect(scope.postMessage.mock.calls.at(-1)?.[0].type).toBe('result'));
    expect(gpu).not.toHaveBeenCalled();
    expect(cpu.InferenceSession.create).toHaveBeenCalledWith('test', expect.objectContaining({ executionProviders: ['wasm'] }));
    expect(scope.postMessage.mock.calls.at(-1)![0].backend).toBe('wasm');
    expect(widths).toEqual([size, size]);
    expect(dispose).toHaveBeenCalledTimes(4);
    const output = scope.postMessage.mock.calls.at(-1)![0].rgba as Uint8Array;
    expect(output.every((v, i) => v === (i % 4 === 3 ? 255 : 128))).toBe(true);
  } finally {
    vi.unstubAllGlobals(); vi.doUnmock('onnxruntime-web/webgpu'); vi.doUnmock('onnxruntime-web/wasm'); vi.resetModules();
  }
});

it('loads the same CPU build for background removal even with a hardware adapter', async () => {
  const create = vi.fn().mockRejectedValue(new Error('stop after loading'));
  const runtime = { env: { wasm: {} }, InferenceSession: { create } };
  const gpu = vi.fn(() => runtime);
  vi.doMock('onnxruntime-web/webgpu', gpu);
  vi.doMock('onnxruntime-web/wasm', () => runtime);
  const scope = { onmessage: null as unknown as (event: unknown) => void, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  vi.stubGlobal('navigator', { gpu: {} });
  try {
    await import('../../src/workers/subjectWorker');
    const modelBytes = new Uint8Array([1]);
    scope.onmessage({ data: { op: 'infer', id: 1, model: 'fast', modelBytes } });
    await vi.waitFor(() => expect(scope.postMessage.mock.calls.at(-1)?.[0].error).toBe('stop after loading'));
    expect(gpu).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledExactlyOnceWith(modelBytes, expect.objectContaining({ executionProviders: ['wasm'] }));
  } finally {
    vi.unstubAllGlobals(); vi.doUnmock('onnxruntime-web/webgpu'); vi.doUnmock('onnxruntime-web/wasm'); vi.resetModules();
  }
});

/** Doubles like the real ×2 model: it refuses odd sides. ×4 takes any. Each output pixel repeats its input pixel, so a shift would show. */
it.each([[2, 320, 213], [2, 213, 320], [2, 1, 1], [2, 255, 256], [2, 256, 256], [2, 301, 299], [4, 213, 7], [4, 1, 1]] as const)(
  '×%i upscales %i × %i to exactly its size, in place, with the edge as it is', async (scale, width, height) => {
    const fed: number[][] = [];
    const cpu = { env: { wasm: {} }, Tensor: class { constructor(public type: string, public data: Float32Array, public dims: number[]) {} dispose() {} },
      InferenceSession: { create: vi.fn(async () => ({ inputNames: ['image'], outputNames: ['out'],
        async run({ image }: { image: { dims: number[]; data: Float32Array } }) {
          const w = image.dims[3]!, h = image.dims[2]!, out = new Float32Array(w * h * 3 * scale * scale);
          fed.push([w, h]);
          if (scale === 2 && (w % 2 || h % 2)) throw new Error('input tensor cannot be reshaped');
          for (let c = 0; c < 3; c++) for (let y = 0; y < h * scale; y++) for (let x = 0; x < w * scale; x++) {
            out[(c * h * scale + y) * w * scale + x] = image.data[(c * h + Math.floor(y / scale)) * w + Math.floor(x / scale)]!;
          }
          return { out: { data: out, dims: [1, 3, h * scale, w * scale], dispose() {} } };
        } })) } };
    vi.doMock('onnxruntime-web/wasm', () => cpu);
    const scope = { onmessage: null as unknown as (event: unknown) => void, postMessage: vi.fn() };
    vi.stubGlobal('self', scope);
    try {
      await import('../../src/workers/genAiWorker');
      const rgba = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
        const x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
        return [40 + x % 200, 40 + y % 200, 90, 255][i % 4]!;
      });
      scope.onmessage({ data: { op: 'upscale', id: 1, scale, width, height, strength: 1, modelUrl: 'test', rgba: rgba.slice() } });
      await vi.waitFor(() => expect(scope.postMessage.mock.calls.at(-1)?.[0].type).toMatch(/result|error/), { timeout: 20_000 });
      const answer = scope.postMessage.mock.calls.at(-1)![0];
      expect(answer).toMatchObject({ type: 'result', width: width * scale, height: height * scale });
      const wrong = [];
      for (let y = 0; y < height * scale; y++) for (let x = 0; x < width * scale; x++) for (let c = 0; c < 4; c++) {
        const value = answer.rgba[(y * width * scale + x) * 4 + c], wanted = rgba[(Math.floor(y / scale) * width + Math.floor(x / scale)) * 4 + c]!;
        if (Math.abs(value - wanted) > 1 && wrong.length < 5) wrong.push({ x, y, c, value, wanted });
      }
      expect(wrong).toEqual([]);
      if (scale === 4) expect(fed).toEqual([[Math.min(width, 128), Math.min(height, 128)], ...fed.slice(1)]);
    } finally { vi.unstubAllGlobals(); vi.doUnmock('onnxruntime-web/wasm'); vi.resetModules(); }
  }, 30_000);

it.each([2, 4] as const)('×%i keeps the edge of a partly transparent layer free of black, and its opacity', async (scale) => {
  const width = 90, height = 70, seen: number[] = [];
  const cpu = { env: { wasm: {} }, Tensor: class { constructor(public type: string, public data: Float32Array, public dims: number[]) {} dispose() {} },
    InferenceSession: { create: vi.fn(async () => ({ inputNames: ['image'], outputNames: ['out'],
      async run({ image }: { image: { dims: number[]; data: Float32Array } }) {
        const w = image.dims[3]!, h = image.dims[2]!, out = new Float32Array(w * h * 3 * scale * scale);
        seen.push(Math.min(...image.data));
        // Like the model, each output pixel depends on a neighbourhood.
        for (let c = 0; c < 3; c++) for (let y = 0; y < h * scale; y++) for (let x = 0; x < w * scale; x++) {
          let sum = 0;
          for (const [dx, dy] of [[0, 0], [-6, 0], [6, 0], [0, -6], [0, 6]] as const) sum += image.data[(c * h + Math.max(0, Math.min(h - 1, Math.floor(y / scale) + dy))) * w + Math.max(0, Math.min(w - 1, Math.floor(x / scale) + dx))]!;
          out[(c * h * scale + y) * w * scale + x] = sum / 5;
        }
        return { out: { data: out, dims: [1, 3, h * scale, w * scale], dispose() {} } };
      } })) } };
  vi.doMock('onnxruntime-web/wasm', () => cpu);
  const scope = { onmessage: null as unknown as (event: unknown) => void, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  try {
    await import('../../src/workers/genAiWorker');
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 20; y < 50; y++) for (let x = 30; x < 60; x++) rgba.set([200, 180, 90, x < 45 ? 255 : 128], (y * width + x) * 4);
    for (const strength of [0, 1]) {
      scope.postMessage.mockClear();
      scope.onmessage({ data: { op: 'upscale', id: 1, scale, width, height, strength, modelUrl: 'test', rgba: rgba.slice() } });
      await vi.waitFor(() => expect(scope.postMessage.mock.calls.at(-1)?.[0].type).toMatch(/result|error/), { timeout: 20_000 });
      const result = scope.postMessage.mock.calls.at(-1)![0].rgba as Uint8Array;
      const at = (x: number, y: number) => Array.from(result.slice((y * scale * width * scale + x * scale) * 4, (y * scale * width * scale + x * scale) * 4 + 4));
      expect(at(35, 35)).toEqual([200, 180, 90, 255]); expect(at(55, 35)).toEqual([200, 180, 90, 128]); expect(at(5, 5)).toEqual([0, 0, 0, 0]);
      let dark = 0;
      for (let i = 0; i < result.length; i += 4) if (result[i + 3] && (result[i]! < 199 || result[i + 1]! < 179 || result[i + 2]! < 89)) dark++;
      expect(dark).toBe(0);
    }
    expect(Math.min(...seen)).toBeGreaterThan(0.3);
  } finally { vi.unstubAllGlobals(); vi.doUnmock('onnxruntime-web/wasm'); vi.resetModules(); }
}, 30_000);
