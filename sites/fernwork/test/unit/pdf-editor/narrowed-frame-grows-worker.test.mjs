// PDF-D1: a text frame made narrower wraps its text and grows downwards until all lines are in it. One change: the way back
// brings width and height together. Every way the worker writes a frame, upright and turned.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const filename = fileURLToPath(workerUrl);
const names = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage',
  'putSessionResource', 'saveDocument', 'prepareComplexFrameValidation', 'fidelityBaselineYieldChannel'];
const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { ${names.join(', ')} };`,
  resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs',
external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
await api.initializeComplexTextShaper(() => import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href));
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
const faceBytes = new Uint8Array(await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', root)));
const hash = createHash('sha256').update(faceBytes).digest('hex');

const TEXT = 'High school diploma or equivalent required';
const PAGE = { width: 500, height: 400 };
// The line runs to the right, up, or down the page.
const TURNS = { upright: '1 0 0 1 60 300', 'turned 90': '0 1 -1 0 200 60', 'turned 270': '0 -1 1 0 200 340' };
async function source(matrix) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F0: font.ref } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(`BT /F0 12 Tf ${matrix} Tm (${TEXT}) Tj ET`)));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}
const paragraph = { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null };
const base14 = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
const styled = (resource, extra = {}) => ({ version: 1, text: TEXT, fontResources: [resource], defaultParagraphStyle: paragraph,
  defaultCharacterStyle: { resourceId: resource.resourceId, family: resource.family, weight: '400', style: 'normal', fontSize: 12, color: '#000000ff', ...extra },
  runs: [{ start: 0, end: TEXT.length, style: { resourceId: resource.resourceId, family: resource.family, weight: '400', style: 'normal', fontSize: 12, color: '#000000ff', ...extra } }] });
const WAYS = {
  'its own standard font': () => ({}),
  'styled standard font': () => ({ richTextDocument: styled(base14) }),
  'an embedded font': session => ({ fontOverride: true, fontResourceHash: hash, fontResourceHashes: [hash],
    richTextDocument: styled({ resourceId: hash, kind: 'embedded', family: session.resources.get(hash).face.family, weight: '400', style: 'normal' }) }),
};

let counter = 0;
const frameOf = session => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
/** The corner the text starts from, by the direction the line runs in. */
const corner = (bounds, turn) => (turn === 'upright' ? [bounds.left, bounds.top] : turn === 'turned 90' ? [bounds.left, bounds.bottom] : [bounds.right, bounds.top]);
const near = (actual, expected, what) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 0.05),
  `${what}: ${actual.map(value => value.toFixed(2))}, expected ${expected.map(value => value.toFixed(2))}`);
const sides = bounds => [bounds.left, bounds.bottom, bounds.right, bounds.top];

for (const [turn, matrix] of Object.entries(TURNS)) for (const [way, fields] of Object.entries(WAYS)) {
  test(`${turn}, ${way}: narrower it grows, the way back gives the old frame`, async () => {
    counter += 1;
    let session = api.openEngineSession(pdfium, { payload: { bytes: await source(matrix), requestedSessionId: `n${counter}`, warmFidelityBaseline: false } });
    try {
      await api.putSessionResource(pdfium, session, { hash, kind: 'font', bytes: new Uint8Array(faceBytes), format: 'ttf' });
      const line = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
      const own = fields(session);
      const write = (width, height, block = {}, from = null) => {
        // The rectangle a frame of this size takes on the page, from the corner its text starts at.
        const at = from || corner(line.pageBounds || line.bounds, turn);
        const [wide, high] = turn === 'upright' ? [width, height] : [height, width];
        const left = turn === 'turned 270' ? at[0] - wide : at[0], top = turn === 'turned 90' ? at[1] + high : at[1];
        counter += 1;
        return api.applySessionTransaction(pdfium, session, { transactionId: `t${counter}`, revision: session.revision, payload: { resourceHashes: own.fontResourceHashes || [],
          commands: [{ commandId: `c${counter}`, type: 'text-block.replace', targetId: line.stableId, payload: { text: TEXT, sourceText: TEXT, semanticText: true, textBlock: true,
            fontSize: 12, sourceFontName: 'Helvetica', pdfFontName: 'Helvetica', color: '#000000',
            targetSourceX: left, targetSourceY: PAGE.height - top, targetSourceW: wide, targetSourceH: high, ...own,
            block: { width, height, fontSize: 12, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible', ...block } } }] } });
      };
      await write(300, 20);
      const wide = frameOf(session), start = corner(wide.pageBounds, turn);
      await write(80, 20, { growHeight: 300 }, start);
      const narrow = frameOf(session);
      assert.equal(narrow.text, TEXT, 'no letter is lost');
      assert.equal(narrow.block.width, 80);
      assert.ok(narrow.block.height > 50, `it is as high as its lines: ${narrow.block.height}`);
      assert.equal('growHeight' in narrow.block, false, 'the wish is not kept in the file');
      near(corner(narrow.pageBounds, turn), start, 'its first corner stays');
      const [inside, painted] = [narrow.pageBounds, narrow.paintedPageBounds];
      if (painted) assert.ok(painted.bottom >= inside.bottom - 1 && painted.top <= inside.top + 1 && painted.left >= inside.left - 1 &&
        painted.right <= inside.right + 1, `the letters are in it: ${sides(painted)} in ${sides(inside)}`);

      await write(80, 20, { growHeight: false }, start);
      assert.equal(frameOf(session).block.height, 20, 'a height that is asked for stays');
      await write(300, 20, { growHeight: false }, start);
      near(sides(frameOf(session).pageBounds), sides(wide.pageBounds), 'back');
      await write(80, 90, { growHeight: 300 }, start);
      assert.equal(frameOf(session).block.height, 90, 'it never gets lower');
      await write(80, 20, { growHeight: 42 }, start);
      assert.equal(frameOf(session).block.height, 42, 'it stops at the edge of the page');
      near(corner(frameOf(session).pageBounds, turn), start, 'its first corner stays there too');
      await write(80, 20, { growHeight: 300, overflow: 'clip' }, start);
      assert.equal(frameOf(session).block.height, 20, 'cut off on purpose it stays as high as it is');
      await write(80, 20, { growHeight: 300 }, start);
      const saved = api.saveDocument(pdfium, session.documentHandle);
      api.closeEngineSession(pdfium, session);
      session = api.openEngineSession(pdfium, { payload: { bytes: saved, requestedSessionId: `r${counter}`, warmFidelityBaseline: false } });
      await api.putSessionResource(pdfium, session, { hash, kind: 'font', bytes: new Uint8Array(faceBytes), format: 'ttf' });
      await api.prepareComplexFrameValidation(pdfium, session, 0);
      const again = frameOf(session);
      assert.equal(again?.text, TEXT, JSON.stringify(session.lastComplexFrameValidationFailure));
      assert.ok(Math.abs(again.block.height - narrow.block.height) < 0.01, 'reopened it is as high');
    } finally { api.closeEngineSession(pdfium, session); }
  });
}
