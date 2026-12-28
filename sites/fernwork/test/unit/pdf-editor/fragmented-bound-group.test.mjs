import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  PDFDocument, StandardFonts, beginText, endText, setFontAndSize, setTextMatrix, showText,
} from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, collectTextObjectCandidates, exactAdjacentTextGroupForBoundObject, exactProjectedTextGroupForBoundObject, readBoundTextObjectInIsolation, locateSemanticTextTargetForEdit, pageObjectDescriptor, descriptorFingerprint, fidelityBaselineYieldChannel };`,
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

test('fragmented bound grouping follows native glyph origins when rotated ink bounds overlap', async t => {
  const api = await runtime(t);
  const glyphs = ['5', '8', '2', '.', '6'].map((text, index) => ({
    object: { objectHandle: 458 + index, objectIndex: 458 + index, text },
    // A rotated punctuation ink box can begin before the preceding digit's
    // right edge. Native text origins still retain the authored glyph order.
    inlineOrigin: index * 4,
    inlineStart: index === 3 ? 9.5 : index * 4 - 0.5,
    inlineEnd: index === 3 ? 10.5 : index * 4 + 4.5,
    blockStart: 0,
    blockEnd: text === '.' ? 1 : 7,
  }));
  const match = api.exactProjectedTextGroupForBoundObject(glyphs, 458, '582.6');
  assert.deepEqual(match.objects.map(item => item.objectIndex), [458, 459, 460, 461, 462]);
  assert.equal(match.text, '582.6');
});

test('fragmented bound grouping still rejects an alternate exact physical run', async t => {
  const api = await runtime(t);
  const projected = (base, texts, startIndex = 0) => texts.map((text, offset) => {
    const index = startIndex + offset;
    return ({
    object: { objectHandle: base + index, objectIndex: base + index, text },
    inlineOrigin: index * 4,
    inlineStart: index * 4,
    inlineEnd: index * 4 + 3,
    blockStart: 0,
    blockEnd: 7,
  });
  });
  // Two coincident suffixes share the exact bound carrier. Choosing either
  // would be unsafe, so ambiguity remains a hard rejection.
  const line = [
    ...projected(458, ['5']),
    ...projected(458, ['8', '2', '.', '6'], 1),
    ...projected(500, ['8', '2', '.', '6'], 1),
  ];
  assert.equal(api.exactProjectedTextGroupForBoundObject(line, 458, '582.6'), null);
});

async function fragmentedFixture({ duplicate = false, dense = false } = {}) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.TimesRoman);
  const fontKey = page.node.newFontDictionary(font.name, font.ref);
  page.pushOperators(
    beginText(), setFontAndSize(fontKey, 18), setTextMatrix(1, 0, 0, 1, 72, 690),
    ...['folgt der ', 'letzten ', 'Ausgabe von ', '2019.'].map(text => showText(font.encodeText(text))),
    endText(),
    ...(duplicate ? [
      beginText(), setFontAndSize(fontKey, 18), setTextMatrix(1, 0, 0, 1, 137.988, 690.5),
      showText(font.encodeText('letzten Ausgabe von 2019.')),
      endText(),
    ] : []),
    ...(dense ? Array.from({ length: 300 }, (_, index) => [
      beginText(), setFontAndSize(fontKey, 8),
      setTextMatrix(0, 1, -1, 0, 400 + (index % 20), 80 + Math.floor(index / 20) * 9),
      showText(font.encodeText(`background-${index}`)), endText(),
    ]).flat() : []),
  );
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('actual PDFium exposes the four adjacent Tj fragments as one strict bound group', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const bytes = await fragmentedFixture();
  const native = pdfium.pdfium;
  const ptr = native.wasmExports.malloc(bytes.length);
  native.HEAPU8.set(bytes, ptr);
  const documentHandle = pdfium.FPDF_LoadMemDocument(ptr, bytes.length, '');
  const pageHandle = pdfium.FPDF_LoadPage(documentHandle, 0);
  const textPageHandle = pdfium.FPDFText_LoadPage(pageHandle);
  try {
    const candidates = api.collectTextObjectCandidates(pdfium, pageHandle, textPageHandle);
    assert.deepEqual(candidates.map(item => item.text), ['folgt der ', 'letzten ', 'Ausgabe von ', '2019.']);
    for (const boundObject of candidates) {
      assert.equal(
        api.readBoundTextObjectInIsolation(pdfium, pageHandle, boundObject).replace(/\s+/gu, ''),
        boundObject.text.replace(/\s+/gu, ''),
      );
      const currentTextPage = pdfium.FPDFText_LoadPage(pageHandle);
      const currentCandidates = api.collectTextObjectCandidates(pdfium, pageHandle, currentTextPage);
      const group = api.exactAdjacentTextGroupForBoundObject(
        pdfium, currentCandidates,
        currentCandidates.find(item => item.objectHandle === boundObject.objectHandle),
        'folgtderletztenausgabevon2019.',
      );
      pdfium.FPDFText_ClosePage(currentTextPage);
      assert.ok(group, `bound fragment ${boundObject.objectIndex} must recover the exact group`);
      assert.deepEqual(group.objects.map(item => item.objectIndex), [0, 1, 2, 3]);
    }
    const descriptor = api.pageObjectDescriptor(pdfium, candidates[0].objectHandle, 0, { pageIndex: 0 });
    const located = api.locateSemanticTextTargetForEdit(pdfium, pageHandle, {
      pageIndex: 0,
      objectIndex: 0,
      typeName: 'text',
      bindingFingerprint: api.descriptorFingerprint(descriptor),
      // This is the exact B118 mismatch: the physical binding retained its
      // member text while the verified logical group retained the full item.
      sourceText: 'folgt der ',
      logicalTextGroup: {
        text: 'folgt der letzten Ausgabe von 2019.',
        members: candidates.map(item => ({ objectIndex: item.objectIndex })),
      },
    });
    assert.equal(located.text.trim(), 'folgt der letzten Ausgabe von 2019.');
    assert.deepEqual(located.objects.map(item => item.objectIndex), [0, 1, 2, 3]);
    const locatedFromCanonicalSource = api.locateSemanticTextTargetForEdit(pdfium, pageHandle, {
      pageIndex: 0, objectIndex: 0, typeName: 'text',
      bindingFingerprint: api.descriptorFingerprint(descriptor),
      sourceText: 'folgt der letzten Ausgabe von 2019.',
    });
    assert.deepEqual(
      locatedFromCanonicalSource.objects.map(item => item.objectIndex), [0, 1, 2, 3],
      'a shared text-page string must not collapse a physically fragmented run to its carrier',
    );
  } finally {
    pdfium.FPDFText_ClosePage(textPageHandle);
    pdfium.FPDF_ClosePage(pageHandle);
    pdfium.FPDF_CloseDocument(documentHandle);
    native.wasmExports.free(ptr);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('more than 256 incompatible page texts do not consume the exact bound-line budget', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const bytes = await fragmentedFixture({ dense: true });
  const native = pdfium.pdfium;
  const ptr = native.wasmExports.malloc(bytes.length);
  native.HEAPU8.set(bytes, ptr);
  const documentHandle = pdfium.FPDF_LoadMemDocument(ptr, bytes.length, '');
  const pageHandle = pdfium.FPDF_LoadPage(documentHandle, 0);
  const textPageHandle = pdfium.FPDFText_LoadPage(pageHandle);
  try {
    const candidates = api.collectTextObjectCandidates(pdfium, pageHandle, textPageHandle);
    assert.ok(candidates.length > 256);
    const descriptor = api.pageObjectDescriptor(pdfium, candidates[0].objectHandle, 0, { pageIndex: 0 });
    const located = api.locateSemanticTextTargetForEdit(pdfium, pageHandle, {
      pageIndex: 0, objectIndex: 0, typeName: 'text',
      bindingFingerprint: api.descriptorFingerprint(descriptor), sourceText: 'folgt der ',
      logicalTextGroup: {
        text: 'folgt der letzten Ausgabe von 2019.',
        members: candidates.slice(0, 4).map(item => ({ objectIndex: item.objectIndex })),
      },
    });
    assert.deepEqual(located.objects.map(item => item.objectIndex), [0, 1, 2, 3]);
  } finally {
    pdfium.FPDFText_ClosePage(textPageHandle);
    pdfium.FPDF_ClosePage(pageHandle);
    pdfium.FPDF_CloseDocument(documentHandle);
    native.wasmExports.free(ptr);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('actual PDFium rejects an alternate exact suffix and restores every active object', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const bytes = await fragmentedFixture({ duplicate: true });
  const native = pdfium.pdfium;
  const ptr = native.wasmExports.malloc(bytes.length);
  native.HEAPU8.set(bytes, ptr);
  const documentHandle = pdfium.FPDF_LoadMemDocument(ptr, bytes.length, '');
  const pageHandle = pdfium.FPDF_LoadPage(documentHandle, 0);
  const textPageHandle = pdfium.FPDFText_LoadPage(pageHandle);
  try {
    const candidates = api.collectTextObjectCandidates(pdfium, pageHandle, textPageHandle);
    const descriptor = api.pageObjectDescriptor(pdfium, candidates[0].objectHandle, 0, { pageIndex: 0 });
    const activeBefore = candidates.map(item => pdfium.FPDFPageObj_GetIsActive(item.objectHandle));
    assert.throws(() => api.locateSemanticTextTargetForEdit(pdfium, pageHandle, {
      pageIndex: 0, objectIndex: 0, typeName: 'text',
      bindingFingerprint: api.descriptorFingerprint(descriptor), sourceText: 'folgt der ',
      logicalTextGroup: {
        text: 'folgt der letzten Ausgabe von 2019.',
        members: candidates.slice(0, 4).map(item => ({ objectIndex: item.objectIndex })),
      },
    }), /bound PDF text does not match/u);
    for (let index = 0; index < candidates.length; index += 1) {
      assert.equal(
        pdfium.FPDFPageObj_GetIsActive(candidates[index].objectHandle), activeBefore[index],
        `object ${index} must retain its active state`,
      );
    }
  } finally {
    pdfium.FPDFText_ClosePage(textPageHandle);
    pdfium.FPDF_ClosePage(pageHandle);
    pdfium.FPDF_CloseDocument(documentHandle);
    native.wasmExports.free(ptr);
    pdfium.FPDF_DestroyLibrary?.();
  }
});
