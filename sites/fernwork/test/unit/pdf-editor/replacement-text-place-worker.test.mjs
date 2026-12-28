import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// interne Notiz edit-moves-hidden-text-into-the-corner: one edited line, and in Poppler the text behind /ActualText of all
// other lines lay in a corner of the page; copying gave it in another order.

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root), filename = fileURLToPath(workerUrl);
const names = ['init', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage', 'saveDocument', 'fidelityBaselineYieldChannel'];
const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { ${names.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, logLevel: 'silent' });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });

const MARKED = `BT /F 14 Tf 40 260 Td (Edited here) Tj ET
BT /F 14 Tf 40 230 Td (x) Tj /Span <</ActualText (single)>> BDC (sngl) Tj EMC ( after) Tj ET
0.02 Tc BT /F 14 Tf 40 200 Td /Span <</ActualText (several)>> BDC (se) Tj 14 0 Td (ve) Tj 15 0 Td (ral) Tj EMC ET 0 Tc
BT /F 14 Tf 40 170 Td /Span /Kept BDC (named) Tj EMC ET
q 0 1 -1 0 380 40 cm BT /F 14 Tf /P <</MCID 0>> BDC /Span <</ActualText (turned)>> BDC (trnd) Tj EMC EMC ET Q
BT /F 14 Tf 40 140 Td (Plain line) Tj ET`;

async function pdfOf(content) {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), { context } = pdf, font = await pdf.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F: font.ref }, Properties: { Kept: { ActualText: PDFString.of('kept') } } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(content)));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

let count = 0;
/** One line edited, or deleted without `change`, and the file saved, as a new session does it. */
async function edited(bytes, match, change) {
  const session = api.openEngineSession(pdfium, { payload: { bytes: bytes.slice(), requestedSessionId: `mark-${count += 1}`, warmFidelityBaseline: false } });
  try {
    const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && match.test(object.text));
    await api.applySessionTransaction(pdfium, session, { transactionId: 't', revision: 0,
      payload: { commands: [{ commandId: 'c', targetId: target.stableId, ...(change ? { type: 'text.replace', payload: { pageIndex: 0, text: change(target.text) } } : { type: 'object.delete', payload: { pageIndex: 0 } }) }] } });
    return new Uint8Array(api.saveDocument(pdfium, session.documentHandle));
  } finally { api.closeEngineSession(pdfium, session); }
}

async function content(bytes) {
  const pdf = await PDFDocument.load(bytes), entry = pdf.getPage(0).node.Contents();
  const streams = entry.asArray ? entry.asArray().map(ref => pdf.context.lookup(ref)) : [entry];
  return streams.map(stream => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')).join('\n');
}
const shows = (text) => (text.match(/<> Tj/gu) || []).length;

async function words(t, bytes) {
  const dir = await mkdtemp(join(tmpdir(), 'replacement-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'a.pdf'), bytes);
  const read = (...args) => execFileSync('pdftotext', [...args, join(dir, 'a.pdf'), '-'], { encoding: 'utf8' });
  const boxes = [...read('-bbox').matchAll(/<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">(.*?)<\/word>/gu)]
    .map(([, ...box]) => ({ text: box[4], box: box.slice(0, 4).map(Number) }));
  return { boxes, order: read().split(/\s+/u).filter(Boolean) };
}

test('replacement text of untouched lines stays at its place and in its order, after one and after two edits', async t => {
  const original = await pdfOf(MARKED), before = await words(t, original);
  const once = await edited(original, /^Edited/u, text => text.replace(/\s*$/u, 's'));
  const twice = await edited(once, /^Plain/u, text => text.replace(/\s*$/u, 's'));
  for (const [bytes, changed] of [[once, /^here/u], [twice, /^(?:here|line)/u]]) {
    const after = await words(t, bytes);
    assert.equal(after.order.length, before.order.length);
    assert.deepEqual(after.order.map(word => word.replace(/s$/u, '')), before.order.map(word => word.replace(/s$/u, '')));
    for (const { text, box } of before.boxes.filter(word => !changed.test(word.text))) {
      const same = after.boxes.find(word => word.text === text);
      assert.ok(same, `${text} is still found`);
      same.box.forEach((value, index) => assert.ok(Math.abs(value - box[index]) < 0.6, `${text}: ${same.box} instead of ${box}`));
    }
  }
  // One for each of the four marks, and saving again adds none.
  assert.equal(shows(await content(once)), 4);
  assert.equal(shows(await content(twice)), 4);
});

test('a deleted text takes its replacement text along, and an empty one swallows no text beside it', async t => {
  const line = (y, text) => `BT /F 14 Tf 40 ${y} Td (left) Tj 30 0 Td ${text} 60 0 Td (right) Tj ET`;
  const original = await pdfOf(`${line(260, '/Span <</ActualText (hidden)>> BDC (shown) Tj EMC')}\n${line(230, '/Span <</ActualText ()>> BDC (blank) Tj EMC')}`);
  const before = await words(t, original), after = await words(t, await edited(original, /^(?:shown|hidden)/u, null));
  assert.ok(before.order.includes('hidden'));
  assert.equal(after.order.includes('hidden'), false);
  for (const word of ['left', 'right']) assert.equal(after.order.filter(item => item === word).length, 2, word);
  assert.deepEqual(after.boxes.map(word => word.text).sort(), before.boxes.map(word => word.text).filter(word => word !== 'hidden').sort());
});

test('a page without replacement text is written as before', async () => {
  const bytes = await edited(await pdfOf('BT /F 14 Tf 40 260 Td (Edited here) Tj ET\n/P <</MCID 0>> BDC BT /F 14 Tf 40 230 Td (Plain line) Tj ET EMC'), /^Edited/u, text => `${text}s`);
  const program = await content(bytes);
  assert.equal(shows(program), 0);
  assert.match(program, /1 0 0 1 40 230 cm BT 1 0 0 1 0 0 Tm/u);
});
