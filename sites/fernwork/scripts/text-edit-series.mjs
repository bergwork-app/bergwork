#!/usr/bin/env node
// Prints the runs of test/e2e/pdf-text-edit-picture-series.spec.ts as a table, one state or two next to each other, and saves the boards.
//   node scripts/text-edit-series.mjs <playwright json before> [<playwright json after>] [--tafeln=<folder>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { seriesTable } from '../test/support/picture-series.mjs';

const args = process.argv.slice(2), reports = args.filter(arg => !arg.startsWith('--')), folder = args.find(arg => arg.startsWith('--tafeln='))?.slice(9);
if (!reports.length || reports.length > 2) { console.error('usage: text-edit-series.mjs <before.json> [<after.json>] [--tafeln=<folder>]'); process.exit(2); }

const specsOf = suite => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specsOf)];
function read(report, name) {
  const out = [];
  for (const spec of JSON.parse(readFileSync(report, 'utf8')).suites.flatMap(specsOf).filter(entry => entry.file.endsWith('pdf-text-edit-picture-series.spec.ts'))) for (const test of spec.tests) {
    const result = test.results.at(-1), kept = result?.attachments?.find(file => file.name === 'series.json' && file.body);
    out.push(kept ? JSON.parse(Buffer.from(kept.body, 'base64')) : { line: spec.title.split(' ')[0], op: spec.title.split(' ')[1], fehlt: result?.status ?? 'not run' });
    if (folder) for (const file of result?.attachments ?? []) if (file.name.startsWith('tafel-') && file.body) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, `${name}-${out.length}-${file.name}`), Buffer.from(file.body, 'base64'));
    }
  }
  if (!out.length) { console.error(`text-edit-series: no series in ${report}`); process.exit(2); }
  return out;
}
console.log(seriesTable(reports.map((report, i) => read(report, reports.length === 1 ? 'lauf' : ['vorher', 'nachher'][i]))));
