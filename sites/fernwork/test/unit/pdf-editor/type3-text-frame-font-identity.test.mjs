import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// Chrome/Skia "Save as PDF" writes Type 3 fonts without /BaseFont and one text
// object per glyph. Resizing such a heading turns it into a text frame that
// must retain the original Type 3 resource.
const LINE = 'Hinweis';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, saveDocument, fidelityBaselineYieldChannel };`,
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
  const pdfium = await instance.exports.init({
    wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  return { api: instance.exports, pdfium };
}

async function perGlyphType3Fixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([400, 300]);
  const context = document.context;
  const glyphs = [...new Set(LINE)];
  const charProcs = {};
  for (const glyph of glyphs) {
    // A 600-unit-wide filled box per glyph; its shape is irrelevant here.
    charProcs[glyph] = context.register(context.flateStream('600 0 0 0 600 700 d1 50 0 500 700 re f'));
  }
  const codes = glyphs.map(glyph => glyph.charCodeAt(0));
  const firstChar = Math.min(...codes);
  const lastChar = Math.max(...codes);
  const hex = code => code.toString(16).padStart(2, '0').toUpperCase();
  const toUnicode = context.register(context.flateStream([
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def /CMapType 2 def',
    '1 begincodespacerange <00> <FF> endcodespacerange',
    `${codes.length} beginbfchar`,
    ...codes.map(code => `<${hex(code)}> <00${hex(code)}>`),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n')));
  const font = context.register(context.obj({
    Type: 'Font', Subtype: 'Type3',
    FontBBox: [0, 0, 600, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: context.obj(Object.fromEntries(glyphs.map(glyph => [glyph, charProcs[glyph]]))),
    Encoding: context.obj({ Type: 'Encoding', Differences: context.obj(
      glyphs.flatMap(glyph => [glyph.charCodeAt(0), PDFName.of(glyph)])) }),
    FirstChar: firstChar, LastChar: lastChar,
    Widths: context.obj(Array.from({ length: lastChar - firstChar + 1 }, () => 600)),
    Resources: context.obj({}), ToUnicode: toUnicode,
  }));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: context.obj({ F1: font }) }));
  // One Tj per glyph inside one BT block, exactly like Skia.
  const ops = [...LINE].map((glyph, index) =>
    `${index ? '7.2 0 Td ' : '40 200 Td '}(${glyph}) Tj`).join(' ');
  const content = context.register(context.flateStream(`BT /F1 12 Tf ${ops} ET`));
  page.node.set(PDFName.of('Contents'), content);
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('resizing a per-glyph Type 3 line into a text frame never taints the session', async t => {
  const { api, pdfium } = await runtime(t);
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: await perGlyphType3Fixture(), requestedSessionId: 'type3-frame', warmFidelityBaseline: false,
  } });
  try {
    const glyphs = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .filter(object => object.typeName === 'text');
    assert.equal(glyphs.length, LINE.length, 'the fixture keeps one native text object per glyph');
    const carrier = glyphs.find(object => object.text === 'H');
    const left = Math.min(...glyphs.map(object => object.bounds.left));
    const right = Math.max(...glyphs.map(object => object.bounds.right));
    const top = Math.max(...glyphs.map(object => object.bounds.top));
    const bottom = Math.min(...glyphs.map(object => object.bounds.bottom));
    const width = right - left;
    const height = top - bottom;
    const result = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'type3-resize', revision: 0,
      payload: { commands: [{ commandId: 'type3-resize', type: 'text-block.replace', targetId: carrier.stableId,
        payload: {
          pageIndex: 0, text: LINE, sourceText: LINE, textBlock: true, textFrame: false, complexText: false,
          fontOverride: false, fontSizeOverride: false, fontSize: 12, allowNaturalWidth: false,
          // PDF.js reports the FontDescriptor/subset name; PDFium reads no
          // /BaseFont from a Type 3 font. That UI name must not be required.
          sourceFontName: 'AAAAAA+Roboto-Regular', pdfFontName: 'g_d0_f1',
          sourceX: left, sourceY: 300 - top, sourceW: width, sourceH: height,
          targetSourceX: left, targetSourceY: 300 - top, targetSourceW: width + 20, targetSourceH: height + 2,
          block: { width: width + 20, height: height + 2, fontSize: 12, lineHeight: 1.2, minFontSize: 4,
            align: 'left', verticalAlign: 'top', overflow: 'visible' },
        } }] },
    });
    assert.equal(result.committedRevision, 1);
    assert.notEqual(session.tainted, true);
    const effect = result.effects[0];
    assert.equal(effect.removedObjectCount, LINE.length);
    assert.equal(effect.fontPolicy, 'source-font-text-frame');
    const saved = api.saveDocument(pdfium, session.documentHandle);
    const reopened = await PDFDocument.load(saved, { updateMetadata: false });
    const type3Fonts = reopened.context.enumerateIndirectObjects()
      .map(([, value]) => value)
      .filter(value => value?.get?.(PDFName.of('Subtype'))?.toString() === '/Type3');
    assert.ok(type3Fonts.length >= 1, 'the frame keeps the original Type 3 font resource');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
