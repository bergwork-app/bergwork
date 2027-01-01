#!/usr/bin/env node
// The direction rule of this repository (AGENTS.md): sites/* and apps/* use packages/*; a package never imports from a
// site or an app. Scans every import, export-from, dynamic import and `new URL(…, import.meta.url)` in packages/ (source,
// build and test files) and fails on a path into sites/ or apps/.
//
// Also fails when two modules differ only in upper and lower case (Enterprise.tsx, enterprise.ts): on macOS and Windows
// `./Enterprise` then resolves to the wrong one of the two.
//
// Usage: node scripts/check-boundaries.mjs
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = path.join(repo, 'packages');
const forbidden = ['sites', 'apps'].map(name => path.join(repo, name) + path.sep);
const SKIP = new Set(['node_modules', 'dist', 'dist-tauri', '.vite', '.vite-cache', 'artifacts', 'target']);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/u;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|new URL\(\s*)(['"`])(\.{1,2}\/[^'"`]+)\1/gu;

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (SOURCE.test(entry.name)) yield full;
  }
}

const problems = [];
for await (const file of files(packagesDir)) {
  const text = await readFile(file, 'utf8');
  for (const match of text.matchAll(SPECIFIER)) {
    const target = path.resolve(path.dirname(file), match[2]);
    if (forbidden.some(prefix => target.startsWith(prefix))) {
      const line = text.slice(0, match.index).split('\n').length;
      problems.push(`${path.relative(repo, file)}:${line} imports ${match[2]}`);
    }
  }
}

if (problems.length) {
  console.error(`check-boundaries: packages must not import from sites/ or apps/:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

const seen = new Map();
const clashes = [];
for (const root of ['packages', 'apps', 'sites']) {
  for await (const file of files(path.join(repo, root))) {
    const module = path.relative(repo, file).replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, '');
    const other = seen.get(module.toLowerCase());
    if (other && other !== module) clashes.push(`${other} and ${module}`);
    seen.set(module.toLowerCase(), module);
  }
}
if (clashes.length) {
  console.error(`check-boundaries: names must differ in more than upper and lower case:\n  ${clashes.join('\n  ')}`);
  process.exit(1);
}
console.log('check-boundaries: packages import nothing from sites/ or apps/.');
