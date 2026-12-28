import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { BUNDLED_FONT_LIBRARY } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/bundled-font-library.js';
import { bundledFontProgram, bundledFontPrograms } from '../../../../../packages/pdf-editor/src/pdf-editor/text/bundled-font-programs.js';
import { retainedSubsetGlyphIds, subsetTrueTypeGlyphs } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { initializeComplexTextShaper, shapeComplexText } from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const pdfTools = new URL('../../../tools/vendor/pdf-tools/', import.meta.url);
const carlitoBytes = new Uint8Array(readFileSync(new URL('fallback-fonts/latin/Carlito-Regular.ttf', pdfTools)));
const carlitoHash = sha256(carlitoBytes);

function sfntTables(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map();
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const record = 12 + index * 16;
    tables.set(String.fromCharCode(...bytes.subarray(record, record + 4)),
      bytes.subarray(view.getUint32(record + 8), view.getUint32(record + 8) + view.getUint32(record + 12)));
  }
  return tables;
}

function glyphOutlines(bytes) {
  const tables = sfntTables(bytes);
  const numGlyphs = new DataView(tables.get('maxp').buffer, tables.get('maxp').byteOffset).getUint16(4);
  const head = new DataView(tables.get('head').buffer, tables.get('head').byteOffset);
  const loca = new DataView(tables.get('loca').buffer, tables.get('loca').byteOffset);
  const long = head.getInt16(50) === 1;
  const at = index => long ? loca.getUint32(index * 4) : loca.getUint16(index * 2) * 2;
  return Array.from({ length: numGlyphs }, (_, index) => tables.get('glyf').subarray(at(index), Math.max(at(index), at(index + 1))));
}

test('the bundled font registry matches every shipped font program', () => {
  for (const entry of bundledFontPrograms()) {
    assert.equal(sha256(readFileSync(new URL(entry.path, pdfTools))), entry.sha256, entry.path);
  }
  const libraryFiles = BUNDLED_FONT_LIBRARY.flatMap(family => family.faces.map(face => `fallback-fonts/latin/${face.file}`));
  const workerSource = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
  const fallbackFiles = [...workerSource.matchAll(/new URL\('\.\/(fallback-fonts\/[^']+\.ttf)'/gu)].map(match => match[1]);
  assert.ok(fallbackFiles.length >= 5);
  const registered = new Set(bundledFontPrograms().map(entry => entry.path));
  for (const path of [...libraryFiles, ...fallbackFiles]) assert.ok(registered.has(path), `${path} is not registered`);
  assert.equal(bundledFontProgram(carlitoHash)?.path, 'fallback-fonts/latin/Carlito-Regular.ttf');
  assert.equal(bundledFontProgram(sha256(Uint8Array.of(1, 2, 3))), null);
});

test('a glyph-id preserving subset keeps exactly the used outlines and can be re-derived', async () => {
  await initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const shaped = shapeComplexText({ text: 'Highlight – Äffin', fontResources: [{ bytes: carlitoBytes }], fontSize: 12 });
  assert.equal(shaped.missingGlyphCount, 0);
  const used = shaped.glyphs.map(glyph => glyph.glyphId);
  const subset = subsetTrueTypeGlyphs(carlitoBytes, used);
  assert.match(subset.postScriptName, /^[A-Z]{6}\+Carlito-Regular$/u);
  assert.ok(subset.bytes.byteLength < 64 * 1024, `subset is ${subset.bytes.byteLength} bytes`);
  const full = glyphOutlines(carlitoBytes);
  const kept = glyphOutlines(subset.bytes);
  assert.equal(kept.length, full.length, 'glyph ids are retained');
  for (const id of new Set(used)) {
    assert.ok(subset.glyphIds.includes(id) || full[id].byteLength === 0, `glyph ${id} is kept`);
  }
  for (let id = 0; id < full.length; id += 1) {
    if (subset.glyphIds.includes(id)) {
      // Kept outlines are copied unchanged (plus 4-byte alignment padding).
      assert.deepEqual(kept[id].subarray(0, full[id].byteLength), full[id], `outline of glyph ${id}`);
      assert.ok(kept[id].byteLength - full[id].byteLength < 4);
    }
    else assert.equal(kept[id].byteLength, 0, `glyph ${id} is emptied`);
  }
  assert.deepEqual(subset.outlinedGlyphIds, subset.glyphIds.filter(id => full[id].byteLength > 0));
  // Deterministic: the kept set read back from the subset rebuilds it byte for byte.
  assert.deepEqual(retainedSubsetGlyphIds(subset.bytes), subset.glyphIds);
  assert.deepEqual(subsetTrueTypeGlyphs(carlitoBytes, retainedSubsetGlyphIds(subset.bytes)).bytes, subset.bytes);
  // Characters outside the subset are reported missing, never drawn blank.
  const reshaped = shapeComplexText({ text: 'Highlight', fontResources: [{ bytes: subset.bytes }], fontSize: 12 });
  assert.equal(reshaped.missingGlyphCount, 0);
  assert.deepEqual(reshaped.glyphs.map(glyph => glyph.glyphId), shapeComplexText({
    text: 'Highlight', fontResources: [{ bytes: carlitoBytes }], fontSize: 12,
  }).glyphs.map(glyph => glyph.glyphId));
  assert.throws(() => shapeComplexText({ text: 'Z', fontResources: [{ bytes: subset.bytes }], fontSize: 12 }),
    /No uploaded or bundled fallback font covers/u);
});

// GOLDEN: the byte-exact output of subsetTrueTypeGlyphs for shipped fonts.
// Exported frames embed these subsets, and reopening such a PDF only makes a
// frame editable again after re-subsetting the shipped font reproduces the
// embedded bytes exactly (resolveEmbeddedFontSubset). Any change to the
// subsetter output (table order, padding, cmap layout, tag, dropped tables...)
// therefore silently turns every previously exported frame into read-only
// content. Do not update these hashes to make this test pass. A deliberate
// change must keep the current algorithm as a versioned verifier (try each
// known version when proving a subset) and add a golden set for the new one.
const GOLDEN_SUBSETS = [
  ['fallback-fonts/latin/Carlito-Regular.ttf', [2, 15, 76, 93, 95, 98, 109, 124, 331, 1140, 1593],
    'VNJGJL+Carlito-Regular', 'c6ee5b5acfe2f5859599c53b85d29ed027091544b6352778d87fcffc5078e335'],
  ['fallback-fonts/latin/LiberationSans-Bold.ttf', [3, 19, 20, 21, 28, 53, 70, 72, 74, 75, 81, 88, 2088],
    'LZWCGH+LiberationSans-Bold', '6f93616f457772673b1b54b38f9c71f2df9f5a673c203965a782c5d699c7ce12'],
  ['fallback-fonts/latin/DejaVuSans.ttf', [3, 61, 70, 75, 76, 85, 91, 190, 830],
    'MDVMCP+DejaVuSans', '39187254bbcc67791159529bfcaad71806702974d2b6f797afaf302e520cd87a'],
  ['fallback-fonts/NotoNaskhArabic-Regular.ttf', [438, 441, 453, 460, 499],
    'HGBNCE+NotoNaskhArabic', 'bb5d65dcc54fa60180cf485996210fe7ccca6d887b96b9d1f6a89e305702f996'],
  ['fallback-fonts/NotoSansDevanagari-Variable.ttf', [40, 71, 75, 80, 256],
    'JARJBQ+NotoSansDevanagari-Regular', '51d27102bf611bcccbe6d1832c491409c3d953f92f3e464216aa39531dfc5450'],
  ['fallback-fonts/NotoSansSC-Regular.ttf', [21268, 25470],
    'BTUNGS+NotoSansSC-Regular', 'bf07b484872a75a174b935ef3fe713a835c31a08dadb12f81c1cb36beb5454cd'],
];

test('subset output for shipped fonts is byte-stable (golden: exported frames depend on it)', () => {
  for (const [path, glyphIds, postScriptName, expected] of GOLDEN_SUBSETS) {
    const entry = bundledFontPrograms().find(item => item.path === path);
    assert.ok(entry, `${path} is a registered shipped font`);
    const subset = subsetTrueTypeGlyphs(readFileSync(new URL(path, pdfTools)), glyphIds);
    assert.equal(subset.postScriptName, postScriptName, path);
    assert.equal(sha256(subset.bytes), expected,
      `${path}: subset bytes changed; see the GOLDEN_SUBSETS comment before touching this`);
  }
});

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
  await instance.exports.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await instance.exports.init({ wasmBinary: await readFile(new URL('pdfium.wasm', pdfTools)) });
  pdfium.PDFiumExt_Init();
  return { api: instance.exports, pdfium };
}

async function fixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([400, 300]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('Source heading', { x: 50, y: 220, size: 16, font });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

async function writeFrame(api, pdfium, session, hash, text, transactionId) {
  const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
    .find(object => (object.typeName === 'text' || object.textFrame) && !object.nested);
  await api.applySessionTransaction(pdfium, session, { transactionId, revision: session.revision,
    payload: { commands: [{ commandId: transactionId, type: 'text-block.replace', targetId: target.stableId,
      payload: { pageIndex: 0, text, textFrame: true, complexText: true,
        fontResourceHashes: [hash], fontFamilies: ['Carlito'],
        block: { width: 300, height: 40, overflow: 'visible', align: 'left', verticalAlign: 'top', fontSize: 16 } } }] } });
}

async function embeddedFonts(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const fonts = [];
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || String(object.get(PDFName.of('Type'))) !== '/FontDescriptor') continue;
    const file = document.context.lookup(object.get(PDFName.of('FontFile2')));
    if (!(file instanceof PDFRawStream)) continue;
    fonts.push({ name: String(object.get(PDFName.of('FontName'))).replace(/^\//u, ''),
      program: new Uint8Array(decodePDFRawStream(file).decode()) });
  }
  return fonts;
}

function renderPage(pdfium, bytes) {
  const pointer = pdfium.pdfium.wasmExports.malloc(bytes.byteLength);
  pdfium.pdfium.HEAPU8.set(bytes, pointer);
  const document = pdfium.FPDF_LoadMemDocument(pointer, bytes.byteLength, '');
  const page = pdfium.FPDF_LoadPage(document, 0);
  const bitmap = pdfium.FPDFBitmap_Create(800, 600, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, 800, 600, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, 800, 600, 0, 0);
    const buffer = Number(pdfium.FPDFBitmap_GetBuffer(bitmap));
    return sha256(pdfium.pdfium.HEAPU8.subarray(buffer, buffer + Number(pdfium.FPDFBitmap_GetStride(bitmap)) * 600));
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
    pdfium.FPDF_CloseDocument(document);
    pdfium.pdfium.wasmExports.free(pointer);
  }
}

test('a bundled substitute font is embedded as a verifiable subset that later edits can extend', async t => {
  const { api, pdfium } = await runtime(t);
  const source = await fixture();
  const sessions = [];
  const open = (bytes, id) => {
    const session = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: id, warmFidelityBaseline: false } });
    sessions.push(session);
    return session;
  };
  t.after(() => { for (const session of sessions) if (session.documentHandle) api.closeEngineSession(pdfium, session); });

  // A font the editor does not ship (same outlines, other bytes) is embedded whole.
  const uploadedBytes = carlitoBytes.slice();
  const head = sfntTables(uploadedBytes).get('head');
  head[8] ^= 0xff;
  const uploadedHash = sha256(uploadedBytes);
  const whole = open(source, 'whole-font');
  await api.putSessionResource(pdfium, whole, { hash: uploadedHash, kind: 'font', format: 'ttf', family: 'Carlito', bytes: uploadedBytes });
  await writeFrame(api, pdfium, whole, uploadedHash, 'Highlight – Ä', 'whole-write');
  const wholeExport = api.saveDocument(pdfium, whole.documentHandle);
  const wholeFonts = await embeddedFonts(wholeExport);
  assert.equal(wholeFonts.length, 1);
  assert.equal(wholeFonts[0].name, 'Carlito-Regular');
  assert.deepEqual(wholeFonts[0].program, uploadedBytes);

  const session = open(source, 'subset-font');
  await api.putSessionResource(pdfium, session, { hash: carlitoHash, kind: 'font', format: 'ttf', family: 'Carlito', bytes: carlitoBytes });
  await writeFrame(api, pdfium, session, carlitoHash, 'Highlight – Ä', 'subset-write');
  const exported = api.saveDocument(pdfium, session.documentHandle);
  assert.ok(exported.byteLength - source.byteLength < 40 * 1024,
    `export grew by ${exported.byteLength - source.byteLength} bytes`);
  const [subsetFont, ...others] = await embeddedFonts(exported);
  assert.equal(others.length, 0);
  assert.match(subsetFont.name, /^[A-Z]{6}\+Carlito-Regular$/u);
  assert.ok(subsetFont.program.byteLength < 64 * 1024, `embedded program is ${subsetFont.program.byteLength} bytes`);
  assert.equal(renderPage(pdfium, exported), renderPage(pdfium, wholeExport), 'subset and whole font render identically');

  // In-session validation maps the subset back to the session's full font.
  await api.prepareComplexFrameValidation(pdfium, session, 0);
  assert.equal(session.lastComplexFrameValidationFailure, null);
  assert.ok(api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.some(object => object.textFrame && !object.nested));

  // Fresh reopen: the frame verifies against the shipped full font and takes
  // characters its subset does not contain.
  const cold = open(exported, 'subset-cold');
  assert.equal(cold.resources.size, 0);
  await api.prepareComplexFrameValidation(pdfium, cold, 0);
  const frame = api.inspectSessionPage(pdfium, cold, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
  assert.ok(frame, JSON.stringify(cold.lastComplexFrameValidationFailure));
  assert.deepEqual(frame.usedFontResourceHashes, [carlitoHash]);
  assert.deepEqual(cold.resources.get(carlitoHash)?.bytes, carlitoBytes);
  await writeFrame(api, pdfium, cold, carlitoHash, 'Highlight – Ä Zürich Ωx', 'cold-extend');
  const extended = api.saveDocument(pdfium, cold.documentHandle);
  const extendedFonts = await embeddedFonts(extended);
  assert.equal(extendedFonts.length, 1);
  assert.match(extendedFonts[0].name, /^[A-Z]{6}\+Carlito-Regular$/u);
  assert.notEqual(extendedFonts[0].name, subsetFont.name);
  // No glyph is missing: the page renders exactly like the same edit made
  // with the whole font embedded.
  await writeFrame(api, pdfium, whole, uploadedHash, 'Highlight – Ä Zürich Ωx', 'whole-extend');
  assert.equal(renderPage(pdfium, extended), renderPage(pdfium, api.saveDocument(pdfium, whole.documentHandle)));

  // Offline: the shipped font cannot be fetched. The frame is reported as
  // waiting for its built-in font (a distinct, retryable code), not rejected.
  const onlineFetch = globalThis.fetch;
  globalThis.fetch = async input => String(input?.url ?? input).includes('/fallback-fonts/')
    ? Promise.reject(new TypeError('Failed to fetch')) : onlineFetch(input);
  const offline = open(exported, 'subset-offline');
  try {
    await api.prepareComplexFrameValidation(pdfium, offline, 0);
  } finally {
    globalThis.fetch = onlineFetch;
  }
  assert.equal(offline.lastComplexFrameValidationFailure?.reason, 'font-unavailable');
  const waiting = api.inspectSessionPage(pdfium, offline, { pageIndex: 0 }).objects
    .find(object => object.textFrameValidation?.fontUnavailable);
  assert.ok(waiting, 'the unverified frame carries the unavailable font');
  assert.equal(waiting.textFrame, undefined);
  assert.equal(waiting.complexTextCandidate.semanticText, 'Highlight – Ä');
  assert.deepEqual({ ...waiting.textFrameValidation.fontUnavailable, message: undefined },
    { code: 'font-unavailable', family: 'Carlito', message: undefined });
  assert.match(waiting.textFrameValidation.fontUnavailable.message,
    /uses Carlito, a font built into Fernwork, and it could not be loaded \(are you offline\?\)/u);
  // Back online, the next validation fetches it and the frame is editable.
  await api.prepareComplexFrameValidation(pdfium, offline, 0);
  assert.equal(offline.lastComplexFrameValidationFailure, null);
  assert.ok(api.inspectSessionPage(pdfium, offline, { pageIndex: 0 }).objects
    .some(object => object.textFrame && !object.nested && !object.textFrameValidation?.fontUnavailable));

  // A subset that does not derive from the shipped font is not swapped for it.
  const forged = await PDFDocument.load(exported, { updateMetadata: false });
  for (const [, object] of forged.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || String(object.get(PDFName.of('Type'))) !== '/FontDescriptor') continue;
    const program = subsetFont.program.slice();
    program[program.byteLength - 1] ^= 0x01;
    forged.context.assign(object.get(PDFName.of('FontFile2')), forged.context.flateStream(program, { Length1: program.byteLength }));
  }
  const forgedSession = open(await forged.save({ useObjectStreams: false }), 'subset-forged');
  await api.prepareComplexFrameValidation(pdfium, forgedSession, 0);
  assert.ok(forgedSession.lastComplexFrameValidationFailure, 'a modified subset program is rejected');
  assert.equal(forgedSession.resources.has(carlitoHash), false);
});
