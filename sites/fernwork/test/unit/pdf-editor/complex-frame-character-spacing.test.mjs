import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { type3PerGlyphPdf } from '../../helpers/create-type1-subset-fixture.mjs';

// interne Notiz shaped-frame-loses-tc-tw: a source line turned into a shaped text frame by a style change (Bold,
// Italic, a font) lost its character and word spacing (Tc, Tw). Word and Writer set them for justified and letter-
// spaced lines, CAD for spaced labels; Bold on such a line drew it shorter and closed its word gaps (`1 Tc` on a
// 10 pt line: 1 pt per glyph; `3 Tw`: 3 pt per word space). PDFium has no getter for Tc/Tw; the frame takes them over
// as the standard frame estimates them, from the source's glyph origins, and its writer, cold verifier and layout
// add them between the shaped glyphs.
//
// Oracle: the glyph origins along the baseline, read back from the written page by PDFium's text page, against the
// source line's, after the style change, after typing, and in the saved file reopened cold. The substitute faces are
// Liberation Sans, metric-compatible with Arial (digits, space and period have Arial's advances in all four faces), so a
// frame that keeps Tc and Tw puts every glyph where the source had it. HarfBuzz advances in 1/2048 em against /Widths
// in 1/1000 em differ by < 0.1 %: tolerance 0.5 % of the line's extent + 0.02 pt. Losing `1 Tc` moves the last glyph
// by 13 pt (18 % of the extent), losing `3 Tw` by 6 pt (8 %).

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const FONT_SIZE = 10;
const LINE = '120 345 678.90';

async function runtime(t) {
  serveBundledFontsToWorker(t);
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, inspectSessionPage, putSessionResource, applySessionTransaction, saveDocument, prepareComplexFrameValidation, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return instance.exports;
}

/** One line in Arial without its font program, with Tc, Tw and Tz as an office or CAD writer sets them. */
async function spacedLinePdf({ tc, tw, tz = 100, degrees = 0 }) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const widths = Array.from({ length: 26 }, (_, index) => [0, 14, 15].includes(index) ? 278 : 556); // 32..57: space . /
  const font = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial',
    Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 57, Widths: widths }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F0: font } }));
  const radians = degrees * Math.PI / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)].map(value => value.toFixed(6));
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    `BT 0 g ${tc} Tc ${tw} Tw ${tz} Tz /F0 ${FONT_SIZE} Tf ${cos} ${sin} ${(-Math.sin(radians)).toFixed(6)} ${cos} 60 150 Tm (${LINE})Tj ET`,
  )));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

/** Every painted character of page 0 with its origin, as PDFium's text page reads it. */
function pdfiumOrigins(pdfium, documentHandle) {
  const page = pdfium.FPDF_LoadPage(documentHandle, 0);
  const textPage = pdfium.FPDFText_LoadPage(page);
  const ptr = pdfium.pdfium.wasmExports.malloc(16);
  try {
    const result = [];
    for (let index = 0; index < pdfium.FPDFText_CountChars(textPage); index += 1) {
      const text = String.fromCodePoint(Number(pdfium.FPDFText_GetUnicode(textPage, index) || 32));
      if (!text.trim() || !pdfium.FPDFText_GetCharOrigin(textPage, index, ptr, ptr + 8)) continue;
      result.push({ text, x: pdfium.pdfium.HEAPF64[ptr >>> 3], y: pdfium.pdfium.HEAPF64[(ptr + 8) >>> 3] });
    }
    return result;
  } finally {
    pdfium.pdfium.wasmExports.free(ptr);
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);
  }
}

/** Distance of each origin from the first along the baseline direction. */
function along(origins, degrees) {
  const radians = degrees * Math.PI / 180;
  const [ux, uy] = [Math.cos(radians), Math.sin(radians)];
  return origins.map(origin => (origin.x - origins[0].x) * ux + (origin.y - origins[0].y) * uy);
}

function assertSamePositions(actual, expected, what) {
  assert.equal(actual.length, expected.length, `${what}: glyph count`);
  const tolerance = 0.005 * Math.abs(expected.at(-1)) + 0.02;
  const offsets = actual.map((value, index) => value - expected[index]);
  assert.ok(offsets.every(offset => Math.abs(offset) <= tolerance),
    `${what}: glyph positions along the baseline ${JSON.stringify(actual.map(value => +value.toFixed(3)))}, ` +
    `expected ${JSON.stringify(expected.map(value => +value.toFixed(3)))} (± ${tolerance.toFixed(3)} pt)`);
}

async function loadFont(api, pdfium, session, file) {
  const bytes = new Uint8Array(await readFile(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${file}`, import.meta.url)));
  const hash = sha256(bytes);
  await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', fallback: true, bytes,
    family: file.replace(/\.ttf$/u, '') });
  return hash;
}

const CASES = [
  { tc: 1, tw: 0, face: 'Bold' },
  { tc: 0, tw: 3, face: 'Italic' },
  { tc: 0.5, tw: 2, tz: 80, face: 'Bold' },
  { tc: -0.3, tw: 2.5, degrees: -60, face: 'Italic' },
];

for (const { tc, tw, tz = 100, degrees = 0, face } of CASES) {
  test(`${face} on a line with ${tc} Tc ${tw} Tw${tz !== 100 ? ` ${tz} Tz` : ''}${degrees ? ` turned ${degrees}°` : ''} keeps its length and word gaps, then typing and a cold reopen`, async t => {
    const api = await runtime(t);
    await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
    const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
    pdfium.PDFiumExt_Init();
    const session = api.openEngineSession(pdfium, { payload: { bytes: await spacedLinePdf({ tc, tw, tz, degrees }),
      requestedSessionId: `tctw-${face}-${tc}-${tw}`, warmFidelityBaseline: false } });
    try {
      const hash = await loadFont(api, pdfium, session, `LiberationSans-${face}.ttf`);
      session.defaultFontResourceHashes = Object.freeze([hash]);
      const source = along(pdfiumOrigins(pdfium, session.documentHandle), degrees);
      assert.equal(source.length, LINE.replace(/ /gu, '').length);
      // The source itself: Arial's advances, Tc after every glyph, Tw after every space, all × Tz.
      const expectedExtent = [...LINE.slice(0, -1)].reduce((sum, character) =>
        sum + ((/[ .]/u.test(character) ? 278 : 556) / 1000 * FONT_SIZE + tc + (character === ' ' ? tw : 0)) * tz / 100, 0);
      assert.ok(Math.abs(source.at(-1) - expectedExtent) < 0.02, `source extent ${source.at(-1)}, expected ${expectedExtent}`);
      const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
        .find(object => object.typeName === 'text' && !object.nested);
      let revision = 0;
      const edit = async (payload, what) => {
        const result = await api.applySessionTransaction(pdfium, session, { transactionId: what, revision,
          payload: { commands: [{ commandId: what, type: 'text.replace', targetId: target.stableId,
            payload: { fontResourceHash: hash, fontResourceHashes: [hash], fontOverride: true, semanticSourceId: 'line',
              ...(face === 'Bold' ? { fontWeight: 'bold' } : { fontStyle: 'italic' }), ...payload } }] } });
        revision += 1;
        const effect = result.effects.find(item => item.stableId === target.stableId);
        assert.match(String(effect?.fontPolicy), /^harfbuzz-/u, `${what} wrote a shaped text frame`);
        assert.equal(effect?.afterBindingError, undefined, `${what}: ${JSON.stringify(session.lastComplexFrameValidationFailure)}`);
      };
      const check = async (what, text) => {
        assertSamePositions(along(pdfiumOrigins(pdfium, session.documentHandle), degrees), source, what);
        const bytes = api.saveDocument(pdfium, session.documentHandle);
        const cold = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: `${what}-cold`, warmFidelityBaseline: false } });
        try {
          await api.prepareComplexFrameValidation(pdfium, cold, 0);
          const frame = api.inspectSessionPage(pdfium, cold, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
          assert.ok(frame, `${what}: the reopened frame passes the cold verifier: ${JSON.stringify(cold.lastComplexFrameValidationFailure)}`);
          assert.equal(frame.text, text);
          assertSamePositions(along(pdfiumOrigins(pdfium, cold.documentHandle), degrees), source, `${what}, reopened`);
        } finally {
          api.closeEngineSession(pdfium, cold);
        }
      };
      await edit({ text: LINE }, face);
      await check(face, LINE);
      // Typing in the frame: "5" has the advance of "0".
      const typed = `${LINE.slice(0, -1)}5`;
      await edit({ text: typed }, `${face}-typed`);
      await check(`${face} then typing`, typed);
    } finally {
      if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    }
  });
}

test('a line without Tc and Tw restyled as a frame gets no spacing in its Block', async t => {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await spacedLinePdf({ tc: 0, tw: 0 }), requestedSessionId: 'tctw-0', warmFidelityBaseline: false } });
  try {
    const hash = await loadFont(api, pdfium, session, 'LiberationSans-Bold.ttf');
    const source = along(pdfiumOrigins(pdfium, session.documentHandle), 0);
    const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'bold', revision: 0,
      payload: { commands: [{ commandId: 'bold', type: 'text.replace', targetId: target.stableId,
        payload: { text: LINE, fontResourceHash: hash, fontResourceHashes: [hash], fontOverride: true, fontWeight: 'bold' } }] } });
    assertSamePositions(along(pdfiumOrigins(pdfium, session.documentHandle), 0), source, 'Bold without Tc and Tw');
    const block = session.complexTexts.get(target.stableId)?.block || {};
    assert.equal(block.shapedCharacterSpacing, undefined);
    assert.equal(block.shapedWordSpacing, undefined);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

// interne Notiz four-reds-since-2026-12-01: two sources whose residuals are no Tc or Tw. A Chrome-style line with
// one Type 3 object per glyph (PDFium reads every Type 3 advance as 0, so the whole advance came out as 12 pt Tc and
// the retyped line was spread over twice its length), and Writer's "Projektleitung" line (positions rounded to
// 0.01 pt: residuals ± 0.03 pt around -0.01 pt, taken as Tc it made the line 0.3 pt shorter on Underline).
for (const { what, bytes, start } of [
  { what: 'a Chrome-style Type 3 line, one object per glyph', start: 'A',
    bytes: async () => type3PerGlyphPdf({ text: 'ABC DEF GHI' }) },
  { what: 'a Writer line with rounded glyph positions', start: 'Projektleitung',
    bytes: async () => new Uint8Array(Buffer.from(await readFile(new URL('../../fixtures/office-report.pdf.base64', import.meta.url), 'utf8'), 'base64')) },
]) {
  test(`${what} restyled as a frame gets no spacing in its Block`, async t => {
    const api = await runtime(t);
    await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
    const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
    pdfium.PDFiumExt_Init();
    const session = api.openEngineSession(pdfium, { payload: { bytes: await bytes(), requestedSessionId: `tctw-none-${start}`, warmFidelityBaseline: false } });
    try {
      const hash = await loadFont(api, pdfium, session, 'LiberationSans-Bold.ttf');
      const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
        .find(object => object.typeName === 'text' && !object.nested && String(object.text || '').trim().startsWith(start));
      assert.ok(target, `a text object starting with ${start}`);
      const result = await api.applySessionTransaction(pdfium, session, { transactionId: 'bold', revision: 0,
        payload: { commands: [{ commandId: 'bold', type: 'text.replace', targetId: target.stableId,
          payload: { text: String(target.text), fontResourceHash: hash, fontResourceHashes: [hash], fontOverride: true, fontWeight: 'bold' } }] } });
      const effect = result.effects.find(item => item.stableId === target.stableId);
      assert.match(String(effect?.fontPolicy), /^harfbuzz-/u, 'Bold wrote a shaped text frame');
      const block = session.complexTexts.get(target.stableId)?.block || {};
      assert.deepEqual({ character: block.shapedCharacterSpacing, word: block.shapedWordSpacing },
        { character: undefined, word: undefined });
    } finally {
      api.closeEngineSession(pdfium, session);
    }
  });
}
