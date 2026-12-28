// Typing in a line that runs from right to left paused the whole PDF (2026-12-23): the estimate of its letter spacing took
// the next letter to stand on the right, the new line got a width below zero, and that failed only once the change had begun.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

const face = new Uint8Array(await readFile(new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoNaskhArabic-Regular.ttf', import.meta.url)));
const WORD = 'العربية';

async function opened(worker) {
  await worker.api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
  const session = worker.open(new Uint8Array(await readFile(new URL('../../fixtures/text-edit/right-to-left.pdf', import.meta.url))));
  const hash = createHash('sha256').update(face).digest('hex');
  await worker.api.putSessionResource(worker.pdfium, session, { hash, kind: 'font', bytes: face, format: 'ttf' });
  session.defaultFontResourceHashes = [hash]; // the faces the editor brings for scripts a standard font lacks
  const line = worker.inspect(session).textLines.find(item => item.text === WORD);
  assert.ok(line, 'the word is read as one line');
  const change = payload => worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: `t${session.revision}`, revision: session.revision, payload: {
    commands: [{ commandId: 'c', type: 'text.replace', targetId: line.stableId, payload: { sourceText: WORD, fontOverride: false, allowNaturalWidth: true, ...payload } }] } });
  return { session, change };
}

test('a letter deleted in a right-to-left line is written, the document stays open', async () => {
  const worker = await inspectionWorker({ extraExports: ['initializeComplexTextShaper', 'putSessionResource'] });
  try {
    const { session, change } = await opened(worker);
    await change({ text: WORD.slice(0, -1) });
    assert.notEqual(session.tainted, true);
    const [object] = worker.inspect(session).objects.filter(item => item.textFrame === true || item.typeName === 'text');
    assert.equal(object.text, WORD.slice(0, -1));
    assert.ok(object.bounds.right - object.bounds.left > 20, 'the line has its width');
  } finally { worker.close(); }
});

test('a layout that fails before anything is written refuses the change and does not pause the document', async () => {
  const worker = await inspectionWorker({ extraExports: ['initializeComplexTextShaper', 'putSessionResource'] });
  try {
    const { session, change } = await opened(worker);
    await assert.rejects(change({ text: WORD.slice(0, -1), block: { shapedCharacterSpacing: -900, width: 40 } }), error => error.code !== 'session-tainted');
    assert.notEqual(session.tainted, true);
    assert.equal(session.revision, 0);
    assert.ok(worker.inspect(session).textLines.some(item => item.text === WORD), 'the line stands as before');
  } finally { worker.close(); }
});
