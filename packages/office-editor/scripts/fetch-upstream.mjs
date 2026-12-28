#!/usr/bin/env node
/**
 * Checks out the pinned Craft sources (upstream/craft.lock.json) into packages/office-editor/.upstream/<name> and
 * applies our patch series (upstream/patches/<name>/*.patch, in name order). Only needed to rebuild the WASM runtime
 * (scripts/build-runtime.mjs); the site uses the committed runtime/.
 *
 * Usage: node packages/office-editor/scripts/fetch-upstream.mjs [--reference <dir with existing clones>]
 * A clone that already sits at the pinned commit with the patches applied is left alone.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(path.join(pkg, 'upstream', 'craft.lock.json'), 'utf8'));
const refArg = process.argv.indexOf('--reference');
const reference = refArg > 0 ? path.resolve(process.argv[refArg + 1]) : null;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

for (const [name, repo] of Object.entries(lock.repos)) {
  const dir = path.join(pkg, '.upstream', name);
  const patchDir = path.join(pkg, 'upstream', 'patches', name);
  const patches = existsSync(patchDir) ? readdirSync(patchDir).filter(f => f.endsWith('.patch')).sort() : [];
  const stamp = createHash('sha256').update(repo.commit).update(patches.map(p => readFileSync(path.join(patchDir, p))).join('\0')).digest('hex');
  const stampFile = path.join(dir, '.fernwork-patched');
  if (existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === stamp) { console.log(`${name}: up to date`); continue; }
  if (!existsSync(dir)) {
    const args = ['clone', '--filter=blob:none', '--no-checkout'];
    const ref = reference && path.join(reference, name);
    if (ref && existsSync(path.join(ref, '.git'))) args.push('--reference-if-able', ref, '--dissociate');
    git(pkg, ...args, repo.url, dir);
  }
  git(dir, 'fetch', '--quiet', 'origin', repo.commit);
  git(dir, 'checkout', '--quiet', '--force', repo.commit);
  git(dir, 'clean', '-fdq', '-e', 'target');
  for (const p of patches) {
    git(dir, 'apply', '--whitespace=nowarn', path.join(patchDir, p));
    console.log(`${name}: applied ${p}`);
  }
  writeFileSync(stampFile, stamp + '\n');
  console.log(`${name}: ${repo.tag} ${repo.commit.slice(0, 10)} + ${patches.length} patch(es)`);
}
