import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { layoutPositionedRun, snapPositionedRun } from '../../../../../packages/pdf-editor/src/pdf-editor/text/positioned-run-layout.js';

// A text.replace keeps unchanged glyphs at their native origins (TJ gaps,
// collapsed runs of spaces, kerning), and textRunLayout hands the editor the
// geometry that predicts the committed origins exactly.

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,sessionTextRunLayout,fidelityBaselineYieldChannel};`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename));
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  const api = module.exports;
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

async function fixture(lines) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F0: font.ref } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(lines.join('\n'))));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

// Non-generated glyph origins of page 0, in content order.
function origins(pdfium, bytes) {
  const native = pdfium.pdfium;
  const pointer = native.wasmExports.malloc(bytes.length);
  native.HEAPU8.set(bytes, pointer);
  const doc = pdfium.FPDF_LoadMemDocument(pointer, bytes.length, '');
  const page = pdfium.FPDF_LoadPage(doc, 0);
  const textPage = pdfium.FPDFText_LoadPage(page);
  const point = native.wasmExports.malloc(16);
  const glyphs = [];
  try {
    for (let index = 0; index < pdfium.FPDFText_CountChars(textPage); index += 1) {
      if (pdfium.FPDFText_IsGenerated(textPage, index) === 1) continue;
      const unicode = pdfium.FPDFText_GetUnicode(textPage, index);
      if (!unicode || /\s/u.test(String.fromCodePoint(unicode))) continue;
      pdfium.FPDFText_GetCharOrigin(textPage, index, point, point + 8);
      glyphs.push({ text: String.fromCodePoint(unicode), x: native.HEAPF64[point >> 3], y: native.HEAPF64[(point + 8) >> 3] });
    }
  } finally {
    native.wasmExports.free(point);
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);
    pdfium.FPDF_CloseDocument(doc);
    native.wasmExports.free(pointer);
  }
  return glyphs;
}

async function replaceText(api, pdfium, bytes, sourceText, text) {
  const session = await api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: `positioned-${text}`, warmFidelityBaseline: false } });
  try {
    const object = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(candidate => candidate.typeName === 'text' && candidate.text === sourceText);
    assert.ok(object, `text object ${sourceText}`);
    const { layout } = api.sessionTextRunLayout(pdfium, session, { pageIndex: 0, stableId: object.stableId, sourceText });
    await api.applySessionTransaction(pdfium, session, { transactionId: 'replace', revision: 0, payload: { commands: [{
      commandId: 'replace', type: 'text.replace', targetId: object.stableId,
      payload: { pageIndex: 0, text, sourceText, allowNaturalWidth: true, fontSize: object.fontSize, textBlock: false },
    }] } });
    return { bytes: api.saveDocument(pdfium, session.documentHandle), layout };
  } finally {
    api.closeEngineSession(pdfium, session);
  }
}

function predicted(layout, text) {
  // What the inline editor paints (positioned-text-editor.js).
  const widthOf = character => layout.sampleWidths[character];
  const positioned = snapPositionedRun(layoutPositionedRun(layout, text, widthOf), widthOf, layout.fontSize);
  return Array.from(text).map((character, index) => ({
    text: character,
    x: layout.origin.x + positioned.along[index] * layout.axis.x - positioned.across[index] * layout.axis.y,
    y: layout.origin.y + positioned.along[index] * layout.axis.y + positioned.across[index] * layout.axis.x,
  })).filter(glyph => !/\s/u.test(glyph.text));
}

function assertOrigins(actual, expected, tolerance, label) {
  assert.equal(actual.map(glyph => glyph.text).join(''), expected.map(glyph => glyph.text).join(''), label);
  actual.forEach((glyph, index) => {
    assert.ok(Math.abs(glyph.x - expected[index].x) <= tolerance && Math.abs(glyph.y - expected[index].y) <= tolerance,
      `${label}: "${glyph.text}" #${index} at ${glyph.x},${glyph.y}, expected ${expected[index].x},${expected[index].y}`);
  });
}

test('appending after a TJ gap keeps the value column and the editor predicts every origin', async t => {
  const { api, pdfium } = await runtime(t);
  const bytes = await fixture(['BT /F0 10 Tf 1 0 0 1 40 200 Tm [(Reg.-Bez.:) -2500 (Neuhausen)] TJ ET']);
  const before = origins(pdfium, bytes);
  const { bytes: after, layout } = await replaceText(api, pdfium, bytes, 'Reg.-Bez.: Neuhausen', 'Reg.-Bez.: Neuhausen (BW)');
  const committed = origins(pdfium, after);
  assertOrigins(committed.slice(0, before.length), before, 0.01, 'unchanged glyphs');
  assert.equal(layout.fitsOneObject, false);
  assertOrigins(committed, predicted(layout, 'Reg.-Bez.: Neuhausen (BW)'), 0.001, 'editor prediction');
});

test('a run of spaces keeps its width and a longer label leaves the value column in place', async t => {
  const { api, pdfium } = await runtime(t);
  const bytes = await fixture(['BT /F0 10 Tf 1 0 0 1 40 200 Tm (Landkreis:          Beispiel) Tj ET']);
  const before = origins(pdfium, bytes);
  const { bytes: after, layout } = await replaceText(api, pdfium, bytes, 'Landkreis: Beispiel', 'LandkreisXY: Beispiel');
  const committed = origins(pdfium, after);
  assertOrigins(committed.slice(0, 9), before.slice(0, 9), 0.01, 'label prefix');
  assertOrigins(committed.slice(-8), before.slice(-8), 0.01, 'value column');
  assertOrigins(committed, predicted(layout, 'LandkreisXY: Beispiel'), 0.001, 'editor prediction');
});

test('kerning before the edit point survives, the edit is laid out naturally', async t => {
  const { api, pdfium } = await runtime(t);
  const bytes = await fixture(['BT /F0 12 Tf 1 0 0 1 40 200 Tm [(W) 80 (ave) -40 (rly T) 70 (ype)] TJ ET']);
  const before = origins(pdfium, bytes);
  const { bytes: after, layout } = await replaceText(api, pdfium, bytes, 'Waverly Type', 'Waverly Types');
  const committed = origins(pdfium, after);
  assertOrigins(committed.slice(0, before.length), before, 0.01, 'kerned glyphs');
  assertOrigins(committed, predicted(layout, 'Waverly Types'), 0.001, 'editor prediction');
});

test('a plain run is still edited as one text object', async t => {
  const { api, pdfium } = await runtime(t);
  const bytes = await fixture(['BT /F0 10 Tf 1 0 0 1 40 200 Tm (Plain line of text) Tj ET']);
  const { bytes: after, layout } = await replaceText(api, pdfium, bytes, 'Plain line of text', 'Plain line of more text');
  assert.equal(layout.fitsOneObject, true);
  const committed = origins(pdfium, after);
  assertOrigins(committed, predicted(layout, 'Plain line of more text'), 0.01, 'editor prediction');
  const document = await PDFDocument.load(after);
  const content = (await import('node:zlib')).inflateSync(Buffer.from(document.getPage(0).node.Contents().getContents())).toString('latin1');
  assert.equal((content.match(/\bTj\b|\bTJ\b/gu) || []).length, 1, content);
});

test('a TeX subset without a space glyph keeps every unchanged word at its origin', async t => {
  const { type1SubsetPdf } = await import('../../helpers/create-type1-subset-fixture.mjs');
  const { api, pdfium } = await runtime(t);
  const bytes = await type1SubsetPdf({ line: ['ABC', -250, 'DEF', -400, 'GHI'], glyphs: 'ABCDEFGHI' });
  const before = origins(pdfium, bytes);
  const { bytes: after, layout } = await replaceText(api, pdfium, bytes, 'ABC DEF GHI', 'CBA DEF GHI AB');
  const committed = origins(pdfium, after);
  // DEF and GHI keep their own, different TJ gaps.
  assertOrigins(committed.slice(3, 9), before.slice(3, 9), 0.01, 'unchanged words');
  assertOrigins(committed, predicted(layout, 'CBA DEF GHI AB'), 0.01, 'editor prediction');
  // The appended word follows at the run's own word gap, not on top of GHI.
  assert.ok(committed[9].x - committed[8].x > 600 * 24 / 1000 + 4, JSON.stringify(committed));
});

test('an edited one-line text frame keeps its value column too', async t => {
  const { api, pdfium } = await runtime(t);
  const bytes = await fixture(['BT /F0 10 Tf 1 0 0 1 40 200 Tm [(Reg.-Bez.:) -2500 (Neuhausen)] TJ ET']);
  const before = origins(pdfium, bytes);
  const session = await api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'positioned-frame', warmFidelityBaseline: false } });
  try {
    const object = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(candidate => candidate.typeName === 'text');
    const block = { width: 260, height: 14, fontSize: 10, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
    const command = (id, sourceText, text) => ({ commandId: id, type: 'text-block.replace', targetId: object.stableId,
      payload: { pageIndex: 0, sourceText, text, block, textBlock: true, fontSize: 10 } });
    await api.applySessionTransaction(pdfium, session, { transactionId: 'promote', revision: 0,
      payload: { commands: [command('promote', 'Reg.-Bez.: Neuhausen', 'Reg.-Bez.: Neuhausen')] } });
    await api.applySessionTransaction(pdfium, session, { transactionId: 'append', revision: 1,
      payload: { commands: [command('append', 'Reg.-Bez.: Neuhausen', 'Reg.-Bez.: Neuhausen (BW)')] } });
    const committed = origins(pdfium, api.saveDocument(pdfium, session.documentHandle));
    assertOrigins(committed.slice(0, before.length), before, 0.01, 'frame glyphs');
    assert.ok(committed[before.length].x > before.at(-1).x + 5, JSON.stringify(committed));
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

// Corpus round 2 (berg:work full run): a retyped label of spaced letters was written as positioned pieces, and
// on a rotated page the positioned layout spread an appended word apart.
function pageText(pdfium, bytes) {
  const native = pdfium.pdfium;
  const pointer = native.wasmExports.malloc(bytes.length);
  native.HEAPU8.set(bytes, pointer);
  const doc = pdfium.FPDF_LoadMemDocument(pointer, bytes.length, '');
  const page = pdfium.FPDF_LoadPage(doc, 0);
  const textPage = pdfium.FPDFText_LoadPage(page);
  let text = '';
  try {
    for (let index = 0; index < pdfium.FPDFText_CountChars(textPage); index += 1) {
      text += String.fromCodePoint(pdfium.FPDFText_GetUnicode(textPage, index) || 32);
    }
  } finally {
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);
    pdfium.FPDF_CloseDocument(doc);
    native.wasmExports.free(pointer);
  }
  return text.replace(/\s+/gu, '');
}

test('a line retyped as a whole is one natural text object', async t => {
  const { api, pdfium } = await runtime(t);
  const bytes = await fixture(['BT /F0 10 Tf 1 0 0 1 40 200 Tm [(I) -40 (S) -95 (L) -10 (A) -85 (N) -25 (D) -90 (S)] TJ ET']);
  const { bytes: after } = await replaceText(api, pdfium, bytes, 'ISLANDS', 'SDNALSI');
  const document = await PDFDocument.load(after);
  const content = (await import('node:zlib')).inflateSync(Buffer.from(document.getPage(0).node.Contents().getContents())).toString('latin1');
  assert.equal((content.match(/\bTj\b|\bTJ\b/gu) || []).length, 1, content);
  assert.equal(pageText(pdfium, after), 'SDNALSI');
});

test('on a rotated page an appended word stays in reading order', async t => {
  const { api, pdfium } = await runtime(t);
  const source = await PDFDocument.load(await fixture(['BT /F0 10 Tf 1 0 0 1 40 200 Tm [(2.4.3) -900 (Camellia) -2500 (24)] TJ ET']));
  source.getPage(0).setRotation((await import('pdf-lib')).degrees(180));
  const bytes = new Uint8Array(await source.save({ useObjectStreams: false }));
  const { bytes: after } = await replaceText(api, pdfium, bytes, '2.4.3 Camellia 24', 'Camellia 24 2.4.3');
  assert.equal(pageText(pdfium, after), 'Camellia242.4.3');
});
