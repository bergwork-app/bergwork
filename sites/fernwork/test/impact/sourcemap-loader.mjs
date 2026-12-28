// Async resolve hook for sourcemap-hook.mjs on Node versions without module.registerHooks: `esbuild` imported by
// the PDF editor's or Office's build.mjs becomes esbuild-sourcemap.mjs, which wraps the real module (URL parameter).
const shim = new URL('./esbuild-sourcemap.mjs', import.meta.url);

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  if (specifier === 'esbuild' && /\/packages\/(pdf-editor|office-editor)\/build\.mjs$/.test(context.parentURL ?? '')) {
    const url = new URL(shim);
    url.searchParams.set('real', resolved.url);
    return { url: url.href, shortCircuit: true, format: 'module' };
  }
  return resolved;
}
