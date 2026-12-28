#!/usr/bin/env node
/**
 * Office inventory status: reads a Playwright JSON report (`--reporter=json`) of the office-inventory-*.spec.ts files
 * and writes docs/office/INVENTORY-STATUS.md: one row per inventory ID (docs/office/INVENTORY.md) with green / red /
 * skipped, split into "capability" (the engine can do it) and "reachable" (a user can find it in ribbon or palette).
 *
 *   node scripts/office-inventory-status.mjs --json <report.json[,rerun.json]> [--inventory ../../docs/office/INVENTORY.md]
 *                                            [--out ../../docs/office/INVENTORY-STATUS.md] [--command "<how it was run>"]
 *
 * (Logic lives in packages/office-editor/scripts/inventory-status.mjs; the CLI is sites/fernwork/scripts/office-inventory-status.mjs.)
 * The inventory tests record the two halves as test annotations (inv-capability / inv-reachable: pass | fail: reason | n/a)
 * through `inventory()` in test/e2e/office-helpers.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AREAS = [
  ['W', 'Word'], ['S', 'Sheets'], ['P', 'Slides'], ['T', 'Tables (shell)'], ['G', 'Common'],
];

/** Inventory rows: [{ id, name }] in file order (first two cells of every `| INV-X-NNN | … |` row). */
export function parseInventory(markdown) {
  const rows = [];
  for (const line of markdown.split('\n')) {
    const match = line.match(/^\|\s*(INV-[A-Z]-\d+)\s*\|\s*(.*?)\s*\|/);
    if (match) rows.push({ id: match[1], name: match[2].replace(/\*\*/g, '').replace(/`/g, '') });
  }
  return rows;
}

/** Test results by ID from a Playwright JSON report: { status, capability, reachable, reason }. */
export function parseReport(report) {
  const byId = new Map();
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      const id = spec.title.match(/^(INV-[A-Z]-\d+)\b/)?.[1];
      if (!id) continue;
      const test = spec.tests?.[0];
      const result = test?.results?.[test.results.length - 1];
      const notes = [...(test?.annotations ?? []), ...(result?.annotations ?? [])];
      const note = (type) => notes.filter((item) => item.type === type).pop()?.description;
      const status = test?.status === 'skipped' || result?.status === 'skipped' ? 'skipped'
        : test?.status === 'expected' || result?.status === 'passed' ? 'passed' : 'failed';
      byId.set(id, { status, capability: note('inv-capability'), reachable: note('inv-reachable'), error: result?.error?.message });
    }
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites ?? []) visit(suite);
  return byId;
}

const cell = (note, status) => {
  if (status === 'skipped') return 'übersprungen';
  if (note === undefined) return status === 'passed' ? 'grün' : 'rot';
  if (note === 'pass') return 'grün';
  if (note === 'n/a') return '–';
  return 'rot';
};
const stand = (status) => ({ passed: 'grün', failed: 'rot', skipped: 'übersprungen' })[status] ?? 'nicht gelaufen';
const clip = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text).replace(/\|/g, '\\|').replace(/\s+/g, ' ');

/** The Markdown of the status file. */
export function renderStatus({ inventory, results, command = '', when = new Date() }) {
  const counts = Object.fromEntries(AREAS.map(([key]) => [key, { green: 0, red: 0, skipped: 0, missing: 0 }]));
  const lines = [];
  for (const { id, name } of inventory) {
    const result = results.get(id);
    const area = counts[id.split('-')[1]];
    const state = result ? stand(result.status) : 'nicht gelaufen';
    if (state === 'grün') area.green += 1; else if (state === 'rot') area.red += 1; else if (state === 'übersprungen') area.skipped += 1; else area.missing += 1;
    lines.push({ id, name, result, state });
  }
  const total = Object.values(counts).reduce((sum, item) => ({ green: sum.green + item.green, red: sum.red + item.red, skipped: sum.skipped + item.skipped, missing: sum.missing + item.missing }), { green: 0, red: 0, skipped: 0, missing: 0 });
  const out = [];
  out.push('# Office-Inventar: Stand der Tests', '');
  out.push(`Erzeugt von \`sites/fernwork/scripts/office-inventory-status.mjs\` am ${when.toISOString().slice(0, 10)}${command ? ` aus: \`${command}\`` : ''}. Nicht von Hand ändern.`, '');
  out.push('Jede Zeile von [INVENTORY.md](INVENTORY.md) hat genau einen Playwright-Test (`sites/fernwork/test/e2e/office-inventory-*.spec.ts`). **Rot heißt: der neue Office-Editor kann es noch nicht** (oder der Nutzer findet es nicht).',
    '**Fähigkeit** = die Engine/Seite kann es (Befehl, Speichern, Wiederöffnen). **Erreichbar** = ein Bedienelement im Ribbon oder ein Eintrag in der Befehlspalette (Strg+K) führt dorthin. „–“ = für diese Zeile nicht zu prüfen.', '');
  out.push('## Zusammenfassung', '', '| Bereich | grün | rot | übersprungen | nicht gelaufen |', '|---|---:|---:|---:|---:|');
  for (const [key, label] of AREAS) out.push(`| ${label} (${key}) | ${counts[key].green} | ${counts[key].red} | ${counts[key].skipped} | ${counts[key].missing} |`);
  out.push(`| **Gesamt** | **${total.green}** | **${total.red}** | **${total.skipped}** | **${total.missing}** |`, '');
  for (const [key, label] of AREAS) {
    const rows = lines.filter((line) => line.id.split('-')[1] === key);
    if (!rows.length) continue;
    out.push(`## ${label}`, '', '| ID | Funktion | Fähigkeit | erreichbar | Stand |', '|---|---|---|---|---|');
    for (const row of rows) {
      const { result } = row;
      out.push(`| ${row.id} | ${clip(row.name, 90)} | ${result ? cell(result.capability, result.status) : '–'} | ${result ? cell(result.reachable, result.status) : '–'} | ${row.state} |`);
    }
    out.push('');
  }
  out.push('## Gründe der roten Fähigkeits-Prüfungen', '', 'Erste Fehlermeldung je Test, gekürzt (die volle steht im Playwright-Bericht).', '', '| ID | Grund |', '|---|---|');
  for (const row of lines) {
    const note = row.result?.capability;
    if (typeof note === 'string' && note.startsWith('fail')) out.push(`| ${row.id} | ${clip(note.replace(/^fail:\s*/, ''), 160)} |`);
    else if (row.result && row.state === 'rot' && note === undefined && row.result.error) out.push(`| ${row.id} | ${clip(row.result.error.replace(/\u001b\[[0-9;]*m/g, ''), 160)} |`);
  }
  out.push('');
  return out.join('\n');
}

/** CLI entry (called by sites/fernwork/scripts/office-inventory-status.mjs). */
export function main(args = process.argv.slice(2)) {
  const arg = (name, fallback) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : fallback; };
  const here = path.dirname(fileURLToPath(import.meta.url));
  const jsonPath = arg('json');
  if (!jsonPath) { console.error('usage: office-inventory-status.mjs --json <playwright-report.json[,rerun.json]> [--inventory path] [--out path] [--command text]'); process.exit(2); }
  const inventory = parseInventory(fs.readFileSync(arg('inventory', path.join(here, '../../../docs/office/INVENTORY.md')), 'utf8'));
  // several reports are allowed (comma separated): a later one replaces the results of the IDs it contains (re-runs)
  const results = new Map();
  for (const file of jsonPath.split(',')) for (const [id, result] of parseReport(JSON.parse(fs.readFileSync(file, 'utf8')))) results.set(id, result);
  const markdown = renderStatus({ inventory, results, command: arg('command', '') });
  const out = arg('out', path.join(here, '../../../docs/office/INVENTORY-STATUS.md'));
  fs.writeFileSync(out, markdown);
  console.log(`wrote ${out} (${inventory.length} rows, ${results.size} results)`);
}
