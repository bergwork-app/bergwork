#!/usr/bin/env node
// Compares the list of known deviations of the text edit measurement with full runs of it on one commit (at least two, so what wobbles is
// told apart): gone, kept, new. Writes the list without what is gone. A new deviation comes on it only with its cause, from somebody
// who looked at it: the list would hide a fresh fault otherwise.
//   node scripts/text-edit-offen.mjs <playwright json>… --stand=<sha> [--ursachen=<json>] [--nur-zeigen]
// What is new is left in <--ursachen, else text-edit-neu.json> as { "file · operation: check": "" } to be filled in.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { checksOf, compareEdits, loadKnownEdits } from '../test/support/text-edit-known.mjs';

const FILE = path.resolve(import.meta.dirname, '../test/fixtures/text-edit-offen.json');
const reports = process.argv.slice(2).filter(arg => !arg.startsWith('--')), option = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const sha = option('stand'), causesFile = option('ursachen') ?? 'text-edit-neu.json';
if (reports.length < 2 || !/^[0-9a-f]{7,40}$/.test(sha ?? '')) { console.error('text-edit-offen: at least two runs of the same commit, and --stand=<sha>'); process.exit(2); }

function read(report) {
  const red = {}, ran = {}, tests = suite => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(tests)];
  let count = 0;
  for (const spec of JSON.parse(readFileSync(report, 'utf8')).suites.flatMap(tests).filter(entry => entry.file.endsWith('pdf-real-text-edit.spec.ts'))) {
    const result = spec.tests[0]?.results.at(-1), kept = result?.attachments?.find(file => file.name === 'abweichungen.json' && file.body);
    if (!kept) continue; // broke off before the end: nothing about it is known
    const { datei, gemessen, rot } = JSON.parse(Buffer.from(kept.body, 'base64'));
    count += 1; (ran[datei] ??= []).push(...gemessen);
    for (const cell of rot) (red[datei] ??= {})[cell.bedienung] = checksOf(cell.grund);
  }
  return { red, ran, count };
}
const runs = reports.map(read), least = Math.min(...runs.map(run => run.count));
if (least < 150) { console.error(`text-edit-offen: not the whole measurement: ${runs.map(run => run.count).join(', ')} tests with a result`); process.exit(2); }
const causes = existsSync(causesFile) ? JSON.parse(readFileSync(causesFile, 'utf8')) : {};
const seen = compareEdits(loadKnownEdits(FILE), runs, causes);
console.log(`text-edit-offen, ${sha}, ${runs.length} runs (${runs.map(run => run.count).join(', ')} tests): ${seen.weggefallen.length} gone, ${seen.geblieben.length} kept, ${seen.neu.length} new without a cause`
  + `${seen.aufgenommen.length ? `, ${seen.aufgenommen.length} new taken in with a cause` : ''}${seen.nicht_gemessen.length ? `, ${seen.nicht_gemessen.length} not measured, kept` : ''}`);
for (const name of ['weggefallen', 'neu']) for (const key of seen[name]) console.log(`  ${name}: ${key}`);
if (process.argv.includes('--nur-zeigen')) process.exit(0);
if (seen.neu.length) writeFileSync(causesFile, `${JSON.stringify({ ...causes, ...Object.fromEntries(seen.neu.map(key => [key, ''])) }, null, 1)}\n`);
writeFileSync(FILE, `${JSON.stringify({ about: 'Known deviations of the text edit measurement, by file, operation and check (test/support/text-edit-known.mjs). Written by scripts/text-edit-offen.mjs. wackelt: red in some runs of the same code. ursachen: why one that came later is here.', stand: sha, ...seen.next }, null, 1)}\n`);
