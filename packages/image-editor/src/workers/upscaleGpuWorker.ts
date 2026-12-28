/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/webgpu';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import mjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import { ortWasmReady } from './ortWasm';

const scope = self as unknown as DedicatedWorkerGlobalScope;
type Tile = { input: Float32Array<ArrayBuffer>; width: number; height: number };
let session: ort.InferenceSession, scale: number;

async function predict({ input, width, height }: Tile): Promise<Float32Array<ArrayBuffer>> {
  const tensor = new ort.Tensor('float32', input, [1, 3, height, width]);
  let outputs: ort.InferenceSession.OnnxValueMapType = {};
  try {
    outputs = await session.run({ [session.inputNames[0]!]: tensor });
    const output = outputs[session.outputNames[0]!];
    if (output?.location !== 'gpu-buffer' || output.dims.join() !== [1, 3, height * scale, width * scale].join()) {
      throw new Error('Expected a Real-ESRGAN GPU buffer.');
    }
    const data = await output.getData();
    if (!(data instanceof Float32Array) || !data.every(Number.isFinite)) throw new Error('Invalid GPU output.');
    return data.slice();
  } finally {
    tensor.dispose();
    for (const value of Object.values(outputs)) value.dispose();
  }
}

async function probe(modelUrl: string): Promise<boolean> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info?.isFallbackAdapter !== false) return false;
  const device = await adapter.requestDevice();
  void device.lost.then(() => scope.postMessage(null));
  ort.env.webgpu.adapter = adapter;
  ort.env.webgpu.device = device;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm, mjs };
  await ortWasmReady(ort.env.wasm, wasm);
  session = await ort.InferenceSession.create(modelUrl, {
    // The x4 graph reuses input dimension names on its output. With NHWC conversion ORT tries
    // to reuse the small input buffer for the 4x result. Keep this graph in its original layout.
    executionProviders: [{ name: 'webgpu', device, storageBufferCacheMode: 'simple',
      ...(scale === 4 ? { preferredLayout: 'NCHW' as const } : {}) }],
    preferredOutputLocation: 'gpu-buffer', graphOptimizationLevel: 'all',
  });
  const input = Float32Array.from({ length: 3 * 16 * 16 }, (_, i) => (i % 16) / 15);
  const output = await predict({ input, width: 16, height: 16 });
  return Math.max(...output) - Math.min(...output) > 0.1;
}

scope.onmessage = async ({ data }: MessageEvent<Tile | { modelUrl: string; scale: number }>) => {
  try {
    if ('modelUrl' in data) {
      scale = data.scale;
      scope.postMessage(await probe(data.modelUrl) || null);
    } else {
      const result = await predict(data);
      scope.postMessage(result, [result.buffer]);
    }
  } catch (error) {
    console.warn('Real-ESRGAN WebGPU unavailable. Continuing on the CPU.', error);
    scope.postMessage(null);
  }
};
