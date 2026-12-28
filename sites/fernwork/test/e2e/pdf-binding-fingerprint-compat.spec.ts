import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import { openPdfTools } from './util';

// Checkpoints and projects keep the fingerprints of the worker that wrote them. When a build changes the hash of an
// object, a saved session can only find it again by its place on the page, and two Forms on the same spot then get new
// Stable IDs, which orphans everything the journal says about them. These hashes may only change together with a
// migration of saved bindings. They are the ones written since text descriptors carry `font` (PDF-U1a, 2026-11-15):
// workspaces and project files from before U1d4 (2026-11-20) are refused by their version, so every saved binding the
// editor still opens holds these, not the earlier 07840e32/02db7c03.
const SAVED_FORM_HASHES = { 'Twin one': 'dc8d33c4', 'Twin two': '0194bde1' };

async function stackedFormsPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, text] of Object.keys(SAVED_FORM_HASHES).entries()) {
    const form = pdf.context.register(pdf.context.stream(
      `0.8 0.9 1 rg 0 0 260 60 re f 0 0 0 rg BT /F1 22 Tf 12 20 Td (${text}) Tj ET`,
      { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 260, 60], Resources: { Font: { F1: font.ref } } },
    ));
    const name = page.node.newXObject(`Fm${index}`, form);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 60, 560), drawObject(name), popGraphicsState());
  }
  return Array.from(await pdf.save());
}

test('saved Form hashes survive the fields a descriptor reports to the host', async ({ page }) => {
  await openPdfTools(page, 'document');
  const result = await page.evaluate(async (source: number[]) => {
    const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
    let sequence = 0;
    const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
      const requestId = `fingerprint-compat-${++sequence}`;
      const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 30_000);
      const onMessage = (event: MessageEvent) => {
        if (event.data?.requestId !== requestId) return;
        worker.removeEventListener('message', onMessage);
        window.clearTimeout(timeout);
        if (event.data.ok) resolve(event.data);
        else reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
      };
      worker.addEventListener('message', onMessage);
      worker.postMessage({
        protocolVersion: 1, requestId, sessionId: null, revision: null, transactionId: null, payload: {}, ...message,
      }, transfer);
    });
    try {
      const input = new Uint8Array(source);
      const opened = await request({ type: 'openSession', payload: { bytes: input, pageIds: ['page'] } }, [input.buffer]);
      const inspected = await request({ type: 'inspectPage', sessionId: opened.sessionId, revision: 0, payload: { pageIndex: 0 } });
      const checkpoint = await request({ type: 'checkpoint', sessionId: opened.sessionId, revision: 0 });
      const records = checkpoint.result.bindings.objects || checkpoint.result.bindings;
      return {
        features: opened.result.features,
        formHashes: inspected.result.objects
          .filter((object: any) => object.typeName === 'form')
          .map((form: any) => records.find((record: any) => record.stableId === form.stableId).fingerprint.contentHash),
        textFontEmbedded: inspected.result.objects
          .filter((object: any) => object.typeName === 'text')
          .map((object: any) => object.fontEmbedded),
      };
    } finally {
      worker.terminate();
    }
  }, await stackedFormsPdf());

  expect(result.formHashes).toEqual(Object.values(SAVED_FORM_HASHES));
  // The fields stay reported: only the fingerprint ignores them.
  expect(result.textFontEmbedded).toEqual([false, false]);
  expect(result.features).toEqual({ justifiedTextBlocks: true });
});
