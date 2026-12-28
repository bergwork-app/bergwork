/** WebKitGTK 2.52 can exhaust memory compiling the WebGPU binary even for CPU inference. */
export * as ort from 'onnxruntime-web/wasm';
export { default as ortWasmUrl } from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
export { default as ortModuleUrl } from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
export const allowWebGpu = false;
