// PDFium may synthesize /AP when asked to draw links. No display operation may add it to the saved document.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, saveDocument, readSessionAnnotations, applySessionTransaction, sessionTextEditPreview, renderCommittedTextPicture, openEngineSession, closeEngineSession, renderSessionPageProgressively, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)({ addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return instance.exports;
}

/** One page, 200 x 200, three links: a border without colour, no border entry, a red border. */
async function linksPdf() {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([200, 200]);
  const link = (y, entries) => sheet.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [20, y, 180, y + 30], A: { S: 'URI', URI: 'x' }, ...entries })));
  link(150, { Border: [0, 0, 1] });
  link(90, {});
  link(30, { Border: [0, 0, 2], C: [1, 0, 0] });
  return doc.save({ useObjectStreams: false });
}

function coloured({ pixels, width, height, stride }) {
  const count = { blue: 0, red: 0 };
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * stride + x * 4;
    if (pixels[at + 2] - pixels[at] > 60) count.blue += 1;
    if (pixels[at] - pixels[at + 2] > 60) count.red += 1;
  }
  return count;
}

test('a link border without a colour stays out of the page picture, drawn before for a thumbnail or not', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await linksPdf(), requestedSessionId: 'links' } });
  let job = 0;
  const draw = (annotationMode, linkOutlines) => api.renderSessionPageProgressively(pdfium, session,
    { jobId: `job-${job += 1}`, pageIndex: 0, scale: 1, byteOrder: 'RGBA', annotationMode, linkOutlines });
  try {
    const dictionaries = async () => {
      const doc = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
      return doc.getPage(0).node.Annots().asArray().map(ref => String(doc.context.lookup(ref)));
    };
    const before = await dictionaries();
    for (const [step, linkOutlines] of [false, true, false].entries()) {
      for (const mode of ['document', 'semantic-overlays']) {
        const { blue, red } = coloured(await draw(mode, linkOutlines));
        assert.equal(blue, 0, mode);
        if (linkOutlines) assert.ok(red > 100, mode);
        else assert.equal(red, 0, mode);
      }
      const preview = await api.renderCommittedTextPicture(pdfium, session, { revision: 0, pageIndex: 0,
        scale: 1, rects: [{ x: 0, y: 0, w: 200, h: 200 }], linkOutlines });
      const { blue, red } = coloured(preview.pieces[0]);
      assert.equal(blue, 0);
      assert.equal(red > 100, linkOutlines);
      // Drawing commands add an annotation to their own page. Its blue rectangle must be visible
      // even when the red link inside it is the only other ink in the crop.
      const drawing = await api.sessionTextEditPreview(pdfium, session, { op: 'commands', editId: 'shape',
        pageIndex: 0, scale: 1, linkOutlines, commands: [{ commandId: 'draw', type: 'annotation.set', targetId: 'new',
          payload: { pageIndex: 0, subtypeName: 'square', bounds: { left: 10, bottom: 20, right: 190, top: 70 },
            strokeColor: '#0000ff', strokeEnabled: true, borderWidth: 2, opacity: 1 } }] });
      assert.ok(drawing.supported, drawing.reason);
      const ink = coloured(drawing.pieces[0]);
      assert.ok(ink.blue > 100);
      assert.equal(ink.red > 100, linkOutlines);
      if (step === 0) assert.ok(!session.linkDisplay, 'no display reader with simple link borders switched off');
      assert.deepEqual(await dictionaries(), before);
    }
  } finally { api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary?.(); }
});

test('reading a missing widget appearance and drawing incomplete link appearances leave saved links intact', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  t.after(() => pdfium.FPDF_DestroyLibrary?.());
  for (const kind of ['read field', 'fill field', 'null', 'empty', 'rollover', 'empty interior', 'empty characteristics']) {
    await t.test(kind, async () => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([200, 200]);
      const appearance = doc.context.register(doc.context.flateStream('0 1 0 rg 0 0 160 30 re f',
        { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 160, 30] }));
      const extra = {
        null: { AP: null }, empty: { AP: {} }, rollover: { AP: { R: appearance } },
        'empty interior': { IC: [] }, 'empty characteristics': { MK: {} },
      }[kind];
      page.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link',
        Rect: [20, 150, 180, 180], Border: [0, 0, 2], C: [1, 0, 0], Dest: [page.ref, 'Fit'], ...extra })));
      const field = doc.getForm().createTextField('Field');
      field.setText('Value');
      field.addToPage(page, { x: 20, y: 30, width: 120, height: 30 });
      if (kind === 'read field') field.acroField.getWidgets()[0].dict.delete(PDFName.of('AP'));
      const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
      const session = api.openEngineSession(pdfium, { payload: { bytes } });
      try {
        const saved = () => PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
        const link = async () => {
          const pdf = await saved();
          return String(pdf.context.lookup(pdf.getPage(0).node.Annots().get(0)));
        };
        const before = await link();
        if (kind === 'read field') {
          const result = await api.readSessionAnnotations(pdfium, session, { formText: true });
          assert.equal(result.pages[0].formText.length, 1);
          assert.equal(await link(), before);
        }
        if (kind === 'fill field') {
          const { objectNumber } = (await api.readSessionAnnotations(pdfium, session)).pages[0].annotations.find(a => a.subtype === 20);
          await api.applySessionTransaction(pdfium, session, { transactionId: 'edit', revision: 0, payload: { commands: [{
            commandId: 'fill', type: 'form.set-value', targetId: 'form-field:Field',
            payload: { pageIndex: 0, objectNumber, kind: 'text', value: 'New' },
          }] } });
          assert.equal((await saved()).getForm().getTextField('Field').getText(), 'New');
        }
        const afterEdit = await link();
        if (kind !== 'fill field') assert.equal(afterEdit, before);
        for (const [step, linkOutlines] of [false, true, false].entries()) {
          const picture = await api.renderSessionPageProgressively(pdfium, session,
            { jobId: 'page-' + step, pageIndex: 0, scale: 1, byteOrder: 'RGBA', linkOutlines });
          assert.equal(coloured(picture).red > 100, linkOutlines);
          assert.equal(await link(), afterEdit);
        }
      } finally { api.closeEngineSession(pdfium, session); }
    });
  }
});
