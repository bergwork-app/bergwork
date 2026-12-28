#!/usr/bin/env node
/**
 * Runs node:test files and compares the failures with test/known-failures.json.
 *
 *   node scripts/test-known.mjs <file or glob>...
 *
 * Exit 1 when a test fails that is not listed (a regression, or a new known problem that needs a note in interne Notiz and an
 * entry). Listed tests that still fail are reported as known; listed tests that pass again are reported so their entry
 * can be removed. A whole file that cannot run (syntax error, missing module) always fails the run, and so does a name or
 * pattern that finds no file. A file that hangs is stopped and red by name (test/support/stillstand.mjs). On a machine with
 * `heavy` it queues there by itself and takes only the free threads (test/support/anstellen.mjs).
 */
import '../test/support/not-a-test.mjs';
import { spawn } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { anstellen } from '../test/support/anstellen.mjs';
import { NOT_MEASURED } from '../test/support/not-measured.mjs';
import { browserForbidden } from '../test/support/rechner.mjs';
import { watchTestFiles } from '../test/support/stillstand.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = process.argv.slice(2).filter(Boolean);
if (!files.length) {
  console.error('usage: node scripts/test-known.mjs <test files>');
  process.exit(2);
}

// `node --test` ends green on a name or pattern that finds nothing, and without any file it runs whatever it finds.
const missing = files.filter(file => !globSync(file, { cwd: site }).length);
if (missing.length) {
  console.error(`test-known: no such test file: ${missing.join(', ')}. Nothing ran.`);
  process.exit(2);
}

// A landing asks for two at least (.githooks/pre-push): on the busy PC one thread took 10 minutes for all files, two took 5 to 7 (2026-12-24).
const free = anstellen('fw-unit'), threads = free && Math.max(free, Number(process.env.FW_UNIT_THREADS) || 0);
// The unit tests need no browser. On the PC, where none may start, one that tries finds none and is red by name.
const env = browserForbidden() ? { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.join(os.tmpdir(), 'no-browser-on-this-machine') } : process.env;

// Entries for Playwright tests (file under test/e2e/) are read by test/reporters/history.ts, not here.
const known = JSON.parse(readFileSync(path.join(site, 'test', 'known-failures.json'), 'utf8')).failures
  .filter(entry => !entry.file.startsWith('test/e2e/'));
const today = new Date().toISOString().slice(0, 10);
const dir = mkdtempSync(path.join(os.tmpdir(), 'test-known-'));
const junit = path.join(dir, 'junit.xml');
const run = spawn(process.execPath, ['--test', ...(threads ? [`--test-concurrency=${threads}`] : []), '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=junit', `--test-reporter-destination=${junit}`, ...files], { cwd: site, env, stdio: ['ignore', 'inherit', 'inherit'] });
const seconds = name => Number(process.env[name]) || undefined;
const watch = watchTestFiles(run, { cwd: site, idleS: seconds('FW_UNIT_IDLE_S'), mostS: seconds('FW_UNIT_MOST_S'), everyMs: seconds('FW_UNIT_LOOK_MS') });
await new Promise(done => { run.on('close', done); run.on('error', done); });
watch.stop();

const unescape = text => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#10;/g, '\n').replace(/&amp;/g, '&');
let xml = '';
try { xml = readFileSync(junit, 'utf8'); } catch { /* nothing ran */ }
rmSync(dir, { recursive: true, force: true });

const cases = [...xml.matchAll(/<testcase\b([^>]*)>/g)].map(([, attrs]) => {
  const attr = name => unescape(new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? '');
  return { name: attr('name'), file: path.relative(site, attr('file')).split(path.sep).join('/'), failed: /\bfailure="/.test(attrs) };
});
const matches = (entry, test) => entry.file === test.file
  && (entry.name ? entry.name === test.name : test.name.startsWith(entry.namePrefix));

const unexpected = cases.filter(test => test.failed && !known.some(entry => matches(entry, test)));
const stillKnown = known.filter(entry => cases.some(test => test.failed && matches(entry, test)));
const fixed = known.filter(entry => cases.some(test => matches(entry, test)) && !cases.some(test => test.failed && matches(entry, test)));

console.log(`\ntest-known: ${cases.length} tests, ${cases.filter(test => test.failed).length} failed`);
// A test this machine cannot run is neither green nor gone: counted, with its reason (test/support/not-measured.mjs).
const unmeasured = [...xml.matchAll(/<skipped\b[^>]*\bmessage="([^"]*)"/g)].map(([, why]) => unescape(why)).filter(why => why.startsWith(NOT_MEASURED));
for (const why of new Set(unmeasured)) console.log(`  ${why}: ${unmeasured.filter(other => other === why).length} test(s); the push hook and the watcher after a landing run them`);
for (const entry of stillKnown) console.log(`  known (${entry.todo}): ${entry.file} › ${entry.name ?? `${entry.namePrefix}…`}`);
for (const entry of fixed) console.log(`  PASSES AGAIN, remove from test/known-failures.json: ${entry.file} › ${entry.name ?? entry.namePrefix}`);
// An entry lives until its expiry date; then its note is due (fix it, or renew the date with a reason).
for (const entry of stillKnown.filter(entry => entry.expires && entry.expires < today)) {
  console.log(`  EXPIRED ${entry.expires} (${entry.todo}): ${entry.file} › ${entry.name ?? entry.namePrefix}`);
}
for (const { file, why } of watch.hung) console.error(`test-known: HANGS: ${file} ${why}; stopped, its other tests did not run`);
if (!cases.length) {
  console.error('test-known: the tests did not run (see the output above).');
  process.exit(1);
}
if (unexpected.length) {
  console.error(`test-known: ${unexpected.length} failure(s) not in test/known-failures.json:`);
  for (const test of unexpected) console.error(`  ${test.file} › ${test.name}`);
  process.exit(1);
}
if (watch.hung.length) process.exit(1);
console.log('test-known: no unexpected failures.');
