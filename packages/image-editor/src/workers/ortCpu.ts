import * as ort from 'onnxruntime-web/wasm';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import mjs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { modelThreadCount } from './modelThreads';
import { ortWasmReady } from './ortWasm';

// The previous JSEP build fell back to the CPU in ORT 1.30. Use the smaller runtime directly.
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = { wasm, mjs };

export { ort };
export function cpuReady(upscale = false): Promise<void> {
  ort.env.wasm.numThreads = modelThreadCount(upscale && globalThis.crossOriginIsolated, globalThis.navigator?.hardwareConcurrency ?? 1);
  return ortWasmReady(ort.env.wasm, wasm);
}
