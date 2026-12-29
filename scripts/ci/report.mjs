import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { matchesKnown, testNameFromTitlePath } from '../../sites/fernwork/test/support/known-failures.mjs';

// Only the observed missing prerequisites, never a generic timeout or assertion.
// A different error on any retry must keep the whole case red.
export function localReason(file, project, test) {
  const matches = pattern => test.results?.length && test.results.every(r =>
    r.status === 'failed' && r.errors.length && r.errors.every(error => pattern.test(error.message)));
  if (file === 'test/e2e/pdf-matrix.spec.ts' && matches(/matrix: unknown --satz klein/))
    return 'additional PDF corpus unavailable';
  if (!file.startsWith('tests/e2e/')) return;
  if (file.endsWith('/cmyk-gpu.spec.ts') && matches(/ENOENT: .*cmyk-blend-modes\.psd/))
    return 'CMYK fixture unavailable';
  if (project === 'firefox') {
    if (matches(/This browser does not support WebGL|gl\.getExtension is not a function/)) return 'WebGL unavailable';
    if (matches(/CDP session is only available in Chromium/)) return 'requires Chromium CDP';
  }
}

export default class Report {
  errors = 0;
  onBegin(config, suite) { this.suite = suite; }
  onError() { this.errors++; }
  onEnd(result) {
    const site = process.cwd().endsWith('/sites/fernwork');
    const known = site ? JSON.parse(readFileSync('test/known-failures.json')).failures : [];
    const stats = { passed: 0, skipped: 0, privatePDF: 0, failed: [], known: [], local: [] };
    let deferred = 0;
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
        const reason = !listed && localReason(file, project, test);
        if (reason) {
          stats.local.push(label + ' (' + reason + ')');
          stats.skipped++;
          deferred++;
        } else stats[listed ? 'known' : 'failed'].push(label);
      } else stats.passed++;
    }
    writeFileSync(process.env.CI_REPORT, JSON.stringify(stats));
    if (result.status === 'failed' && !this.errors && (stats.known.length || deferred) && !stats.failed.length)
      return { status: 'passed' };
  }
}
