#!/usr/bin/env node
/**
 * Puts the code Fernwork shares with berg:work where fernwork.net serves it. The targets are gitignored build
 * output; edit the sources in packages/ instead.
 *
 *   packages/pdf-editor (built)            -> tools/vendor/pdf-tools/, tools/vendor/pdf-runtime/
 *   packages/ocr-tesseract/tesseract-5.0.4 -> tools/vendor/tesseract-5.0.4/
 *   packages/web-kit/static/               -> tools/js/converters/heic-decode-worker.js, tools/vendor/libheif-js-1.23.5/
 *   packages/image-editor (image-pro/)     -> tools/vendor/image-pro/ (Image Pro, tools/image-pro.html)
 *   packages/office-editor (built)         -> tools/vendor/office/ (the ArtCraft engines and their worker; the Office
 *                                             pages are gone since 2026-11-13, the engines stay for the converters)
 *
 * The shared browser helpers (packages/web-kit/src) are not copied: assets/*.js re-export them, serve.py serves
 * /packages/ from the repository and build.mjs copies them into dist/.
 *
 * Usage: node scripts/prepare-shared.mjs [--if-missing]
 *   --if-missing  skip a build whose output exists (tools/vendor/pdf-tools/oo-pdf-tools.js,
 *                 tools/vendor/image-pro/image-pro.js, tools/vendor/office/office.js)
 *
 * Every Playwright run calls this (test/global-setup.ts). When nothing it builds from changed since the last build in
 * this checkout (packages/, image-pro/ and the lockfile at HEAD plus uncommitted changes, the build environment), it
 * stops after the stamp check: tools/vendor/.prepare-stamp. FW_PREPARE_FORCE=1 builds anyway.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packages = path.resolve(site, '..', '..', 'packages');
const vendor = path.join(site, 'tools', 'vendor');

// Parallel test runs (each global setup calls this) would delete folders another run is still copying: one run at a
// time, the others wait. mkdir is atomic; a lock older than 20 minutes is from a crashed run.
const lock = path.join(vendor, '.prepare-shared.lock');
mkdirSync(vendor, { recursive: true });
for (;;) {
  try { mkdirSync(lock); break; } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    try { if (Date.now() - statSync(lock).mtimeMs > 20 * 60_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
const unlock = () => rmSync(lock, { recursive: true, force: true });
process.on('exit', unlock);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { unlock(); process.exit(130); });

// The stamp: what the outputs are built from. Without git (a copied tree) there is no stamp and every run builds.
function stamp() {
  const repo = path.resolve(site, '..', '..');
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 256 << 20 });
  const inputs = ['packages', 'sites/fernwork/image-pro', 'package-lock.json'];
  const tree = git('rev-parse', ...inputs.map(input => `HEAD:${input}`));
  if (tree.status !== 0) return null;
  const diff = git('diff', 'HEAD', '--binary', '--', ...inputs);
  const untracked = git('ls-files', '--others', '--exclude-standard', '--', ...inputs).stdout.split('\n').filter(Boolean)
    .map(file => { try { return `${file} ${statSync(path.join(repo, file)).mtimeMs}`; } catch { return file; } });
  return createHash('sha256').update([tree.stdout, diff.stdout, ...untracked, process.env.NODE_OPTIONS ?? '',
    process.env.FERNWORK_BUNDLE_MINIFY ?? '', process.argv.includes('--if-missing') ? 'if-missing' : ''].join('\n')).digest('hex');
}
const stampFile = path.join(vendor, '.prepare-stamp');
const current = process.env.FW_PREPARE_FORCE === '1' ? null : stamp();
const outputs = ['pdf-tools/oo-pdf-tools.js', 'office/office.js', 'image-pro/image-pro.js'].map(file => path.join(vendor, file));
if (current && outputs.every(existsSync) && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === current) {
  console.log(`prepare-shared: up to date (${current.slice(0, 12)}, tools/vendor/.prepare-stamp)`);
  process.exit(0);
}
rmSync(stampFile, { force: true });

async function mirror(from, to) {
  await rm(to, { recursive: true, force: true });
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
}

await mirror(path.join(packages, 'ocr-tesseract', 'tesseract-5.0.4'), path.join(vendor, 'tesseract-5.0.4'));
await mirror(path.join(packages, 'web-kit', 'static', 'libheif-js-1.23.5'), path.join(vendor, 'libheif-js-1.23.5'));
await mirror(path.join(packages, 'web-kit', 'static', 'heic-decode-worker.js'),
  path.join(site, 'tools', 'js', 'converters', 'heic-decode-worker.js'));

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const ifMissing = process.argv.includes('--if-missing');
if (!(ifMissing && existsSync(path.join(vendor, 'pdf-tools', 'oo-pdf-tools.js')))) {
  run(process.execPath, [path.join(packages, 'pdf-editor', 'build.mjs'), '--out', vendor], site);
}

// Office engines: no Office pages since 2026-11-13, kept for the converters (wave13/fix-convert). Writes
// tools/vendor/office/ (the app bundle, unused by any page now, the worker, the engines named by content hash,
// runtime-manifest.json).
if (!(ifMissing && existsSync(path.join(vendor, 'office', 'office.js')))) {
  run(process.execPath, [path.join(packages, 'office-editor', 'build.mjs'), '--out', vendor], site);
}

// Image Pro: the image editor keeps its own lockfile (packages/image-editor), so it is installed on its own.
if (!(ifMissing && existsSync(path.join(vendor, 'image-pro', 'image-pro.js')))) {
  const editor = path.join(packages, 'image-editor');
  if (!existsSync(path.join(editor, 'node_modules', 'pixi.js'))) run('npm', ['ci', '--no-audit', '--no-fund'], editor);
  const vite = path.resolve(site, '..', '..', 'node_modules', 'vite', 'bin', 'vite.js');
  run(process.execPath, [vite, 'build', '--logLevel', 'warn'], path.join(site, 'image-pro'));
}

if (current) writeFileSync(stampFile, `${current}\n`);
