#!/usr/bin/env node
// Assembles apps/bergwork-pdf/dist/, the frontendDist of the Tauri app and the web app at /app/pdf/ on bergwork.app:
//
//   dist/                                      <- web/ built with Vite (host page on the design base, owned here)
//   dist/tools/vendor/{pdf-tools,pdf-runtime}/ <- the PDF editor shared with Fernwork (packages/pdf-editor/build.mjs)
//   dist/tools/vendor/tesseract-5.0.4/         <- packages/ocr-tesseract
//   dist/tools/vendor/libheif-js-1.23.5/       <- packages/web-kit/static
//   dist/tools/js/converters/heic-decode-worker.js
//                                              <- packages/web-kit/static, with libheif addressed relative to it
//
// The editor finds its workers, WASM and fonts below tools/vendor/ next to the page (web/src/editor.ts sets
// globalThis.__pdfEditorVendor), so the same dist/ serves the desktop app and /app/pdf/. Its look is berg:work's:
// web/src/bergwork-pdf.css maps the editor's --pdf-* tokens onto the design base.
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const packages = path.resolve(appDir, '..', '..', 'packages');
const distDir = path.join(appDir, 'dist');
const vendorTarget = path.join(distDir, 'tools', 'vendor');

async function sizeOf(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    bytes += (await stat(path.join(entry.parentPath, entry.name))).size;
    files += 1;
  }
  return { bytes, files };
}

// Vite empties dist/ rather than deleting it, so a static server running in it (browser preview) keeps working.
execFileSync('npx', ['vite', 'build', '--logLevel', 'warn'], { cwd: appDir, stdio: 'inherit', shell: process.platform === 'win32' });
await mkdir(vendorTarget, { recursive: true });
execFileSync(process.execPath, [path.join(packages, 'pdf-editor', 'build.mjs'), '--out', vendorTarget], { stdio: 'inherit' });
for (const [from, to] of [
  [path.join(packages, 'ocr-tesseract', 'tesseract-5.0.4'), path.join(vendorTarget, 'tesseract-5.0.4')],
  [path.join(packages, 'web-kit', 'static', 'libheif-js-1.23.5'), path.join(vendorTarget, 'libheif-js-1.23.5')],
]) {
  await rm(to, { recursive: true, force: true });
  await cp(from, to, { recursive: true });
}

// The HEIC worker loads libheif from the root of fernwork.net. The pair keeps its relative place here, so one
// relative path serves the desktop app and /app/pdf/. libheif stays a separate, replaceable file (LGPL-3.0).
const heicWorker = await readFile(path.join(packages, 'web-kit', 'static', 'heic-decode-worker.js'), 'utf8');
const relativeHeicWorker = heicWorker.replaceAll("'/tools/vendor/", "'../../vendor/");
if (relativeHeicWorker.includes('/tools/')) {
  console.error('build-frontend: the HEIC worker addresses /tools/ in a way this build does not rewrite.');
  process.exit(1);
}
await mkdir(path.join(distDir, 'tools', 'js', 'converters'), { recursive: true });
await writeFile(path.join(distDir, 'tools', 'js', 'converters', 'heic-decode-worker.js'), relativeHeicWorker);

// Licences view data (Settings → Licences). Rust crates are listed when cargo is there (every app build).
try {
  execFileSync(process.execPath, [path.join(appDir, 'scripts', 'collect-licenses.mjs')], { stdio: 'inherit' });
} catch (error) {
  console.warn(`build-frontend: licence list not generated (${error.message}); the Licences view will say so.`);
}

// `bergwork-pdf --mcp-stdio` (crates/agent-mcp): the CLI's engine page and command layer for the hidden window, and the
// tool list Rust answers `tools/list` with – both from apps/bergwork-pdf/cli, so CLI and app offer the same tools.
{
  const { bundleEnginePage } = await import('../headless/bundle.mjs');
  const { CLI_INTERNALS } = await import('../cli/lib/engine-host.mjs');
  const { manifest } = await import('../cli/lib/manifest.mjs');
  const { buildCommit } = await import('../../../packages/ui-bergwork/schliff/agents/buildInfo.mjs');
  const mcpDir = path.join(distDir, 'mcp');
  await bundleEnginePage({ entry: path.join(appDir, 'cli', 'page', 'mcp-host.js'), html: path.join(appDir, 'cli', 'page', 'mcp.html'), outDir: mcpDir, internals: CLI_INTERNALS, bundleName: 'mcp.js' });
  await rm(path.join(mcpDir, 'inputs.json'), { force: true }); // machine paths; only the CLI's cache needs them
  await writeFile(path.join(mcpDir, 'tools.json'), JSON.stringify({ ...manifest(), commit: buildCommit(appDir) }));
}

const { bytes, files } = await sizeOf(distDir);
console.log(`build-frontend: ${path.relative(process.cwd(), distDir) || '.'} (${files} files, ${(bytes / 2 ** 20).toFixed(1)} MiB)`);
