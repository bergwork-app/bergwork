// The words that look different between two runs of the text edit measurement, to be looked at before a landing that touches how
// letters are drawn: node scripts/text-edit-changed.mjs <results before> <results after>  (folders of run-queued.sh, or files
// with the lines of all zellen.jsonl). The pictures lie beside the cells: <operation>-vorher.png, -nachher.png. No verdict.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { changedLooks } from '../test/support/text-edit-known.mjs';

const [before, after] = process.argv.slice(2);
if (!after) { console.error('usage: node scripts/text-edit-changed.mjs <results before> <results after>'); process.exit(2); }
const files = place => (statSync(place).isFile() ? [place]
  : readdirSync(place, { recursive: true }).filter(name => path.basename(String(name)) === 'zellen.jsonl').map(name => path.join(place, String(name))));
const cells = place => files(place).flatMap(file => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(row => JSON.parse(row)));
const [old, now] = [cells(before), cells(after)];
const changed = changedLooks(old, now);
console.log(`${changed.length} of ${now.length} look different (${old.length} before)`);
for (const { file, operation, moved } of changed) {
  console.log(`  ${file} · ${operation}: ${Object.entries(moved).map(([name, [was, is]]) => `${name} ${was} -> ${is}`).join(', ')}`);
}
