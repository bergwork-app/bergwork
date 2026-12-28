import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFNumber, PDFOperator, StandardFonts, beginText, degrees, endText, setCharacterSpacing, setFontAndSize, setTextMatrix, setTextRise, showText } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// pdf-lib's sample_form.pdf (2026-12-26): "MASTER’S DEGREE" is drawn, the text behind it (/ActualText) is "master’s degree". PDFium tells
// all letters of such an object at its first glyph. Enter in the line or its size grip made a frame of it whose letters stood on each
// other, on the page and in the file. No frame is made of such a line now, and a frame whose letters do so all the same is taken back.

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const filename = fileURLToPath(workerUrl);
const names = ['init', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage', 'lettersInAHeap', 'fidelityBaselineYieldChannel'];
const ASKED = '          refuseFrameOfOtherLetters(pdfium, pageHandle, match);';
const source = await readFile(workerUrl, 'utf8');
assert.equal(source.split(ASKED).length, 2, 'the place where the line is asked');
const bundle = await build({ stdin: { contents: `${source.replace(ASKED, `if (!globalThis.__testNotAsked) ${ASKED.trim()}`)}\nexport { ${names.join(', ')} };`,
  resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
test.after(() => { delete globalThis.__testNotAsked; api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });

let sessions = 0;
/** Each piece: what is drawn, and the text behind it when it is another one; or { drawn, step }: each letter an object of its own, `step` points on. */
async function open(t, pieces, { angle = 0, turned = 0, before = [], marks = '', standard = false } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  page.setRotation(degrees(turned));
  const { context } = pdf;
  const widths = await pdf.embedFont(StandardFonts.Helvetica);
  const program = await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', root));
  const key = page.node.newFontDictionary('F', context.register(context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+OwnSans', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) => marks.includes(String.fromCharCode(32 + index)) ? 0 : Math.round(widths.widthOfTextAtSize(String.fromCharCode(32 + index), 1000))),
    FontDescriptor: context.register(context.obj({ Type: 'FontDescriptor', FontName: 'ABCDEF+OwnSans', Flags: 32, FontBBox: [-200, -220, 1000, 900], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 716, StemV: 80,
      FontFile2: context.register(context.flateStream(program)) })) })));
  const [cos, sin] = [Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)];
  const at = along => setTextMatrix(cos, sin, -sin, cos, 200 - 60 * cos + along * cos, 150 - 60 * sin + along * sin);
  page.pushOperators(beginText(), setFontAndSize(standard ? page.node.newFontDictionary('S', widths.ref) : key, 16), at(0), ...before);
  for (const piece of pieces) {
    if (!Array.isArray(piece)) { [...piece.drawn].forEach((letter, index) => page.pushOperators(at(index * piece.step), showText(widths.encodeText(letter)))); continue; }
    const [drawn, told] = piece;
    if (told) page.pushOperators(PDFOperator.of('BDC', ['/Span', `<</ActualText <feff${[...told].map(letter => letter.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>>>`]));
    page.pushOperators(showText(widths.encodeText(drawn)));
    if (told) page.pushOperators(PDFOperator.of('EMC'));
  }
  page.pushOperators(endText());
  const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(await pdf.save({ useObjectStreams: false })), requestedSessionId: `heap-${sessions += 1}`, warmFidelityBaseline: false } });
  let closed = false;
  const close = () => { if (!closed) api.closeEngineSession(pdfium, session); closed = true; };
  t.after(close);
  const lines = () => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines.map(line => line.text);
  let count = 0;
  const frame = (from, text, block = {}) => {
    const line = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines.find(item => item.text === from);
    count += 1;
    return api.applySessionTransaction(pdfium, session, { transactionId: `t${count}`, revision: session.revision, payload: { commands: [{ commandId: `c${count}`, type: 'text-block.replace', targetId: line.stableId,
      payload: { text, sourceText: from, semanticText: true, pageIndex: 0, fontOverride: false, fontSize: 16, block: { align: 'left', fontSize: 16, width: 200, height: 60, lineHeight: 1.2, minFontSize: 4, overflow: 'visible', verticalAlign: 'top', ...block } } }] } });
  };
  /** Whether the text of the page as it is now is a heap. */
  const heap = () => {
    const handle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    try { return api.lettersInAHeap(pdfium, Array.from({ length: pdfium.FPDFPage_CountObjects(handle) }, (_, index) => pdfium.FPDFPage_GetObject(handle, index))); }
    finally { pdfium.FPDF_ClosePage(handle); }
  };
  return { session, lines, frame, heap, close };
}

test('a line drawn in capitals with small letters behind them becomes no frame, and nothing is changed', async t => {
  const { session, lines, frame } = await open(t, [['MASTER', 'master'], [' ', ''], ['DEGREE', 'degree']]);
  assert.deepEqual(lines(), ['master degree']);
  const { revision } = session;
  await assert.rejects(frame('master degree', 'master\ndegree'), /cannot become a text box\. Nothing was changed/u);
  assert.equal(session.revision, revision);
  assert.notEqual(session.tainted, true);
  assert.deepEqual(lines(), ['master degree']);
});

test('written all the same, letters on each other are taken back', async t => {
  globalThis.__testNotAsked = true;
  t.after(() => { delete globalThis.__testNotAsked; });
  const { session, lines, frame } = await open(t, [['MASTER', 'master'], [' ', ''], ['DEGREE', 'degree']]);
  await assert.rejects(frame('master degree', 'master degree'), error => error.details?.takenBack === true && /stand on each other/u.test(error.details.originalMessage));
  assert.notEqual(session.tainted, true);
  assert.deepEqual(lines(), ['master degree']);
});

test('a plain line, and one whose text behind a single glyph is several letters, become a frame as before', async t => {
  const { lines, frame } = await open(t, [['Ein Satz mit '], ['f', 'ffi'], [' Rest']]);
  const [text] = lines();
  await frame(text, `${text} mehr`);
  assert.match(lines().join(' '), /Ein Satz mit .*Rest mehr/u);
});

const ANGLES = [0, 15, 45, 90, 93, 180];
const PAGES = [0, 90, 180, 270];

// 2026-12-26: asked of upright boxes, letters on a slant always lay on each other: a frame at 45° could not be made narrower
// (pdf-rotated-frame-cold-reopen.spec.ts).
for (const turned of PAGES) test(`at every angle on a page turned ${turned}°: a frame can be made, made narrow and wide again; a heap is seen`, async t => {
  for (const angle of ANGLES) {
    const { lines, frame, heap, close } = await open(t, [['PRECISION TEXT']], { angle, turned, standard: true });
    assert.equal(heap(), false, `${angle}° as drawn`);
    for (const width of [90, 24, 200]) await frame(lines()[0], 'PRECISION TEXT', { width }).catch(error => { throw new Error(`${angle}°, ${width} wide, ${JSON.stringify(lines())}: ${error.details?.originalMessage || error.message}`); });
    assert.equal(lines().join('').replace(/\s/gu, ''), 'PRECISIONTEXT', `${angle}°`);
    assert.equal(heap(), false, `${angle}° as a frame`);
    close();
    const stacked = await open(t, [{ drawn: 'PRECISION', step: 0.4 }], { angle, turned });
    assert.equal(stacked.heap(), true, `${angle}° in a heap`);
    stacked.close();
  }
});

test('narrow, tight, raised and marked letters are no heap', async t => {
  const cases = {
    'the narrowest letters': [[['illillillillill']]],
    'half as wide': [[['illillillillill']], { before: [PDFOperator.of('Tz', [PDFNumber.of(50)])] }],
    'set tight': [[['Precision text']], { before: [setCharacterSpacing(-2.4)] }],
    'narrow letters set tight': [[['illillillillill']], { before: [setCharacterSpacing(-1.6)] }],
    raised: [[['Precision']], { before: [setTextRise(7)] }],
    'letters of their own, close': [[{ drawn: 'Precision', step: 4 }]],
    // Two marks on each letter (Thai: vowel and tone; Arabic: shadda and fatha; an accent as a letter of its own): no width of their own.
    'two marks on each letter': [[['a~^e~^o~^u~^n~^']], { marks: '~^' }],
    'five marks on one letter': [[['a~^~^~e']], { marks: '~^' }],
    'each letter drawn twice for a bold look': [[['Precision'], ['Precision']]],
  };
  for (const [name, [pieces, options]] of Object.entries(cases)) {
    const { heap, close } = await open(t, pieces, options);
    assert.equal(heap(), false, name);
    close();
  }
});

test('a line its author set in a heap stays editable', async t => {
  const { lines, frame, heap, session } = await open(t, [{ drawn: 'ABCDEFGH', step: 0.3 }]);
  assert.equal(heap(), true);
  const [text] = lines();
  await frame(text, `${text} mehr`);
  assert.notEqual(session.tainted, true);
});
