/**
 * Local-only build script for Fernwork vendor bundles.
 *
 * Usage: `npm run build` from inside this directory.
 *
 * Produces:
 *   ../../tools/vendor/excalidraw/oo-excalidraw.js   (ESM bundle)
 *   ../../tools/vendor/excalidraw/oo-excalidraw.css  (themed CSS)
 *   ../../tools/vendor/image-tools/oo-image-tools.js (ESM bundle)
 *   ../../tools/vendor/image-tools/oo-image-tools.css
 *   ../../tools/vendor/image-tools/oo-background-removal-worker.js
 *   ../../tools/vendor/onnxruntime-web/*         (ONNX Runtime Web, MIT, unmodified)
 *   ../../tools/vendor/pdf-tools/, pdf-runtime/      (packages/pdf-editor/build.mjs)
 *   ../../tools/vendor/mediabunny/mediabunny.js      (ESM bundle, MPL-2.0)
 *
 * The output files are committed to the repo; the live site does not
 * execute this script. React, ReactDOM, Excalidraw and our shell are
 * inlined so the production page can load a single ESM module without any
 * importmap or external CDN.
 */

import esbuild from 'esbuild';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

// FERNWORK_BUNDLE_MINIFY=0 keeps function names for CPU profiles.
const MINIFY = process.env.FERNWORK_BUNDLE_MINIFY !== '0';

const here = path.dirname(fileURLToPath(import.meta.url));
const excalidrawOutDir = path.resolve(here, '../../tools/vendor/excalidraw');
const imageToolsOutDir = path.resolve(here, '../../tools/vendor/image-tools');
const mediabunnyOutDir = path.resolve(here, '../../tools/vendor/mediabunny');
const onnxRuntimeOutDir = path.resolve(here, '../../tools/vendor/onnxruntime-web');

await fs.mkdir(excalidrawOutDir, { recursive: true });
await fs.mkdir(imageToolsOutDir, { recursive: true });

const target = process.argv[2];
const wantExcalidraw = !target || target === 'excalidraw';
const wantImageTools = !target || target === 'image-tools';
const wantPdfTools = !target || target === 'pdf-tools';
const wantCodicons = !target || target === 'codicons';
const wantMediabunny = !target || target === 'mediabunny';
const wantOnnxRuntime = !target || target === 'image-tools' || target === 'onnxruntime';

if (wantExcalidraw) {
  await buildExcalidraw();
}

if (wantImageTools) {
  await buildImageTools();
}

if (wantPdfTools) {
  // The PDF editor is shared with berg:work: packages/pdf-editor builds it into tools/vendor/ (gitignored here).
  const result = spawnSync(process.execPath, [path.resolve(here, '../../../../packages/pdf-editor/build.mjs'), '--out', path.resolve(here, '../../tools/vendor')], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (wantCodicons) {
  await copyCodicons();
}

if (wantMediabunny) {
  await buildMediabunny();
}

if (wantOnnxRuntime) {
  await copyOnnxRuntime();
}

async function buildExcalidraw() {
  console.log('[oo-build] bundling Excalidraw shell...');
  const excalidrawOut = path.join(excalidrawOutDir, 'oo-excalidraw.js');
  await fs.rm(path.join(excalidrawOutDir, 'chunks'), { recursive: true, force: true });
  await esbuild.build({
    // Resolve node_modules through the path as written, not its realpath: git
    // worktrees symlink node_modules to the main checkout, and realpaths would
    // change chunk hashes, so CI's rebuild would never match the commit.
    preserveSymlinks: true,
    entryPoints: [path.join(here, 'src/excalidraw-shell.jsx')],
    outdir: excalidrawOutDir,
    entryNames: 'oo-excalidraw',
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    minify: MINIFY,
    sourcemap: false,
    jsx: 'automatic',
    loader: {
      '.js': 'jsx',
      '.jsx': 'jsx',
      '.woff': 'dataurl',
      '.woff2': 'dataurl',
      '.ttf': 'dataurl',
      '.png': 'dataurl',
      '.svg': 'dataurl',
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.IS_PREACT': 'undefined',
      'process.env.PREACT': 'undefined',
      'import.meta.env.VITE_EXCALIDRAW_FONTS_DIR': '""',
      global: 'globalThis',
    },
    logLevel: 'info',
  });
  const bundle = await fs.readFile(excalidrawOut, 'utf8');
  await fs.writeFile(excalidrawOut, bundle.replace(/[ \t]+$/gm, ''), 'utf8');

  console.log('[oo-build] writing themed CSS...');
  const requireFromHere = (p) => path.join(here, 'node_modules', p);
  const upstreamCssPath = await locateExcalidrawCss(requireFromHere);
  const upstreamCss = await fs.readFile(upstreamCssPath, 'utf8');
  const themeCss = await fs.readFile(path.join(here, 'src/excalidraw-theme.css'), 'utf8');
  await fs.writeFile(
    path.join(excalidrawOutDir, 'oo-excalidraw.css'),
    `/* upstream excalidraw css (${path.basename(upstreamCssPath)}) */\n${upstreamCss}\n\n/* Fernwork theme overrides */\n${themeCss}`,
    'utf8'
  );
  const assistantFonts = path.join(
    here,
    'node_modules/@excalidraw/excalidraw/dist/prod/fonts/Assistant',
  );
  await fs.rm(path.join(excalidrawOutDir, 'fonts'), { recursive: true, force: true });
  await fs.cp(assistantFonts, path.join(excalidrawOutDir, 'fonts/Assistant'), { recursive: true });

  console.log(`[oo-build] done -> ${excalidrawOutDir}`);
}

async function buildImageTools() {
  // Background removal uses the image editor's model list; its files are served next to Image Pro.
  const imageProBase = { 'import.meta.env.BASE_URL': '"../image-pro/"' };
  console.log('[oo-build] bundling Image Tools workbench...');
  const outFile = path.join(imageToolsOutDir, 'oo-image-tools.js');
  await esbuild.build({
    // Resolve node_modules through the path as written, not its realpath: git
    // worktrees symlink node_modules to the main checkout, and realpaths would
    // change chunk hashes, so CI's rebuild would never match the commit.
    preserveSymlinks: true,
    entryPoints: [path.join(here, 'src/image-tools-shell.jsx')],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    minify: MINIFY,
    sourcemap: false,
    jsx: 'automatic',
    loader: {
      '.js': 'jsx',
      '.jsx': 'jsx',
      '.woff': 'dataurl',
      '.woff2': 'dataurl',
      '.ttf': 'dataurl',
      '.png': 'dataurl',
      '.svg': 'dataurl',
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      ...imageProBase,
      global: 'globalThis',
    },
    logLevel: 'info',
  });
  const bundle = await fs.readFile(outFile, 'utf8');
  await fs.writeFile(outFile, bundle.replace(/[ \t]+$/gm, ''), 'utf8');

  await fs.copyFile(
    path.join(here, 'src/image-tools-theme.css'),
    path.join(imageToolsOutDir, 'oo-image-tools.css'),
  );

  // Background removal runs ONNX Runtime in its own module worker, loaded
  // next to the bundle via new URL('./oo-background-removal-worker.js',
  // import.meta.url). ONNX Runtime is not bundled: the worker imports the
  // vendored copy from ../onnxruntime-web/ (see copyOnnxRuntime).
  const workerOut = path.join(imageToolsOutDir, 'oo-background-removal-worker.js');
  await esbuild.build({
    preserveSymlinks: true,
    entryPoints: [path.join(here, 'src/background-removal-worker.js')],
    outfile: workerOut,
    define: imageProBase,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    minify: MINIFY,
    sourcemap: false,
    logLevel: 'info',
  });
  const workerBundle = await fs.readFile(workerOut, 'utf8');
  await fs.writeFile(workerOut, workerBundle.replace(/[ \t]+$/gm, ''), 'utf8');

  console.log(`[oo-build] image tools -> ${imageToolsOutDir}`);
}

/**
 * Bundle the unmodified Mediabunny library (MPL-2.0) into a single browser
 * ESM file for the WebCodecs video conversion path. The entry only re-exports
 * the API the converter uses, so esbuild can drop unused code; Mediabunny's
 * own source is not changed. Its license header is kept (legalComments) and
 * the LICENSE file plus a source pointer are shipped next to the bundle, as
 * MPL-2.0 requires for the Executable Form.
 */
async function buildMediabunny() {
  console.log('[oo-build] bundling Mediabunny...');
  await fs.mkdir(mediabunnyOutDir, { recursive: true });
  const outFile = path.join(mediabunnyOutDir, 'mediabunny.js');
  const pkgDir = path.join(here, 'node_modules/mediabunny');
  const pkg = JSON.parse(await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8'));
  await esbuild.build({
    preserveSymlinks: true,
    entryPoints: [path.join(here, 'src/mediabunny-entry.js')],
    banner: {
      js: `/*! Mediabunny ${pkg.version} (https://mediabunny.dev), MPL-2.0, unmodified; bundled for Fernwork.`
        + ` Source Code Form: https://github.com/Vanilagy/mediabunny/tree/v${pkg.version}`
        + ` - license text in ./LICENSE */`,
    },
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: MINIFY,
    legalComments: 'inline',
    sourcemap: false,
    logLevel: 'info',
  });
  const bundle = await fs.readFile(outFile, 'utf8');
  await fs.writeFile(outFile, bundle.replace(/[ \t]+$/gm, ''), 'utf8');
  await fs.copyFile(path.join(pkgDir, 'LICENSE'), path.join(mediabunnyOutDir, 'LICENSE'));
  await fs.writeFile(path.join(mediabunnyOutDir, 'README.md'), [
    `# Vendored Mediabunny ${pkg.version}`,
    '',
    `- \`mediabunny.js\`: [Mediabunny](https://mediabunny.dev) ${pkg.version} by Vanilagy and contributors,`,
    '  licensed under the Mozilla Public License 2.0 (see `LICENSE`).',
    '- The library source is unmodified. The file is an esbuild bundle (minified, tree-shaken) of',
    `  \`mediabunny@${pkg.version}\` from npm, produced by \`vendor/build/build.mjs mediabunny\``,
    '  with the entry `vendor/build/src/mediabunny-entry.js`.',
    `- Source Code Form: https://github.com/Vanilagy/mediabunny/tree/v${pkg.version} and`,
    `  https://registry.npmjs.org/mediabunny/-/mediabunny-${pkg.version}.tgz`,
    '',
    'Used by `tools/js/converters/webcodecs-video.js` for WebCodecs-based video conversion.',
    '',
  ].join('\n'), 'utf8');
  console.log(`[oo-build] mediabunny -> ${mediabunnyOutDir}`);
}

/**
 * Vendor ONNX Runtime Web (MIT) for the image tools' background removal.
 * The CPU build's files are copied unmodified from the pinned npm package.
 * The npm package ships no licence file, so LICENSE and
 * ThirdPartyNotices.txt come from the matching GitHub tag and live in
 * vendor/build/assets/onnxruntime-web/.
 */
async function copyOnnxRuntime() {
  console.log('[oo-build] vendoring ONNX Runtime Web...');
  const pkgDir = path.join(here, 'node_modules/onnxruntime-web');
  const pkg = JSON.parse(await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8'));
  await fs.rm(onnxRuntimeOutDir, { recursive: true, force: true });
  await fs.mkdir(onnxRuntimeOutDir, { recursive: true });
  const files = ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];
  for (const file of files) {
    await fs.copyFile(path.join(pkgDir, 'dist', file), path.join(onnxRuntimeOutDir, file));
  }
  for (const file of ['LICENSE', 'ThirdPartyNotices.txt']) {
    await fs.copyFile(
      path.join(here, 'assets/onnxruntime-web', file),
      path.join(onnxRuntimeOutDir, file),
    );
  }
  await fs.writeFile(path.join(onnxRuntimeOutDir, 'README.md'), [
    `# Vendored ONNX Runtime Web ${pkg.version}`,
    '',
    `- Files copied unmodified from \`onnxruntime-web@${pkg.version}\` (npm, MIT, Copyright (c) Microsoft Corporation):`,
    `  ${files.map((file) => `\`${file}\``).join(', ')}.`,
    `- \`LICENSE\` and \`ThirdPartyNotices.txt\` are from https://github.com/microsoft/onnxruntime/tree/v${pkg.version}`,
    '  (the WASM binary includes third-party code listed there, e.g. Eigen under MPL-2.0, unmodified).',
    '- Produced by `vendor/build/build.mjs onnxruntime` (also part of the `image-tools` target).',
    '',
    'Used by `tools/vendor/image-tools/oo-background-removal-worker.js` (image background removal).',
    '',
  ].join('\n'), 'utf8');
  console.log(`[oo-build] onnxruntime-web -> ${onnxRuntimeOutDir}`);
}

/**
 * Copy the VS Code Codicons font + stylesheet into the public vendor
 * directory so the office editors can render the icon set without a
 * CDN. Codicons are MIT-licensed by Microsoft.
 */
async function copyCodicons() {
  const src = path.join(here, 'node_modules/@vscode/codicons/dist');
  const dst = path.resolve(here, '../../tools/vendor/codicons');
  await fs.mkdir(dst, { recursive: true });
  for (const file of ['codicon.css', 'codicon.ttf']) {
    const from = path.join(src, file);
    const to = path.join(dst, file);
    await fs.copyFile(from, to);
  }
  console.log(`[oo-build] codicons -> ${dst}`);
}

async function locateExcalidrawCss(requireFromHere) {
  const candidates = [
    'index.css',
    'dist/excalidraw.production.min.css',
    'dist/dev/index.css',
    'dist/prod/index.css',
  ];
  const root = '@excalidraw/excalidraw';
  for (const cand of candidates) {
    const candidate = requireFromHere(`${root}/${cand}`);
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  // fallback: find first .css under the package
  const pkgDir = requireFromHere(root);
  return await firstCss(pkgDir);
}

async function firstCss(dir) {
  const queue = [dir];
  while (queue.length) {
    const current = queue.shift();
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') queue.push(full);
      } else if (entry.name.endsWith('.css')) {
        return full;
      }
    }
  }
  throw new Error('Could not locate Excalidraw CSS in node_modules');
}

void pathToFileURL; // appease "unused import" linters
