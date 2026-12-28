// A copy set down close behind another text is a text of its own: the page's list took the two for one line, and since the editor shows
// a copy by its own record it left out the whole line, the text beside it with it (2026-12-25).
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

test('a copy beside a line of the page does not become part of it', async t => {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Menge', { x: 60, y: 200, size: 12, font }); page.drawText('USt.', { x: 170, y: 150, size: 12, font });
  const worker = await inspectionWorker();
  t.after(() => worker.close());
  const session = worker.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const { objects } = await worker.inspect(session, 0), source = objects.find(object => object.text?.trim() === 'Menge');
  const { effects } = await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: 'copy', revision: session.revision, payload: { commands: [{
    commandId: 'copy', type: 'object.duplicate', targetId: source.stableId, payload: { pageIndex: 0, newStableId: 'pdf-object-copy', dx: 72, dy: -50 } }] } });
  assert.equal(effects.length, 1);
  assert.deepEqual((await worker.inspect(session, 0)).textLines.map(line => line.text).sort(), ['Menge', 'Menge', 'USt.']);
});
