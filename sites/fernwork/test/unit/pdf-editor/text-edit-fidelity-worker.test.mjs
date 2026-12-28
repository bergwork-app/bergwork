import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { type1SubsetPdf } from '../../helpers/create-type1-subset-fixture.mjs';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, inspectSessionPage, putSessionResource, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`,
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
  const api = instance.exports;
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

function open(api, pdfium, bytes, id) {
  return api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: id, warmFidelityBaseline: false } });
}

// Page-space text objects with their text and matrix origin, in paint order.
function textObjects(pdfium, documentHandle, pageIndex = 0) {
  const page = pdfium.FPDF_LoadPage(documentHandle, pageIndex);
  const textPage = pdfium.FPDFText_LoadPage(page);
  const matrixPtr = pdfium.pdfium.wasmExports.malloc(24);
  try {
    const objects = [];
    const count = Number(pdfium.FPDFPage_CountObjects(page));
    for (let index = 0; index < count; index += 1) {
      const object = pdfium.FPDFPage_GetObject(page, index);
      const type = Number(pdfium.FPDFPageObj_GetType(object));
      if (type !== 1 && type !== 5) continue;
      pdfium.FPDFPageObj_GetMatrix(object, matrixPtr);
      const [a, b, c, d, e, f] = Array.from(pdfium.pdfium.HEAPF32.subarray(matrixPtr >> 2, (matrixPtr >> 2) + 6));
      const length = Number(pdfium.FPDFTextObj_GetText?.(object, textPage, 0, 0) || 0);
      let text = '';
      if (type === 1 && length > 0) {
        const buffer = pdfium.pdfium.wasmExports.malloc(length);
        pdfium.FPDFTextObj_GetText(object, textPage, buffer, length);
        text = pdfium.pdfium.UTF16ToString(buffer);
        pdfium.pdfium.wasmExports.free(buffer);
      }
      objects.push({ type, text: text.trim(), matrix: { a, b, c, d, e, f } });
    }
    return objects;
  } finally {
    pdfium.pdfium.wasmExports.free(matrixPtr);
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);
  }
}

function textOrigins(pdfium, documentHandle) {
  const page = pdfium.FPDF_LoadPage(documentHandle, 0);
  const textPage = pdfium.FPDFText_LoadPage(page);
  const pointer = pdfium.pdfium.wasmExports.malloc(16);
  try {
    return Array.from({ length: pdfium.FPDFText_CountChars(textPage) }, (_, index) => {
      assert.ok(pdfium.FPDFText_GetCharOrigin(textPage, index, pointer, pointer + 8));
      return { text: String.fromCodePoint(pdfium.FPDFText_GetUnicode(textPage, index)),
        x: pdfium.pdfium.getValue(pointer, 'double'), y: pdfium.pdfium.getValue(pointer + 8, 'double') };
    });
  } finally {
    pdfium.pdfium.wasmExports.free(pointer);
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);
  }
}

function replaceCommand(stableId, sourceText, text, extra = {}) {
  return {
    commandId: `replace-${text}`, type: 'text.replace', targetId: stableId,
    payload: { pageIndex: 0, semanticText: true, sourceText, text, allowNaturalWidth: true,
      fontOverride: false, fontSizeOverride: false, ...extra },
  };
}

test('retyping a TeX line whose subset has no space glyph keeps every word gap', async t => {
  const { api, pdfium } = await runtime(t);
  // pdfTeX 1.2x: [(ABC)-250(DEF)-250(GHI)]TJ with a Custom-encoded subset
  // that has no code 32. A space written in that font advances nothing.
  const bytes = await type1SubsetPdf({ line: ['ABC', -250, 'DEF', -250, 'GHI'], glyphs: 'ABCDEFGHI' });
  const session = open(api, pdfium, bytes, 'tex-word-gaps');
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text');
    assert.equal(source.text, 'ABC DEF GHI');
    const result = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'tex-word-gaps-tx', revision: 0,
      payload: { commands: [replaceCommand(source.stableId, 'ABC DEF GHI', 'CBA DEF GHI')] },
    });
    assert.equal(result.effects[0].fontPolicy, 'line-fonts-kept');
    const words = textObjects(pdfium, session.documentHandle);
    assert.deepEqual(words.map(object => object.text), ['CBA DEF GHI'],
      'the complete line is one native TJ object in the reused subset font');
    const expectedStep = 3 * 0.6 * 24 + 0.25 * 24;
    const origins = textOrigins(pdfium, session.documentHandle);
    assert.ok(Math.abs(words[0].matrix.e - 40) < 0.01, 'the line keeps its origin');
    for (const [character, step] of [['D', 1], ['G', 2]]) {
      const origin = origins.find(item => item.text === character);
      assert.ok(Math.abs(origin.x - 40 - expectedStep * step) < 0.05, `${character} keeps its word gap`);
      assert.ok(Math.abs(origin.y - 200) < 0.01);
    }

    // The committed binding covers the whole logical line, not its first word.
    const inspected = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === source.stableId);
    assert.equal(inspected.text, 'CBA DEF GHI');
    assert.equal(inspected.logicalObjectCount ?? 1, 1);

    // A second edit of the regenerated line uses the same measured gap.
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'tex-word-gaps-tx-2', revision: 1,
      payload: { commands: [replaceCommand(source.stableId, 'CBA DEF GHI', 'CBA DEF GHI ABC')] },
    });
    const again = textObjects(pdfium, session.documentHandle);
    assert.deepEqual(again.map(object => object.text), ['CBA DEF GHI ABC']);
    const lastA = textOrigins(pdfium, session.documentHandle).filter(item => item.text === 'A').at(-1);
    assert.ok(Math.abs(lastA.x - 40 - expectedStep * 3) < 0.05);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('a line sent back with the text it has stays as it is', async t => {
  const { api, pdfium } = await runtime(t);
  const bytes = await type1SubsetPdf({ line: ['ABC', -250, 'DEF', 80, 'GHI'], glyphs: 'ABCDEFGHI' });
  const session = open(api, pdfium, bytes, 'tex-same-text');
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text');
    const before = textOrigins(pdfium, session.documentHandle);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'same', revision: 0,
      payload: { commands: [replaceCommand(source.stableId, source.text, source.text)] } });
    assert.deepEqual(textOrigins(pdfium, session.documentHandle), before, 'no letter moves, and the gap is no box');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('a Type 1 subset with a /Widths entry but no outline for a character is rejected, not silently dropped', async t => {
  const { api, pdfium } = await runtime(t);
  // WinAnsi /Widths cover "Ü", but the embedded program has only A-D.
  const bytes = await type1SubsetPdf({ line: ['ABCD'], glyphs: 'ABCD', encoding: 'winansi' });
  const session = open(api, pdfium, bytes, 'type1-missing-glyph');
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text');
    await assert.rejects(api.applySessionTransaction(pdfium, session, {
      transactionId: 'type1-missing-glyph-tx', revision: 0,
      payload: { commands: [replaceCommand(source.stableId, 'ABCD', 'ÜBCD')] },
    }), error => {
      assert.equal(error.details?.requiresExplicitFontChoice, true);
      assert.deepEqual(error.details?.missingCharacters, ['Ü']);
      assert.match(error.message, /no glyph for “Ü”/u);
      return true;
    });
    assert.equal(session.revision, 0, 'the rejection happens before any mutation');
    // Characters that the program does paint are still written in the source font.
    const kept = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'type1-present-glyph-tx', revision: 0,
      payload: { commands: [replaceCommand(source.stableId, 'ABCD', 'DCBA')] },
    });
    assert.equal(kept.effects[0].fontPolicy, 'source-font-reuse');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('retyping a rotated line in a substitute font keeps its baseline origin', async t => {
  const { api, pdfium } = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const document = await PDFDocument.create();
  const page = document.addPage([500, 400]);
  const helvetica = await document.embedFont(StandardFonts.HelveticaBold);
  // Rotated clockwise by 8 degrees around its baseline origin (120, 250).
  page.drawText('Hinweis zum Gebrauch', { x: 120, y: 250, size: 16, font: helvetica, rotate: degrees(-8) });
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const session = open(api, pdfium, bytes, 'rotated-retype');
  try {
    const fontBytes = new Uint8Array(await readFile(new URL(
      '../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Bold.ttf', import.meta.url,
    )));
    const fontHash = createHash('sha256').update(fontBytes).digest('hex');
    await api.putSessionResource(pdfium, session, { hash: fontHash, kind: 'font', format: 'ttf', bytes: fontBytes });
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text');
    const bounds = source.bounds;
    // The inline editor sends an unrotated natural-width box at the top-left
    // of the rotated run's AABB (page height 400, top-left coordinates).
    const box = { targetSourceX: bounds.left, targetSourceY: 400 - bounds.top, targetSourceW: 190, targetSourceH: 19.2 };
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'rotated-retype-tx', revision: 0,
      payload: { commands: [replaceCommand(source.stableId, 'Hinweis zum Gebrauch', 'Hinweis zum Gebrauch!', {
        ...box, sourceX: bounds.left, sourceY: 400 - bounds.top,
        sourceW: bounds.right - bounds.left, sourceH: bounds.top - bounds.bottom,
        fontOverride: true, fontResourceHashes: [fontHash], fontResourceHash: fontHash,
      })] },
    });
    const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const matrixPtr = pdfium.pdfium.wasmExports.malloc(24);
    try {
      const form = pdfium.FPDFPage_GetObject(pageHandle, 0);
      assert.equal(Number(pdfium.FPDFPageObj_GetType(form)), 5, 'the substitute run is an editable text frame');
      pdfium.FPDFPageObj_GetMatrix(form, matrixPtr);
      const [a, b, c, d, e, f] = Array.from(pdfium.pdfium.HEAPF32.subarray(matrixPtr >> 2, (matrixPtr >> 2) + 6));
      // Leftmost glyph origin of the frame in page space.
      let origin = null;
      for (let index = 0; index < Number(pdfium.FPDFFormObj_CountObjects(form)); index += 1) {
        const child = pdfium.FPDFFormObj_GetObject(form, index);
        if (Number(pdfium.FPDFPageObj_GetType(child)) !== 1) continue;
        pdfium.FPDFPageObj_GetMatrix(child, matrixPtr);
        const [, , , , x, y] = Array.from(pdfium.pdfium.HEAPF32.subarray(matrixPtr >> 2, (matrixPtr >> 2) + 6));
        if (!origin || x < origin.x) origin = { x, y };
      }
      const pageOrigin = { x: a * origin.x + c * origin.y + e, y: b * origin.x + d * origin.y + f };
      assert.ok(Math.abs(pageOrigin.x - 120) < 0.5 && Math.abs(pageOrigin.y - 250) < 0.5,
        `baseline origin moved to ${JSON.stringify(pageOrigin)}`);
      assert.ok(Math.abs(Math.atan2(b, a) * 180 / Math.PI + 8) < 0.1, 'the rotation is kept');
    } finally {
      pdfium.pdfium.wasmExports.free(matrixPtr);
      pdfium.FPDF_ClosePage(pageHandle);
    }
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('"Fit to original width" condenses a longer line about its origin, never below 85 %', async t => {
  const { api, pdfium } = await runtime(t);
  const document = await PDFDocument.create();
  const page = document.addPage([500, 300]);
  const helvetica = await document.embedFont(StandardFonts.Helvetica);
  const sourceText = 'The quick brown fox jumps over the lazy dog';
  const sourceWidth = helvetica.widthOfTextAtSize(sourceText, 10);
  page.drawText(sourceText, { x: 40, y: 200, size: 10, font: helvetica });
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const session = open(api, pdfium, bytes, 'fit-width');
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text');
    const fitted = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'fit-width-tx', revision: 0,
      payload: { commands: [replaceCommand(source.stableId, sourceText, `${sourceText} again`, { fitToSourceWidth: true })] },
    });
    const scale = fitted.effects[0].fitScale;
    assert.ok(scale >= 0.85 && scale < 1, `scale ${scale}`);
    const [object] = textObjects(pdfium, session.documentHandle);
    assert.ok(Math.abs(object.matrix.a - scale) < 1e-4 && Math.abs(object.matrix.d - 1) < 1e-6);
    assert.ok(Math.abs(object.matrix.e - 40) < 0.01 && Math.abs(object.matrix.f - 200) < 0.01, 'origin kept');
    // It ends where the painted source line ended.
    assert.ok(Math.abs(fitted.effects[0].afterBounds.right - source.bounds.right) < 0.05,
      `${fitted.effects[0].afterBounds.right} != ${source.bounds.right}`);
    assert.ok(Math.abs(source.bounds.right - (40 + sourceWidth)) < 1.5);
    const tooLong = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'fit-width-tx-2', revision: 1,
      payload: { commands: [replaceCommand(source.stableId, `${sourceText} again`,
        `${sourceText} and again and again and again`, { fitToSourceWidth: true })] },
    });
    assert.equal(tooLong.effects[0].fitScale, 0.85);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
