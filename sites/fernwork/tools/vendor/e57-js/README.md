Vendored E57 WASM decoder
=========================

This folder contains the browser worker runtime used by the point cloud viewer
to read large ASTM E57 files without uploading them.

Source package: custom build of `semehdi/e57-js` based on `e57-js-test@1.0.2`
Files used:
- `libe57-js.js`
- `libe57-js.wasm`

Local patch:
- Adds `E57Reader.ReadScanPackedSync(scanIndex, pointCount, transform)` which
  returns `Uint8Array` chunks in `float32 x/y/z + uint8 rgba` format.
- Adds `E57Reader.ReadScanPackedStrideSync(scanIndex, pointCount, stride,
  phase, transform)` for large imports. It advances over the requested source
  points but only transfers every `stride`th sample to JS, which keeps OPFS
  cache builds bounded for hundred-million-point scans.
- The point-cloud viewer uses this API for E57 octree builds to avoid creating
  one Embind `Point` object per source point. That prevents WASM heap growth on
  very large scans and makes import substantially faster.
- The shipped build is compiled with Release/LTO/SIMD and a small pthread pool.
  The viewer runs scan imports in Web Workers and builds a final OPFS octree
  cache with a browser-safe point budget instead of decoding every source record
  into JavaScript.

The decoder needs `SharedArrayBuffer`, so the site must be served with:
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

The app builds large E57 scans into OPFS octree shards in short-lived workers so
the browser can stream visible tiles after import.
