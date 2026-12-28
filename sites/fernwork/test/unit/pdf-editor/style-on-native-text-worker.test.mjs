// Release blockers "visible" on native text, at the worker (interne Notiz):
// underline-refused-on-base14-table-cell: U on a Helvetica table cell whose page text carries a generated
// separator space ("bob@example.com " before "40" in the same row) is written, the space is not.
// font-change-fails-after-bold-underline: a whole-text change to Times on a frame in an embedded face (after B and U)
// keeps the replaced embedded face in the document's catalog; the worker writes Times instead of refusing.
// pattern-fill-text-turns-white-on-style: U on a text filled with a gradient pattern (PDFium reports it as white) is
// refused with a plain notice and the page stays as it was; real white text beside it is still underlined.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

async function runtime(t) {
  serveBundledFontsToWorker(t);
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport {init,initializeComplexTextShaper,putSessionResource,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,fidelityBaselineYieldChannel};`,
    resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs',
  define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename));
  t.after(() => { module.exports.fidelityBaselineYieldChannel?.port1.close(); module.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return module.exports;
}
const wasm = () => readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url));
const paragraph = { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null };
const helvetica = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };

/** tables.pdf's rows: each cell its own drawText, so PDFium separates cells of a row with a generated space. */
async function tableFixture() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  [['Name', 'Email', 'Age'], ['Bob', 'bob@example.com', '40']].forEach((row, i) =>
    row.forEach((cell, j) => page.drawText(cell, { x: [60, 200, 420][j], y: 780 - i * 24, size: 13, font })));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

/** The bar's Underline as the UI sends it (captured): the page text of the object, generated space included. */
function underlineCommand(target, text, { color = '#000000ff', fontSize = 13 } = {}) {
  const style = { ...helvetica, fontSize, color, decoration: { underline: false, strike: false } };
  const underlined = { ...style, decoration: { underline: true, strike: false } };
  const richTextDocument = { version: 1, ...createRichTextDocument({ text, fontResources: [helvetica], defaultCharacterStyle: style,
    defaultParagraphStyle: paragraph, runs: [{ start: 0, end: text.length, style: underlined }] }) };
  return { commandId: 'underline', type: 'text.replace', targetId: target.stableId, payload: {
    allowNaturalWidth: true, color: color.slice(0, 7), colorOverride: false, complexText: false, fontKey: 'helvetica', fontOverride: false,
    fontSize, fontSizeOverride: false, fontStyle: 'normal', fontWeight: '400', nativeTypeName: 'text', pdfFontName: 'Helvetica',
    richTextAutoWidth: true, richTextDocument, sourceFontName: 'Helvetica', sourceText: text, text, textBlock: false, textFrame: false,
  } };
}

test('U on a Base14 table cell followed by a generated space is written underlined, without the space', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await wasm() });
  pdfium.PDFiumExt_Init();
  const session = await api.openEngineSession(pdfium, { payload: { bytes: await tableFixture(), requestedSessionId: 'bob-u', warmFidelityBaseline: false } });
  try {
    const cell = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(o => o.typeName === 'text' && String(o.text).startsWith('bob@'));
    assert.ok(cell, 'the cell');
    assert.equal(cell.text, 'bob@example.com ', 'the page text carries the generated separator (as the UI sends it)');
    await api.applySessionTransaction(pdfium, session, { transactionId: 'bob-u', revision: 0, payload: { commands: [underlineCommand(cell, cell.text)] } });
    assert.equal(session.revision, 1);
    const after = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.filter(o => o.textFrame && !o.nested);
    const frame = after.find(o => String(o.richTextDocument?.text ?? o.text).startsWith('bob@'));
    assert.ok(frame, JSON.stringify(after.map(o => [o.typeName, o.text])));
    assert.equal(frame.richTextDocument.text, 'bob@example.com');
    assert.deepEqual(frame.richTextDocument.runs.map(run => [run.start, run.end, run.style.decoration.underline]), [[0, 15, true]]);
  } finally { api.closeEngineSession(pdfium, session); }
});

test('Times over an underlined frame in an embedded face, the replaced face still in the catalog: written in Times', async t => {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
  const pdfium = await api.init({ wasmBinary: await wasm() });
  pdfium.PDFiumExt_Init();
  const doc = await PDFDocument.create();
  doc.addPage([400, 240]).drawText('ABCD', { x: 40, y: 160, size: 18, font: await doc.embedFont(StandardFonts.Helvetica) });
  const session = await api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(await doc.save({ useObjectStreams: false })),
    requestedSessionId: 'bu-times', warmFidelityBaseline: false } });
  try {
    const block = { width: 130, height: 42, fontSize: 18, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
    const replace = (id, target, richTextDocument, frameBlock) => ({ commandId: id, type: 'text-block.replace', targetId: target,
      payload: { pageIndex: 0, sourceText: richTextDocument.text, text: richTextDocument.text, richTextDocument, block: frameBlock } });
    const frameOf = () => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(o => o.textFrame && !o.nested);
    // B and U: the line becomes a frame in an embedded face, underlined.
    const bytes = new Uint8Array(await readFile(new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoSans-Regular.ttf', import.meta.url)));
    const hash = createHash('sha256').update(bytes).digest('hex');
    const put = await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', bytes });
    const embedded = { resourceId: hash, kind: 'embedded', family: put.face.family, weight: String(put.face.weight), style: String(put.face.style) };
    const decoration = { underline: true, strike: false };
    const underlined = { ...embedded, fontSize: 18, color: '#000000ff', decoration };
    const embeddedDocument = { version: 1, ...createRichTextDocument({ text: 'ABCD', fontResources: [embedded], defaultCharacterStyle: underlined,
      defaultParagraphStyle: paragraph, runs: [{ start: 0, end: 4, style: underlined }] }) };
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(o => o.typeName === 'text' && !o.nested);
    const first = replace('bu', source.stableId, embeddedDocument, block);
    first.payload.fontResourceHash = hash;
    first.payload.fontResourceHashes = [hash];
    await api.applySessionTransaction(pdfium, session, { transactionId: 'bu', revision: 0, payload: { commands: [first] } });
    let frame = frameOf();
    assert.ok(frame, 'the underlined frame');
    // Times from Properties, as the inspector sends it: Times-Bold appended, the embedded face left in the catalog.
    const times = { resourceId: 'base14:Times-Bold', kind: 'base14', family: 'Times', weight: '700', style: 'normal' };
    const timesStyle = { ...times, fontSize: 18, color: '#000000ff', decoration };
    const timesDocument = { version: 1, ...createRichTextDocument({ text: 'ABCD', fontResources: [embedded, times], defaultCharacterStyle: timesStyle,
      defaultParagraphStyle: paragraph, runs: [{ start: 0, end: 4, style: timesStyle }] }) };
    const result = await api.applySessionTransaction(pdfium, session, { transactionId: 'times', revision: 1,
      payload: { commands: [replace('times', frame.stableId, timesDocument, frame.block)] } });
    assert.equal(result.effects[0].fontPolicy, 'verified-base14-rich');
    frame = frameOf();
    assert.deepEqual(frame.richTextDocument.fontResources.map(resource => resource.resourceId), ['base14:Times-Bold']);
    assert.deepEqual(frame.richTextDocument.runs.map(run => [run.style.resourceId, run.style.decoration.underline]), [['base14:Times-Bold', true]]);
  } finally { api.closeEngineSession(pdfium, session); }
});

/** A heading filled with an axial gradient pattern, a white line (plain 1 g) and a black line. */
async function patternFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const ctx = pdf.context;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fn = ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0.85, 0.05, 0.05], C1: [0.05, 0.1, 0.85], N: 1 });
  const shading = ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [72, 0, 400, 0], Function: fn, Extend: [true, true] });
  const pattern = ctx.register(ctx.obj({ Type: 'Pattern', PatternType: 2, Shading: shading }));
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream([
    'q 0 0 0 rg 60 580 300 30 re f Q',
    'BT /F1 36 Tf /Pattern cs /P0 scn 72 700 Td (Gradient heading) Tj ET',
    'BT /F1 14 Tf 1 g 72 590 Td (White on the dark band) Tj ET',
    'BT /F1 14 Tf 0 g 72 640 Td (A plain black line) Tj ET',
  ].join('\n'))));
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font.ref }, Pattern: { P0: pattern } }));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('U on a gradient-pattern text is refused plainly and nothing changes; white text on the same page is underlined', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await wasm() });
  pdfium.PDFiumExt_Init();
  const session = await api.openEngineSession(pdfium, { payload: { bytes: await patternFixture(), requestedSessionId: 'pattern-u', warmFidelityBaseline: false } });
  try {
    const objects = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
    const heading = objects.find(o => o.typeName === 'text' && String(o.text).startsWith('Gradient'));
    const white = objects.find(o => o.typeName === 'text' && String(o.text).startsWith('White'));
    // The UI sends the colour it was told: white.
    const underline = (target, id, fontSize) => ({ ...underlineCommand(target, target.text, { color: '#ffffffff', fontSize }), commandId: id });
    const baseline = api.saveDocument(pdfium, session.documentHandle);
    await assert.rejects(api.applySessionTransaction(pdfium, session, { transactionId: 'pattern', revision: 0,
      payload: { commands: [underline(heading, 'pattern', 36)] } }), /pattern or gradient/u);
    assert.equal(session.revision, 0);
    assert.deepEqual(api.saveDocument(pdfium, session.documentHandle), baseline);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'white', revision: 0,
      payload: { commands: [underline(white, 'white', 14)] } });
    assert.equal(session.revision, 1);
  } finally { api.closeEngineSession(pdfium, session); }
});
