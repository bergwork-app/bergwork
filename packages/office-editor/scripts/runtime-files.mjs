/**
 * Where the Office WASM runtime lives outside git (docs/office/PLAN.md § „Wohin mit der WASM-Runtime“).
 *
 * runtime/manifest.json (committed) names every runtime file by sha256. The files themselves are never committed:
 * - the local cache, shared by all worktrees: $FERNWORK_OFFICE_RUNTIME_CACHE or ~/.cache/fernwork/office-runtime/<sha256>
 * - the store: a static-asset Worker (runtime-store/, scripts/publish-runtime.mjs) serving <storeUrl>/<sha256>
 * - runtime/<app>/<name> (gitignored): what build.mjs bundles; ensureRuntime() fills it from the cache or the store.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const manifestPath = path.join(pkg, 'runtime', 'manifest.json');
export const cacheDir = process.env.FERNWORK_OFFICE_RUNTIME_CACHE || path.join(os.homedir(), '.cache', 'fernwork', 'office-runtime');
export const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function readManifest() {
  return existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { schemaVersion: 2, apps: {} };
}

/** Puts a built file into the local cache; returns its sha256. */
export function cacheFile(file) {
  const bytes = readFileSync(file);
  const hash = sha256(bytes);
  mkdirSync(cacheDir, { recursive: true });
  const target = path.join(cacheDir, hash);
  if (!existsSync(target)) writeFileSync(target, bytes);
  return hash;
}

/**
 * Makes runtime/<app>/ match the manifest: from the local cache, else downloaded from the store, each file checked
 * against its sha256. Returns the apps that are ready; throws when a listed file cannot be had (a build must not ship
 * a runtime it cannot verify).
 */
export async function ensureRuntime({ apps, log = console.log } = {}) {
  const manifest = readManifest();
  const ready = [];
  for (const [app, entry] of Object.entries(manifest.apps)) {
    if (apps && !apps.includes(app)) continue;
    for (const f of entry.files ?? []) {
      const target = path.join(pkg, 'runtime', app, f.name);
      if (existsSync(target) && sha256(readFileSync(target)) === f.sha256) continue;
      const cached = path.join(cacheDir, f.sha256);
      let bytes = existsSync(cached) ? readFileSync(cached) : null;
      if (!bytes || sha256(bytes) !== f.sha256) {
        const url = `${manifest.storeUrl}/${f.sha256}`;
        log(`[office-runtime] downloading ${app}/${f.name} (${(f.bytes / 1e6).toFixed(1)} MB) from ${url}`);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`office runtime: ${url} answered ${res.status}`);
        bytes = Buffer.from(await res.arrayBuffer());
        if (sha256(bytes) !== f.sha256) throw new Error(`office runtime: ${app}/${f.name} from the store does not match its sha256`);
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(cached, bytes);
      }
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    ready.push(app);
  }
  return ready;
}

export function copyIntoStore(storeDir) {
  const manifest = readManifest();
  mkdirSync(storeDir, { recursive: true });
  const names = [];
  for (const entry of Object.values(manifest.apps)) {
    for (const f of entry.files ?? []) {
      const src = path.join(cacheDir, f.sha256);
      if (!existsSync(src)) throw new Error(`not in the local cache: ${f.name} ${f.sha256} (build it first)`);
      copyFileSync(src, path.join(storeDir, f.sha256));
      names.push(f.sha256);
    }
  }
  return names;
}
