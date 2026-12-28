import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { collectCorpusReports } from '../../e2e/corpus-report.mjs';

function writeResult(root, directory, name, retry, ok) {
  const output = join(root, directory);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'corpus-result.json'), JSON.stringify({
    schemaVersion: 1,
    retry,
    report: { name, size: 10, sha256: 'a'.repeat(64), results: [{ op: 'open', ok, ms: 1 }] },
  }));
}

test('aggregates restarted-worker records and selects the final retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'fernwork-corpus-report-'));
  try {
    writeResult(root, 'first-worker', 'one.pdf', 0, false);
    writeResult(root, 'restarted-worker', 'two.pdf', 0, true);
    writeResult(root, 'one-retry', 'one.pdf', 1, true);
    const result = collectCorpusReports(root, ['one.pdf', 'two.pdf']);
    assert.equal(result.complete, true);
    assert.deepEqual(result.missingFiles, []);
    assert.deepEqual(result.reports.map(report => [report.name, report.results[0].ok]), [
      ['one.pdf', true],
      ['two.pdf', true],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('reports missing and corrupt current-run records as incomplete', () => {
  const root = mkdtempSync(join(tmpdir(), 'fernwork-corpus-report-'));
  try {
    writeResult(root, 'valid', 'one.pdf', 0, false);
    const corrupt = join(root, 'corrupt');
    mkdirSync(corrupt);
    writeFileSync(join(corrupt, 'corpus-result.json'), '{broken');
    const result = collectCorpusReports(root, ['one.pdf', 'two.pdf']);
    assert.equal(result.complete, false);
    assert.deepEqual(result.missingFiles, ['two.pdf']);
    assert.equal(result.invalidResultFiles.length, 1);
    assert.equal(result.reports[0].results[0].ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
