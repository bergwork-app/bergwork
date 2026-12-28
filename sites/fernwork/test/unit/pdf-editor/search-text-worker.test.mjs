import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import {
  buildPageSearchIndex,
  boxedTextFractions,
  findSearchMatches,
  normalizeSearchQuery,
  pdfiumPageSearchItems,
  searchMatchRects,
  searchRectBounds,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/search-index.js';

async function loadWorker(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport {init,openEngineSession,closeEngineSession,extractSessionPageText,fidelityBaselineYieldChannel};`,
      resolveDir: dirname(filename),
      sourcefile: filename,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) },
    external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename),
  );
  const api = module.exports;
  t.after(() => {
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  });
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

const search = (extracted, query) => {
  const index = buildPageSearchIndex(pdfiumPageSearchItems(extracted));
  return findSearchMatches(index, normalizeSearchQuery(query)).map(match => ({
    match,
    bounds: searchRectBounds(searchMatchRects(index, match, boxedTextFractions)),
    rects: searchMatchRects(index, match, boxedTextFractions),
  }));
};

test('PDFium page text gives word-exact search boxes in display space', async t => {
  const { api, pdfium } = await loadWorker(t);
  const fixture = await PDFDocument.create();
  const font = await fixture.embedFont(StandardFonts.Helvetica);
  const size = 20;
  const prefix = 'Die Halle der ';
  const word = 'Feuerwehren';
  // Page 1: upright, text starts at x=50 on baseline y=200 of a 400x300 page.
  const upright = fixture.addPage([400, 300]);
  upright.drawText(`${prefix}${word} und Gäste`, { x: 50, y: 200, size, font });
  // A hyphenated word over two lines of a justified paragraph.
  upright.drawText('Listen der Fe-', { x: 50, y: 120, size: 12, font });
  upright.drawText('uerwehrenfeier', { x: 50, y: 105, size: 12, font });
  // Page 2: the same line on a /Rotate 90 page with an offset CropBox.
  const rotated = fixture.addPage([400, 300]);
  rotated.drawText(`${prefix}${word} und Gäste`, { x: 50, y: 200, size, font });
  rotated.setCropBox(20, 10, 360, 280); // x, y, width, height
  rotated.setRotation(degrees(90));
  const bytes = new Uint8Array(await fixture.save({ useObjectStreams: false }));
  const session = api.openEngineSession(pdfium, { payload: { bytes, pageIds: ['upright', 'rotated'], requestedSessionId: 'search-text' } });
  try {
    const expectedStart = 50 + font.widthOfTextAtSize(prefix, size);
    const expectedWidth = font.widthOfTextAtSize(word, size);

    const page = api.extractSessionPageText(pdfium, session, { pageIndex: 0 });
    assert.equal(page.pageId, 'upright');
    const [hit, ...others] = search(page, 'FEUERWEHREN');
    assert.equal(others.length, 1, 'the hyphenated occurrence is found too');
    assert.ok(Math.abs(hit.bounds.x - expectedStart) < 1.5, JSON.stringify(hit.bounds));
    assert.ok(Math.abs(hit.bounds.w - expectedWidth) < 2, JSON.stringify(hit.bounds));
    // Display space is top-down: baseline 200 of a 300pt page is y=100.
    assert.ok(hit.bounds.y < 100 && hit.bounds.y + hit.bounds.h > 100, JSON.stringify(hit.bounds));
    assert.ok(hit.bounds.h < size * 1.5, 'one line high, not the paragraph');
    assert.equal(others[0].rects.length, 2, 'a hyphenated hit is highlighted on both lines');

    const phrase = search(page, 'halle der feuerwehren');
    assert.equal(phrase.length, 1);
    assert.ok(Math.abs(phrase[0].bounds.x - (50 + font.widthOfTextAtSize('Die ', size))) < 1.5);

    const turned = api.extractSessionPageText(pdfium, session, { pageIndex: 1 });
    // The CropBox [20 10 380 290] turned by /Rotate 90 displays 280 x 360.
    assert.ok(Math.abs(turned.width - 280) < 0.01 && Math.abs(turned.height - 360) < 0.01,
      `${turned.width} x ${turned.height}`);
    const [turnedHit] = search(turned, 'Feuerwehren');
    assert.ok(turnedHit, 'text on a rotated page is found');
    // Clockwise: user y runs to the right from the CropBox bottom (x = y - 10),
    // user x runs down from its left edge (y = x - 20).
    assert.ok(Math.abs(turnedHit.bounds.y - (expectedStart - 20)) < 1.5, JSON.stringify(turnedHit.bounds));
    assert.ok(Math.abs(turnedHit.bounds.h - expectedWidth) < 2, JSON.stringify(turnedHit.bounds));
    assert.ok(turnedHit.bounds.x < 190 && turnedHit.bounds.x + turnedHit.bounds.w > 190, JSON.stringify(turnedHit.bounds));
    assert.ok(turnedHit.bounds.w < size * 1.5, JSON.stringify(turnedHit.bounds));
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('PDFium text runs split where a hyphenated line continues without a break', () => {
  // "ab-" on one line, "cd" below it, no generated CR/LF in between.
  const codes = [...'ab-cd'].map(char => char.codePointAt(0));
  const boxes = new Float32Array([
    10, 10, 16, 20,
    16, 10, 22, 20,
    22, 10, 26, 20,
    10, 24, 16, 34,
    16, 24, 22, 34,
  ]);
  const items = pdfiumPageSearchItems({ codes, flags: new Uint8Array(codes.length), boxes });
  assert.deepEqual(items.map(item => item.str), ['ab-', 'cd']);
  const index = buildPageSearchIndex(items);
  assert.equal(index.text, 'abcd');
  const [match] = findSearchMatches(index, 'bc');
  const rects = searchMatchRects(index, match, boxedTextFractions);
  assert.deepEqual(rects.map(rect => [rect.x, rect.y, rect.w, rect.h]), [[16, 10, 6, 10], [10, 24, 6, 10]]);
});

test('Arabic stored in visual order is found by the logical query', () => {
  // "مرحبا" written left to right on the page (visual order), as some
  // producers do, followed by Latin text.
  const visual = ['ا', 'ب', 'ح', 'ر', 'م'];
  const text = [...'UI ', ...visual];
  const codes = text.map(char => char.codePointAt(0));
  const boxes = new Float32Array(text.flatMap((_, index) => [10 + index * 6, 10, 16 + index * 6, 20]));
  const index = buildPageSearchIndex(pdfiumPageSearchItems({ codes, flags: new Uint8Array(codes.length), boxes }));
  const [match] = findSearchMatches(index, normalizeSearchQuery('مرحبا'));
  assert.ok(match, index.text);
  const [rect] = searchMatchRects(index, match, boxedTextFractions);
  assert.deepEqual([rect.x, rect.w], [28, 30]);
});
