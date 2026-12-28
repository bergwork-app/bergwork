// erstedit (2026-12-13): a CAD page sets one non-rectangular clip in front of all its objects (dense plan B's map:
// one clip, 71 886 objects). The page's first whole-page write repeated that clip inside every object's own q..Q, so a
// parse gave every object a clip of its own and the renderer built the clip mask once per object: one render of the
// written map took 163 s, the original 0.8 s. With clip-run-grouping the written page sets the clip once per run of
// objects that share it. Here: a page with one polygon clip and 400 paths; the first move of one path is written; the
// written page holds the clip at most three times (before, the moved path with its moved clip, after), and moving the
// path back gives the original picture pixel for pixel (every path still clipped as before).
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, closePath, clip, decodePDFRawStream, endPath, lineTo, moveTo,
  popGraphicsState, pushGraphicsState, rgb } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

const PATHS = 400;

async function fixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  // One clip (a pentagon) around everything, as a CAD export writes it.
  page.pushOperators(pushGraphicsState(), moveTo(20, 20), lineTo(580, 20), lineTo(580, 600), lineTo(300, 780),
    lineTo(20, 600), closePath(), clip(), endPath());
  for (let index = 0; index < PATHS; index += 1) {
    const x = 10 + (index % 20) * 30, y = 10 + Math.floor(index / 20) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 40, y: y + 30 }, thickness: 2, color: rgb(0.1, 0.2, 0.6) });
  }
  page.pushOperators(popGraphicsState());
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

async function pageContent(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const contents = pdf.getPage(0).node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
  return refs.map(ref => {
    const stream = pdf.context.lookup(ref);
    return stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') : '';
  }).join('\n');
}

const clips = content => (content.match(/\bW\*?\s+n\b/g) || []).length;

function render(w, bytes, scale = 1) {
  const probe = w.api.openProbeDocument(w.pdfium, bytes);
  const p = w.pdfium;
  try {
    const page = p.FPDF_LoadPage(probe.documentHandle, 0);
    const width = Math.ceil(p.FPDF_GetPageWidthF(page) * scale);
    const height = Math.ceil(p.FPDF_GetPageHeightF(page) * scale);
    const bitmap = p.FPDFBitmap_Create(width, height, 1);
    p.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    p.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
    const buffer = Number(p.FPDFBitmap_GetBuffer(bitmap)), stride = Number(p.FPDFBitmap_GetStride(bitmap));
    const pixels = p.pdfium.HEAPU8.slice(buffer, buffer + stride * height);
    p.FPDFBitmap_Destroy(bitmap);
    p.FPDF_ClosePage(page);
    return pixels;
  } finally {
    w.api.closeProbeDocument(w.pdfium, probe);
  }
}

test('erstedit: the first write of a page under one clip sets that clip once per run, and the picture stays', async t => {
  const w = await inspectionWorker({ extraExports: ['openProbeDocument', 'closeProbeDocument'] });
  t.after(() => w.close());
  const original = await fixture();
  assert.equal(clips(await pageContent(original)), 1, 'the source sets its clip once');
  const session = w.open(original);
  const inspection = w.inspect(session, 0);
  const paths = inspection.objects.filter(object => object.typeName === 'path' && !object.nested);
  assert.equal(paths.length, PATHS);
  const target = paths[150];
  const m = target.matrix;
  const move = async (id, dx, dy) => w.api.applySessionTransaction(w.pdfium, session, { transactionId: id,
    revision: session.revision, payload: { commands: [{ commandId: id, type: 'object.transform', targetId: target.stableId,
      payload: { matrix: [m.a, m.b, m.c, m.d, m.e + dx, m.f + dy] } }] } });
  await move('away', 7, 5);
  const written = w.api.saveDocument(w.pdfium, session.documentHandle);
  const writtenClips = clips(await pageContent(written));
  t.diagnostic(`clips in the written page: ${writtenClips} (source 1, one per object would be ${PATHS})`);
  assert.ok(writtenClips <= 3, `the clip is written once per run, not once per object: ${writtenClips}`);
  // Back to where it was (a spliced write of the page): the original picture, so every path is clipped as before.
  await move('back', 0, 0);
  const restored = w.api.saveDocument(w.pdfium, session.documentHandle);
  assert.ok(clips(await pageContent(restored)) <= 3, 'the second write keeps the runs');
  const before = render(w, original), after = render(w, restored);
  let differing = 0;
  for (let index = 0; index < before.length; index += 4) {
    if (before[index] !== after[index] || before[index + 1] !== after[index + 1] || before[index + 2] !== after[index + 2]) {
      differing += 1;
    }
  }
  assert.equal(differing, 0, 'the restored page renders the original picture');
});

// PDF-A1. Force the full writer without changing any coordinates, then
// inspect the actual saved stream and render it through a fresh document.
function regenerate(w, bytes) {
  const { pdfium: p } = w;
  const session = w.open(bytes);
  const page = p.FPDF_LoadPage(session.documentHandle, 0);
  try {
    const first = p.FPDFPage_GetObject(page, 0);
    assert.equal(p.FPDFPageObj_GetType(first), 2);
    p.FPDFPageObj_Transform(first, 1, 0, 0, 1, 0, 0);
    assert.ok(p.FPDFPage_GenerateContent(page));
    return w.api.saveDocument(p, session.documentHandle);
  } finally {
    p.FPDF_ClosePage(page);
  }
}

test('repeated path setups share one scope while each overlap still paints separately (PDF-A1)', async t => {
  const w = await inspectionWorker({ extraExports: ['openProbeDocument', 'closeProbeDocument'] });
  t.after(() => w.close());
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600, 500]);
  const body = Array.from({ length: 80 }, (_, i) =>
    `q 0 0 1 rg 0 0 0 RG 2 w 1 0 0 1 12 0 cm ${20 + i % 10 * 46} ${40 + Math.floor(i / 10) * 47} 49 51 re B Q`);
  sheet.node.addContentStream(pdf.context.register(pdf.context.stream(body.join('\n') + '\n')));
  const bytes = await pdf.save();
  const written = regenerate(w, bytes);
  const program = await pageContent(written);
  for (const scale of [1, 2]) assert.ok(Buffer.from(render(w, written, scale)).equals(render(w, bytes, scale)));
  assert.equal(program.match(/\bB\b/gu)?.length, 80);
  assert.equal(program.match(/\bcm\b/gu)?.length, 1);
});

for (const boundary of ['saved-state', 'text', 'marked-content', 'soft-mask']) {
  test(`two similar paths remain separate across ${boundary}`, async t => {
    const w = await inspectionWorker({ extraExports: ['openProbeDocument', 'closeProbeDocument'] });
    t.after(() => w.close());
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([240, 150]);
    const ctx = pdf.context;
    const mask = ctx.register(ctx.stream('1 1 1 rg 0 0 45 150 re f\n', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 240, 150], Resources: {},
      Group: { S: 'Transparency', CS: 'DeviceRGB', I: true },
    }));
    const filter = ctx.register(ctx.obj({ Type: 'ExtGState', SMask: { S: 'Alpha', G: mask } }));
    const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
    sheet.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F: font }, ExtGState: { On: filter } }));
    const first = '0 0 1 rg 10 20 85 100 re f';
    const last = '0 0 1 rg 140 20 85 100 re f';
    const body = {
      'saved-state': `q 0 0 50 150 re W n q ${first} Q Q q ${last} Q`,
      text: `q ${first} Q BT /F 24 Tf 1 0 0 1 105 63 Tm (X) Tj ET q ${last} Q`,
      'marked-content': `/Span BMC q ${first} Q EMC /Artifact BMC q ${last} Q EMC`,
      'soft-mask': `q /On gs ${first} Q q ${last} Q`,
    }[boundary];
    sheet.node.addContentStream(ctx.register(ctx.stream(body + '\n')));
    const bytes = await pdf.save();
    const trial = regenerate(w, bytes);
    const program = await pageContent(trial);
    assert.equal(program.match(/\bf\b/gu)?.length, 2);
    if (boundary === 'saved-state') assert.match(program, /\bW\*?\s+n\b/u);
    if (boundary === 'text') assert.match(program, /\bBT\b[\s\S]+\bET\b/u);
    if (boundary === 'marked-content') assert.match(program, /\/Span BMC[\s\S]*EMC[\s\S]*\/Artifact BMC[\s\S]*EMC/u);
    if (boundary === 'soft-mask') assert.match(program, /\/On gs/u);
    for (const scale of [1, 2]) {
      assert.ok(Buffer.from(render(w, trial, scale)).equals(render(w, bytes, scale)));
    }
    if (boundary !== 'marked-content') {
      sheet.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`q ${first} Q q ${last} Q\n`)));
      const plain = await pdf.save();
      assert.ok(!Buffer.from(render(w, plain)).equals(render(w, bytes)), 'the boundary must affect the image');
    }
  });
}
