import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { matchesKnown, testNameFromTitlePath } from '../../sites/fernwork/test/support/known-failures.mjs';

export default class Report {
  errors = 0;
  onBegin(config, suite) { this.suite = suite; }
  onError() { this.errors++; }
  onEnd(result) {
    const site = process.cwd().endsWith('/sites/fernwork');
    const known = site ? JSON.parse(readFileSync('test/known-failures.json')).failures : [];
    const stats = { passed: 0, skipped: 0, privatePDF: 0, failed: [], known: [], local: [] };
    for (const test of this.suite.allTests()) {
      const file = relative(process.cwd(), test.location.file);
      const project = test.parent.project()?.name;
      const name = testNameFromTitlePath(test.titlePath());
      const label = '[' + project + '] ' + file + ' › ' + name;
      if (test.outcome() === 'skipped') {
        stats.skipped++;
        if (test.annotations.some(a => a.type === 'skip' && /Missing local|private|FERNWORK_[A-Z0-9_]+_PDF|test\/pdfs/i.test(a.description))) stats.privatePDF++;
        if (test.annotations.some(a => a.type === 'nicht-gemessen')) stats.local.push(label);
      } else if (test.outcome() === 'unexpected') {
        const listed = known.some(entry => matchesKnown(entry, { file, project, name }));
        stats[listed ? 'known' : 'failed'].push(label);
      } else stats.passed++;
    }
    writeFileSync(process.env.CI_REPORT, JSON.stringify(stats));
    if (result.status === 'failed' && !this.errors && stats.known.length && !stats.failed.length)
      return { status: 'passed' };
  }
}
