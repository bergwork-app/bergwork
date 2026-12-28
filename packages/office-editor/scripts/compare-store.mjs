#!/usr/bin/env node
/**
 * Compares the runtime store at two addresses before `storeUrl` moves from one to the other: every file that any
 * version of runtime/manifest.json in git names is downloaded from both, checked against its sha256, and the headers a
 * browser and a build depend on must be equal. An unknown file has to be a 404 at both. Changes nothing anywhere.
 *
 * Usage: node packages/office-editor/scripts/compare-store.mjs <new address> [<old address>]
 *        (old address: the storeUrl of the committed manifest). Exit 0 equal, 1 different, 2 wrong call.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pkg, readManifest, sha256 } from './runtime-files.mjs';

export const HEADERS = ['content-type', 'cache-control', 'access-control-allow-origin', 'cross-origin-resource-policy'];

const filesOf = (manifest) => Object.entries(manifest.apps ?? {}).flatMap(([app, entry]) => (entry.files ?? []).map((f) => ({ name: `${app}/${f.name}`, sha256: f.sha256, bytes: f.bytes })));

/** Every file any committed manifest names: a build of an older commit asks for the files of its time. */
export function allFiles() {
  const git = (...args) => execFileSync('git', args, { cwd: pkg, encoding: 'utf8', maxBuffer: 1 << 28 });
  const files = new Map(filesOf(readManifest()).map((f) => [f.sha256, f]));
  for (const commit of git('log', '--format=%H', '--', 'runtime/manifest.json').split('\n').filter(Boolean)) {
    for (const f of filesOf(JSON.parse(git('show', `${commit}:./runtime/manifest.json`)))) if (!files.has(f.sha256)) files.set(f.sha256, f);
  }
  return [...files.values()];
}

async function look(base, hash) {
  try {
    const res = await fetch(`${base}/${hash}`, { redirect: 'manual', signal: AbortSignal.timeout(120_000) });
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes: bytes.length, sha256: sha256(bytes), headers: HEADERS.map((name) => res.headers.get(name)) };
  } catch (error) {
    return { status: 0, why: error.cause?.code ?? error.cause?.message ?? error.name };
  }
}

/** One problem per line; an empty list means both addresses serve the same. */
export async function compare(oldBase, newBase, files, { log = () => {} } = {}) {
  const [a, b] = [oldBase, newBase].map((url) => url.replace(/\/+$/, ''));
  const problems = [];
  if (!files.length) problems.push('no file to compare: an empty list proves nothing');
  for (const f of files) {
    const [was, is] = await Promise.all([look(a, f.sha256), look(b, f.sha256)]);
    const found = [];
    for (const [where, got] of [['old', was], ['new', is]]) {
      if (got.status !== 200) found.push(`${where} address answers ${got.status || got.why}`);
      else if (got.sha256 !== f.sha256) found.push(`${where} address serves other bytes (${got.bytes} instead of ${f.bytes})`);
    }
    if (!found.length) HEADERS.forEach((name, i) => { if (was.headers[i] !== is.headers[i]) found.push(`${name}: old "${was.headers[i]}", new "${is.headers[i]}"`); });
    log(`${found.length ? 'DIFFERENT' : 'equal    '} ${f.sha256.slice(0, 12)} ${(f.bytes / 1e6).toFixed(1).padStart(5)} MB ${f.name}`);
    problems.push(...found.map((text) => `${f.name} ${f.sha256.slice(0, 12)}: ${text}`));
  }
  const unknown = '0'.repeat(64);
  for (const [where, base] of [['old', a], ['new', b]]) {
    const got = await look(base, unknown);
    if (got.status !== 404) problems.push(`${where} address answers ${got.status || got.why} for a file that does not exist, expected 404`);
  }
  return problems;
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? '')).href) {
  const [next, before = readManifest().storeUrl] = process.argv.slice(2);
  if (![next, before].every((url) => /^https?:\/\/[^/]/.test(url ?? ''))) { console.error('Usage: compare-store.mjs <new address> [<old address>]'); process.exit(2); }
  const files = allFiles();
  console.log(`${files.length} files, ${(files.reduce((sum, f) => sum + f.bytes, 0) / 1e6).toFixed(0)} MB, at each address`);
  const problems = await compare(before, next, files, { log: console.log });
  for (const text of problems) console.error(`  ${text}`);
  console.log(problems.length ? `NOT EQUAL: ${problems.length} problem(s). Leave storeUrl as it is.` : 'EQUAL: every file, its bytes and its headers.');
  process.exit(problems.length ? 1 : 0);
}
