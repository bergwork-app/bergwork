import { expect, test, type TestInfo } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The matrix "operation x file" (apps/bergwork-pdf/tests/matrix/README.md) as tests, so it runs where every spec runs: each part
// starts the runner on its share of the files and is red for a deviation that is not in offen.json.

const RUNNER = fileURLToPath(new URL('../../../../../apps/bergwork-pdf/tests/matrix/run.mjs', import.meta.url));
// Where the public corpus lies on the test machine; elsewhere the runner's own default.
const CORPUS = [process.env.BERGWORK_PDF_CORPUS, path.join(homedir(), 'fw', 'pdf-corpus')].find(dir => dir && existsSync(dir));

export async function matrixPart(set: 'klein' | 'gross' | 'alles', part: number, parts: number, browserName: string, info: TestInfo) {
  test.skip(!existsSync(RUNNER), 'The matrix is not in this checkout (test export without apps/bergwork-pdf/tests/matrix).');
  test.skip(browserName !== 'chromium', 'one browser is enough: PDFium draws');
  test.setTimeout(20 * 60_000);
  const out = info.outputPath('matrix');
  const { code, text } = await new Promise<{ code: number | null; text: string }>(resolve => {
    const child = spawn(process.execPath, [RUNNER, '--satz', set, '--teil', `${part}/${parts}`, '--jobs', '1', '--out', out],
      { env: { ...process.env, ...(CORPUS ? { BERGWORK_PDF_CORPUS: CORPUS } : {}) } });
    let all = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { all += data; });
    child.on('close', status => resolve({ code: status, text: all }));
  });
  const cells = path.join(out, 'zellen.jsonl');
  if (existsSync(cells)) await info.attach(`zellen-${part}.jsonl`, { body: readFileSync(cells), contentType: 'text/plain' });
  const fresh = text.split('\n').filter(line => /^ {2}(NEW|WORKS AGAIN)/.test(line));
  expect(code, fresh.length ? fresh.join('\n') : text.slice(-1500)).toBe(0);
}
