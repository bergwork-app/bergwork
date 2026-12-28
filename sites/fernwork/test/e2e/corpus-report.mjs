// @ts-check

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function resultFiles(root) {
  const found = [];
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && entry.name === 'corpus-result.json') found.push(path);
    }
  };
  visit(root);
  return found;
}

/**
 * Read the current Playwright run's per-test records. When a test is retried,
 * only its highest retry is authoritative. Missing/corrupt records explicitly
 * make the report incomplete rather than silently becoming passes.
 */
export function collectCorpusReports(outputDir, expectedNames) {
  const selected = new Map();
  const invalidResultFiles = [];
  for (const path of resultFiles(outputDir)) {
    try {
      const record = JSON.parse(readFileSync(path, 'utf8'));
      if (
        record?.schemaVersion !== 1 ||
        typeof record?.report?.name !== 'string' ||
        !Array.isArray(record?.report?.results)
      ) throw new Error('invalid corpus result schema');
      const retry = Number.isSafeInteger(record.retry) ? record.retry : 0;
      const current = selected.get(record.report.name);
      if (!current || retry >= current.retry) {
        selected.set(record.report.name, { retry, report: record.report });
      }
    } catch (error) {
      invalidResultFiles.push({ path, message: error instanceof Error ? error.message : String(error) });
    }
  }
  const reports = expectedNames
    .map(name => selected.get(name)?.report)
    .filter(Boolean);
  const missingFiles = expectedNames.filter(name => !selected.has(name));
  return {
    reports,
    expectedFileCount: expectedNames.length,
    missingFiles,
    invalidResultFiles,
    complete: missingFiles.length === 0 && invalidResultFiles.length === 0,
  };
}
