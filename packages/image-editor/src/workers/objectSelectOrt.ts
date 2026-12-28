/** Browser build. The installed app substitutes objectSelectOrt.cpu.ts at build time. */
export * as ort from 'onnxruntime-web/webgpu';
export { default as ortWasmUrl } from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
export { default as ortModuleUrl } from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
export const allowWebGpu = true;
