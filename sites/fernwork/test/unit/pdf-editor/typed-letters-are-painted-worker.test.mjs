import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { subsetTrueTypeFont } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';

// Typed letters could not be seen, on the page and in the file, and nothing was said (2026-12-26): "Straße" in a Type 3 font read
// "Stra  e", "(siehe oben)" in a Japanese subset was not there at all. The font had a code and a width for them and no glyph.
// Such letters count as missing now, and the caller offers another face for them.

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root), filename = fileURLToPath(workerUrl);
const names = ['init', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage', 'fontMissingGlyphs', 'supplementSizeRatio', 'putSessionResource', 'initializeComplexTextShaper', 'objectBounds', 'fidelityBaselineYieldChannel'];
const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { ${names.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, logLevel: 'silent' });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
await api.initializeComplexTextShaper(() => import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href));
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
const program = async name => new Uint8Array(await readFile(new URL(`packages/pdf-editor/assets/fallback-fonts/latin/${name}.ttf`, root)));
const LETTERS = [...'abcdefghijklmnopqrstuvwxyzS'];

/** A Type 3 font as a print driver writes it: widths and Unicode values for the whole of Latin-1, a drawing for some letters only. */
const type3 = (context, { blank = '', show = '(Strae)', scale = 0.001 } = {}) => {
  const proc = context.register(context.flateStream('500 0 0 0 400 600 d1 0 0 400 600 re f')), nothing = context.register(context.flateStream('500 0 0 0 0 0 d1'));
  const unicode = context.register(context.flateStream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /U def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <20> <FF> <0020> endbfrange endcmap end end`));
  return { font: context.obj({ Type: 'Font', Subtype: 'Type3', ToUnicode: unicode, FontBBox: [0, 0, 1000, 1000], FontMatrix: [scale, 0, 0, scale, 0, 0], Resources: {},
    CharProcs: Object.fromEntries(LETTERS.map(letter => [letter, blank.includes(letter) ? nothing : proc])), Encoding: { Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: [97, ...LETTERS.slice(0, 26).map(letter => PDFName.of(letter)), 83, PDFName.of('S')] },
    FirstChar: 32, LastChar: 255, Widths: Array.from({ length: 224 }, () => 500) }), show };
};
const trueType = (letters, name = 'LiberationSans-Regular') => async context => {
  const bytes = letters ? subsetTrueTypeFont(await program(name), [...letters].map(letter => letter.codePointAt(0))).bytes : await program(name);
  return { font: context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+OwnSans', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 255, Widths: Array.from({ length: 224 }, () => 500),
    FontDescriptor: context.register(context.obj({ Type: 'FontDescriptor', FontName: 'ABCDEF+OwnSans', Flags: 32, FontBBox: [-200, -220, 1000, 900], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 700, StemV: 80,
      FontFile2: context.register(context.flateStream(bytes, { Length1: bytes.length })) })) }), show: '(Strae)' };
};

const japanese = new Uint8Array(Buffer.from(await readFile(new URL('sites/fernwork/test/fixtures/pdf-japanese-cff-font.pdf.base64', root), 'utf8'), 'base64'));

let count = 0;
async function open(t, make, { mode = 0 } = {}) {
  if (make instanceof Uint8Array) return opened(t, make);
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 200]), { context } = pdf;
  const { font, second = null, show } = await make(context);
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F: context.register(font), ...(second ? { G: context.register(second) } : {}) } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(`BT ${mode} Tr /F 20 Tf 40 100 Td ${show} Tj ET`)));
  return opened(t, new Uint8Array(await pdf.save({ useObjectStreams: false })));
}
function opened(t, bytes) {
  const session = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: `painted-${count += 1}`, warmFidelityBaseline: false } });
  t.after(() => api.closeEngineSession(pdfium, session));
  const [line] = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines;
  const type = (text, extra = {}) => api.applySessionTransaction(pdfium, session, { transactionId: `t${count += 1}`, revision: session.revision, payload: { commands: [{ commandId: `c${count}`,
    type: 'text.replace', targetId: line.stableId, payload: { text, sourceText: line.text, semanticText: true, fontOverride: false, allowNaturalWidth: true, ...extra } }] } });
  /** `drawn: false`: what was asked before, without looking at what is painted. */
  const missing = (text, { drawn = true, reference = line.text } = {}) => {
    const page0 = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    try {
      const objectHandle = pdfium.FPDFPage_GetObject(page0, 0);
      return api.fontMissingGlyphs(pdfium, pdfium.FPDFTextObj_GetFont(objectHandle), text, 20, reference, null, drawn ? { documentHandle: session.documentHandle, objectHandles: [objectHandle] } : null).join('');
    } finally { pdfium.FPDF_ClosePage(page0); }
  };
  return { session, line, type, missing };
}
const asksFor = letters => error => {
  assert.equal(error.details?.code, 'text-replace-exact-font-required', error.message);
  assert.deepEqual([...error.details.missingCharacters].sort(), [...letters].sort());
  return true;
};

test('Type 3: a letter with a width and no drawing is asked for, nothing is written; its own letters go in', async t => {
  const { session, line, type } = await open(t, type3);
  assert.equal(line.text, 'Strae');
  const { revision } = session;
  await assert.rejects(type('Straße äöü'), asksFor('ßäöü'));
  assert.equal(session.revision, revision);
  await type('Straest');
  assert.equal(api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines[0].text, 'Straest');
});

test('a Japanese font without ToUnicode: Latin letters it only has codes for are asked for', async t => {
  const { line, type } = await open(t, japanese); // test/fixtures/generate-japanese-cff-font-fixture.py
  assert.equal(line.text, 'ABC');
  await assert.rejects(type('(sieh)'), asksFor('(sieh)'));
});

test('a TrueType subset: what it lacks is asked for as before', async t => {
  const { type } = await open(t, trueType('Strae'));
  await assert.rejects(type('Straße'), asksFor('ß'));
});

test('what is rightly empty is not missing: spaces, soft hyphen, joiners, selectors; an accent that is drawn neither', async t => {
  const { missing } = await open(t, trueType(''));
  for (const [name, character] of Object.entries({ space: ' ', 'no-break space': '\u00a0', tab: '\t', 'thin space': '\u2009', 'ideographic space': '\u3000' })) assert.equal(missing(`a${character}b`), '', name);
  // Whatever was said of these before, looking at what is painted adds nothing.
  for (const make of [trueType(''), type3, japanese]) {
    const file = await open(t, make);
    for (const [name, character] of Object.entries({ 'soft hyphen': '\u00ad', 'zero width space': '\u200b', 'zero width joiner': '\u200d', 'zero width non-joiner': '\u200c',
      'word joiner': '\u2060', 'variation selector': '\ufe0f', 'hangul filler': '\u3164', 'private space': '\uf020' })) assert.equal(file.missing(character), file.missing(character, { drawn: false }), name);
  }
  for (const accent of ['\u0301', '\u0308', '\u0327']) assert.equal(missing(accent), missing(accent, { drawn: false }), `combining ${accent.codePointAt(0).toString(16)}`);
  assert.equal(missing('äöüß€ÄÖÜéñ'), '');
});

test('the hidden text layer of a scan, whose font draws nothing at all, is typed in as before', async t => {
  const hidden = context => type3(context, { blank: LETTERS.join('') });
  const { missing } = await open(t, hidden, { mode: 3 });
  assert.equal(missing('Straße'), missing('Straße', { drawn: false }));
});

test('a blank letter the line has already does not stand in the way of a change beside it', async t => {
  const filled = context => type3(context, { blank: 'x', show: '(Strxae)' });
  const { session, missing, type } = await open(t, filled);
  // Its code is on the page as it is; a blank letter the line does not have is asked for.
  assert.equal(missing('Strxae'), '');
  await type('Strxaet');
  assert.equal(api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines[0].text, 'Strxaet');
  const other = await open(t, context => type3(context, { blank: 'xy', show: '(Strxae)' }));
  assert.equal(other.missing('Strxaey'), 'y');
});

test('a letter the line has in another font is no proof for this one', async t => {
  const both = async context => {
    const drawn = type3(context), sans = await trueType('')(context);
    return { font: drawn.font, second: sans.font, show: '(Strae) Tj /G 20 Tf (\\337)' };
  };
  const { missing } = await open(t, both);
  assert.equal(missing('ß', { reference: 'Strae ß' }), 'ß');
});

test('letters completing a Type 3 line are as large as its own, whatever size its matrix hides', async t => {
  // Set in 0.24 pt with a matrix thirty times the usual one: completed in the nominal size, the letters were a quarter of a point high.
  const ratio = async scale => {
    const { session } = await open(t, async context => ({ font: type3(context, { scale }).font, second: (await trueType('')(context)).font, show: '(Strae) Tj /G 20 Tf (Strae)' }));
    const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    try {
      const [own, other] = [0, 1].map(index => pdfium.FPDFTextObj_GetFont(pdfium.FPDFPage_GetObject(page, index)));
      return api.supplementSizeRatio(pdfium, own, other, 'Strae', session.documentHandle);
    } finally { pdfium.FPDF_ClosePage(page); }
  };
  const large = await ratio(0.03); // letters of 600 units: 18 times the size, the others about half of it
  assert.ok(large > 25 && large < 45, String(large));
  assert.ok(await ratio(0.001) < 1.7);
});

test('completed, the letter stands on the page as high as its neighbours', async t => {
  // Reading the text back is not enough: it read "Straße" while the completed letters were a speck.
  const { session, type } = await open(t, context => type3(context, { scale: 0.03 }));
  const sans = await program('LiberationSans-Regular'), hash = createHash('sha256').update(sans).digest('hex');
  await api.putSessionResource(pdfium, session, { hash, kind: 'font', bytes: sans, format: 'ttf' });
  await type('Straeß', { fontSupplement: { hashes: [hash], sameFamily: false } });
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  try {
    const heights = Array.from({ length: pdfium.FPDFPage_CountObjects(page) }, (_, index) => api.objectBounds(pdfium, pdfium.FPDFPage_GetObject(page, index))).map(box => box.top - box.bottom);
    assert.equal(heights.length, 2, 'the line and its completed letter');
    const [own, completed] = heights;
    assert.ok(completed > own * 0.7 && completed < own * 2, `${completed.toFixed(1)} beside ${own.toFixed(1)}`);
  } finally { pdfium.FPDF_ClosePage(page); }
});
