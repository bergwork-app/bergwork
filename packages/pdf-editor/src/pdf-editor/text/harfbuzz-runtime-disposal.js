// @ts-check

/**
 * harfbuzzjs 1.4.0 owns native objects through FinalizationRegistry only.
 * Fernwork shapes synchronously and can create many short-lived measurement
 * objects before the browser schedules GC, so add an explicit, idempotent
 * destroy method while retaining the upstream finalizer as a safety net.
 */
export function addDeterministicHarfBuzzDisposal(source, version) {
  if (version !== '1.4.0') {
    throw new Error(`Unsupported harfbuzzjs runtime ${version}; review the disposal shim before upgrading.`);
  }
  const trackSource = `function track(obj, destroy) {
\tconst ptr = obj.ptr;
\tregistry.register(obj, () => destroy(ptr));
}`;
  const trackReplacement = `function track(obj, destroy) {
\tconst ptr = obj.ptr;
\tconst token = {};
\tlet disposed = false;
\tconst cleanup = () => {
\t\tif (disposed) return;
\t\tdisposed = true;
\t\tdestroy(ptr);
\t};
\tregistry.register(obj, cleanup, token);
\tobj.destroy = () => {
\t\tregistry.unregister(token);
\t\tcleanup();
\t};
}`;
  const fontSource = `\t\tregistry.register(this, () => {
\t\t\texports.hb_font_destroy(ptr);
\t\t\tif (drawState.drawFuncsPtr) {
\t\t\t\texports.hb_draw_funcs_destroy(drawState.drawFuncsPtr);
\t\t\t\tModule.removeFunction(drawState.moveToPtr);
\t\t\t\tModule.removeFunction(drawState.lineToPtr);
\t\t\t\tModule.removeFunction(drawState.cubicToPtr);
\t\t\t\tModule.removeFunction(drawState.quadToPtr);
\t\t\t\tModule.removeFunction(drawState.closePathPtr);
\t\t\t}
\t\t});`;
  const fontReplacement = `\t\tlet disposed = false;
\t\tconst token = {};
\t\tconst cleanup = () => {
\t\t\tif (disposed) return;
\t\t\tdisposed = true;
\t\t\texports.hb_font_destroy(ptr);
\t\t\tif (drawState.drawFuncsPtr) {
\t\t\t\texports.hb_draw_funcs_destroy(drawState.drawFuncsPtr);
\t\t\t\tModule.removeFunction(drawState.moveToPtr);
\t\t\t\tModule.removeFunction(drawState.lineToPtr);
\t\t\t\tModule.removeFunction(drawState.cubicToPtr);
\t\t\t\tModule.removeFunction(drawState.quadToPtr);
\t\t\t\tModule.removeFunction(drawState.closePathPtr);
\t\t\t}
\t\t};
\t\tregistry.register(this, cleanup, token);
\t\tthis.destroy = () => {
\t\t\tregistry.unregister(token);
\t\t\tcleanup();
\t\t};`;
  if (!source.includes(trackSource) || !source.includes(fontSource)) {
    throw new Error('harfbuzzjs 1.4.0 source does not match the reviewed disposal shim anchors.');
  }
  const patched = source.replace(trackSource, trackReplacement).replace(fontSource, fontReplacement);
  if (patched === source || (patched.match(/obj\.destroy =/g) || []).length !== 1 ||
      (patched.match(/this\.destroy =/g) || []).length !== 1) {
    throw new Error('Could not apply the harfbuzzjs deterministic disposal shim exactly once.');
  }
  return patched;
}
