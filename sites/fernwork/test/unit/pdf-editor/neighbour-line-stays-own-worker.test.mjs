// Two texts that were lines of their own when the page was read stay two lines, however close a change brings them. The lines
// were put together anew from the gaps alone after every change: "Rechnung" typed behind "Menge" took the "USt." of the next
// column into the line, and it could not be clicked by itself any more (random walks, 2026-12-25).
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

async function columns() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
  const write = (text, x, y) => page.drawText(text, { x, y, size: 12, font });
  write('Menge', 60, 200); write('USt.', 170, 200);
  // One line of two objects, as many files have it.
  write('Erste ', 60, 150); write('Zeile', 60 + font.widthOfTextAtSize('Erste ', 12), 150);
  write('fern', 300, 100);
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('a line that comes close to its neighbour does not swallow it; objects of one line stay one line', async t => {
  const worker = await inspectionWorker();
  t.after(() => worker.close());
  const session = worker.open(await columns());
  const lines = async () => (await worker.inspect(session, 0)).textLines;
  const texts = async () => (await lines()).map(line => line.text).sort();
  const move = async (text, dx, dy) => {
    const { objects } = await worker.inspect(session, 0), object = objects.find(one => one.text?.trim() === text), { a, b, c, d, e, f } = object.matrix;
    await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: `t${session.revision}`, revision: session.revision,
      payload: { commands: [{ commandId: 'move', type: 'object.transform', targetId: object.stableId, payload: { pageIndex: 0, matrix: [a, b, c, d, e + dx, f + dy] } }] } });
  };
  const start = ['Erste Zeile', 'Menge', 'USt.', 'fern'];
  assert.deepEqual(await texts(), start);
  const own = (await lines()).find(line => line.text === 'USt.').stableId;

  await move('Menge', 72, 0); // 1 pt before "USt."
  assert.deepEqual(await texts(), start);
  assert.equal((await lines()).find(line => line.text === 'USt.').stableId, own);
  await move('fern', -300 + 60 + 62, 50); // behind the line of two objects
  assert.deepEqual(await texts(), start);
  await move('Menge', -72, 0);
  assert.deepEqual(await texts(), start);
});
