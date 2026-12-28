// Text extraction still returns the complete amount when its last digits are gone on paper.
// Compare the whole printed page against the identical edit on an unclipped line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { PDFDocument, PDFName, PDFString, StandardFonts, degrees, drawObject } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { addPageTransferCommands } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';

const havePoppler = spawnSync('pdftoppm', ['-v']).status === 0;
const text = 'SUMME 1200 EUR';
const clips = { cell: '48 183 121 60 re W n', trapezoid: '48 183 m 169 183 l 169 243 l 51 243 l h W n' };
let worker, sequence = 0;
test.before(async () => { worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest', 'turnTextBoxFreeTextAppearance', 'preserveReplacedTextFrameGraphicsState'] }); });
test.after(() => worker?.close());

function printed(bytes, page = 1) {
  const result = spawnSync('pdftoppm', ['-gray', '-r', '72', '-f', String(page), '-singlefile', '-'], { input: bytes });
  assert.equal(result.status, 0, String(result.stderr));
  assert.equal(String(result.stderr), '');
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(result.stdout.toString('latin1', 0, 40));
  const width = Number(header[1]);
  const pixels = result.stdout.subarray(header[0].length);
  const ink = [];
  for (let i = 0; i < pixels.length; i++) if (pixels[i] < 160) ink.push(i % width);
  assert.ok(ink.length > 100, 'printed text');
  return [Math.min(...ink), Math.max(...ink), createHash('sha256').update(pixels).digest('hex')];
}

async function fixture(clip, { single, nested }) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Courier);
  const page = pdf.addPage([600, 300]);
  pdf.addPage([600, 300]);
  const resources = pdf.context.obj({ Font: { F1: font.ref } });
  const pieces = single ? [[text, 50]] : [['SUMME ', 50], ['1200 EUR', 100.4]];
  const stream = ['q', clip, ...pieces.map(([word, x]) => `BT /F1 14 Tf ${x} 200 Td (${word}) Tj ET`), 'Q'].join('\n');
  if (nested) {
    const form = pdf.context.stream(stream, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 300], Resources: resources });
    page.pushOperators(drawObject(page.node.newXObject('Holder', pdf.context.register(form))));
  } else {
    page.node.set(PDFName.of('Resources'), resources);
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(stream)));
  }
  return pdf.save({ useObjectStreams: false });
}

async function change(clip, options) {
  const bytes = await fixture(clip, options);
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; },
    close() {},
  } });
  try {
    await engine.open(bytes, { pageIds: ['from', 'to'], warmFidelityBaseline: false });
    const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
    const { textLines: [line] } = await engine.inspectPage({ pageId: 'from', pageIndex: 0 });
    assert.equal(line.text, text);
    const { descriptor } = await engine.bindSemanticText({ pageId: 'from', pageIndex: 0,
      memberStableIds: line.members.map(member => member.stableId), carrierStableId: line.stableId });
    const checkpoint = await engine.checkpoint({ retainAsResource: true });
    const { hash, pageIds, bindingsSidecar, bindingsCount, sessionId } = checkpoint;
    await kernel.registerResource({ hash, kind: 'pdf-snapshot', pageIds, bytes: checkpoint.bytes, bindingsSidecar, bindingsCount,
      engineResidentSessionId: sessionId });
    const command = (type, payload, targetId = line.stableId) => createPdfCommand({ commandId: `clip-${++sequence}`, type, targetId, payload });
    const commands = [];
    const locator = { semanticText: true, sourceText: text, semanticSourceId: line.stableId };
    const matrix = options.matrix || [1, 0, 0, 1, 250, 100];
    if (options.transfer) {
      addPageTransferCommands((type, payload) => commands.push(command(type, payload)), {
        currentObject: descriptor, matrix, previous: {}, sourcePage: { id: 'from', sourceIndex: 0 }, page: { id: 'to', sourceIndex: 1 },
        liveBeforeSemanticLocator: locator, liveAfterSemanticLocator: locator,
      });
    } else if (options.paste) {
      commands.push(command(CommandType.OBJECT_PASTE, { pageIndex: 1, sourceStableId: line.stableId, sourceText: text,
        resourceHash: hash, transform: [1, 0, 0, 1, 200, -100] }, 'copy'));
    } else if (options.copy) {
      commands.push(command(CommandType.OBJECT_DUPLICATE, { pageIndex: 0, newStableId: 'copy', dx: 200, dy: -100 }));
    } else if (options.matrix) {
      commands.push(command(CommandType.OBJECT_TRANSFORM, { pageIndex: 0, ...locator, matrix }));
    } else {
      commands.push(command(CommandType.TEXT_REPLACE, { pageIndex: 0, ...locator, text: options.replace || text,
        fontOverride: false, allowNaturalWidth: true, ...(options.size && { fontSize: options.size, fontSizeOverride: true }) }));
    }
    await kernel.execute({ label: 'edit', commands, inverseCommands: [
      command(CommandType.DOCUMENT_RESTORE_SNAPSHOT, { resourceHash: hash, pageIds }, 'doc')] });
    const page = options.transfer || options.paste ? 2 : 1;
    const after = printed((await engine.export()).bytes, page);
    await kernel.undo();
    assert.deepEqual(printed((await engine.export()).bytes), printed(bytes));
    await kernel.redo();
    assert.deepEqual(printed((await engine.export()).bytes, page), after);
    return after;
  } finally { await engine.close(); }
}

for (const options of [
  { size: 15 }, { size: 16 }, { size: 28 }, { size: 28, single: true }, { size: 28, nested: true },
  { replace: 'SUMME 123456 EUR' }, { replace: 'SUMME 123456 EUR', single: true }, { replace: 'ANDERE 123456 GBP', size: 24 },
  { matrix: [1, 0, 0, 1, 250, 100] }, { matrix: [0, 1, -1, 0, 250, 100] }, { matrix: [2, 0, 0, 2, 250, 100] },
  { copy: true }, { copy: true, nested: true }, { paste: true }, { transfer: true },
]) {
  test(`an edited line prints in full inside a clip: ${JSON.stringify(options)}`, { skip: !havePoppler && 'needs Poppler' }, async () => {
    const reference = await change('', options);
    for (const [kind, clip] of Object.entries(clips)) assert.deepEqual(await change(clip, options), reference, kind);
  });
}

// A picture uses only the left part of its image. A gradient fills everything its clip allows.
// Moving either one's clip twice or dropping it altogether paints the wrong rectangle.
for (const kind of ['image', 'shading']) {
  test(`a copied ${kind} retains the exact crop`, { skip: !havePoppler && 'needs Poppler' }, async () => {
    const pdf = await PDFDocument.create(), ctx = pdf.context, page = pdf.addPage([600, 300]);
    const image = ctx.register(ctx.flateStream(new Uint8Array([0]), { Type: 'XObject', Subtype: 'Image',
      Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    const fn = ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [0.4], N: 1 }));
    const shading = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceGray', Coords: [40, 0, 140, 0], Function: fn, Extend: [true, true] }));
    page.node.set(PDFName.of('Resources'), ctx.obj({ XObject: { Im: image }, Shading: { Sh: shading } }));
    const op = kind === 'image' ? '150 0 0 80 40 100 cm /Im Do' : '/Sh sh';
    page.node.addContentStream(ctx.register(ctx.flateStream(`q 40 100 100 50 re W n ${op} Q`)));
    const session = worker.open(await pdf.save());
    try {
      const { stableId } = worker.inspect(session).objects.find(object => object.typeName === kind);
      await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: 'copy', revision: session.revision,
        payload: { commands: [{ commandId: 'copy', type: 'object.duplicate', targetId: stableId,
          payload: { pageIndex: 0, newStableId: 'copy', dx: 200, dy: 0 } }] } });
      const result = worker.api.saveDocument(worker.pdfium, session.documentHandle);
      const raster = spawnSync('pdftoppm', ['-gray', '-r', '72', '-singlefile', '-'], { input: result });
      assert.equal(raster.status, 0, String(raster.stderr));
      assert.equal(String(raster.stderr), '');
      const pixels = raster.stdout.subarray(-600 * 300);
      for (let i = 0; i < pixels.length; i++) {
        const x = i % 600, y = Math.floor(i / 600);
        const inside = (x >= 40 && x < 140 || x >= 240 && x < 340) && y >= 150 && y < 200;
        if ((pixels[i] < 160) !== inside) assert.fail(`unexpected crop at ${x},${y}`);
      }
    } finally { worker.closeSessions(); }
  });
}

// A FreeText appearance is a page of its own while the worker turns it against /Rotate.
// Its line is inset and off centre, so a stationary clip cuts it on a half turn as well.
async function textBoxAppearance(turn, clip) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600, 300]);
  sheet.setRotation(degrees(turn));
  const font = await pdf.embedFont(StandardFonts.Courier);
  const ctx = pdf.context;
  const bar = clip ? '143 10 36 30 re f' : '';
  const stream = ctx.flateStream(`q ${clip} BT /F1 14 Tf 10 30 Td (${text}) Tj ET ${bar} Q`, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 50], Resources: { Font: { F1: font.ref } },
  });
  const rect = turn % 180 ? [275, 50, 325, 250] : [200, 125, 400, 175];
  const annotation = ctx.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: rect, AP: { N: ctx.register(stream) }, F: 4,
    Contents: PDFString.of(text), DA: PDFString.of('/F1 14 Tf 0 g') });
  sheet.node.addAnnot(ctx.register(annotation));
  const session = worker.open(await pdf.save());
  const p = worker.pdfium;
  const page = p.FPDF_LoadPage(session.documentHandle, 0);
  const handle = p.FPDFPage_GetAnnot(page, 0);
  try {
    assert.ok(handle);
    if (turn) assert.ok(worker.api.turnTextBoxFreeTextAppearance(p, handle, turn));
    return worker.api.saveDocument(p, session.documentHandle);
  } finally {
    p.FPDFPage_CloseAnnot(handle);
    p.FPDF_ClosePage(page);
    worker.closeSessions();
  }
}

for (const turn of [0, 90, 180, 270]) {
  test(`a text box's internal clip follows its appearance on a ${turn}° page`, { skip: !havePoppler && 'needs Poppler' }, async () => {
    const reference = printed(await textBoxAppearance(turn, ''));
    for (const clip of ['8 27 121 18 re W n', '8 27 m 129 27 l 129 45 l 10 45 l h W n']) {
      assert.deepEqual(printed(await textBoxAppearance(turn, clip)), reference, clip);
    }
  });
}

// Both frame writers copy the graphics state first, then place the replacement. Exercise that
// exact handoff on real Forms, with a solid bar beside the amount which must stay hidden.
async function replaceForm(clip, turn, marked = false) {
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([600, 300]), ctx = pdf.context;
  sheet.setRotation(degrees(turn));
  const font = await pdf.embedFont(StandardFonts.Courier);
  const form = (width, word, bar) => {
    const frame = marked ? `q /Hide gs /FWTextFrameBounds BMC 0 0 ${width} 50 re f EMC Q` : '';
    return ctx.register(ctx.flateStream(`${frame} BT /F1 14 Tf 10 30 Td (${word}) Tj ET ${bar}`, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, 50],
      Resources: { Font: { F1: font.ref }, ExtGState: { Hide: { Type: 'ExtGState', ca: 0 } } },
    }));
  };
  sheet.node.set(PDFName.of('Resources'), ctx.obj({ XObject: {
    Old: form(marked ? 100 : 200, 'SUMME', ''), New: form(200, text, clip ? '150 10 36 30 re f' : ''),
  } }));
  sheet.node.addContentStream(ctx.register(ctx.flateStream(`q 1 0 0 1 40 170 cm ${clip} /Old Do Q q /New Do Q`)));
  const session = worker.open(await pdf.save());
  const p = worker.pdfium;
  const page = p.FPDF_LoadPage(session.documentHandle, 0);
  try {
    assert.equal(p.FPDFPage_CountObjects(page), 2);
    const old = p.FPDFPage_GetObject(page, 0), next = p.FPDFPage_GetObject(page, 1);
    const placeClip = worker.api.preserveReplacedTextFrameGraphicsState(p, page, old, next);
    p.FPDFPageObj_Transform(next, 1.5, 0, 0, 1.5, 0, 0);
    p.FPDFPageObj_Transform(next, 1, 0, 0, 1, 265, 50);
    placeClip?.();
    assert.ok(p.FPDFPage_RemoveObject(page, old));
    p.FPDFPageObj_Destroy(old);
    assert.ok(p.FPDFPage_GenerateContent(page));
    return worker.api.saveDocument(p, session.documentHandle);
  } finally {
    p.FPDF_ClosePage(page);
    worker.closeSessions();
  }
}

for (const turn of [0, 90, 180, 270]) {
  test(`a rebuilt Form keeps its outer crop after placement at ${turn}°`, { skip: !havePoppler && 'needs Poppler' }, async () => {
    const reference = printed(await replaceForm('', turn));
    const clipped = await replaceForm('5 5 m 135 5 l 135 45 l 10 45 l h W n', turn);
    assert.deepEqual(printed(clipped), reference);
    const wider = await replaceForm('2 5 m 68 5 l 68 45 l 4 45 l h W n', turn, true);
    assert.deepEqual(printed(wider), reference);
  });
}
