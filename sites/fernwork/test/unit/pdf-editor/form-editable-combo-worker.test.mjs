import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  decodePDFRawStream, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, StandardFonts,
} from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename),
      sourcefile: filename,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) },
    external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} },
    createRequire(workerUrl),
    instance,
    instance.exports,
    filename,
    dirname(filename),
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

function widgetObjectNumber(pdf, fieldName) {
  const widgetDict = pdf.getForm().getDropdown(fieldName).acroField.getWidgets()[0].dict;
  const annots = pdf.getPages()[0].node.Annots();
  for (let i = 0; i < annots.size(); i += 1) {
    const ref = annots.get(i);
    if (pdf.context.lookup(ref) === widgetDict) return ref.objectNumber;
  }
  return 0;
}

function inspectDropdown(pdf, fieldName) {
  const field = pdf.getForm().getDropdown(fieldName);
  const v = field.acroField.dict.get(PDFName.of('V'))?.decodeText?.() ?? '';
  const I = field.acroField.dict.get(PDFName.of('I'))?.toString?.();
  const normal = field.acroField.getWidgets()[0].getAppearances()?.normal;
  const stream = normal instanceof PDFRef ? pdf.context.lookup(normal) : normal;
  const ap = stream instanceof PDFRawStream
    ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')
    : '';
  return { v, I, ap };
}

test('PDFium form.set-value writes free text, blank, and option picks on editable combos and rejects free text on fixed combos', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();

  const frei = form.createDropdown('frei');
  frei.setOptions(['Alpha', 'Beta', 'Gamma']);
  frei.enableEditing();
  frei.select('Beta');
  frei.addToPage(page, { x: 40, y: 200, width: 180, height: 24, font });
  frei.acroField.dict.set(PDFName.of('I'), doc.context.obj([1]));

  const land = form.createDropdown('land');
  land.acroField.setOptions([
    { value: PDFHexString.fromText('DE'), display: PDFHexString.fromText('Deutschland') },
    { value: PDFHexString.fromText('AT'), display: PDFHexString.fromText('Oesterreich') },
  ]);
  land.enableEditing();
  land.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('DE'));
  land.acroField.dict.set(PDFName.of('I'), doc.context.obj([0]));
  land.addToPage(page, { x: 40, y: 140, width: 180, height: 24, font });

  const fest = form.createDropdown('fest');
  fest.setOptions(['Eins', 'Zwei']);
  fest.select('Zwei');
  fest.addToPage(page, { x: 40, y: 80, width: 180, height: 24, font });

  const bytes = new Uint8Array(await doc.save({ useObjectStreams: false }));
  const loaded = await PDFDocument.load(bytes);
  const freiNum = widgetObjectNumber(loaded, 'frei');
  const landNum = widgetObjectNumber(loaded, 'land');
  const festNum = widgetObjectNumber(loaded, 'fest');

  const session = api.openEngineSession(pdfium, { payload: { documentId: 'combo-worker', bytes } });
  const setVal = (id, name, payload) => api.applySessionTransaction(pdfium, session, {
    transactionId: id,
    revision: session.revision,
    payload: { commands: [{ commandId: id, type: 'form.set-value', targetId: `form-field:${name}`, payload }] },
  });

  // Free text sets /V, clears stale /I and updates /AP.
  await setVal('t1', 'frei', { pageIndex: 0, objectNumber: freiNum, kind: 'choice', value: 'Freitext 42' });
  let saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
  let state = inspectDropdown(saved, 'frei');
  assert.equal(state.v, 'Freitext 42');
  assert.equal(state.I, undefined);
  assert.match(state.ap, /Freitext 42/);

  // Clearing sets /V empty and keeps /I absent.
  await setVal('t2', 'frei', { pageIndex: 0, objectNumber: freiNum, kind: 'choice', value: '' });
  saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
  state = inspectDropdown(saved, 'frei');
  assert.equal(state.v, '');
  assert.equal(state.I, undefined);

  // Picking an option with [export, display] sets /V to export value, /I to [index] and draws display text.
  await setVal('t3', 'land', { pageIndex: 0, objectNumber: landNum, kind: 'choice', value: 'AT', optionIndex: 1 });
  saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
  state = inspectDropdown(saved, 'land');
  assert.equal(state.v, 'AT');
  assert.equal(state.I, '[ 1 ]');
  assert.match(state.ap, /Oesterreich/);

  // Replacing with free text clears /I and writes /V verbatim.
  await setVal('t4', 'land', { pageIndex: 0, objectNumber: landNum, kind: 'choice', value: 'Liechtenstein' });
  saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
  state = inspectDropdown(saved, 'land');
  assert.equal(state.v, 'Liechtenstein');
  assert.equal(state.I, undefined);
  assert.match(state.ap, /Liechtenstein/);

  // Non-editable combo refuses free text.
  await assert.rejects(
    setVal('t5', 'fest', { pageIndex: 0, objectNumber: festNum, kind: 'choice', value: 'Verboten' }),
    /could not fill in/i,
  );
  saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
  assert.equal(inspectDropdown(saved, 'fest').v, 'Zwei');
});
