// The tier registers stay usable (docs/testing/STRATEGY.md): test/tiers.json (rules, escapes, weekly demotions) and
// the entries of test/known-failures.json name their note (interne Notiz, checked by npm run wiki:check), their dates and
// files that exist.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { globToRegExp } from '../../impact/impact-lib.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const repo = path.resolve(site, '..', '..');
const e2e = path.join(site, 'test', 'e2e');
const specs = [];
const walk = dir => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(dir, entry.name));
    else if (entry.name.endsWith('.spec.ts')) specs.push(path.relative(e2e, path.join(dir, entry.name)).split(path.sep).join('/'));
  }
};
walk(e2e);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

test('tiers.json: every rule names paths, existing specs and a reason', () => {
  const tiers = JSON.parse(readFileSync(path.join(site, 'test', 'tiers.json'), 'utf8'));
  for (const rule of tiers.rules) {
    assert.ok(rule.paths?.length && rule.why && DATE.test(rule.since), `rule ${JSON.stringify(rule).slice(0, 80)}`);
    for (const spec of rule.specs ?? []) {
      if (spec === '@critical') continue;
      assert.ok(specs.some(name => globToRegExp(spec).test(name)), `rule spec ${spec} matches no spec file`);
    }
    for (const [spec, names] of Object.entries(rule.tests ?? {})) {
      assert.ok(specs.includes(spec) && names.length, `rule test file ${spec}`);
    }
    for (const unit of rule.units ?? []) assert.ok(existsSync(path.join(repo, unit)), `rule unit test ${unit}`);
  }
});

test('tiers.json: every escape says what got past, the test that finds it and what was done', () => {
  const tiers = JSON.parse(readFileSync(path.join(site, 'test', 'tiers.json'), 'utf8'));
  const ids = new Set();
  for (const escape of tiers.escapes) {
    for (const field of ['id', 'date', 'foundBy', 'todo', 'what', 'before', 'test', 'ranAt', 'action', 'status']) {
      assert.ok(escape[field], `${escape.id ?? '?'}: ${field}`);
    }
    assert.ok(DATE.test(escape.date), `${escape.id}: date`);
    assert.ok(!ids.has(escape.id), `duplicate ${escape.id}`);
    ids.add(escape.id);
  }
  for (const demoted of tiers.weekly) {
    assert.ok(demoted.spec && demoted.why && DATE.test(demoted.since), `weekly ${JSON.stringify(demoted).slice(0, 80)}`);
    assert.ok(specs.includes(demoted.spec), `weekly spec ${demoted.spec}`);
    // An escape's test is never demoted.
    assert.ok(!tiers.escapes.some(escape => escape.test.includes(demoted.spec) && !escape.status.startsWith('open')),
      `${demoted.spec} found an escape; it stays`);
  }
});

test('known-failures.json: every entry names its file, note and dates', () => {
  const known = JSON.parse(readFileSync(path.join(site, 'test', 'known-failures.json'), 'utf8')).failures;
  for (const entry of known) {
    const label = `${entry.file} › ${entry.name ?? entry.namePrefix}`;
    assert.ok(existsSync(path.join(site, entry.file)), `${label}: file`);
    assert.ok(entry.name || entry.namePrefix, `${label}: name`);
    assert.ok(entry.todo && entry.why && DATE.test(entry.since), `${label}: todo, why, since`);
    if (entry.file.startsWith('test/e2e/')) {
      assert.ok(['red', 'flaky'].includes(entry.kind), `${label}: kind red or flaky`);
      assert.ok(DATE.test(entry.expires ?? ''), `${label}: expires`);
      const weeks = (Date.parse(entry.expires) - Date.parse(entry.since)) / (7 * 86400_000);
      assert.ok(weeks > 0 && weeks <= 4, `${label}: expires within 4 weeks of since`);
    }
  }
});

test('the everyday tests of text, Undo and the worker always run with a change there', () => {
  const { rules } = JSON.parse(readFileSync(path.join(site, 'test', 'tiers.json'), 'utf8')), fixed = rules.filter(rule => rule.always);
  const src = 'packages/pdf-editor/src/';
  for (const file of ['pdf-tools-shell.jsx', 'pdfium-worker.js', 'pdf-editor/text/pdfium-text-edit-preview.js', 'pdf-editor/model/history-step.js', 'pdf-editor/ui/text-item.jsx'].map(name => src + name)) {
    assert.ok(existsSync(path.join(repo, file)), file);
    const always = fixed.filter(rule => rule.paths.some(glob => globToRegExp(glob).test(file))).flatMap(rule => rule.specs);
    for (const spec of ['pdf-everyday-text', 'pdf-everyday-identity', 'pdf-line-of-several-fonts', 'pdf-style-on-native-text', 'pdf-undo-while-working', 'pdf-everyday-reload']) assert.ok(always.includes(`${spec}.spec.ts`), `${file}: ${spec}`);
  }
});
