#!/usr/bin/env node
// Every fixed report keeps its regression test: a report in test/reports/<session>/<NN>-<slug>/note.md whose front
// matter says `status: fixed` must name `test:` files that exist (AGENTS.md, "Fixing feedback reports"), so a fix
// cannot land without the spec that stops the bug from coming back, and a renamed or deleted spec is noticed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(site, '..', '..');
const reports = path.join(site, 'test', 'reports');
const problems = [];
let fixed = 0;

function notes(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return notes(full);
    return name === 'note.md' ? [full] : [];
  });
}

for (const note of existsSync(reports) ? notes(reports) : []) {
  const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(note, 'utf8'))?.[1] ?? '';
  const field = name => new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(front)?.[1]?.trim() ?? '';
  if (field('status') !== 'fixed') continue;
  fixed += 1;
  const where = path.relative(site, note);
  const tests = field('test').split(/[,\s]+/).filter(Boolean).map(entry => entry.replace(/:\d+$/, ''));
  if (!tests.length) problems.push(`${where}: status fixed, but no test:`);
  for (const test of tests) {
    if (!existsSync(path.join(site, test)) && !existsSync(path.join(repo, test))) problems.push(`${where}: test ${test} does not exist`);
  }
}

if (problems.length) {
  console.error(`check-reports:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-reports: ${fixed} fixed reports, each with an existing regression test.`);
