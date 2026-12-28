import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync as readFileSyncNode, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

// Inbox 2026-11-12 (w12-recovery): a CAD label turned into a shaped text frame by a style change lost its horizontal
// scaling (Tz): Bold on "788.70" of CAD plan (66.632 Tz) drew it 1.54× as wide. PDFium carries Tz in the text
// object's matrix; the shaped-frame writer placed the frame with only the rotation of that matrix. The scale belongs
// to the frame (Block metadata, writer, cold verifier), so every later edit of the frame keeps it: Bold, Italic,
// typing, a new size, and the reopened file.
//
// Oracle: the glyph origins along the baseline, read back from the written page by PDFium's text page and by
// Poppler (`pdftotext -bbox`), against the source label's. The substitute faces are Liberation Sans, metric-compatible
// with Arial (the digits and the period have Arial's advances), so a frame that keeps Tz puts every glyph where the
// source had it; HarfBuzz advances in 1/2048 em against /Widths in 1/1000 em differ by < 0.1 %. Tolerance: 0.5 % of
// the label's extent (+ 0.02 pt). Losing Tz moves the last glyph by 50 % (1/0.666).

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const TZ = 66.632;
const FONT_SIZE = 10;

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

/** The label as CAD writes it: Arial without its font program, horizontally scaled by Tz, optionally turned. */
async function labelPdf({ tz = TZ, degrees = 0 } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const widths = Array.from({ length: 26 }, (_, index) => [0, 14, 15].includes(index) ? 278 : 556); // 32..57: space . /
  const font = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial',
    Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 57, Widths: widths }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F0: font } }));
  const radians = degrees * Math.PI / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)].map(value => value.toFixed(6));
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    `BT 0 g ${tz} Tz /F0 ${FONT_SIZE} Tf ${cos} ${sin} ${(-Math.sin(radians)).toFixed(6)} ${cos} 150 150 Tm (788.70)Tj ET`,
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

function assertSamePositions(actual, expected, scale, what) {
  assert.equal(actual.length, expected.length, `${what}: glyph count`);
  const tolerance = 0.005 * Math.abs(expected.at(-1) * scale) + 0.02;
  const offsets = actual.map((value, index) => value - expected[index] * scale);
  assert.ok(offsets.every(offset => Math.abs(offset) <= tolerance),
    `${what}: glyph positions along the baseline ${JSON.stringify(actual.map(value => +value.toFixed(3)))}, ` +
    `expected ${JSON.stringify(expected.map(value => +(value * scale).toFixed(3)))} (± ${tolerance.toFixed(3)} pt)`);
}

/** Poppler's word box of the horizontal label: its width along the baseline. */
function popplerWordWidth(bytes, word) {
  const dir = mkdtempSync(join(tmpdir(), 'fw-tz-'));
  try {
    writeFileSync(join(dir, 'in.pdf'), bytes);
    execFileSync('pdftotext', ['-bbox', join(dir, 'in.pdf'), join(dir, 'out.html')]);
    const html = readFileSyncNode(join(dir, 'out.html'), 'utf8');
    const match = [...html.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/gu)]
      .find(item => item[3] === word);
    assert.ok(match, `Poppler extracts the word ${word}: ${html}`);
    return Number(match[2]) - Number(match[1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let havePdftotext = true;
try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { havePdftotext = false; }

async function loadFont(api, pdfium, session, file) {
  const bytes = new Uint8Array(await readFile(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${file}`, import.meta.url)));
  const hash = sha256(bytes);
  // The family is the face's PostScript name, as PDFium reports the embedded program after reopening.
  await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', fallback: true, bytes,
    family: file.replace(/\.ttf$/u, '') });
  return hash;
}

for (const degrees of [0, -60]) {
  for (const face of ['Bold', 'Italic']) {
    test(`${face} on a ${TZ} Tz label${degrees ? ` turned ${degrees}°` : ''}, then typing and a new size keep its horizontal scale`, async t => {
      const api = await runtime(t);
      await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
      const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
      pdfium.PDFiumExt_Init();
      const sourceBytes = await labelPdf({ degrees });
      let session = api.openEngineSession(pdfium, { payload: { bytes: sourceBytes, requestedSessionId: `tz-${face}-${degrees}`, warmFidelityBaseline: false } });
      try {
        const hash = await loadFont(api, pdfium, session, `LiberationSans-${face}.ttf`);
        session.defaultFontResourceHashes = Object.freeze([hash]);
        const source = along(pdfiumOrigins(pdfium, session.documentHandle), degrees);
        assert.equal(source.length, 6);
        // The source itself: Arial's advances × Tz (a check of the measurement).
        assert.ok(Math.abs(source.at(-1) - (4 * 556 + 278) / 1000 * FONT_SIZE * TZ / 100) < 0.02, `source ${source}`);
        const popplerSource = degrees === 0 && havePdftotext ? popplerWordWidth(sourceBytes, '788.70') : null;
        const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
        let revision = 0;
        const edit = async (payload, what) => {
          const result = await api.applySessionTransaction(pdfium, session, { transactionId: what, revision,
            payload: { commands: [{ commandId: what, type: 'text.replace', targetId: target.stableId,
              payload: { fontResourceHash: hash, fontResourceHashes: [hash], fontOverride: true, semanticSourceId: 'label',
                ...(face === 'Bold' ? { fontWeight: 'bold' } : { fontStyle: 'italic' }), ...payload } }] } });
          revision += 1;
          const effect = result.effects.find(item => item.stableId === target.stableId);
          assert.match(String(effect?.fontPolicy), /^harfbuzz-/u, `${what} wrote a shaped text frame`);
          assert.equal(effect?.afterBindingError, undefined, `${what}: ${JSON.stringify(session.lastComplexFrameValidationFailure)}`);
        };
        const check = async (scale, what, word) => {
          assertSamePositions(along(pdfiumOrigins(pdfium, session.documentHandle), degrees), source, scale, what);
          const bytes = api.saveDocument(pdfium, session.documentHandle);
          if (popplerSource != null) {
            const width = popplerWordWidth(bytes, word);
            assert.ok(Math.abs(width - popplerSource * scale) <= 0.005 * popplerSource * scale + 0.05,
              `${what}: Poppler word width ${width.toFixed(3)}, expected ${(popplerSource * scale).toFixed(3)}`);
          }
          const cold = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: `${what}-cold`, warmFidelityBaseline: false } });
          try {
            await api.prepareComplexFrameValidation(pdfium, cold, 0);
            const frame = api.inspectSessionPage(pdfium, cold, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
            assert.ok(frame, `${what}: the reopened frame passes the cold verifier: ${JSON.stringify(cold.lastComplexFrameValidationFailure)}`);
            assert.equal(frame.text, word);
            assertSamePositions(along(pdfiumOrigins(pdfium, cold.documentHandle), degrees), source, scale, `${what}, reopened`);
          } finally {
            api.closeEngineSession(pdfium, cold);
          }
        };
        await edit({ text: '788.70' }, face);
        await check(1, face, '788.70');
        // Typing in the frame: "5" has the advance of "0".
        await edit({ text: '788.75' }, `${face}-typed`);
        await check(1, `${face} then typing`, '788.75');
        // A new size: the label became a one-line auto-width frame, which grows with its text instead of wrapping.
        await edit({ text: '788.75', fontSize: 2 * FONT_SIZE, fontSizeOverride: true }, `${face}-size`);
        await check(2, `${face} then a new size`, '788.75');
      } finally {
        if (session?.documentHandle) api.closeEngineSession(pdfium, session);
      }
    });
  }
}

test('a label without Tz restyled as a frame keeps its Block metadata as before (no horizontal scale)', async t => {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await labelPdf({ tz: 100 }), requestedSessionId: 'tz-100', warmFidelityBaseline: false } });
  try {
    const hash = await loadFont(api, pdfium, session, 'LiberationSans-Bold.ttf');
    const source = along(pdfiumOrigins(pdfium, session.documentHandle), 0);
    const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'bold', revision: 0,
      payload: { commands: [{ commandId: 'bold', type: 'text.replace', targetId: target.stableId,
        payload: { text: '788.70', fontResourceHash: hash, fontResourceHashes: [hash], fontOverride: true, fontWeight: 'bold' } }] } });
    assertSamePositions(along(pdfiumOrigins(pdfium, session.documentHandle), 0), source, 1, 'Bold without Tz');
    assert.equal(session.complexTexts.get(target.stableId)?.block?.horizontalScale, undefined);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
