// Test tooling only (impact map, docs/testing/STRATEGY.md): the PDF editor's and Office's builds write source maps,
// without touching packages/. Load it with NODE_OPTIONS="--import=<this file>" around prepare-shared: the resolve hook
// hands packages/pdf-editor/build.mjs and packages/office-editor/build.mjs a wrapped esbuild whose build() adds
// `sourcemap: 'linked'`. Everything else resolves as usual: the bundle is the one the tests always run, plus .map files.
import * as nodeModule from 'node:module';

const shim = new URL('./esbuild-sourcemap.mjs', import.meta.url);
const BUILDS = /\/packages\/(pdf-editor|office-editor)\/build\.mjs$/;
const redirect = (specifier, context, resolved) => {
  if (specifier !== 'esbuild' || !BUILDS.test(context.parentURL ?? '')) return resolved;
  const url = new URL(shim);
  url.searchParams.set('real', resolved.url);
  return { url: url.href, shortCircuit: true, format: 'module' };
};

if (nodeModule.registerHooks) {
  // Synchronous hooks (Node 22.15+): module.register() is deprecated and warns in every process.
  nodeModule.registerHooks({ resolve: (specifier, context, next) => redirect(specifier, context, next(specifier, context)) });
} else {
  nodeModule.register(new URL('./sourcemap-loader.mjs', import.meta.url));
}
