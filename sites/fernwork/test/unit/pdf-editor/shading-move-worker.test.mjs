// A colour gradient (shading) is moved and resized with its area, and Undo puts it back to the pixel. Moving one locked
// the document until 2026-12-25 ("PDFium matrix update failed"): PDFium cannot set the matrix of a shading.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

async function gradients() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([300, 200]), ctx = pdf.context;
  const fn = ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 }));
  const shading = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [40, 0, 140, 0], Function: fn, Extend: [true, true] }));
  page.node.set(PDFName.of('Resources'), ctx.obj({ Shading: { Sh0: shading } }));
  // Without a clip it fills the page; with one only its area.
  page.node.addContentStream(ctx.register(ctx.flateStream('q 40 100 100 50 re W n /Sh0 sh Q 0 0.5 0 rg 200 20 30 30 re f')));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

function picture(worker, bytes) {
  const { pdfium: p, api } = worker, probe = api.openProbeDocument(p, bytes);
  const page = p.FPDF_LoadPage(probe.documentHandle, 0), bitmap = p.FPDFBitmap_Create(300, 200, 1);
  try {
    p.FPDFBitmap_FillRect(bitmap, 0, 0, 300, 200, 0xffffffff);
    p.FPDF_RenderPageBitmap(bitmap, page, 0, 0, 300, 200, 0, 0);
    const start = Number(p.FPDFBitmap_GetBuffer(bitmap)), stride = Number(p.FPDFBitmap_GetStride(bitmap));
    const pixels = p.pdfium.HEAPU8.slice(start, start + stride * 200);
    // Blue, green, red of a point from the bottom left.
    return { pixels, at: (x, y) => [...pixels.subarray((199 - y) * stride + x * 4, (199 - y) * stride + x * 4 + 3)] };
  } finally { p.FPDFBitmap_Destroy(bitmap); p.FPDF_ClosePage(page); api.closeProbeDocument(p, probe); }
}

test('a shading with an area is moved, resized and put back; what cannot be done is refused with the document open', async t => {
  const worker = await inspectionWorker({ extraExports: ['openProbeDocument', 'closeProbeDocument'] });
  t.after(() => worker.close());
  const source = await gradients(), before = picture(worker, source), session = worker.open(source);
  const shading = async () => (await worker.inspect(session, 0)).objects.find(object => object.typeName === 'shading');
  const apply = matrix => worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: `t${session.revision}-${matrix.join()}`,
    revision: session.revision, payload: { commands: [{ commandId: 'move', type: 'object.transform', targetId: id, payload: { pageIndex: 0, matrix } }] } });
  const now = () => picture(worker, worker.api.saveDocument(worker.pdfium, session.documentHandle));
  const white = [255, 255, 255];
  const { stableId: id, matrix: { a, b, c, d, e, f } } = await shading();
  assert.deepEqual([a, b, c, d, e, f].map(Math.round), [100, 0, 0, 50, 40, 100]);

  await apply([a, b, c, d, e + 60, f - 80]);
  const moved = now();
  assert.deepEqual(moved.at(50, 120), white, 'gone from its old place');
  for (const x of [110, 150, 190]) assert.deepEqual(moved.at(x, 40), before.at(x - 60, 120), 'the same colours at the new place');
  assert.deepEqual(Object.values((await shading()).bounds).map(Math.round), [100, 20, 200, 70]);

  await apply([a, b, c, d, e, f]);
  assert.deepEqual(Buffer.compare(Buffer.from(now().pixels), Buffer.from(before.pixels)), 0, 'Undo of the move');

  await apply([a / 2, b, c, d, e, f]);
  assert.deepEqual(now().at(120, 120), white, 'half as wide');
  await apply([a, b, c, d, e, f]);
  assert.deepEqual(Buffer.compare(Buffer.from(now().pixels), Buffer.from(before.pixels)), 0, 'Undo of the resize');

  const revision = session.revision;
  await assert.rejects(apply([0, a, -d, 0, e, f]), error => error.code === 'transaction-rejected');
  assert.equal(session.revision, revision);
  assert.equal(Boolean(session.tainted), false);
});
