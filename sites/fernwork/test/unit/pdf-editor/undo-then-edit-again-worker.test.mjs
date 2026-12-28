// After Undo every reference to an object points at the restored document: Redo works, and so does the next edit of the
// same object, sent with what the editor knew before the Undo (no inspection in between). The case that failed: a font the
// file does not embed. Its substitute was measured differently after each drawing, so the restored line had other bounds
// and "Command target could not be rebound" (govdocs1/494033.pdf, 166206.pdf). Real worker and history, no browser.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { renderPage, sha256 } from '../../../../../packages/pdf-editor/pdfium/tests/pdfium-acceptance-helpers.mjs';

let api;
before(async () => {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const bundle = await build({ stdin: { contents: `${await readFile(url, 'utf8')}\nexport { init, initializeComplexTextShaper, executeEngineSessionRequest, engineSessions, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  api = instance.exports;
  await api.initializeComplexTextShaper(() => import('harfbuzzjs'));
  api.pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  api.pdfium.PDFiumExt_Init();
});
after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });

const WIDTH = 400, HEIGHT = 300;
const substituteFont = (pdf, name, stem, widths) => pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: name,
  Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126, Widths: widths, FontDescriptor: pdf.context.register(pdf.context.obj({
    Type: 'FontDescriptor', FontName: name, Flags: 34, FontBBox: [-200, -250, 1200, 950], ItalicAngle: 0, Ascent: 900, Descent: -210,
    CapHeight: 720, StemV: stem })) }));
/** Draws a page of another document: all substitutes are one adjustable face, which drawing leaves narrow or wide. */
const drawn = {};
async function drawElsewhere(shape) {
  drawn[shape] ||= await (async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([200, 100]);
    const font = shape === 'wide' ? substituteFont(pdf, 'Wideface,Bold', 200, Array(95).fill(1100)) : substituteFont(pdf, 'Narrowface', 40, Array(95).fill(250));
    page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font } }));
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream('BT /F1 20 Tf 10 40 Td (mWmW) Tj ET')));
    return pdf.save({ useObjectStreams: false });
  })();
  pictures(drawn[shape], 200, 100);
}
/** Pages with a heading and a line in a font the file does not embed (as government scans have it), one line in Helvetica and a shape. */
async function fixture(pages = 1) {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const widths = Array.from({ length: 95 }, (_, index) => Math.round(helvetica.widthOfTextAtSize(String.fromCharCode(32 + index), 1000) * 1.12));
  const font = substituteFont(pdf, 'CenturySchoolbook,Bold', 140, widths);
  for (let index = 1; index <= pages; index += 1) {
    const page = pdf.addPage([WIDTH, HEIGHT]);
    page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font, F2: helvetica.ref } }));
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream([
      `BT /F1 18 Tf 40 240 Td (UNITED STATES COURT ${index}) Tj ET`, `BT /F1 11 Tf 40 200 Td (Heading of the filing on page ${index}) Tj ET`,
      `BT /F2 12 Tf 40 160 Td (Plain line on page ${index}) Tj ET`, '0.2 0.4 0.8 rg 60 40 100 60 re f', '1 0 0 RG 2 w 220 40 90 60 re S'].join('\n'))));
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

function pictures(bytes, width, height) {
  const { pdfium } = api;
  const pointer = pdfium.pdfium.wasmExports.malloc(bytes.byteLength);
  pdfium.pdfium.HEAPU8.set(bytes, pointer);
  const document = pdfium.FPDF_LoadMemDocument(pointer, bytes.byteLength, '');
  try {
    return Array.from({ length: pdfium.FPDF_GetPageCount(document) }, (_, index) => {
      const page = pdfium.FPDF_LoadPage(document, index);
      try { return sha256(renderPage(pdfium, page, width, height, 0)); } finally { pdfium.FPDF_ClosePage(page); }
    }).join(' ');
  } finally {
    pdfium.FPDF_CloseDocument(document);
    pdfium.pdfium.wasmExports.free(pointer);
  }
}

let counter = 0;
async function openSession(bytes) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await api.executeEngineSessionRequest(api.pdfium, request)).response; }, close() {},
  } });
  const opened = await engine.open(bytes, { warmFidelityBaseline: false });
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
  const session = {
    engine, kernel, pageIds: [...opened.pageIds],
    async objects(pageId) {
      const { objects } = await engine.inspectPage({ pageId, pageIndex: session.pageIds.indexOf(pageId) });
      const text = part => objects.find(object => object.typeName === 'text' && String(object.text).includes(part));
      const paths = objects.filter(object => object.typeName === 'path');
      return { heading: text('COURT') || text('XOURT'), substitute: text('filing') || text('Xiling'), plain: text('Plain') || text('Xlain'),
        filled: paths[0], outlined: paths[1] };
    },
    /** One Undo step whose Undo restores the document as it was, like the editor's. */
    async run(commands) {
      const checkpoint = await engine.checkpoint({ retainAsResource: true });
      const resource = { hash: checkpoint.hash, kind: 'pdf-snapshot', pageIds: [...checkpoint.pageIds], bytes: checkpoint.bytes,
        bindingsSidecar: checkpoint.bindingsSidecar, bindingsCount: checkpoint.bindingsCount, engineResidentSessionId: checkpoint.sessionId };
      await kernel.registerResource(resource);
      const list = commands(resource).map(({ type, targetId, payload }) => createPdfCommand({ commandId: `c${counter += 1}`, type, targetId, payload }));
      return session.pages(await kernel.execute({ label: 'edit', commands: list, inverseCommands: [createPdfCommand({
        commandId: `c${counter += 1}`, type: CommandType.DOCUMENT_RESTORE_SNAPSHOT, targetId: 'doc',
        payload: { resourceHash: resource.hash, pageIds: [...resource.pageIds] } })] }));
    },
    pages(result) { if (Array.isArray(result?.pageIds)) session.pageIds = [...result.pageIds]; return result; },
    undo: async () => session.pages(await kernel.undo()),
    redo: async () => session.pages(await kernel.redo()),
    /** What the pages look like, drawn from the document's bytes. */
    async picture() {
      const { bytes } = await engine.checkpoint();
      return pictures(bytes, WIDTH, HEIGHT);
    },
  };
  return session;
}

const EDITS = {
  'changing its text': (object, pageIndex) => ({ type: CommandType.TEXT_REPLACE, targetId: object.stableId, payload: { pageIndex,
    text: String(object.text).replace(/COURT|filing|Plain/, word => `X${word.slice(1)}`), sourceText: object.text, semanticText: true, fontSize: object.fontSize, fontOverride: false,
    allowNaturalWidth: true, sourceX: object.bounds.left, sourceY: HEIGHT - object.bounds.top,
    sourceW: object.bounds.right - object.bounds.left, sourceH: object.bounds.top - object.bounds.bottom } }),
  'moving it': ({ stableId, matrix: m }, pageIndex) => ({ type: CommandType.OBJECT_TRANSFORM, targetId: stableId,
    payload: { pageIndex, matrix: [m.a, m.b, m.c, m.d, m.e + 15, m.f - 7] } }),
  'colouring it': ({ stableId, typeName }, pageIndex) => ({ type: CommandType.OBJECT_SET_PROPERTIES, targetId: stableId,
    payload: { pageIndex, fillColor: { r: 10, g: 140, b: 60, a: 255 }, ...(typeName === 'path' ? { strokeColor: { r: 10, g: 140, b: 60, a: 255 } } : {}) } }),
  'deleting it': ({ stableId }, pageIndex) => ({ type: CommandType.OBJECT_DELETE, targetId: stableId, payload: { pageIndex } }),
};

for (const kind of ['heading', 'substitute', 'plain', 'filled', 'outlined']) {
  for (const [title, edit] of Object.entries(EDITS)) {
    if (title === 'changing its text' && ['filled', 'outlined'].includes(kind)) continue;
    test(`${kind}: ${title}, Undo, Redo, Undo and the same again`, async () => {
      const session = await openSession(await fixture());
      try {
        const [pageId] = session.pageIds;
        const original = await session.picture();
        await drawElsewhere('narrow');
        const object = (await session.objects(pageId))[kind];
        await session.run(() => [edit(object, 0)]);
        const edited = await session.picture();
        assert.notEqual(edited, original, 'the edit shows');
        await session.undo();
        assert.equal(await session.picture(), original, 'Undo');
        await drawElsewhere('wide');
        await session.redo();
        assert.equal(await session.picture(), edited, 'Redo');
        await session.undo();
        await drawElsewhere('wide');
        // The editor still holds what it read before the first edit.
        await session.run(() => [edit(object, 0)]);
        assert.equal(await session.picture(), edited, 'the same edit after Undo');
      } finally { await session.engine.close(); }
    });
  }
}

for (const seed of [1, 2, 3, 4]) {
  test(`text, shapes and pages mixed: every state comes back on Undo and Redo, twice (${seed})`, async () => {
    let state = seed * 7919;
    const pick = list => { state = (state * 48271) % 2147483647; return list[state % list.length]; };
    const session = await openSession(await fixture(3));
    try {
      const states = [await session.picture()];
      for (let step = 0; step < 9; step += 1) {
        const pageId = pick(session.pageIds);
        const pageIndex = session.pageIds.indexOf(pageId);
        const pageStep = step % 3 === 2 ? pick(['move', 'duplicate', 'delete']) : '';
        if (pageStep === 'move') await session.run(before => [{ type: CommandType.PAGE_MOVE, targetId: pageId,
          payload: { destinationIndex: (pageIndex + 1) % session.pageIds.length, rollbackResourceHash: before.hash } }]);
        else if (pageStep === 'duplicate') await session.run(before => [{ type: CommandType.PAGE_DUPLICATE, targetId: pageId,
          payload: { pageIndex: pageIndex + 1, newPageId: `copy-${step}`, rollbackResourceHash: before.hash } }]);
        else if (pageStep === 'delete' && session.pageIds.length > 2) await session.run(before => [{ type: CommandType.PAGE_DELETE, targetId: pageId,
          payload: { pageIndex, rollbackResourceHash: before.hash } }]);
        else {
          const objects = Object.entries(await session.objects(pageId)).filter(([, object]) => object);
          const [kind, object] = pick(objects);
          const edits = Object.entries(EDITS).filter(([title]) => title !== 'changing its text' || !['filled', 'outlined'].includes(kind));
          await session.run(() => [pick(edits)[1](object, pageIndex)]);
        }
        states.push(await session.picture());
      }
      for (let round = 1; round <= 2; round += 1) {
        for (let step = states.length - 2; step >= 0; step -= 1) {
          await session.undo();
          assert.equal(await session.picture(), states[step], `round ${round}: Undo to state ${step}`);
        }
        for (let step = 1; step < states.length; step += 1) {
          await drawElsewhere(pick(['wide', 'narrow']));
          await session.redo();
          assert.equal(await session.picture(), states[step], `round ${round}: Redo to state ${step}`);
        }
      }
    } finally { await session.engine.close(); }
  });
}

// Two text frames of a page in one font the editor ships, one with a look of its own (underlined) and one without: they name the font
// differently ("Liberation Sans", weight 700, and "Liberation Sans Bold"). Read again, the second was no text any more: what was typed
// into it was refused after an Undo, and after reopening it was an unnamed object (random walks, 2026-12-25).
test('a frame stays a text beside another one of the same font: after Undo, and in the saved file', async t => {
  serveBundledFontsToWorker(t);
  const session = await openSession(await fixture());
  try {
    const [pageId] = session.pageIds, all = async () => (await session.engine.inspectPage({ pageId, pageIndex: 0 })).objects;
    const bytes = new Uint8Array(await readFile(new URL('../../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Bold.ttf', import.meta.url)));
    const { createHash } = await import('node:crypto'), hash = createHash('sha256').update(bytes).digest('hex');
    await session.kernel.registerResource({ hash, kind: 'font', format: 'ttf', family: 'Liberation Sans Bold', bytes });
    const fonts = { fontResourceHash: hash, fontResourceHashes: [hash] }, block = { width: 300, height: 50, fontSize: 14, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
    const write = (object, text, more = {}) => ({ type: 'text-block.replace', targetId: object.stableId, payload: { pageIndex: 0, sourceText: object.text, text, block, ...fonts,
      ...(object.textFrame ? { textFrame: true } : {}), ...more } });
    const face = { resourceId: hash, kind: 'embedded', family: 'Liberation Sans', weight: '700', style: 'normal' };
    const style = { ...face, fontSize: 14, color: '#000000ff', decoration: { underline: true, strike: false } };
    const paragraph = { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null };
    const looks = text => ({ version: 1, ...createRichTextDocument({ text, fontResources: [face], defaultCharacterStyle: style, defaultParagraphStyle: paragraph, runs: [{ start: 0, end: text.length, style }] }) });
    const { substitute, heading } = await session.objects(pageId);
    // The one with a look stands before the plain one in the file, so it is read first.
    await session.run(() => [write(substitute, 'Plain frame')]);
    await session.run(() => [write(heading, 'Underlined', { richTextDocument: looks('Underlined') })]);
    const plain = (await all()).find(object => object.textFrame && object.text === 'Plain frame');
    assert.ok(plain, 'the plain frame');
    await session.run(() => [EDITS['moving it'](plain, 0)]);
    await session.undo();
    await session.run(() => [write(plain, 'Plain frame 2027')]);
    const texts = objects => objects.filter(object => object.textFrame).map(object => object.text).sort();
    assert.deepEqual(texts(await all()), ['Plain frame 2027', 'Underlined']);
    const saved = await session.engine.export(), again = await openSession(new Uint8Array(saved.bytes));
    try { assert.deepEqual(texts((await again.engine.inspectPage({ pageId: again.pageIds[0], pageIndex: 0 })).objects), ['Plain frame 2027', 'Underlined']); } finally { await again.engine.close(); }
  } finally { await session.engine.close(); }
});

// Enter in a cell of a table makes a frame of two lines. The editor then names the rectangle as high as the text and the frame as its first
// line; a style on one word, or more text, put the frame on that rectangle's bottom: all of it a line lower, "0,10" outside its cell.
for (const next of ['a style on one word', 'more text']) test(`a line that got a second one stands where it stood after ${next}`, async t => {
  serveBundledFontsToWorker(t);
  const session = await openSession(await fixture());
  try {
    const [pageId] = session.pageIds, { plain } = await session.objects(pageId), top = HEIGHT - plain.bounds.top;
    const { createHash } = await import('node:crypto'), bytes = new Uint8Array(await readFile(new URL('../../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', import.meta.url)));
    const hash = createHash('sha256').update(bytes).digest('hex');
    await session.kernel.registerResource({ hash, kind: 'font', format: 'ttf', family: 'Liberation Sans Regular', bytes });
    const low = plain.bounds.top - plain.bounds.bottom, wide = plain.bounds.right - plain.bounds.left, text = 'Plain\nline on page 1';
    const write = (value, height, more = {}) => ({ type: 'text-block.replace', targetId: plain.stableId, payload: { pageIndex: 0, sourceText: plain.text, text: value, fontSize: 12,
      block: { width: wide, height: low, fontSize: 12, lineHeight: 1.6, align: 'left', verticalAlign: 'top', overflow: 'visible' },
      sourceX: plain.bounds.left, sourceY: top, sourceW: wide, sourceH: height, targetSourceX: plain.bounds.left, targetSourceY: top, targetSourceW: wide, targetSourceH: height, ...more } });
    const baselines = async () => { const { objects } = await session.engine.inspectPage({ pageId, pageIndex: 0 }), frame = objects.find(object => object.stableId === plain.stableId);
      return [...new Set(frame.form.sampledChildren.filter(child => child.typeName === 'text' && String(child.text || '').trim()).map(child => Math.round(child.pageMatrix.f * 10) / 10))]; };
    await session.run(() => [write(text, low)]);
    const [first, second] = await baselines();
    assert.ok(Math.abs(first - plain.matrix.f) < 0.1, 'Enter leaves the first line on its baseline');
    const face = { resourceId: hash, kind: 'embedded', family: 'Liberation Sans', weight: '400', style: 'normal' }, style = { ...face, fontSize: 12, color: '#000000ff', decoration: { underline: false, strike: false } };
    const paragraph = { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null };
    await session.run(() => [next === 'more text' ? write('Plain\nline on page 1 and more', low + 19, { sourceText: text, textFrame: true })
      : write(text, low + 19, { sourceText: text, fontResourceHash: hash, fontResourceHashes: [hash], richTextDocument: { version: 1, ...createRichTextDocument({ text, fontResources: [face], defaultCharacterStyle: style,
        defaultParagraphStyle: paragraph, runs: [{ start: 0, end: 6, style }, { start: 6, end: 10, style: { ...style, fontSize: 11 } }, { start: 10, end: text.length, style }] }) } })]);
    const after = await baselines();
    assert.ok(Math.abs(after[0] - first) < 0.15 && Math.abs(after[1] - second) < 0.15, `${[first, second]} -> ${after}`);
  } finally { await session.engine.close(); }
});
