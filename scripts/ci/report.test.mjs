import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Report from './report.mjs';

test('Private skips omit reasons, only listed failures may turn a failed run green', t => {
  const root = mkdtempSync(join(tmpdir(), 'ci-report-'));
  const dir = join(root, 'sites/fernwork');
  const cwd = process.cwd();
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true }); });
  mkdirSync(join(dir, 'test'), { recursive: true });
  process.chdir(dir);
  const file = 'test/e2e/example.spec.ts';
  writeFileSync('test/known-failures.json', JSON.stringify({ failures: [{ file, name: 'listed', project: 'chromium' }] }));
  process.env.CI_REPORT = join(root, 'out.json');
  const item = (name, status, annotations = []) => ({
    outcome: () => status, titlePath: () => [file, name], parent: { project: () => ({ name: 'chromium' }) },
    annotations, location: { file: join(dir, file) },
  });
  const cases = [item('listed', 'unexpected'), item('skip', 'skipped', [{ type: 'skip', description: 'Missing private PDF: hidden' }])];
  const r = new Report();
  r.onBegin({}, { allTests: () => cases });
  const end = () => r.onEnd({ status: 'failed' });
  assert.equal(end().status, 'passed');
  const json = readFileSync(process.env.CI_REPORT, 'utf8');
  assert.equal(JSON.parse(json).privatePDF, 1);
  assert(!json.includes('hidden'));
  cases.push(item('regression', 'unexpected'));
  assert.equal(end(), undefined);
  cases.pop();
  r.onError();
  assert.equal(end(), undefined);
});
