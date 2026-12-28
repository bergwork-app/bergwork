import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, ReadingDirection, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// interne Notiz add-text-box-next-change-refused-vertical: on pdf.js `vertical.pdf` a new text box refused its
// next change and its Undo ("Stable binding … is not live"). That file asks for right-to-left reading
// (/ViewerPreferences /Direction /R2L); PDFium's text page then returns each line of the new frame reordered by bidi
// runs ("TWO ONE"), the frame's carrier check rejected it and its binding went missing. A pdf-lib page with the same
// reading direction shows it; the frame's lines are also measured with the font's glyph widths (capitals stayed
// inside the frame only by luck before).

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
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

const PAGE = [249, 321];
async function fixture(direction) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage(PAGE);
  page.drawText('Kopf', { x: 180, y: 290, size: 10, font });
  if (direction) document.catalog.getOrCreateViewerPreferences().setReadingDirection(direction);
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

const BOUNDS = { left: 21, bottom: 117, right: 146, top: 189 };
const BLOCK = { width: 125, height: 72, fontSize: 9, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };

for (const [name, direction] of [['right to left', ReadingDirection.R2L], ['left to right', null]]) {
  for (const text of ['ALPHA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF', 'Total: 12.50 EUR, (net) A-B x. “quoted” 10:30',
    'WWW MMM WWW MMM WWW MMM']) {
    test(`a new text frame in a ${name} document is found again and takes its next two changes: ${text}`, async t => {
      const { api, pdfium } = await workerRuntime(t);
      const session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(direction),
        requestedSessionId: `r2l-${name}-${text.length}`, warmFidelityBaseline: false } });
      t.after(() => api.closeEngineSession?.(pdfium, session));
      const commit = (id, type, payload) => api.applySessionTransaction(pdfium, session, { transactionId: id,
        revision: session.revision, payload: { commands: [{ commandId: id, type, targetId: 'frame-new', payload }] } });
      await commit('add', 'object.insert', { pageIndex: 0, bounds: BOUNDS, kind: 'text', text, fontName: 'Helvetica',
        fontSize: 9, fillColor: { r: 17, g: 17, b: 17, a: 255 }, textBlock: true, block: BLOCK });
      const inspected = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
      const frame = inspected.find(object => object.stableId === 'frame-new');
      assert.ok(frame, `the new frame keeps its Stable ID: ${JSON.stringify(inspected.map(object =>
        [object.stableId, object.typeName, object.textFrameValidation?.carrierMatchesVisibleText]))}`);
      assert.equal(session.bindings.get('frame-new')?.status, 'bound');
      // The frame stands where it was asked to, and its glyphs inside it (before, its bottom edge sat on the first
      // baseline, 63 pt above the requested one here, and the lines below the first were drawn under it).
      const inside = (outer, inner) => inner.left >= outer.left - 1 && inner.bottom >= outer.bottom - 1 &&
        inner.right <= outer.right + 1 && inner.top <= outer.top + 1;
      assert.ok(inside(BOUNDS, frame.pageBounds) && inside(frame.pageBounds, BOUNDS),
        `the frame is the requested rectangle: ${JSON.stringify(frame.pageBounds)}`);
      assert.ok(inside(frame.pageBounds, frame.paintedPageBounds),
        `its glyphs ${JSON.stringify(frame.paintedPageBounds)} are inside it ${JSON.stringify(frame.pageBounds)}`);
      // The frame's own children, in its Form space: the bounds rectangle and one text object per line.
      const children = frame.form?.sampledChildren || [];
      const edge = children.find(child => child.typeName === 'path')?.bounds?.right;
      const lines = children.filter(child => child.typeName === 'text');
      assert.ok(Number.isFinite(edge) && lines.length, JSON.stringify(children.map(child => [child.typeName, child.text])));
      for (const line of lines) {
        assert.ok(line.bounds.right <= edge + 0.5,
          `"${line.text}" ends at ${line.bounds.right.toFixed(1)}, inside the frame (${edge.toFixed(1)})`);
      }
      const source = { sourceX: BOUNDS.left, sourceY: PAGE[1] - BOUNDS.top, sourceW: BLOCK.width, sourceH: BLOCK.height };
      const change = (id, block, extra = {}) => commit(id, 'text-block.replace', { pageIndex: 0, text, sourceText: text,
        block, textBlock: true, textFrame: true, fontSize: block.fontSize, semanticText: true, ...source,
        targetSourceX: source.sourceX, targetSourceY: source.sourceY, targetSourceW: block.width,
        targetSourceH: block.height, allowNaturalWidth: false, ...extra });
      const narrow = { ...BLOCK, width: 75 };
      await change('narrow', narrow);
      api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
      await change('size', { ...narrow, fontSize: 11 }, { fontSize: 11, fontSizeOverride: true });
      const after = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
      assert.ok(after.find(object => object.stableId === 'frame-new'), 'the frame is still found after two changes');
      assert.equal(session.bindings.get('frame-new')?.status, 'bound');
    });
  }
}
