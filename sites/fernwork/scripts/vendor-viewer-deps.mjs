#!/usr/bin/env node
// Bundles the npm packages the viewers and converters load at runtime into single ES modules under tools/vendor/, so
// these tools no longer depend on a third-party CDN. Run from the repo root after `npm ci` in vendor/build.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { build } = createRequire(join(repo, 'vendor/build/package.json'))('esbuild');

const PACKAGES = [
  { name: 'utif2', version: '4.1.0', entry: "export { default } from 'utif2';" },
  { name: 'dxf', version: '5.3.1', entry: "export { Helper } from 'dxf';" },
  { name: 'shpjs', version: '6.1.0', entry: "export { default, parseShp, parseDbf, parseZip } from 'shpjs';" },
  { name: 'proj4', version: '2.11.0', entry: "export { default } from 'proj4';" },
  { name: 'jszip', version: '3.10.1', entry: "export { default } from 'jszip';", file: 'jszip.esm.js' },
  {
    name: 'three',
    version: '0.160.0',
    file: 'three-viewers.js',
    // One module instance for the core and its add-ons, so instanceof checks in the loaders hold.
    entry: `export * as THREE from 'three';
export { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
export { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
export { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
export { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
export { PCDLoader } from 'three/examples/jsm/loaders/PCDLoader.js';
export { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';`,
  },
  {
    name: 'web-ifc',
    version: '0.0.68',
    file: 'web-ifc-api.js',
    entry: "export * from 'web-ifc';",
    copy: ['web-ifc.wasm', 'web-ifc-mt.wasm', 'web-ifc-mt.worker.js'],
  },
  {
    name: 'duckdb',
    version: '1.28.0',
    package: '@duckdb/duckdb-wasm',
    file: 'duckdb-browser.js',
    entry: "export * from '@duckdb/duckdb-wasm';",
    copy: ['dist/duckdb-mvp.wasm', 'dist/duckdb-eh.wasm', 'dist/duckdb-browser-mvp.worker.js', 'dist/duckdb-browser-eh.worker.js'],
  },
  { name: 'sql.js', version: '1.10.2', copy: ['dist/sql-wasm.js', 'dist/sql-wasm.wasm'] },
];

const work = mkdtempSync(join(tmpdir(), 'fernwork-vendor-'));
writeFileSync(join(work, 'package.json'), '{"private":true}');
execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps', ...PACKAGES.map((pkg) => `${pkg.package ?? pkg.name}@${pkg.version}`)], { cwd: work, stdio: 'ignore' });

function licenseText(packageDir) {
  const name = readdirSync(packageDir).find((file) => /^licen[cs]e/i.test(file));
  return name ? readFileSync(join(packageDir, name), 'utf8').trim() : '';
}

function writeReadme(outDir, title, summary, files) {
  const hashes = files.map((file) => `- \`${file}\`: SHA-256 \`${createHash('sha256').update(readFileSync(join(outDir, file))).digest('hex')}\``);
  const readme = join(outDir, 'README.fernwork.md');
  const heading = existsSync(readme) ? `${readFileSync(readme, 'utf8').trim()}\n\n` : `# ${title}\n\n`;
  writeFileSync(readme, `${heading}${summary}\n\n${hashes.join('\n')}\n`);
}

for (const pkg of PACKAGES) {
  const packageName = pkg.package ?? pkg.name;
  const outDir = join(repo, 'tools/vendor', `${pkg.name}-${pkg.version}`);
  mkdirSync(outDir, { recursive: true });
  const packageDir = join(work, 'node_modules', packageName);
  const copied = (pkg.copy ?? []).map((file) => {
    copyFileSync(join(packageDir, file), join(outDir, basename(file)));
    return basename(file);
  });
  let bundled = [packageName];
  if (pkg.entry) {
    const entry = join(work, `${pkg.name}-entry.mjs`);
    writeFileSync(entry, pkg.entry);
    const { metafile } = await build({
      entryPoints: [entry],
      outfile: join(outDir, pkg.file ?? `${pkg.name}.js`),
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2020',
      minify: true,
      legalComments: 'none',
      metafile: true,
      logLevel: 'error',
      loader: { '.wasm': 'empty' },
    });
    bundled = [...new Set(Object.keys(metafile.inputs)
      .map((input) => input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1])
      .filter(Boolean))].sort();
  }
  const details = bundled.map((name) => {
    const dir = join(work, 'node_modules', name);
    return { name, version: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version, dir };
  });
  writeFileSync(join(outDir, 'LICENSES.txt'), `${details.map(({ name, version, dir }) =>
    `${name} ${version}\n${'='.repeat(40)}\n${licenseText(dir)}`).join('\n\n')}\n`);
  const files = [...(pkg.entry ? [pkg.file ?? `${pkg.name}.js`] : []), ...copied];
  writeReadme(outDir, `${packageName} ${pkg.version}`, `Unmodified build of \`${packageName}@${pkg.version}\` made by \`scripts/vendor-viewer-deps.mjs\`.
Includes: ${details.map(({ name, version }) => `${name} ${version}`).join(', ')}. Their licences are in \`LICENSES.txt\`.`, files);
  console.log(`${pkg.name} ${pkg.version}: ${files.join(', ')}; ${bundled.join(', ')}`);
}

rmSync(work, { recursive: true, force: true });
