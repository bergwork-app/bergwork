#!/usr/bin/env node
/**
 * Publishes the runtime files runtime/manifest.json names to the runtime store (the static-asset Worker
 * `fernwork-office-runtime`, runtime-store/wrangler.jsonc). Run after build-runtime.mjs and before committing the
 * manifest, so that fernwork.net's build (Workers Builds) can download what the committed manifest names.
 *
 * The store keeps every version ever published: the local store directory
 * (~/.cache/fernwork/office-runtime-store, override FERNWORK_OFFICE_RUNTIME_STORE) accumulates files and is deployed
 * as a whole. If it is lost, rebuild it from the store before publishing: every older manifest in git lists its
 * hashes, and `<storeUrl>/<sha256>` serves them.
 *
 * Usage: node packages/office-editor/scripts/publish-runtime.mjs   (needs wrangler logged in to the Fernwork account)
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyIntoStore, pkg, readManifest } from './runtime-files.mjs';

const storeDir = process.env.FERNWORK_OFFICE_RUNTIME_STORE || path.join(os.homedir(), '.cache', 'fernwork', 'office-runtime-store');
const added = copyIntoStore(storeDir);
const deployDir = path.join(pkg, 'runtime-store', '.store');
rmSync(deployDir, { recursive: true, force: true });
mkdirSync(deployDir, { recursive: true });
for (const f of readdirSync(storeDir)) copyFileSync(path.join(storeDir, f), path.join(deployDir, f));
copyFileSync(path.join(pkg, 'runtime-store', '_headers'), path.join(deployDir, '_headers'));
console.log(`[office-runtime] deploying ${readdirSync(storeDir).length} file(s) (${added.length} named by the manifest)`);
execFileSync('npx', ['wrangler', 'deploy', '--config', path.join(pkg, 'runtime-store', 'wrangler.jsonc')], { cwd: pkg, stdio: 'inherit' });
const { storeUrl } = readManifest();
for (const hash of added) {
  const res = await fetch(`${storeUrl}/${hash}`, { method: 'HEAD' });
  if (!res.ok) throw new Error(`store does not serve ${hash}: ${res.status}`);
}
console.log(`[office-runtime] published and verified at ${storeUrl}`);
