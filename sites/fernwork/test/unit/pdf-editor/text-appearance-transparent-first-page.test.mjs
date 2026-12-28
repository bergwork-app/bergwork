// The text of a shape and of a text box is set in a blank helper document of one page. The writer looked up "does page 1 have
// transparency" in the list of the open document: with a transparent first page (GeoTopo's title) every such text was refused, on any
// page of the file, and the file could not be saved until the text was given up (2026-12-24).
import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

let worker;
before(async () => { worker = await inspectionWorker({ extraExports: ['renderTextAppearanceFragment', 'preparedPageHasTransparency'] }); });
afterEach(() => worker.closeSessions());
after(() => worker.close());

async function file() {
  const document = await PDFDocument.create(), font = await document.embedFont(StandardFonts.Helvetica);
  const title = document.addPage([400, 300]);
  title.drawText('Title', { x: 40, y: 200, size: 20, font });
  title.drawRectangle({ x: 40, y: 60, width: 200, height: 90, color: rgb(0.1, 0.3, 0.8), opacity: 0.4 });
  document.addPage([400, 300]).drawText('Second page', { x: 40, y: 200, size: 12, font });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}
const fragment = (session, text, color = '#111111') => worker.api.renderTextAppearanceFragment(worker.pdfium, session, { op: 'text-appearance', pageBox: [0, 0, 400, 300],
  commands: [{ commandId: 'i', type: 'object.insert', targetId: 'box', payload: { pageIndex: 1, kind: 'text', text, fontName: 'Helvetica', fontSize: 14, fillColor: color,
    bounds: { left: 60, bottom: 100, right: 260, top: 140 }, textBlock: true, block: { width: 200, height: 40, fontSize: 14, lineHeight: 1.2, align: 'center', verticalAlign: 'middle', overflow: 'visible' } } }] });

test('a text for a shape is set although the first page of the file is transparent', async () => {
  const session = worker.open(await file());
  assert.equal(worker.api.preparedPageHasTransparency(worker.pdfium, session, { pageIndex: 0 }), true);
  assert.equal(worker.api.preparedPageHasTransparency(worker.pdfium, session, { pageIndex: 1 }), false);
  const { objectCount, inkBounds } = await fragment(session, 'Eingang West');
  assert.ok(objectCount > 0 && inkBounds.right > inkBounds.left);
  // The guard of the real pages is as it was.
  assert.equal(worker.api.preparedPageHasTransparency(worker.pdfium, session, { pageIndex: 0 }), true);
  assert.ok(session.sourceTransparentPages.has(0));
});
