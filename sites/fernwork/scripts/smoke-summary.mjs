#!/usr/bin/env node
// Short plain-text summary of a smoke run for a person: one line per broken basic. Exit 1 when something failed.
// Usage: node scripts/smoke-summary.mjs [test/artifacts/smoke/results.json]
import { readFileSync } from 'node:fs';

const path = process.argv[2] || 'test/artifacts/smoke/results.json';
const report = JSON.parse(readFileSync(path, 'utf8'));
const cases = [];

function collect(suite, trail) {
  const names = suite.title && !suite.title.endsWith('.ts') ? [...trail, suite.title] : trail;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests) {
      const last = test.results.at(-1);
      const error = last?.errors?.[0]?.message ?? last?.error?.message ?? '';
      cases.push({
        name: [...names, spec.title].join(' › '),
        project: test.projectName,
        status: test.status,
        reason: error.replace(/\u001b\[[0-9;]*m/g, '').split('\n').find((line) => line.trim()) ?? '',
      });
    }
  }
  for (const child of suite.suites ?? []) collect(child, names);
}
report.suites.forEach((suite) => collect(suite, []));

const failed = cases.filter((item) => item.status === 'unexpected');
const flaky = cases.filter((item) => item.status === 'flaky');
const passed = cases.filter((item) => item.status === 'expected').length;
console.log(`${passed + flaky.length} von ${cases.length} Basics ok${flaky.length ? `, ${flaky.length} erst im zweiten Anlauf` : ''}`);
for (const item of failed) console.log(`- ${item.name} [${item.project}]: ${item.reason.trim().slice(0, 140)}`);
for (const item of flaky) console.log(`~ ${item.name} [${item.project}] (wackelt)`);
process.exitCode = failed.length ? 1 : 0;
