export async function initializeIfcApi(ifcApi, wasmBase) {
  // web-ifc's multi-thread build resolves its worker relative to the page,
  // not the configured WASM directory. A static app has no generated worker
  // at /tools/web-ifc-mt.worker.js, so use the deterministic single-thread
  // build. Parsing already runs after an explicit user action and avoids the
  // otherwise endless worker retry loop.
  ifcApi.SetWasmPath(wasmBase, true);
  await ifcApi.Init(undefined, true);
}
