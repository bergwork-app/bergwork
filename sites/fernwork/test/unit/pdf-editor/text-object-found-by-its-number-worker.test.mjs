import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

// A text command found its object by looking through the whole page: described without its text it never matched its number.
let worker;
before(async () => { worker = await inspectionWorker({ extraExports: ['locatePageObjectForEdit'] }); });
afterEach(() => worker.closeSessions());
after(() => worker.close());

async function page(lines) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([600, 800]);
  for (const [text, x, y] of lines) sheet.drawText(text, { x, y, size: 6, font });
  return new Uint8Array(await doc.save());
}
const many = Array.from({ length: 300 }, (_, index) => [`Label ${index}`, 20 + (index % 6) * 95, 780 - Math.floor(index / 6) * 15]);

function locate(session, pick, change = edit => edit) {
  const { pdfium } = worker;
  const binding = [...session.bindings.values()].find(item => item.kind === 'text' && pick(item));
  const handle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  const { EPDFPageObj_Inspect } = pdfium;
  let read = 0;
  pdfium.EPDFPageObj_Inspect = (...args) => { read += 1; return EPDFPageObj_Inspect(...args); };
  try {
    return { found: worker.api.locatePageObjectForEdit(pdfium, handle, change({ pageIndex: 0, ...binding.locator, bindingFingerprint: binding.fingerprint })),
      read, binding };
  } finally {
    pdfium.EPDFPageObj_Inspect = EPDFPageObj_Inspect;
    pdfium.FPDF_ClosePage(handle);
  }
}

test('a text object is found by its number without describing the page', async () => {
  const session = worker.open(await page(many));
  worker.inspect(session);
  const { found, read, binding } = locate(session, item => item.locator.objectIndex === 250);
  assert.equal(found.objectIndex, binding.locator.objectIndex);
  assert.ok(read <= 2, `${read} objects described`);
});

test('a number that now belongs to another text is not taken: the page is looked through and the right one found', async () => {
  const session = worker.open(await page(many));
  worker.inspect(session);
  const { found, read } = locate(session, item => item.locator.objectIndex === 250, edit => ({ ...edit, objectIndex: 251 }));
  assert.equal(found.objectIndex, 250);
  assert.ok(read > 250);
});

test('two texts at the very same place are still told apart by the search, not by the number', async () => {
  const session = worker.open(await page([...many, ['Label 250', ...many[250].slice(1)]]));
  worker.inspect(session);
  const { read } = locate(session, item => item.locator.objectIndex === 250);
  assert.ok(read > 250);
});
