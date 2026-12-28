#!/usr/bin/env node
// Builds the impact map from a coverage run (test/coverage/playwright-coverage.ts with the build's source maps,
// see sourcemap-hook.mjs): for every first-party source file, the lines each spec file ran. `npm run test:affected`
// reads it to pick the specs a diff touches. Run it in the checkout the coverage run used (it reads the served scripts
// and their .map files from disk).
//   node test/impact/build-map.mjs <coverage dir> --out <map.json> [--commit <sha>]
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { decodeMappings, lineStarts, packLineTests, rangesToLines, rangesToSourceLines, segmentOffsets, toRuns } from './impact-lib.mjs';

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repo = resolve(site, '..', '..');
const option = (name, fallback = '') => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const dir = resolve(process.argv[2] ?? '');
const out = resolve(option('--out', join(dir, 'impact-map.json')));
const commit = option('--commit') || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

/** The file on disk behind a served path (serve.py: /packages/ from the repository, the rest from the site; pages
 * without .html). */
const servedFile = path => {
  const file = path.startsWith('/packages/') ? join(repo, path) : join(site, path);
  return [file, `${file}.html`, join(file, 'index.html')].find(candidate => existsSync(candidate) && statSync(candidate).isFile())
    ?? file;
};
const firstParty = file => {
  const rel = relative(repo, file).split('\\').join('/');
  return !rel.startsWith('..') && !/(^|\/)node_modules\//.test(rel)
    && !/^sites\/fernwork\/tools\/vendor\/(?!pdf-tools\/|office\/)/.test(rel) ? rel : null;
};

// spec file -> Map(source file -> Set(lines))
const perSpec = new Map();
const tests = new Map();
const scripts = new Map(); // served path -> { kind: 'map', sources, segments, offsets } | { kind: 'raw', file, starts }
const loadScript = path => {
  if (scripts.has(path)) return scripts.get(path);
  let info = null;
  const file = servedFile(path);
  if (existsSync(file) && statSync(file).isFile()) {
    const text = readFileSync(file, 'utf8');
    const starts = lineStarts(text);
    const mapUrl = /\/\/# sourceMappingURL=(\S+)\s*$/.exec(text.slice(-500))?.[1];
    const mapFile = mapUrl && !mapUrl.startsWith('data:') ? join(dirname(file), mapUrl) : `${file}.map`;
    if (existsSync(mapFile)) {
      const map = JSON.parse(readFileSync(mapFile, 'utf8'));
      const segments = decodeMappings(map.mappings);
      info = { kind: 'map', starts, segments, offsets: segmentOffsets(segments, starts),
        sources: map.sources.map(source => firstParty(resolve(dirname(mapFile), map.sourceRoot ?? '', source))) };
    } else {
      const rel = firstParty(file);
      // Inline scripts of a page report offsets inside the script, not the page: the whole page counts as run.
      if (rel && !/\/tools\/vendor\//.test(rel)) info = { kind: rel.endsWith('.html') ? 'page' : 'raw', file: rel, starts };
    }
  }
  scripts.set(path, info);
  return info;
};

const add = (spec, source, lines) => {
  if (!source || !lines.size) return;
  const files = perSpec.get(spec) ?? new Map();
  perSpec.set(spec, files);
  const set = files.get(source) ?? new Set();
  files.set(source, set);
  for (const line of lines) set.add(line);
};

const workerFiles = readdirSync(dir).filter(name => /^worker-.*\.json$/.test(name));
if (!workerFiles.length) throw new Error(`no worker-*.json in ${dir}`);
for (const name of workerFiles) {
  const data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  for (const [key, entry] of Object.entries(data.specs)) {
    const spec = key.slice(key.indexOf('|') + 1).split('\\').join('/');
    tests.set(spec, (tests.get(spec) ?? 0) + entry.tests);
    for (const [path, ranges] of Object.entries(entry.scripts)) {
      const info = loadScript(path);
      if (!info) continue;
      if (info.kind === 'page') add(spec, info.file, new Set(Array.from({ length: info.starts.length }, (_, i) => i + 1)));
      else if (info.kind === 'raw') add(spec, info.file, rangesToLines(ranges, info.starts));
      else for (const [source, lines] of rangesToSourceLines(ranges, info.segments, info.offsets)) add(spec, info.sources[source], lines);
    }
  }
}

const specs = [...perSpec.keys()].sort();
const files = {};
for (const [index, spec] of specs.entries()) {
  for (const [source, lines] of perSpec.get(spec)) (files[source] ??= {})[index] = toRuns(lines);
}

// The same per test (`byTest`): tests are [spec index, name], and per source file the lines with their set of tests.
const testIds = new Map(); // "spec\0name" -> id
const testList = [];
const lineTests = new Map(); // source file -> Map(line -> test ids)
const book = (source, lines, id) => {
  if (!source) return;
  if (!lineTests.has(source)) lineTests.set(source, new Map());
  const byLine = lineTests.get(source);
  for (const line of lines) { if (!byLine.has(line)) byLine.set(line, []); const ids = byLine.get(line); if (ids[ids.length - 1] !== id) ids.push(id); }
};
for (const name of readdirSync(dir).filter(file => /^tests-.*\.jsonl$/.test(file))) {
  for await (const line of createInterface({ input: createReadStream(join(dir, name)) })) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // a worker that was killed while writing
    const spec = entry.key.slice(entry.key.indexOf('|') + 1).split('\\').join('/');
    const key = `${spec}\0${entry.test}`;
    if (!testIds.has(key)) { testIds.set(key, testList.length); testList.push([specs.indexOf(spec), entry.test]); }
    const id = testIds.get(key);
    for (const [path, ranges] of Object.entries(entry.scripts)) {
      const info = loadScript(path);
      if (info?.kind === 'raw') book(info.file, rangesToLines(ranges, info.starts), id);
      else if (info?.kind === 'map') for (const [source, lines] of rangesToSourceLines(ranges, info.segments, info.offsets)) book(info.sources[source], lines, id);
    }
  }
}
const byTest = testList.length ? { tests: testList, files: Object.fromEntries([...lineTests].map(([file, byLine]) => [file, packLineTests(byLine, testList.length)])) } : undefined;
const map = { version: 1, commit, generatedAt: new Date().toISOString(), specs, tests: Object.fromEntries(tests), files, byTest };
writeFileSync(out, JSON.stringify(map));
const unmapped = [...scripts].filter(([, info]) => !info).map(([path]) => path).filter(path => !/\/tools\/vendor\//.test(path) || /pdf-tools|office/.test(path));
console.log(`impact map: ${specs.length} spec files, ${testList.length} tests, ${Object.keys(files).length} source files -> ${out}`);
if (unmapped.length) console.log(`not mapped (no file on disk): ${unmapped.slice(0, 20).join(', ')}${unmapped.length > 20 ? ' …' : ''}`);
