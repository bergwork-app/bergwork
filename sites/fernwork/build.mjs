#!/usr/bin/env node
/**
 * Builds fernwork.net into dist/, the folder Cloudflare deploys (wrangler.jsonc, assets.directory).
 *
 *   1. scripts/prepare-shared.mjs builds the PDF editor (packages/pdf-editor) and copies Tesseract, libheif and the HEIC
 *      worker into the site's tree (gitignored there).
 *   2. Every file of this folder that .assetsignore does not exclude is copied to dist/ (tests, tooling and notes stay
 *      out; .assetsignore uses .gitignore syntax).
 *   3. packages/web-kit/src goes to dist/packages/web-kit/src: assets/*.js re-export those modules by that URL.
 *   4. The repository's LICENSE and LICENSES/THIRD_PARTY.md stay public at /LICENSE and /LICENSES/THIRD_PARTY.md (the
 *      LGPL notice of libheif points there).
 *
 * Usage: node build.mjs (npm run build). Node 22, the root workspace installed (npm ci in the repository root).
 */
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ignore from 'ignore';
import { insertAddress } from '../postal.mjs';

const site = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(site, '..', '..', 'packages');
const dist = path.join(site, 'dist');

const prepared = spawnSync(process.execPath, [path.join(site, 'scripts', 'prepare-shared.mjs')], { stdio: 'inherit' });
if (prepared.status !== 0) process.exit(prepared.status ?? 1);

const rules = ignore().add(await readFile(path.join(site, '.assetsignore'), 'utf8')).add(['dist/', '.wrangler/', 'build.mjs']);

await rm(dist, { recursive: true, force: true });
let files = 0;
let bytes = 0;
const tooLarge = [];
async function copyTree(relative) {
  for (const entry of await readdir(path.join(site, relative), { withFileTypes: true })) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (rules.ignores(entry.isDirectory() ? `${rel}/` : rel)) continue;
    if (entry.isDirectory()) {
      await copyTree(rel);
    } else if (entry.isFile()) {
      const size = (await stat(path.join(site, rel))).size;
      // Cloudflare serves at most 25 MiB per static asset.
      if (size > 25 * 1024 * 1024) tooLarge.push(`${rel} (${(size / 2 ** 20).toFixed(1)} MiB)`);
      await mkdir(path.dirname(path.join(dist, rel)), { recursive: true });
      await cp(path.join(site, rel), path.join(dist, rel));
      files += 1;
      bytes += size;
    }
  }
}
await copyTree('');
await cp(path.join(packages, 'web-kit', 'src'), path.join(dist, 'packages', 'web-kit', 'src'), { recursive: true });
const repo = path.resolve(site, '..', '..');
await cp(path.join(repo, 'LICENSE'), path.join(dist, 'LICENSE'));
await cp(path.join(repo, 'LICENSES', 'THIRD_PARTY.md'), path.join(dist, 'LICENSES', 'THIRD_PARTY.md'));

if (tooLarge.length) {
  console.error(`build: files above Cloudflare's 25 MiB limit:\n  ${tooLarge.join('\n  ')}`);
  process.exit(1);
}
await insertAddress(dist, 'fernwork');
console.log(`build: dist/ (${files} files, ${(bytes / 2 ** 20).toFixed(1)} MiB)`);
