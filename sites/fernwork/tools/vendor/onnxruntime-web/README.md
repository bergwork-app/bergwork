# Vendored ONNX Runtime Web 1.30.0

- Files copied unmodified from `onnxruntime-web@1.30.0` (npm, MIT, Copyright (c) Microsoft Corporation):
  `ort.wasm.min.mjs`, `ort-wasm-simd-threaded.mjs`, `ort-wasm-simd-threaded.wasm`.
- `LICENSE` and `ThirdPartyNotices.txt` are from https://github.com/microsoft/onnxruntime/tree/v1.30.0
  (the WASM binary includes third-party code listed there, e.g. Eigen under MPL-2.0, unmodified).
- Produced by `vendor/build/build.mjs onnxruntime` (also part of the `image-tools` target).

Used by `tools/vendor/image-tools/oo-background-removal-worker.js` (image background removal).
