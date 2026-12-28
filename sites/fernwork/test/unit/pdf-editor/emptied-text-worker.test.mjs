import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

// text-delete-whole-line-crash (2026-12-23): PDFium stops for good ("unreachable") on a text object without letters. Every
// letter of a line deleted: the preview draws the page without the line, and an empty text.replace is refused before
// anything is written, so that the document stays usable (the editor sends object.delete).
let worker;
before(async () => { worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] }); });
afterEach(() => worker.closeSessions());
after(() => worker.close());

const send = async (session, type, payload, extra = {}) => (await worker.api.executeEngineSessionRequest(worker.pdfium,
  { requestId: type, type, sessionId: session.id, revision: session.revision, payload, ...extra })).response;
const texts = session => worker.inspect(session).objects.filter(object => object.typeName === 'text').map(object => object.text.trim());

for (const [name, file] of [['a standard font', '../../fixtures/text-basic.pdf'], ['an embedded subset', '../../fixtures/text-edit/no-space-glyph.pdf']]) {
  test(`a line of ${name} can be emptied`, async () => {
    const session = worker.open(new Uint8Array(await readFile(new URL(file, import.meta.url))));
    const line = worker.inspect(session).objects.find(object => object.typeName === 'text' && object.text?.trim());
    const before = texts(session);
    const fields = { pageIndex: 0, sourceText: line.text, fontSize: line.fontSize, fontKey: 'helvetica', fontWeight: '400', fontStyle: 'normal',
      allowNaturalWidth: true, textBlock: false };
    const draw = (text, seq) => send(session, 'textEditPreview', { ...fields, text, op: 'render', editId: 'edit', seq, scale: 1, stableId: line.stableId });
    // Emptied, a letter typed, emptied again, the old text typed back: each key gets its picture.
    for (const [index, text] of ['', line.text[0], '', line.text].entries()) {
      const { ok, result } = await draw(text, index + 1);
      assert.deepEqual([ok, result.supported, result.text], [true, true, text]);
    }
    await send(session, 'textEditPreview', { op: 'close', editId: 'edit' });
    assert.deepEqual(texts(session), before, 'the preview changes nothing in the document');

    const commit = command => send(session, 'applyTransaction', { resourceHashes: [], commands: [{ commandId: 'c', targetId: line.stableId, ...command }] },
      { transactionId: command.type });
    await assert.rejects(commit({ type: 'text.replace', payload: { ...fields, text: '' } }), { code: 'transaction-rejected' });
    assert.equal((await commit({ type: 'object.delete', payload: { pageIndex: 0 } })).ok, true, 'the document is not locked');
    assert.deepEqual(texts(session), before.toSpliced(before.indexOf(line.text.trim()), 1));
  });
}

test('a line outside the visible part of the page has no picture, and the document stays usable', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]), font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [text, x, y] of [['Inside', 150, 150], ['Right of it', 330, 150], ['Below it', 150, 20]]) page.drawText(text, { x, y, size: 12, font });
  page.setCropBox(100, 100, 200, 150);
  const session = worker.open(await doc.save({ useObjectStreams: false }));
  const lines = worker.inspect(session).objects.filter(object => object.typeName === 'text');
  const drawn = [];
  for (const [index, line] of lines.entries()) for (const text of ['', `${line.text.trim()} x`]) {
    const { result } = await send(session, 'textEditPreview', { pageIndex: 0, sourceText: line.text, text, fontSize: line.fontSize, fontKey: 'helvetica', fontWeight: '400',
      fontStyle: 'normal', allowNaturalWidth: true, textBlock: false, op: 'render', editId: `edit-${index}`, seq: text ? 2 : 1, scale: 1, stableId: line.stableId });
    drawn.push([line.text.trim(), result.supported, result.reason]);
    if (text) await send(session, 'textEditPreview', { op: 'close', editId: `edit-${index}` });
  }
  assert.deepEqual(drawn, [['Inside', true, undefined], ['Inside', true, undefined], ['Right of it', false, 'no-rect'], ['Right of it', false, 'no-rect'],
    ['Below it', false, 'no-rect'], ['Below it', false, 'no-rect']]);
  assert.deepEqual(texts(session), ['Inside', 'Right of it', 'Below it']);
});
