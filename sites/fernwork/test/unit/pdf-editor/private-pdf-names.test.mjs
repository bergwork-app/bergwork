// File names of private PDFs must not reach run output (public CI logs): not through skip reasons, not through the summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import SkippedFixturesReporter from '../../reporters/skipped-fixtures.ts';

const e2e = fileURLToPath(new URL('../../e2e/', import.meta.url));

test('a spec that skips for a missing file names no file, unless it is an external or generated one', () => {
  const bad = [];
  for (const name of readdirSync(e2e, { recursive: true }).filter(file => file.endsWith('.ts'))) {
    const text = readFileSync(path.join(e2e, name), 'utf8');
    for (const match of text.matchAll(/test\.skip\([^;]*?existsSync[^;]*?,\s*(['"`])((?:(?!\1).)*)\1\)/gu)) {
      const reason = match[2];
      if (/npm run fixtures|of the corpus/u.test(reason)) continue; // made by a script or public
      if (/\$\{|\.pdf|_PDF\b/iu.test(reason)) bad.push(`${name}:${text.slice(0, match.index).split('\n').length} ${reason}`);
    }
  }
  assert.deepEqual(bad, [], 'use MISSING_PRIVATE_PDF or missingExternalPdf(path) from util.ts');
});

test('the end of the run names external files, and only count and spec for private ones', t => {
  const lines = []; t.mock.method(console, 'log', line => lines.push(String(line)));
  const reporter = new SkippedFixturesReporter();
  const skip = (file, description) => reporter.onTestEnd({ annotations: [{ type: 'skip', description }], location: { file } }, { status: 'skipped' });
  skip('/r/test/e2e/a.spec.ts', 'Missing private PDF');
  skip('/r/test/e2e/a.spec.ts', 'Missing private PDF: /home/x/test/pdfs/Name of a person.pdf');
  skip('/r/test/e2e/b.spec.ts', 'File missing (external PDF): /r/test/fixtures/external-z.pdf');
  skip('/r/test/e2e/c.spec.ts', 'only on WebKit');
  reporter.onEnd({});
  const text = lines.join('\n');
  assert.match(text, /2 test\(s\) did not run: skipped, private PDF missing[\s\S]*2× a\.spec\.ts/u);
  assert.match(text, /1 test\(s\) did not run: skipped, external PDF missing\.\n {2}1× external-z\.pdf/u);
  assert.doesNotMatch(text, /Name of a person|c\.spec/u);
});
