#!/usr/bin/env node
/**
 * Builds the PDF editor for every product (Fernwork's PDF Tools, berg:work PDF).
 *
 * Usage: node packages/pdf-editor/build.mjs [--out <vendor-dir>]
 *
 * Writes into <vendor-dir> (default packages/pdf-editor/dist):
 *   pdf-tools/   oo-pdf-tools.js + chunks/ (the editor), oo-pdf-tools.css (base theme + ui/ui.css), pdfium-worker.js,
 *                pdfium.wasm, qpdf.wasm, harfbuzz/, fallback-fonts/, licenses.json and licence texts
 *   pdf-runtime/ PDF.js and pdf-lib as the editor loads them, with standard fonts and CMaps
 *
 * A product serves <vendor-dir> as tools/vendor/ next to its page. The editor addresses these files as
 * "/tools/vendor/…"; each such literal starts at globalThis.__pdfEditorVendor when the host sets it (berg:work runs
 * at /app/pdf/ and in the desktop app) and stays "/tools/vendor/" otherwise (fernwork.net). The OCR engine
 * (packages/ocr-tesseract) and the HEIC worker (packages/web-kit/static) are copied by the product builds.
 *
 * FERNWORK_BUNDLE_MINIFY=0 keeps function names for CPU profiles.
 */
import esbuild from 'esbuild';
import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDeterministicHarfBuzzDisposal } from './src/pdf-editor/text/harfbuzz-runtime-disposal.js';
import { BUNDLED_FONT_LIBRARY } from './src/pdf-editor/interaction/bundled-font-library.js';
import { patchPdfjsApi, patchPdfjsWorker } from './scripts/pdfjs-worker-patches.mjs';

const MINIFY = process.env.FERNWORK_BUNDLE_MINIFY !== '0';
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, 'package.json'));
const outArg = process.argv.indexOf('--out');
const vendorOutDir = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(here, 'dist'));
const pdfToolsOutDir = path.join(vendorOutDir, 'pdf-tools');
const pdfRuntimeOutDir = path.join(vendorOutDir, 'pdf-runtime');
const verifiedPdfiumRuntimeDir = path.join(here, 'pdfium', 'runtime');
const tesseractDir = path.resolve(here, '../ocr-tesseract/tesseract-5.0.4');
const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._].*)?$/i;
const VENDOR_GLOBAL = '__pdfEditorVendor';

/** The installed directory of an npm package, wherever the workspace hoisted it. */
function packageDir(name) {
  try {
    return path.dirname(require.resolve(`${name}/package.json`));
  } catch {
    let dir = path.dirname(require.resolve(name));
    while (!existsSync(path.join(dir, 'package.json')) || path.basename(path.dirname(dir)) === 'dist') {
      const parent = path.dirname(dir);
      if (parent === dir) throw new Error(`build: cannot find the package directory of ${name}`);
      dir = parent;
    }
    return dir;
  }
}

// pdfstudio's Emscripten wrapper contains guarded Node fallbacks for file: URLs. They are unreachable in the
// browser build, but esbuild still resolves their dynamic `node:` imports. Replace only those built-ins with
// throwing stubs so the production bundle has no Node module dependency at all.
const browserNodeFallbackPlugin = {
  name: 'browser-node-fallback-stubs',
  setup(build) {
    build.onResolve({ filter: /^node:/ }, args => ({ path: args.path, namespace: 'browser-node-fallback' }));
    build.onLoad({ filter: /.*/, namespace: 'browser-node-fallback' }, () => ({
      loader: 'js',
      contents: `
        const unavailable = () => { throw new Error(${JSON.stringify('Node fallback requested in the browser PDF bundle.')}); };
        export const readFile = unavailable;
        export const createRequire = () => unavailable;
        export default {};
      `,
    }));
  },
};

await fs.mkdir(pdfToolsOutDir, { recursive: true });
await buildPdfTools();

async function buildPdfTools() {
  console.log(`[pdf-editor] bundling the editor -> ${pdfToolsOutDir}`);
  const outFile = path.join(pdfToolsOutDir, 'oo-pdf-tools.js');
  await fs.rm(path.join(pdfToolsOutDir, 'chunks'), { recursive: true, force: true });
  const shellBuild = await esbuild.build({
    metafile: true,
    // Resolve node_modules through the path as written, not its realpath: git worktrees may symlink node_modules
    // to the main checkout, and realpaths would change chunk hashes between checkouts.
    preserveSymlinks: true,
    entryPoints: [path.join(here, 'src/pdf-tools-shell.jsx')],
    outdir: pdfToolsOutDir,
    entryNames: 'oo-pdf-tools',
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    plugins: [browserNodeFallbackPlugin],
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
      global: 'globalThis',
    },
    logLevel: 'warning',
  });
  const rewritten = await rewriteVendorPaths();
  // The base theme, then the building blocks (src/pdf-editor/ui/ui.css), which must win over the theme's old rules.
  const css = await Promise.all(['src/pdf-tools-theme.css', 'src/pdf-editor/ui/ui.css']
    .map(file => fs.readFile(path.join(here, file), 'utf8')));
  await fs.writeFile(path.join(pdfToolsOutDir, 'oo-pdf-tools.css'), css.join('\n'));

  const workerBuild = await buildPdfiumWorker();
  await fs.copyFile(path.join(verifiedPdfiumRuntimeDir, 'pdfium.wasm'), path.join(pdfToolsOutDir, 'pdfium.wasm'));
  for (const license of ['LICENSE-EMBEDPDF.txt', 'LICENSE-PDFIUM.txt']) {
    await fs.copyFile(path.join(verifiedPdfiumRuntimeDir, '..', license), path.join(pdfToolsOutDir, license));
  }
  const pdfstudio = packageDir('pdfstudio');
  await fs.copyFile(path.join(pdfstudio, 'dist/wasm/qpdf.wasm'), path.join(pdfToolsOutDir, 'qpdf.wasm'));
  await fs.copyFile(path.join(pdfstudio, 'LICENSE'), path.join(pdfToolsOutDir, 'LICENSE-QPDF-WASM.txt'));
  await fs.copyFile(path.join(packageDir('node-forge'), 'LICENSE'), path.join(pdfToolsOutDir, 'LICENSE-NODE-FORGE.txt'));

  const harfbuzz = packageDir('harfbuzzjs');
  const harfbuzzOutDir = path.join(pdfToolsOutDir, 'harfbuzz');
  await fs.mkdir(harfbuzzOutDir, { recursive: true });
  for (const file of ['index.mjs', 'harfbuzz.js', 'harfbuzz.wasm']) {
    await fs.copyFile(path.join(harfbuzz, 'dist', file), path.join(harfbuzzOutDir, file));
  }
  const harfbuzzPackage = JSON.parse(await fs.readFile(path.join(harfbuzz, 'package.json'), 'utf8'));
  const harfbuzzIndexPath = path.join(harfbuzzOutDir, 'index.mjs');
  await fs.writeFile(
    harfbuzzIndexPath,
    addDeterministicHarfBuzzDisposal(await fs.readFile(harfbuzzIndexPath, 'utf8'), harfbuzzPackage.version),
    'utf8',
  );

  const fallbackFontOutDir = path.join(pdfToolsOutDir, 'fallback-fonts');
  await fs.mkdir(fallbackFontOutDir, { recursive: true });
  for (const [fontPackage, file] of [
    ['fonts-latin', 'NotoSans-Regular.ttf'],
    ['fonts-arabic', 'NotoNaskhArabic-Regular.ttf'],
    ['fonts-hebrew', 'NotoSansHebrew-Regular.ttf'],
  ]) {
    await fs.copyFile(path.join(packageDir(`@embedpdf/${fontPackage}`), 'fonts', file), path.join(fallbackFontOutDir, file));
  }
  await fs.copyFile(path.join(packageDir('@embedpdf/fonts-latin'), 'LICENSE'), path.join(fallbackFontOutDir, 'LICENSE-NOTO.txt'));
  const bundledFallbackFontDir = path.join(here, 'assets/fallback-fonts');
  for (const file of ['NotoSansDevanagari-Variable.ttf', 'NotoSansSC-Regular.ttf', 'LICENSE-NOTO-DEVANAGARI.txt', 'LICENSE-NOTO-CJK.txt']) {
    await fs.copyFile(path.join(bundledFallbackFontDir, file), path.join(fallbackFontOutDir, file));
  }
  // The font library of the font picker (scripts/import-pdf-font-library.py), served as is.
  await fs.cp(path.join(bundledFallbackFontDir, 'latin'), path.join(fallbackFontOutDir, 'latin'), { recursive: true, force: true });

  await fs.mkdir(pdfRuntimeOutDir, { recursive: true });
  const pdfLib = packageDir('pdf-lib');
  const pdfjs = packageDir('pdfjs-dist');
  for (const [source, destination] of [
    [path.join(pdfLib, 'dist/pdf-lib.esm.min.js'), 'pdf-lib.esm.min.js'],
    [path.join(pdfLib, 'LICENSE.md'), 'LICENSE-PDFLIB.md'],
    [path.join(pdfjs, 'LICENSE'), 'LICENSE-PDFJS.txt'],
  ]) {
    await fs.copyFile(source, path.join(pdfRuntimeOutDir, destination));
  }
  // PDF.js's worker with the editor's patches (scripts/pdfjs-worker-patches.mjs): it reads text as PDFium does.
  const pdfjsVersion = JSON.parse(await fs.readFile(path.join(pdfjs, 'package.json'), 'utf8')).version;
  await fs.writeFile(path.join(pdfRuntimeOutDir, 'pdf.min.mjs'),
    patchPdfjsApi(await fs.readFile(path.join(pdfjs, 'build/pdf.min.mjs'), 'utf8'), pdfjsVersion), 'utf8');
  await fs.writeFile(path.join(pdfRuntimeOutDir, 'pdf.worker.min.mjs'),
    patchPdfjsWorker(await fs.readFile(path.join(pdfjs, 'build/pdf.worker.min.mjs'), 'utf8'), pdfjsVersion), 'utf8');
  for (const directory of ['standard_fonts', 'cmaps']) {
    await fs.cp(path.join(pdfjs, directory), path.join(pdfRuntimeOutDir, directory), { recursive: true, force: true });
  }

  await writePdfToolsLicenses([shellBuild.metafile, workerBuild.metafile]);
  console.log(`[pdf-editor] done (${rewritten} vendor paths follow globalThis.${VENDOR_GLOBAL})`);
}

/**
 * The editor addresses its workers, WebAssembly, fonts and runtimes as "/tools/vendor/…" and the HEIC worker as
 * "/tools/js/converters/heic-decode-worker.js". Each such literal starts at the host's vendor root instead, when the
 * host sets one; the HEIC worker sits at ../js/converters/ next to the vendor root in every product.
 */
async function rewriteVendorPaths() {
  const fallback = `(globalThis.${VENDOR_GLOBAL}??"/tools/vendor/")+"`;
  const heicWorker = '"/tools/js/converters/heic-decode-worker.js"';
  let rewritten = 0;
  for (const entry of await fs.readdir(pdfToolsOutDir, { recursive: true })) {
    if (!entry.endsWith('.js') || entry === 'pdfium-worker.js') continue;
    const file = path.join(pdfToolsOutDir, entry);
    const code = (await fs.readFile(file, 'utf8')).replace(/[ \t]+$/gm, '');
    const next = code.replaceAll('"/tools/vendor/', () => { rewritten += 1; return fallback; })
      .replaceAll(heicWorker, () => { rewritten += 1; return `${fallback}../js/converters/heic-decode-worker.js"`; });
    if (/["'`]\/tools\/(vendor|js)\//.test(next.replaceAll('??"/tools/vendor/")', ''))) {
      throw new Error(`build: ${entry} has a /tools/ path that is not a known double-quoted literal; extend the rewrite.`);
    }
    await fs.writeFile(file, next, 'utf8');
  }
  return rewritten;
}

async function licenceTexts(dir, prefix = '') {
  let names = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const texts = [];
  for (const name of names.filter(item => LICENSE_FILE.test(item)).sort()) {
    const file = path.join(dir, name);
    if (!(await fs.stat(file)).isFile()) continue;
    texts.push({ file: `${prefix}${name}`, text: (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n').trim() });
  }
  return texts;
}

async function namedTexts(dir, names) {
  const texts = [];
  for (const name of names) {
    texts.push({ file: name, text: (await fs.readFile(path.join(dir, name), 'utf8')).replace(/\r\n/g, '\n').trim() });
  }
  return texts;
}

// licenses.json next to the bundle: every third-party component the PDF editor ships (npm packages actually
// bundled, per esbuild's metafile, plus the WebAssembly engines and the PDF.js/pdf-lib/Tesseract runtimes). Hosts
// show it in their licence view. Deterministic.
async function writePdfToolsLicenses(metafiles) {
  const packages = new Set();
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile.inputs)) {
      const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
      if (match) packages.add(match[1]);
    }
  }
  const components = [];
  for (const name of [...packages].sort()) {
    const dir = packageDir(name);
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
    components.push({
      name,
      version: manifest.version,
      licence: typeof manifest.license === 'string' ? manifest.license : manifest.license?.type || 'unspecified',
      url: (repository || manifest.homepage || `https://www.npmjs.com/package/${name}`).replace(/^git\+/, '').replace(/\.git$/, ''),
      texts: await licenceTexts(dir),
    });
  }
  const latinFonts = path.join(pdfToolsOutDir, 'fallback-fonts', 'latin');
  const fontLicenseFiles = [...new Set(BUNDLED_FONT_LIBRARY.map(entry => entry.license.file))].sort();
  components.push(
    { name: 'PDFium', licence: 'BSD-3-Clause', url: 'https://pdfium.googlesource.com/pdfium/', texts: await namedTexts(pdfToolsOutDir, ['LICENSE-PDFIUM.txt']) },
    { name: 'EmbedPDF PDFium build', licence: 'MIT', url: 'https://github.com/embedpdf/embed-pdf-viewer', texts: await namedTexts(pdfToolsOutDir, ['LICENSE-EMBEDPDF.txt']) },
    { name: 'qpdf (WebAssembly)', licence: 'Apache-2.0', url: 'https://github.com/qpdf/qpdf', texts: await namedTexts(pdfToolsOutDir, ['LICENSE-QPDF-WASM.txt']) },
    { name: 'PDF.js', licence: 'Apache-2.0', url: 'https://github.com/mozilla/pdf.js', texts: await namedTexts(pdfRuntimeOutDir, ['LICENSE-PDFJS.txt']) },
    { name: 'pdf-lib (runtime build)', licence: 'MIT', url: 'https://github.com/Hopding/pdf-lib', texts: await namedTexts(pdfRuntimeOutDir, ['LICENSE-PDFLIB.md']) },
    { name: 'Tesseract.js and language data', licence: 'Apache-2.0', url: 'https://github.com/naptha/tesseract.js', texts: (await namedTexts(path.join(tesseractDir, 'licenses'), (await fs.readdir(path.join(tesseractDir, 'licenses'))).sort())).map(text => ({ ...text, file: `licenses/${text.file}` })) },
    {
      name: 'Bundled PDF font library',
      licence: [...new Set(BUNDLED_FONT_LIBRARY.map(entry => entry.license.spdx))].sort().join(', '),
      url: 'https://github.com/google/fonts',
      fonts: BUNDLED_FONT_LIBRARY.map(entry => ({
        family: entry.family,
        category: entry.category,
        licence: entry.license.spdx,
        licenceFile: `fallback-fonts/latin/${entry.license.file}`,
        source: entry.license.url,
      })),
      texts: (await namedTexts(latinFonts, fontLicenseFiles)).map(text => ({ ...text, file: `fallback-fonts/latin/${text.file}` })),
    },
  );
  await fs.writeFile(path.join(pdfToolsOutDir, 'licenses.json'), `${JSON.stringify({ schemaVersion: 1, components }, null, 1)}\n`, 'utf8');
}

async function buildPdfiumWorker() {
  const outFile = path.join(pdfToolsOutDir, 'pdfium-worker.js');
  const result = await esbuild.build({
    metafile: true,
    preserveSymlinks: true,
    entryPoints: [path.join(here, 'src/pdfium-worker.js')],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    // The pinned multi-environment Emscripten glue imports this Node builtin only inside its Node-environment
    // guard. Keep that unreachable browser branch external; never alter the matching generated runtime artifact.
    external: ['module'],
    plugins: [{
      name: 'external-harfbuzz-runtime',
      setup(build) {
        build.onResolve({ filter: /^harfbuzzjs$/ }, () => ({ path: './harfbuzz/index.mjs', external: true }));
      },
    }],
    target: ['es2022'],
    minify: MINIFY,
    sourcemap: false,
    define: {
      'process.env.NODE_ENV': '"production"',
      global: 'globalThis',
    },
    logLevel: 'warning',
  });
  await fs.writeFile(outFile, (await fs.readFile(outFile, 'utf8')).replace(/[ \t]+$/gm, ''), 'utf8');
  return result;
}
