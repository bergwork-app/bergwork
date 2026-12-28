#!/usr/bin/env node
/**
 * Rebuilds the committed WASM runtime (packages/office-editor/runtime/<app>/) from the pinned Craft sources.
 * Run fetch-upstream.mjs first. Slow (about 10 min per app on 2 cores) and memory-hungry: on the 16 GB PC run it in
 * its own unit, e.g.
 *   systemd-run --user --collect --wait -p MemoryMax=4G --unit=office-runtime \
 *     --working-directory=$PWD bash -lc 'node packages/office-editor/scripts/build-runtime.mjs word > build.log 2>&1'
 *
 * Usage: node packages/office-editor/scripts/build-runtime.mjs [word] [sheets] [slides] [--update-lock] [--manifest-only]
 *   (default: all three; --manifest-only rewrites the manifest entry from the runtime files already there)
 * Tools (versions must match upstream/craft.lock.json "toolchain"): cargo with the wasm32-unknown-unknown target,
 * wasm-bindgen (WASM_BINDGEN, else ~/.cargo/bin/wasm-bindgen, else PATH), wasm-opt (WASM_OPT, else PATH, else
 * ~/.local/opt/binaryen-version_123/bin/wasm-opt). CARGO_TARGET_DIR defaults to .upstream/target-<app>.
 *
 * Writes runtime/<app>/office-<app>.js + office-<app>_bg.wasm (gitignored), puts both into the local cache and updates
 * runtime/manifest.json (sources, patches, tool versions, files with size and sha256). Then publish-runtime.mjs, then
 * commit the manifest. The site build gives the files content-hash names (build.mjs).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { cacheFile } from './runtime-files.mjs';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(path.join(pkg, 'upstream', 'craft.lock.json'), 'utf8'));
const APPS = { word: 'wordcraft', sheets: 'gridcraft', slides: 'deckcraft' };
const apps = process.argv.slice(2).filter(a => !a.startsWith('-'));
const selected = apps.length ? apps : Object.keys(APPS);
for (const a of selected) if (!APPS[a]) throw new Error(`unknown app ${a} (word, sheets, slides)`);

const home = os.homedir();
const pick = (env, ...candidates) => process.env[env] || candidates.find(c => c && (c.includes('/') ? existsSync(c) : true));
const wasmBindgen = pick('WASM_BINDGEN', path.join(home, '.cargo/bin/wasm-bindgen'), 'wasm-bindgen');
const wasmOpt = pick('WASM_OPT', path.join(home, '.local/opt/binaryen-version_123/bin/wasm-opt'), 'wasm-opt');
const run = (cmd, args, opts = {}) => (execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts }) ?? '').trim();

const bindgenVersion = run(wasmBindgen, ['--version']).split(' ').pop();
if (bindgenVersion !== lock.toolchain.wasmBindgen) throw new Error(`wasm-bindgen ${bindgenVersion}, lock wants ${lock.toolchain.wasmBindgen}`);
const optVersion = run(wasmOpt, ['--version']);
const rustc = run('rustc', ['--version']);

// Features rustc enables by default for wasm32-unknown-unknown; wasm-opt may keep but must not add others.
// SIMD128 is on (RUSTFLAGS below): vello_cpu's fearless_simd otherwise runs its scalar fallback, which made a
// DeckCraft slide take seconds instead of milliseconds (spike 2026-11-06). All current browsers have wasm SIMD.
const FEATURES = ['--enable-simd', '--enable-bulk-memory', '--enable-sign-ext', '--enable-nontrapping-float-to-int', '--enable-mutable-globals', '--enable-reference-types', '--enable-multivalue'];

const manifestPath = path.join(pkg, 'runtime', 'manifest.json');
// The runtime store (runtime-store/wrangler.jsonc, scripts/publish-runtime.mjs).
const STORE_URL = 'https://office-runtime.fernwork.net';
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { apps: {} };
manifest.schemaVersion = 2;
manifest.storeUrl ??= STORE_URL;

for (const app of selected) {
  const upstream = APPS[app];
  const src = path.join(pkg, '.upstream', upstream);
  if (!existsSync(path.join(src, '.fernwork-patched'))) throw new Error(`${src} missing: run scripts/fetch-upstream.mjs`);
  const crate = path.join(pkg, 'rust', app);
  const targetDir = process.env.CARGO_TARGET_DIR || path.join(pkg, '.upstream', `target-${app}`);
  const t0 = Date.now();
  const out = path.join(pkg, 'runtime', app);
  if (!process.argv.includes('--manifest-only')) {
    // The shell's Cargo.lock is committed; the first build (no lock yet) starts from upstream's and writes it.
    if (!existsSync(path.join(crate, 'Cargo.lock'))) copyFileSync(path.join(src, 'Cargo.lock'), path.join(crate, 'Cargo.lock'));
    const locked = process.argv.includes('--update-lock') ? [] : ['--locked'];
    run('cargo', ['build', '--release', ...locked, '--target', 'wasm32-unknown-unknown', '-j', process.env.CARGO_JOBS || '2', '--manifest-path', path.join(crate, 'Cargo.toml')], {
      env: { ...process.env, CARGO_TARGET_DIR: targetDir, RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} -C target-feature=+simd128`.trim() },
      stdio: ['ignore', 'inherit', 'inherit']
    });
    const raw = path.join(targetDir, 'wasm32-unknown-unknown', 'release', `office_${app}.wasm`);
    const tmp = path.join(pkg, '.upstream', `bindgen-${app}`);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    run(wasmBindgen, ['--target', 'web', '--remove-name-section', '--remove-producers-section', '--out-dir', tmp, '--out-name', `office-${app}`, raw]);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    run(wasmOpt, ['-Oz', ...FEATURES, path.join(tmp, `office-${app}_bg.wasm`), '-o', path.join(out, `office-${app}_bg.wasm`)]);
    for (const f of readdirSync(tmp)) if (f.endsWith('.js') || f.endsWith('.d.ts')) copyFileSync(path.join(tmp, f), path.join(out, f));
  }
  const wasm = readFileSync(path.join(out, `office-${app}_bg.wasm`));
  const patchDir = path.join(pkg, 'upstream', 'patches', upstream);
  const patches = existsSync(patchDir) ? readdirSync(patchDir).filter(f => f.endsWith('.patch')).sort() : [];
  // Builds of different apps may run in parallel: merge into the manifest as it is now.
  if (existsSync(manifestPath)) Object.assign(manifest.apps, JSON.parse(readFileSync(manifestPath, 'utf8')).apps);
  manifest.apps[app] = {
    upstream: { name: upstream, ...lock.repos[upstream] },
    patches: patches.map(p => ({ file: p, sha256: createHash('sha256').update(readFileSync(path.join(patchDir, p))).digest('hex') })),
    tools: { rustc, rustflags: '-C target-feature=+simd128', wasmBindgen: bindgenVersion, wasmOpt: optVersion, wasmOptFlags: ['-Oz', ...FEATURES] },
    wasm: {
      file: `${app}/office-${app}_bg.wasm`,
      bytes: wasm.length,
      brotliBytes: zlib.brotliCompressSync(wasm, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
      sha256: createHash('sha256').update(wasm).digest('hex')
    },
    // The files themselves stay out of git: cached locally, published to the store (scripts/runtime-files.mjs).
    files: readdirSync(out).filter(f => f.endsWith('.js') || f.endsWith('.wasm')).sort().map(name => {
      const file = path.join(out, name);
      return { name, bytes: statSync(file).size, sha256: cacheFile(file) };
    }),
    builtAt: new Date().toISOString(),
    buildSeconds: Math.round((Date.now() - t0) / 1000)
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`${app}: ${(wasm.length / 1e6).toFixed(1)} MB raw, ${(manifest.apps[app].wasm.brotliBytes / 1e6).toFixed(1)} MB brotli`);
}
