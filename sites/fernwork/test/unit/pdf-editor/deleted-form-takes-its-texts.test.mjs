// The page list after a deletion: a Form takes the texts inside it along, so the page has to be read again; a text alone does not
// ask for that (random walks on a scan with OCR text, 2026-12-25: 12 lines without a page object behind them could still be clicked).
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { deletedObjectsHeldOthers } from '../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

async function scanWithText() {
  const inner = await PDFDocument.create(), sheet = inner.addPage([200, 100]), small = await inner.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Portez ce vieux whisky', { x: 10, y: 60, size: 12, font: small }); sheet.drawText('au juge blond', { x: 10, y: 30, size: 12, font: small });
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawPage(await pdf.embedPage(sheet), { x: 50, y: 50 });
  page.drawText('Menge', { x: 60, y: 250, size: 12, font });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('only a deleted object that held others asks for the page to be read again', async t => {
  const worker = await inspectionWorker();
  t.after(() => worker.close());
  const bytes = await scanWithText();
  const remove = async pick => {
    const session = worker.open(bytes), before = await worker.inspect(session, 0), object = before.objects.find(pick);
    const { effects } = await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: 'delete', revision: session.revision,
      payload: { commands: [{ commandId: 'delete', type: 'object.delete', targetId: object.stableId, payload: { pageIndex: 0 } }] } });
    return { asked: deletedObjectsHeldOthers(before, effects), lines: (await worker.inspect(session, 0)).textLines.map(line => line.text).sort(), before: before.textLines.length };
  };
  assert.deepEqual(await remove(object => object.typeName === 'form'), { asked: true, lines: ['Menge'], before: 3 });
  assert.deepEqual(await remove(object => object.text?.trim() === 'Menge'), { asked: false, lines: ['Portez ce vieux whisky', 'au juge blond'], before: 3 });
  assert.equal(deletedObjectsHeldOthers(null, []), false);
});
