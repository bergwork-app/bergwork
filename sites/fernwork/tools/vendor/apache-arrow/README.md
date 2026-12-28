# Vendored Apache Arrow IPC runtime

- `apache-arrow-13.0.0.esm.js`: Apache Arrow JS 13.0.0 `Arrow.dom.mjs`, bundled by jsDelivr (`https://cdn.jsdelivr.net/npm/apache-arrow@13.0.0/+esm`), Apache-2.0.
- `tslib-2.6.2.esm.js`: tslib 2.6.2 jsDelivr ESM bundle, 0BSD.
- `flatbuffers-23.5.26.esm.js`: FlatBuffers 23.5.26 jsDelivr ESM bundle, Apache-2.0.

The two absolute dependency imports in the jsDelivr Arrow bundle are rewritten to the pinned local files above. The runtime is loaded only when a seekable Arrow IPC file must be converted to an IPC stream for DuckDB-WASM.
