// A line of Word or PowerPoint is often two texts with a space of its own between them. A word changed in it with a letter its font does
// not have writes the line as several pieces, and the space goes along to where the last piece starts. The worker then took the space
// for that piece: the line read "… of Russia of Russia", and the next Enter left the old piece on the page, in the file too (2026-12-25).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

async function slide() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([500, 200]), font = await pdf.embedFont(StandardFonts.HelveticaBold);
  let x = 40;
  for (const text of ['meta:Wikipedias ', ' ', 'in the languages of Russia']) { page.drawText(text, { x, y: 100, size: 20, font }); x += text === ' ' ? 0 : font.widthOfTextAtSize(text, 20); }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('a space that goes along to the start of a new piece is not taken for that piece', async t => {
  const worker = await inspectionWorker({ extraExports: ['bindSessionSemanticTextWithCapabilities', 'putSessionResource'] });
  t.after(() => worker.close());
  const bytes = await slide(), program = new Uint8Array(await readFile(new URL('../../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Bold.ttf', import.meta.url)));
  const hash = createHash('sha256').update(program).digest('hex'), wanted = 'meta:Wikiαpedias in the languages of Russia';
  const change = async spaceTo => {
    const session = worker.open(bytes), before = await worker.inspect(session, 0), [line] = before.textLines;
    assert.equal(line.text, 'meta:Wikipedias in the languages of Russia');
    await worker.api.putSessionResource(worker.pdfium, session, { hash, kind: 'font', bytes: program, format: 'ttf' });
    await worker.api.bindSessionSemanticTextWithCapabilities(worker.pdfium, session, { pageIndex: 0, carrierStableId: line.stableId,
      memberStableIds: line.members.map(member => member.stableId), semanticText: true, sourceText: line.text });
    const space = before.objects.find(object => object.typeName === 'text' && !String(object.text).trim());
    assert.ok(space, 'the space is an object of its own');
    await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: 'word', revision: session.revision, payload: { commands: [
      { commandId: 'word', type: 'text.replace', targetId: line.stableId, payload: { pageIndex: 0, text: wanted, sourceText: line.text, semanticText: true, fontOverride: false,
        allowNaturalWidth: true, fontSupplement: { hashes: [hash], sameFamily: true } } },
      ...(spaceTo ? [{ commandId: 'space', type: 'object.transform', targetId: space.stableId, payload: { pageIndex: 0, matrix: [1, 0, 0, 1, spaceTo, 100] } }] : []) ] } });
    const after = await worker.inspect(session, 0);
    return { space: space.stableId, line: after.textLines, objects: after.objects };
  };
  const alone = await change(0), last = alone.objects.find(object => object.stableId === alone.line[0].members.at(-1).stableId);
  assert.deepEqual(alone.line.map(line => line.text), [wanted]);
  assert.ok(alone.line[0].members.length > 1, 'the changed line is several pieces');
  const together = await change(last.matrix.e);
  assert.deepEqual(together.line.map(line => line.text), [wanted]);
  assert.ok(!together.line[0].members.some(member => member.stableId === together.space), 'the space is no piece of the line');
});
