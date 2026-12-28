import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../../../packages/web-kit/src/utils.js', import.meta.url), 'utf8');
const start = src.indexOf('export async function copyToClipboard');
const code = src.slice(start, src.indexOf('\n}', start) + 2).replace('export ', '')
  .replaceAll("await import('./toast.js')", 'toast');

test('OCR Copy never reports success when the WebView declines both clipboard APIs', async () => {
  for (const allowed of [false, true, 'throws']) {
    const calls = [];
    const document = {
      createElement: () => ({ style: {}, select() {} }),
      body: { appendChild() {}, removeChild() { calls.push('removed'); } },
      execCommand() { if (allowed === 'throws') throw new Error('denied'); return allowed; },
    };
    const copy = Function('navigator', 'document', 'toast', code + '\nreturn copyToClipboard;')(
      { language: 'en' }, document, { showToast(message, type) { calls.push(type); } });
    assert.equal(await copy('Office'), allowed === true);
    assert.deepEqual(calls, ['removed', allowed === true ? 'success' : 'error']);
  }
});
