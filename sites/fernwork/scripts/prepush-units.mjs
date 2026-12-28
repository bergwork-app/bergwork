#!/usr/bin/env node
/**
 * The unit tests a push has to run before it leaves (.githooks/pre-push): the ones its files can break. All of them run
 * right after the landing (docs/testing/STRATEGY.md, "Push und Landung").
 *
 *   git diff --name-only … | node scripts/prepush-units.mjs           run them through scripts/test-known.mjs
 *   git diff --name-only … | node scripts/prepush-units.mjs --list    only say which, and why (--count: only how many)
 *
 * A unit test depends on a file when it
 *   - is that file, or reaches it by relative imports (its helpers' imports too);
 *   - names it: many tests read source as text, load the worker or a fixture by path. The base name in the test or in
 *     one of its helpers is enough. A module it names is followed through its imports as well (the worker's modules),
 *     except the shell (*.jsx), which tests only read;
 *   - walks directories (readdir, glob): then every product file counts.
 * When in doubt it chooses more: files that reach everything (package.json, the PDFium build, this script) mean all.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(site, '..', '..');
const UNIT = 'sites/fernwork/test/unit/pdf-editor/';
const EVERYTHING = /(^|\/)package(-lock)?\.json$|^packages\/pdf-editor\/(pdfium|scripts|build\.mjs)|^sites\/fernwork\/scripts\/(prepush-units|test-known|prepare-shared)\.mjs$|^\.githooks\/|^sites\/fernwork\/test\/fixtures\/(generate|fetch|pinned)[^/]*$/;
const PRODUCT = /^(packages|sites|apps|scripts|branding)\//;
const IMPORT = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
const NAMED = /[\w.@-]+\.(?:[cm]?[jt]sx?|css|json|html|wasm|pdf|base64|ttf|py|sh|md)\b/g;
const WALKS = /\breaddir(?:Sync)?\b|\bglob(?:Sync)?\s*\(/;
const EXTENSIONS = ['', '.ts', '.mjs', '.js', '.jsx', '.tsx', '/index.js', '/index.ts'];

const text = new Map();
const read = file => {
  if (!text.has(file)) { let value = ''; try { value = readFileSync(path.join(repo, file), 'utf8'); } catch { /* deleted or binary */ } text.set(file, value); }
  return text.get(file);
};
const imports = new Map();
const importsOf = file => {
  if (!imports.has(file)) {
    const out = [];
    for (const match of read(file).matchAll(IMPORT)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (!spec?.startsWith('.')) continue;
      const base = path.join(path.dirname(file), spec);
      const target = EXTENSIONS.map(ext => base + ext).find(name => existsSync(path.join(repo, name)) && statSync(path.join(repo, name)).isFile());
      out.push(target ?? base); // a deleted target keeps its name, so its deletion is seen
    }
    imports.set(file, out);
  }
  return imports.get(file);
};
const closure = roots => {
  const seen = new Set(roots);
  for (const file of seen) for (const next of importsOf(file)) seen.add(next);
  return seen;
};
let modules = null; // base name -> product modules, for the ones a test names
const modulesNamed = name => {
  if (!modules) {
    modules = new Map();
    const walk = dir => { for (const entry of readdirSync(path.join(repo, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`);
      else if (/\.[cm]?js$/.test(entry.name)) modules.set(entry.name, [...(modules.get(entry.name) ?? []), `${dir}/${entry.name}`]);
    } };
    walk('packages/pdf-editor/src');
  }
  return modules.get(name) ?? [];
};

/** Which unit tests the changed files (repository-relative) can break: Map(test file -> reason). */
export function unitsFor(changed, tests = readdirSync(path.join(repo, UNIT)).filter(name => /\.test\.m?js$/.test(name)).map(name => UNIT + name)) {
  const out = new Map();
  const all = changed.find(file => EVERYTHING.test(file));
  if (all) return new Map(tests.map(test => [test, `${all} reaches every test`]));
  const names = new Map(changed.map(file => [path.basename(file), file]));
  for (const test of tests) {
    const own = closure([test]);
    const testSide = [...own].filter(file => /\/test\//.test(file));
    const named = new Set(testSide.flatMap(file => read(file).match(NAMED) ?? []).map(name => path.basename(name)));
    const reached = closure([...own, ...[...named].flatMap(modulesNamed)]);
    const hit = changed.find(file => reached.has(file));
    const byName = [...names].find(([name]) => named.has(name));
    const walks = testSide.some(file => WALKS.test(read(file))) && changed.find(file => PRODUCT.test(file));
    if (hit) out.set(test, hit === test ? 'changed' : `reaches ${hit}`);
    else if (byName) out.set(test, `names ${byName[1]}`);
    else if (walks) out.set(test, 'walks the source folders');
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changed = [...new Set(readFileSync(0, 'utf8').split('\n').map(line => line.trim()).filter(Boolean))];
  const total = readdirSync(path.join(repo, UNIT)).filter(name => /\.test\.m?js$/.test(name)).length;
  const units = unitsFor(changed);
  if (process.argv.includes('--count')) { console.log(units.size); process.exit(0); }
  if (process.argv.includes('--list')) for (const [test, why] of units) console.log(`${test}  <- ${why}`);
  console.log(`prepush-units: ${units.size} of ${total} unit test files for ${changed.length} changed files; the other ${total - units.size} run after the landing`);
  if (process.argv.includes('--list') || !units.size) process.exit(0);
  const run = spawnSync(process.execPath, ['scripts/test-known.mjs', ...[...units.keys()].map(file => path.relative(site, path.join(repo, file)))], { cwd: site, stdio: 'inherit' });
  process.exit(run.status ?? 1);
}
