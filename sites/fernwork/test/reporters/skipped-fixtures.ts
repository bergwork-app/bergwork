import path from 'node:path';
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';

// Tests guarded by a private PDF (test/pdfs/, FERNWORK_*_PDF) or by an external one (test/fixtures/external-pdfs.json,
// whose download failed) skip on machines without it. A run there looks green although those regression tests did not
// run; this reporter says so at the end of every run. External files are named. Private ones are not: their file names
// say something personal and the output may be public (CI logs), so only count and spec appear, whatever the reason says.
const EXTERNAL = /external PDF/i;
const PRIVATE = /Missing local|private|FERNWORK_[A-Z0-9_]+_PDF|test\/pdfs/i;

export default class SkippedFixturesReporter implements Reporter {
  private readonly external = new Map<string, number>();
  private readonly privateBySpec = new Map<string, number>();

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status !== 'skipped') return;
    const reason = test.annotations.find(annotation => annotation.type === 'skip')?.description ?? '';
    const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
    if (EXTERNAL.test(reason)) count(this.external, path.basename(reason.trim()));
    else if (PRIVATE.test(reason)) count(this.privateBySpec, path.basename(test.location.file));
  }

  onEnd(_result: FullResult): void {
    const list = (map: Map<string, number>, title: string, hint: string) => {
      if (!map.size) return;
      console.log(`\n${[...map.values()].reduce((sum, count) => sum + count, 0)} test(s) did not run: ${title}`);
      for (const [name, count] of [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) console.log(`  ${count}× ${name}`);
      console.log(hint);
    };
    list(this.external, 'skipped, external PDF missing.', 'node test/fixtures/fetch-external-pdfs.mjs says why the download failed.');
    list(this.privateBySpec, 'skipped, private PDF missing. By spec:', 'Run them where test/pdfs/ is complete before calling a PDF change done.');
  }
}
