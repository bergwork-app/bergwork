// The opacity of an unbounded shading can be changed also after the idle warm-up found its page unsafe
// (interne Notiz shading-opacity-probe-refuses-at-random). The warm-up moves an object there and back and compares the
// page; with such a shading PDFium paints it up to 2 of 255 levels differently now and then, over the whole page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

async function unboundedShading() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([260, 140]), ctx = pdf.context;
  const fn = ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 }));
  const shading = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [20, 0, 120, 0], Function: fn, Extend: [true, true] }));
  const target = ctx.register(ctx.obj({ Type: 'ExtGState', ca: 0.4, CA: 0.8, BM: 'Multiply' }));
  page.node.set(PDFName.of('Resources'), ctx.obj({ Shading: { Sh0: shading }, ExtGState: { Target: target } }));
  page.node.addContentStream(ctx.register(ctx.flateStream('/Target gs /Sh0 sh q 0 1 0 rg 180 30 40 30 re f Q')));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('a verdict from moving an object does not refuse a change of the opacity alone; a verdict from the change itself does', async t => {
  const worker = await inspectionWorker();
  t.after(() => worker.close());
  const change = async verdict => {
    const session = worker.open(await unboundedShading());
    const shading = (await worker.inspect(session, 0)).objects.find(object => object.typeName === 'shading');
    session.contentGenerationSafety.set('0:unsafe', Object.freeze({ pageIndex: 0, safe: false, ...verdict }));
    await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: 'opacity', revision: 0, payload: { commands: [{ commandId: 'opacity',
      type: 'object.set-properties', targetId: shading.stableId, payload: { pageIndex: 0, opacityChannels: { fill: 0.7, stroke: 0.7 } } }] } });
    return session;
  };
  const session = await change({ movedObject: true });
  assert.equal(session.revision, 1);
  assert.equal(Boolean(session.tainted), false);
  await assert.rejects(change({ movedObject: false }), error => error.code === 'transaction-rejected');
});
