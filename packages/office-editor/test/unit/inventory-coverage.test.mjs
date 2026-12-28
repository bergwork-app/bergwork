import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseInventory, parseReport, renderStatus } from '../../scripts/inventory-status.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const inventory = parseInventory(fs.readFileSync(path.join(root, 'docs/office/INVENTORY.md'), 'utf8'));
const e2e = path.join(root, 'sites/fernwork/test/e2e');
const specs = fs.readdirSync(e2e).filter((name) => /^office-inventory-.+\.spec\.ts$/.test(name));

// The inventory specs (office-inventory-*.spec.ts) were deleted with the Office UI on 2026-11-13 (docs/office/STATUS.md):
// the coverage checks of INVENTORY.md went with them; the parser and the status table below stay tested.
test('every inventory test is tagged @office @office-inventory and not @critical', () => {
  for (const spec of specs) {
    const source = fs.readFileSync(path.join(e2e, spec), 'utf8');
    assert.match(source, /@office @office-inventory/, spec);
    assert.doesNotMatch(source, /@critical/, spec);
  }
});

test('the status table turns a Playwright report into green / red / skipped per ID', () => {
  const rows = [{ id: 'INV-W-001', name: 'Blank document' }, { id: 'INV-W-002', name: 'New' }, { id: 'INV-S-001', name: 'Grid' }, { id: 'INV-P-001', name: 'Open' }];
  const report = { suites: [{ suites: [{ specs: [
    { title: 'INV-W-001 blank', tests: [{ status: 'expected', annotations: [{ type: 'inv-capability', description: 'pass' }, { type: 'inv-reachable', description: 'n/a' }], results: [{ status: 'passed' }] }] },
    { title: 'INV-W-002 new', tests: [{ status: 'unexpected', annotations: [{ type: 'inv-capability', description: 'pass' }, { type: 'inv-reachable', description: 'fail: no ribbon' }], results: [{ status: 'failed' }] }] },
    { title: 'INV-S-001 grid', tests: [{ status: 'skipped', annotations: [], results: [{ status: 'skipped' }] }] },
  ] }] }] };
  const markdown = renderStatus({ inventory: rows, results: parseReport(report), when: new Date('2026-11-06') });
  assert.match(markdown, /\| INV-W-001 \| Blank document \| grün \| – \| grün \|/);
  assert.match(markdown, /\| INV-W-002 \| New \| grün \| rot \| rot \|/);
  assert.match(markdown, /\| INV-S-001 \| Grid \| übersprungen \| übersprungen \| übersprungen \|/);
  assert.match(markdown, /\| INV-P-001 \| Open \| – \| – \| nicht gelaufen \|/);
  assert.match(markdown, /\| Word \(W\) \| 1 \| 1 \| 0 \| 0 \|/);
});
