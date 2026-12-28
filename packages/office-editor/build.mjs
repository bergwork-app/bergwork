#!/usr/bin/env node
/**
 * Builds Fernwork Office (Word, Sheets, Slides).
 *
 * Usage: node packages/office-editor/build.mjs [--out <vendor-dir>]
 *
 * Writes into <vendor-dir>/office/ (default packages/office-editor/dist/office/):
 *   office.js (+ chunks/)     the UI: mountOffice(root, { app })
 *   office.css                theme tokens, the PDF editor's building blocks (ui.css) and the Office styles
 *   office-worker.js          the document worker (src/runtime/office-worker.js), one instance per open document
 *   office-<app>.<hash>.js    glue of the WASM runtime (runtime/<app>/, fetched by sha256 from runtime/manifest.json:
 *                             scripts/runtime-files.mjs), hash = first 12 hex of its sha256
 *   office-<app>.<hash>.wasm  the engine; the hash in the name makes it immutable (service worker: cache-first)
 *   licenses/                 attributions and licence texts of the engines (runtime/licenses/)
 *   runtime-manifest.json     { apps: { word: { js, wasm, bytes, sha256 } } }; the client reads its URLs from here, so
 *                             an app's runtime is fetched only when that app is opened (lazy load).
 * A product serves <vendor-dir> as tools/vendor/ next to its page. An app without a runtime in runtime/manifest.json is
 * left out of the manifest (its page then shows "not available yet").
 *
 * FERNWORK_BUNDLE_MINIFY=0 keeps function names for CPU profiles.
 */
import esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureRuntime } from './scripts/runtime-files.mjs';

const MINIFY = process.env.FERNWORK_BUNDLE_MINIFY !== '0';
const here = path.dirname(fileURLToPath(import.meta.url));
const outArg = process.argv.indexOf('--out');
const vendorOutDir = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(here, 'dist'));
const outDir = path.join(vendorOutDir, 'office');
const runtimeDir = path.join(here, 'runtime');
const APPS = ['word', 'sheets', 'slides'];
const pdfUi = path.resolve(here, '../pdf-editor/src/pdf-editor/ui/ui.css');

// The building blocks live in packages/pdf-editor, which has its own copy of React: one copy for the whole bundle.
const require = createRequire(path.join(here, 'package.json'));
const reactAlias = Object.fromEntries(['react', 'react-dom'].map((name) => [name, path.dirname(require.resolve(`${name}/package.json`))]));

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

// The runtime is not in git: fetch what runtime/manifest.json names (local cache, else the runtime store), hash-checked.
await ensureRuntime({ log: (m) => console.log(m) });

await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(outDir, { recursive: true });

console.log(`[office-editor] bundling -> ${outDir}`);
await esbuild.build({
  // Resolve node_modules as written (git worktrees may symlink them): same reason as packages/pdf-editor/build.mjs.
  preserveSymlinks: true,
  entryPoints: { office: path.join(here, 'src/office.jsx') },
  outdir: outDir,
  chunkNames: 'chunks/[name]-[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: MINIFY,
  sourcemap: false,
  jsx: 'automatic',
  alias: reactAlias,
  loader: { '.js': 'jsx', '.jsx': 'jsx', '.svg': 'dataurl', '.png': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  logLevel: 'warning',
});

await esbuild.build({
  entryPoints: [path.join(here, 'src/runtime/office-worker.js')],
  outfile: path.join(outDir, 'office-worker.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: MINIFY,
  logLevel: 'warning',
});

const cssFiles = [pdfUi, ...['src/shell/office-tokens.css', 'src/shell/office.css', 'src/ui/office-ui.css', 'src/word/word.css'].map((file) => path.join(here, file))];
await fs.writeFile(path.join(outDir, 'office.css'), (await Promise.all(cssFiles.map((file) => fs.readFile(file, 'utf8')))).join('\n'));

const manifest = { schemaVersion: 1, apps: {} };
for (const app of APPS) {
  const js = path.join(runtimeDir, app, `office-${app}.js`);
  const wasm = path.join(runtimeDir, app, `office-${app}_bg.wasm`);
  if (!existsSync(js) || !existsSync(wasm)) {
    console.warn(`[office-editor] no runtime for ${app} (runtime/${app}/ is not committed yet): left out of the manifest`);
    continue;
  }
  const [jsBytes, wasmBytes] = await Promise.all([fs.readFile(js), fs.readFile(wasm)]);
  const wasmHash = sha(wasmBytes).slice(0, 12);
  const jsHash = sha(jsBytes).slice(0, 12);
  const jsName = `office-${app}.${jsHash}.js`;
  const wasmName = `office-${app}.${wasmHash}.wasm`;
  await fs.writeFile(path.join(outDir, jsName), jsBytes);
  await fs.writeFile(path.join(outDir, wasmName), wasmBytes);
  manifest.apps[app] = { js: jsName, wasm: wasmName, bytes: wasmBytes.length, sha256: sha(wasmBytes) };
}
if (existsSync(path.join(runtimeDir, 'licenses'))) await fs.cp(path.join(runtimeDir, 'licenses'), path.join(outDir, 'licenses'), { recursive: true });
await fs.writeFile(path.join(outDir, 'runtime-manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
console.log(`[office-editor] done (runtime: ${Object.keys(manifest.apps).join(', ') || 'none'})`);
