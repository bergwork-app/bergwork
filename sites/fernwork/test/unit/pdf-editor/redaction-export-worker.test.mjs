import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, decodePDFRawStream,
  concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState,
} from 'pdf-lib';
import * as PDFLib from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { redactedPartsOf, removeRedactedRemainsFromPdf, titleWithoutRedacted } from '../../../../../packages/pdf-editor/src/pdf-editor/model/redacted-remains.js';
import { addRedactionMark, bytesMayHoldRedactionMarks, countMarks, redactionMarksByPage } from '../../../../../packages/pdf-editor/src/pdf-editor/model/redaction-marks.js';
import { findGlyphTextMatches, glyphsFromTextGlyphResult } from '../../../../../packages/pdf-editor/src/pdf-editor/model/redaction-geometry.js';
import { buildPageSearchIndex, findSearchMatches, pdfiumPageSearchItems } from '../../../../../packages/pdf-editor/src/pdf-editor/text/search-index.js';
import { removeRedactedFormFieldsFromPdf } from '../../../../../packages/pdf-editor/src/pdf-editor/model/redacted-form-fields.js';

// Saving applies every redaction mark (pdf-editor/engine/redaction-export.js
// around PDFium's EPDFAnnot_ApplyRedaction). Found by the berg:work corpus
// suite (F3, F14, F15): annotations under a mark kept their text, a mark over
// a shared image or Form changed other pages, a glyph on the edge of a mark
// survived, and a mark without area failed the whole Save.

const WORKER = process.env.FW_REDACTION_WORKER || '../../../../../packages/pdf-editor/src/pdfium-worker.js';

let runtimePromise = null;
function runtime() {
  runtimePromise ||= (async () => {
    const workerUrl = new URL(WORKER, import.meta.url);
    const filename = fileURLToPath(workerUrl);
    const source = await readFile(workerUrl, 'utf8');
    const bundle = await build({
      stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, executeEngineSessionRequest, fidelityBaselineYieldChannel, redactionsByPageInBytes, applyRedactionsToBytes };`,
        resolveDir: dirname(filename), sourcefile: filename },
      bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
      define: { 'import.meta.url': JSON.stringify(workerUrl.href) },
    });
    const instance = { exports: {} };
    new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
      { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
    const api = instance.exports;
    const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
    pdfium.PDFiumExt_Init();
    return { api, pdfium };
  })();
  return runtimePromise;
}

test.after(async () => {
  if (!runtimePromise) return;
  const { api } = await runtimePromise;
  api.fidelityBaselineYieldChannel?.port1.close();
  api.fidelityBaselineYieldChannel?.port2.close();
});

let counter = 0;
async function openSession(bytes) {
  const { api, pdfium } = await runtime();
  const session = api.openEngineSession(pdfium, {
    payload: { bytes, requestedSessionId: `redaction-export-${++counter}`, warmFidelityBaseline: false },
  });
  const request = async (type, payload = {}, extra = {}) => {
    const out = await api.executeEngineSessionRequest(pdfium, { protocolVersion: 1, requestId: `redaction-${++counter}`, type,
      sessionId: session.id, revision: session.revision, transactionId: null, payload, ...extra });
    if (!out.response.ok) throw Object.assign(new Error(out.response.error?.message || 'request failed'), { error: out.response.error });
    return out.response.result;
  };
  const transaction = commands => request('applyTransaction', { commands }, { transactionId: `redaction-tx-${++counter}` });
  return {
    session,
    request,
    transaction,
    inspect: pageIndex => request('inspectPage', { pageIndex }),
    addRedactions: (pageIndex, rects) => transaction(rects.map(rect => ({
      commandId: `mark-${++counter}`, type: 'annotation.set', targetId: `mark-${counter}`,
      payload: { pageIndex, subtypeName: 'redact', bounds: rect, opacity: 1, fillColor: '#000000', strokeColor: '#000000',
        fillEnabled: true, strokeEnabled: true, borderWidth: 0 },
    }))),
    addFreeText: (pageIndex, bounds, contents, signature = false) => transaction([{
      commandId: `freetext-${++counter}`, type: 'annotation.set', targetId: `freetext-${counter}`,
      payload: { pageIndex, subtypeName: 'freetext', bounds, contents, opacity: 1, fontColor: '#111111',
        fontSize: signature ? 16 : 11, fontFamily: signature ? 7 : 4, backgroundColor: signature ? 'transparent' : '#fffde7',
        borderColor: signature ? 'transparent' : '#9e9e9e', borderWidth: signature ? 0 : 1 },
    }]),
    export: () => request('export'),
    close: () => api.closeEngineSession(pdfium, session),
  };
}

async function withSession(bytes, callback) {
  const session = await openSession(bytes);
  try {
    return await callback(session);
  } finally {
    session.close();
  }
}

// Every decoded stream and every string of a PDF, as one latin1 text.
async function decodedPdfText(bytes) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const parts = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream) {
      try { parts.push(Buffer.from(decodePDFRawStream(object).decode()).toString('latin1')); }
      catch { parts.push(Buffer.from(object.contents).toString('latin1')); }
      parts.push(object.dict.toString());
    } else {
      parts.push(object.toString());
    }
  }
  return parts.join('\n');
}

function hexUtf16(text) {
  return [...text].map(char => char.codePointAt(0).toString(16).padStart(4, '0')).join('');
}

// Renders a page of `bytes` with PDFium to RGBA at `scale` pixels per point.
async function renderPage(bytes, pageIndex, scale = 1) {
  const { pdfium } = await runtime();
  const module = pdfium.pdfium;
  const pointer = module.wasmExports.malloc(bytes.byteLength);
  module.HEAPU8.set(bytes, pointer);
  const document = pdfium.FPDF_LoadMemDocument(pointer, bytes.byteLength, '');
  assert.ok(document, 'PDFium opens the exported PDF');
  try {
    const page = pdfium.FPDF_LoadPage(document, pageIndex);
    const width = Math.round(pdfium.FPDF_GetPageWidthF(page) * scale);
    const height = Math.round(pdfium.FPDF_GetPageHeightF(page) * scale);
    const bitmap = pdfium.FPDFBitmap_Create(width, height, 1);
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
    const buffer = pdfium.FPDFBitmap_GetBuffer(bitmap);
    const stride = pdfium.FPDFBitmap_GetStride(bitmap);
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) pixels.set(module.HEAPU8.subarray(buffer + y * stride, buffer + y * stride + width * 4), y * width * 4);
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
    return { width, height, pixels, scale };
  } finally {
    pdfium.FPDF_CloseDocument(document);
    module.wasmExports.free(pointer);
  }
}

// Share of pixels that differ by more than `threshold` in any channel,
// leaving out the page-space rectangles in `except` (y up, in points) grown
// by `margin`, and the page-space box around them.
function pixelDifference(a, b, { except = [], margin = 2, pageHeight, threshold = 24 } = {}) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let differing = 0;
  let counted = 0;
  const box = { left: Infinity, bottom: Infinity, right: -Infinity, top: -Infinity };
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const px = (x + 0.5) / a.scale;
      const py = pageHeight - (y + 0.5) / a.scale;
      if (except.some(rect => px > rect.left - margin && px < rect.right + margin && py > rect.bottom - margin && py < rect.top + margin)) continue;
      counted += 1;
      const index = (y * a.width + x) * 4;
      if (![0, 1, 2].some(channel => Math.abs(a.pixels[index + channel] - b.pixels[index + channel]) > threshold)) continue;
      differing += 1;
      box.left = Math.min(box.left, px); box.right = Math.max(box.right, px);
      box.bottom = Math.min(box.bottom, py); box.top = Math.max(box.top, py);
    }
  }
  const share = differing / Math.max(1, counted);
  return { share, text: `${(share * 100).toFixed(2)} % differ${differing ? ` in ${JSON.stringify(box)}` : ''}` };
}

test('annotations under a mark are removed with their popups and replies; others stay', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 300]);
  page.drawText('Account number 4711', { x: 40, y: 200, size: 14, font });
  page.drawText('Kept line', { x: 40, y: 60, size: 14, font });
  // A text note with a popup and a reply, under the mark.
  const note = pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [250, 195, 270, 215], Contents: pdf.context.obj('NOTESECRET'), NM: pdf.context.obj('note-1') });
  const noteRef = pdf.context.register(note);
  const popupRef = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [300, 100, 390, 160], Parent: noteRef }));
  note.set(PDFName.of('Popup'), popupRef);
  const replyRef = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [330, 250, 350, 270], IRT: noteRef,
    Contents: pdf.context.obj('REPLYSECRET') }));
  // A link under the mark and a note elsewhere.
  const linkRef = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [40, 195, 120, 215],
    A: pdf.context.obj({ S: 'URI', URI: pdf.context.obj('https://example.com/LINKSECRET') }) }));
  const keptRef = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [40, 20, 60, 40], Contents: pdf.context.obj('KEPTNOTE') }));
  page.node.set(PDFName.of('Annots'), pdf.context.obj([noteRef, popupRef, replyRef, linkRef, keptRef]));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));

  const exported = await withSession(bytes, async session => {
    await session.addFreeText(0, { left: 150, bottom: 185, right: 330, top: 221 }, 'Signed SIGNSECRET', true);
    await session.addFreeText(0, { left: 200, bottom: 100, right: 380, top: 136 }, 'Note FREESECRET');
    await session.addRedactions(0, [{ left: 30, bottom: 190, right: 280, top: 222 }]);
    return session.export();
  });
  assert.equal(exported.appliedRedactions, 1);
  assert.equal(exported.redactionReport.removedAnnotations, 5);
  const text = await decodedPdfText(exported.bytes);
  for (const secret of ['SIGNSECRET', 'NOTESECRET', 'REPLYSECRET', 'LINKSECRET', hexUtf16('SIGNSECRET'), 'Account']) {
    assert.equal(text.includes(secret), false, `${secret} is gone from the saved PDF`);
  }
  for (const kept of ['KEPTNOTE', 'FREESECRET']) assert.ok(text.includes(kept) || text.includes(hexUtf16(kept)), `${kept} stays`);
  const saved = await PDFDocument.load(exported.bytes);
  const subtypes = saved.getPage(0).node.Annots().asArray()
    .map(ref => saved.context.lookup(ref).get(PDFName.of('Subtype')).toString());
  assert.deepEqual(subtypes.sort(), ['/FreeText', '/Text']);
});

async function sharedImageFixture() {
  // A soft-masked image used on three pages: directly on the first two, and
  // through one Form XObject with a /Matrix on the first and the third. The
  // Form also holds text, so a mark over it rewrites the Form.
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  // Premultiplied colours over a soft mask with /Matte, as PowerPoint writes
  // them: dropping /Matte (what the native rewrite did) greys the image.
  const width = 64;
  const height = 48;
  const alpha = (x, y) => (x < 8 ? 0 : 140 + (y % 3) * 30);
  const colours = new Uint8Array(width * height * 3);
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = alpha(x, y);
      mask[y * width + x] = a;
      [x * 4, y * 5, 200].forEach((value, channel) => { colours[(y * width + x) * 3 + channel] = Math.round(value * a / 255); });
    }
  }
  const softMask = pdf.context.register(pdf.context.flateStream(mask, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Matte: [0, 0, 0],
  }));
  const imageRef = pdf.context.register(pdf.context.flateStream(colours, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, SMask: softMask,
  }));
  const fontRef = font.ref;
  const formContent = 'q 120 0 0 90 0 0 cm /Im1 Do Q BT /F1 24 Tf 10 30 Td (FORMSECRET) Tj ET';
  const form = pdf.context.stream(formContent, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 240, 180], Matrix: [0.5, 0, 0, 0.5, 0, 0],
    Resources: { XObject: { Im1: imageRef }, Font: { F1: fontRef } },
  });
  const formRef = pdf.context.register(form);
  const pages = [0, 1, 2].map(() => pdf.addPage([400, 300]));
  for (const [index, page] of pages.entries()) {
    if (index < 2) {
      const name = page.node.newXObject('Im', imageRef);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(160, 0, 0, 120, 20, 150), drawObject(name), popGraphicsState());
    }
    if (index !== 1) {
      const name = page.node.newXObject('Fm', formRef);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(2, 0, 0, 2, 200, 20), drawObject(name), popGraphicsState());
    }
    page.drawText(`Page ${index + 1}`, { x: 20, y: 20, size: 12, font });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('form fields under a mark go with their values; a field with a widget outside the mark keeps that widget', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const form = pdf.getForm();
  const secret = form.createTextField('secret');
  secret.setText('FIELDSECRET');
  secret.addToPage(page, { x: 40, y: 200, width: 150, height: 20 });
  const shared = form.createTextField('shared');
  shared.setText('SHAREDVALUE');
  shared.addToPage(page, { x: 210, y: 200, width: 150, height: 20 });
  shared.addToPage(page, { x: 210, y: 60, width: 150, height: 20 });
  const kept = form.createTextField('kept');
  kept.setText('KEPTVALUE');
  kept.addToPage(page, { x: 40, y: 60, width: 150, height: 20 });
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));

  const exported = await withSession(bytes, async session => {
    await session.addRedactions(0, [{ left: 30, bottom: 190, right: 370, top: 230 }]);
    return session.export();
  });
  assert.equal(exported.redactionReport.redactedFormWidgets, 2);
  const tagged = await PDFDocument.load(exported.bytes);
  assert.equal(removeRedactedFormFieldsFromPdf(PDFLib, tagged), 2);
  const finalBytes = new Uint8Array(await tagged.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const text = await decodedPdfText(finalBytes);
  assert.equal(holdsWord(text, 'FIELDSECRET'), false, 'the redacted field value and its appearance are gone');
  const saved = await PDFDocument.load(finalBytes);
  const names = saved.getForm().getFields().map(field => field.getName()).sort();
  assert.deepEqual(names, ['kept', 'shared']);
  assert.equal(saved.getForm().getTextField('shared').acroField.getWidgets().length, 1);
  assert.equal(saved.getPage(0).node.Annots().size(), 2);
});

// A value is written as plain letters or, by pdf-lib, as two-byte letters in hexadecimal.
const holdsWord = (text, word) => text.includes(word) || text.toLowerCase().includes(Buffer.from(word, 'utf16le').swap16().toString('hex'));

for (const points of ['tags', 'calculation order', 'XFA packet', 'action']) {
  test(`a redacted form field is gone from the file although the ${points} still named it`, async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([400, 300]), form = pdf.getForm(), { context } = pdf;
    for (const [name, value, y] of [['secret', 'FIELDSECRET', 200], ['kept', 'KEPTVALUE', 60]]) {
      const field = form.createTextField(name);
      field.setText(value);
      field.addToPage(page, { x: 40, y, width: 150, height: 20 });
    }
    form.updateFieldAppearances();
    const [secret, kept] = page.node.Annots().asArray(), field = ref => context.lookup(ref).get(PDFName.of('Parent')) || ref;
    const root = form.acroForm.dict;
    if (points === 'calculation order') root.set(PDFName.of('CO'), context.obj([field(secret), field(kept)]));
    if (points === 'XFA packet') root.set(PDFName.of('XFA'), context.register(context.flateStream('<data><secret>FIELDSECRET</secret></data>')));
    if (points === 'action') pdf.catalog.set(PDFName.of('OpenAction'), context.obj({ S: 'Hide', T: [field(secret)], H: false }));
    let tags = [];
    if (points === 'tags') {
      tags = [secret, kept].map(ref => context.register(context.obj({ Type: 'StructElem', S: 'Form', ActualText: PDFString.of(ref === secret ? 'FIELDSECRET' : 'KEPTVALUE'),
        K: ref === secret ? { Type: 'OBJR', Obj: ref, Pg: page.ref } : [{ Type: 'OBJR', Obj: ref, Pg: page.ref }] })));
      pdf.catalog.set(PDFName.of('StructTreeRoot'), context.register(context.obj({ Type: 'StructTreeRoot', K: tags, ParentTree: { Nums: [1, tags[0], 2, tags[1]] } })));
    }
    const exported = await withSession(new Uint8Array(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false })), async session => {
      await session.addRedactions(0, [{ left: 30, bottom: 190, right: 370, top: 230 }]);
      return session.export();
    });
    if (points === 'XFA packet') assert.ok((await decodedPdfText(exported.bytes)).includes('<secret>FIELDSECRET'), 'the packet is in the file');
    const tagged = await PDFDocument.load(exported.bytes);
    assert.equal(removeRedactedFormFieldsFromPdf(PDFLib, tagged), 1);
    const bytes = new Uint8Array(await tagged.save({ useObjectStreams: false, updateFieldAppearances: false }));
    const text = await decodedPdfText(bytes);
    assert.equal(holdsWord(text, 'FIELDSECRET'), false, 'the value is in no object');
    assert.ok(holdsWord(text, 'KEPTVALUE'), 'the other field keeps its value');
    const saved = await PDFDocument.load(bytes);
    assert.deepEqual(saved.getForm().getFields().map(item => item.getName()), ['kept']);
    if (points === 'calculation order') assert.equal(saved.getForm().acroForm.dict.lookup(PDFName.of('CO')).size(), 1);
    if (points === 'tags') assert.ok(text.includes('/OBJR'), 'the tag of the other field stays');
  });
}

test('texts in place of redacted content go: at the content, in its properties, in its tag and the tags around it', async () => {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), { context } = pdf;
  const font = page.node.newFontDictionary('F', (await pdf.embedFont(StandardFonts.Helvetica)).ref).asString();
  page.node.Resources().set(PDFName.of('Properties'), context.obj({ Red: { MCID: 0, ActualText: PDFString.of('TAGSECRET') }, Kept: { MCID: 1, ActualText: PDFString.of('TAGKEPT') } }));
  // Half of the second line is redacted: its own text stays drawn in part, its replacement text goes as a whole.
  page.node.addContentStream(context.register(context.flateStream([
    `/Span /Red BDC BT ${font} 14 Tf 40 205 Td (covered) Tj ET EMC`, `/Span /Kept BDC BT ${font} 14 Tf 40 100 Td (stays) Tj ET EMC`,
    `/Span <</MCID 2 /ActualText (TAGSECRET)>> BDC BT ${font} 14 Tf 10 150 Td (left of the mark and right) Tj ET EMC`].join('\n'))));
  const root = context.nextRef(), tag = entries => context.register(context.obj({ Type: 'StructElem', S: 'Span', P: root, ...entries }));
  const secret = tag({ Pg: page.ref, K: 0, ActualText: PDFString.of('TAGSECRET'), T: PDFString.of('TAGSECRET') });
  const half = tag({ Pg: page.ref, K: [{ Type: 'MCR', MCID: 2 }], Alt: PDFString.of('TAGSECRET') });
  const around = tag({ S: 'P', K: [secret, half], Alt: PDFString.of('all of TAGSECRET') });
  const kept = tag({ Pg: page.ref, K: 1, Alt: PDFString.of('TAGKEPT') });
  context.assign(root, context.obj({ Type: 'StructTreeRoot', K: [around, kept], ParentTree: { Nums: [0, [secret, kept, half]] } }));
  pdf.catalog.set(PDFName.of('StructTreeRoot'), root);
  page.node.set(PDFName.of('StructParents'), context.obj(0));
  const exported = await withSession(new Uint8Array(await pdf.save({ useObjectStreams: false })), async session => {
    await session.addRedactions(0, [{ left: 38, bottom: 195, right: 390, top: 230 }, { left: 70, bottom: 145, right: 390, top: 170 }]);
    return session.export();
  });
  assert.deepEqual(exported.redactionReport.pages.map(({ pageIndex, markedContent }) => ({ pageIndex, markedContent })), [{ pageIndex: 0, markedContent: [0, 2] }]);
  assert.deepEqual(exported.redactionReport.pages[0].texts, ['TAGSECRET', 'SECRET', 'covered', 'mark and right'],
    'what each mark took away, as read aloud and as drawn');
  const saved = await PDFDocument.load(exported.bytes);
  assert.deepEqual(await removeRedactedRemainsFromPdf(PDFLib, saved, exported.redactionReport.pages), { pictures: [] });
  const text = await decodedPdfText(new Uint8Array(await saved.save({ useObjectStreams: false })));
  assert.equal(holdsWord(text, 'TAGSECRET'), false);
  assert.equal(text.split('TAGKEPT').length - 1, 2, 'the text of the other content stays in its properties and its tag');
});

test('comments under a mark are gone although tags, replies and popups name them, and so are pictures of the page as it was', async () => {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), other = pdf.addPage([400, 300]), { context } = pdf;
  const annotation = (Subtype, Rect, entries = {}) => context.register(context.obj({ Type: 'Annot', Subtype, Rect, F: 4, P: page.ref, ...entries }));
  const secret = PDFString.of('NOTESECRET'), under = [50, 200, 150, 220], beside = [50, 40, 150, 60];
  const note = annotation('Text', under, { Contents: secret, T: secret }), popup = annotation('Popup', [200, 50, 300, 90], { Parent: note, Contents: secret });
  context.lookup(note).set(PDFName.of('Popup'), popup);
  const reply = annotation('Text', beside, { Contents: secret, IRT: note }), box = annotation('FreeText', under, { Contents: secret, DA: PDFString.of('/Helv 9 Tf') });
  const link = annotation('Link', under, { Contents: secret, A: { S: 'URI', URI: PDFString.of('https://example.com/NOTESECRET') } });
  const kept = annotation('Text', beside, { Contents: PDFString.of('NOTEKEPT') });
  const all = [note, popup, reply, box, link, kept];
  page.node.set(PDFName.of('Annots'), context.obj(all));
  const tags = all.map(ref => context.register(context.obj({ Type: 'StructElem', S: 'Annot', Pg: page.ref, Alt: ref === kept ? PDFString.of('NOTEKEPT') : secret, K: [{ Type: 'OBJR', Obj: ref, Pg: page.ref }] })));
  // One tag tells no page, neither itself nor around it.
  context.lookup(tags[3]).delete(PDFName.of('Pg'));
  context.lookup(tags[3]).lookup(PDFName.of('K')).lookup(0).delete(PDFName.of('Pg'));
  pdf.catalog.set(PDFName.of('StructTreeRoot'), context.register(context.obj({ Type: 'StructTreeRoot', K: tags })));
  const copies = { Thumb: context.register(context.flateStream('THUMBSECRET')), PieceInfo: { App: { Private: PDFString.of('PIECESECRET') } }, Metadata: context.register(context.flateStream('<x>METASECRET</x>')) };
  for (const [key, value] of Object.entries(copies)) page.node.set(PDFName.of(key), context.obj(value));
  pdf.catalog.set(PDFName.of('PieceInfo'), context.obj(copies.PieceInfo));
  other.node.set(PDFName.of('Thumb'), context.register(context.flateStream('THUMBKEPT')));
  const exported = await withSession(new Uint8Array(await pdf.save({ useObjectStreams: false })), async session => {
    await session.addRedactions(0, [{ left: 30, bottom: 190, right: 370, top: 230 }]);
    return session.export();
  });
  const saved = await PDFDocument.load(exported.bytes);
  await removeRedactedRemainsFromPdf(PDFLib, saved, exported.redactionReport.pages);
  const text = await decodedPdfText(new Uint8Array(await saved.save({ useObjectStreams: false })));
  for (const word of ['NOTESECRET', 'THUMBSECRET', 'PIECESECRET', 'METASECRET']) assert.equal(holdsWord(text, word), false, word);
  assert.equal(text.split('NOTEKEPT').length - 1, 2, 'the other note and its tag stay');
  assert.ok(text.includes('THUMBKEPT'), 'the picture of a page without a mark stays');
  assert.equal(saved.getPage(0).node.Annots().size(), 1);
});

for (const [title, inherited] of [['one list for all pages', false], ['a list in the page tree', true]]) {
  test(`a redacted picture is gone although other pages name it in ${title}; pages that draw it are told`, async () => {
    const pdf = await PDFDocument.create(), { context } = pdf, pages = [0, 1, 2, 3].map(() => pdf.addPage([400, 300]));
    const picture = seed => context.register(context.flateStream(Uint8Array.from({ length: 6400 }, (_, index) => (index * seed) % 251), {
      Type: 'XObject', Subtype: 'Image', Width: 80, Height: 80, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    const [scan, other, inForm] = [7, 11, 13].map(picture);
    // A form without a list of its own draws with that of its page.
    const form = context.register(context.flateStream('q 50 0 0 50 0 0 cm /Inner Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 50] }));
    const list = context.register(context.obj({ XObject: { Scan: scan, Other: other, Inner: inForm, Form: form } }));
    const draws = ['q 200 0 0 200 50 50 cm /Scan Do Q', 'q 200 0 0 200 50 50 cm /Other Do Q', 'q 1 0 0 1 50 50 cm /Form Do Q', 'q 100 0 0 100 250 50 cm /#53can Do Q'];
    pages.forEach((page, index) => {
      page.node.set(PDFName.of('Contents'), context.register(context.flateStream(draws[index])));
      if (inherited) page.node.delete(PDFName.of('Resources')); else page.node.set(PDFName.of('Resources'), list);
    });
    if (inherited) pages[0].node.Parent().set(PDFName.of('Resources'), list);
    for (const lastDraws of [false, true]) {
      if (!lastDraws) pages[3].node.set(PDFName.of('Contents'), context.register(context.flateStream('0 g')));
      else pages[3].node.set(PDFName.of('Contents'), context.register(context.flateStream(draws[3])));
      const before = new Uint8Array(await pdf.save({ useObjectStreams: false }));
      const exported = await withSession(before, async session => {
        await session.addRedactions(0, [{ left: 40, bottom: 40, right: 260, top: 260 }]);
        return session.export();
      });
      const saved = await PDFDocument.load(exported.bytes);
      assert.deepEqual(await removeRedactedRemainsFromPdf(PDFLib, saved, exported.redactionReport.pages), { pictures: lastDraws ? [3] : [] });
      const bytes = new Uint8Array(await saved.save({ useObjectStreams: false })), after = await PDFDocument.load(bytes);
      const stored = [scan, other, inForm].map(ref => context.lookup(ref).getContents().join());
      const left = after.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream).map(([, object]) => object.contents.join());
      assert.deepEqual(stored.map(item => left.includes(item)), [lastDraws, true, true]);
      for (const index of lastDraws ? [1, 2, 3] : [1, 2]) assert.equal(pixelDifference(await renderPage(before, index), await renderPage(bytes, index), { pageHeight: 300 }).share, 0, `page ${index + 1} looks the same`);
    }
  });
}

// `own`: as this editor leaves a file, each page has a list of its own already and nobody uses the one in the page tree any more.
for (const kind of ['picture', 'form']) for (const count of [1, 2]) for (const own of [false, true]) {
  test(`a list in the page tree lets go of a redacted ${kind}: ${count} page${count === 1 ? '' : 's'}, ${own ? 'each with a list of its own beside it' : 'inheriting it'}`, async () => {
    const pdf = await PDFDocument.create(), { context } = pdf, pages = Array.from({ length: count }, () => pdf.addPage([400, 300]));
    const font = (await pdf.embedFont(StandardFonts.Helvetica)).ref;
    const secret = kind === 'picture'
      ? context.register(context.flateStream(Uint8Array.from({ length: 6400 }, (_, index) => (index * 7) % 251), { Type: 'XObject', Subtype: 'Image', Width: 80, Height: 80, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }))
      : context.register(context.flateStream('BT /F 0.1 Tf 0.1 0.5 Td (TREESECRET) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { Font: { F: font } } }));
    pages[0].node.Parent().set(PDFName.of('Resources'), context.obj({ Font: { F: font }, XObject: { Secret: secret } }));
    pages.forEach((page, index) => {
      if (own) page.node.set(PDFName.of('Resources'), context.obj({ Font: { F: font }, ...(index ? {} : { XObject: { Secret: secret } }) }));
      else page.node.delete(PDFName.of('Resources'));
      page.node.set(PDFName.of('Contents'), context.register(context.flateStream(index ? 'BT /F 20 Tf 60 150 Td (Second page) Tj ET' : 'q 200 0 0 200 50 50 cm /Secret Do Q')));
    });
    const before = new Uint8Array(await pdf.save({ useObjectStreams: false }));
    const exported = await withSession(before, async session => {
      await session.addRedactions(0, [{ left: 40, bottom: 40, right: 260, top: 260 }]);
      return session.export();
    });
    const saved = await PDFDocument.load(exported.bytes);
    await removeRedactedRemainsFromPdf(PDFLib, saved, exported.redactionReport.pages);
    const bytes = new Uint8Array(await saved.save({ useObjectStreams: false })), after = await PDFDocument.load(bytes);
    const stored = context.lookup(secret).getContents().join();
    assert.equal(after.context.enumerateIndirectObjects().some(([, object]) => object instanceof PDFRawStream && object.contents.join() === stored), false, 'the old object is gone');
    assert.equal(holdsWord(await decodedPdfText(bytes), 'TREESECRET'), false);
    if (count === 2) assert.equal(pixelDifference(await renderPage(before, 1), await renderPage(bytes, 1), { pageHeight: 300 }).share, 0);
  });
}

test('a page whose content cannot be read keeps its list, and is told when it names the redacted picture', async () => {
  const pdf = await PDFDocument.create(), { context } = pdf, [first, second] = [0, 1].map(() => pdf.addPage([400, 300]));
  const scan = context.register(context.flateStream(new Uint8Array(6400).fill(9), { Type: 'XObject', Subtype: 'Image', Width: 80, Height: 80, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  for (const page of [first, second]) page.node.set(PDFName.of('Resources'), context.obj({ XObject: { Scan: scan } }));
  first.node.set(PDFName.of('Contents'), context.register(context.flateStream('q 200 0 0 200 50 50 cm /Scan Do Q')));
  second.node.set(PDFName.of('Contents'), context.register(context.stream('unknown', { Filter: 'JBIG2Decode' })));
  const exported = await withSession(new Uint8Array(await pdf.save({ useObjectStreams: false })), async session => {
    await session.addRedactions(0, [{ left: 40, bottom: 40, right: 260, top: 260 }]);
    return session.export();
  });
  assert.deepEqual(await removeRedactedRemainsFromPdf(PDFLib, await PDFDocument.load(exported.bytes), exported.redactionReport.pages), { pictures: [1] });
});

test('a bookmark that says what was redacted is found, and only that part goes', () => {
  const texts = ['Hans Müller, Tulpenweg 7', 'IV', 'Der Vertrag über die Lieferung von Steinen wurde am Montag gekündigt'];
  assert.deepEqual(redactedPartsOf('Akte Müller 2026', texts), ['müller']);
  assert.deepEqual(redactedPartsOf('Hans  müller, tulpenweg 7', texts), ['hans müller, tulpenweg 7']);
  assert.deepEqual(redactedPartsOf('Teil IV', texts), ['iv'], 'a short piece as a word of its own');
  for (const title of ['Privat', 'Müllerei', 'Steine und Lieferung', 'Kapitel 7', '']) assert.deepEqual(redactedPartsOf(title, texts), [], title);
  assert.equal(titleWithoutRedacted('Akte Müller 2026', texts), 'Akte 2026');
  assert.equal(titleWithoutRedacted('Hans Müller, Tulpenweg 7', texts), 'Redacted');
});

test('marks in a file are found, also packed, and one written for a shifted page covers what is seen', async () => {
  const make = async (options, change = () => {}) => {
    const pdf = await PDFDocument.create();
    change(pdf, pdf.addPage([400, 300]));
    return new Uint8Array(await pdf.save(options));
  };
  const mark = (pdf, page) => addRedactionMark(PDFLib, pdf, page, { x: 50, y: 60, w: 100, h: 30 }, { width: 200, height: 150 });
  const inPages = async bytes => countMarks(redactionMarksByPage(PDFLib, await PDFDocument.load(bytes)));
  assert.equal(bytesMayHoldRedactionMarks(await make({ useObjectStreams: false })), false);
  assert.equal(bytesMayHoldRedactionMarks(await make({ useObjectStreams: false }, mark)), 'named');
  const packed = await make({ useObjectStreams: true }, mark);
  assert.equal(bytesMayHoldRedactionMarks(packed), 'packed');
  assert.equal(await inPages(packed), 1);
  assert.equal(await inPages(await make({ useObjectStreams: true })), 0);
  // Only the name itself counts, however it is written; a mark no page shows is none.
  const named = text => bytesMayHoldRedactionMarks(new TextEncoder().encode(text));
  assert.equal(named('<</Subtype/RedactXyz>>'), false);
  assert.equal(named('<</Subtype/Redact/F 4>>'), 'named');
  assert.equal(named('<</Subtype /Re#64act>>'), 'named');
  assert.equal(await inPages(await make({ useObjectStreams: false }, pdf => pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Redact' })))), 0);
  const shifted = await PDFDocument.load(await make({}, (pdf, page) => {
    page.setMediaBox(20, 30, 300, 260);
    page.setCropBox(100, 90, 200, 150);
    mark(pdf, page);
  }));
  const rect = shifted.getPage(0).node.Annots().lookup(0).lookup(PDFName.of('Rect')).asArray().map(Number);
  assert.deepEqual(rect, [150, 150, 250, 180]);
});

test('a file no session has open: PDFium counts its marks by page and applies them, also when objects are packed', async () => {
  const { api, pdfium } = await runtime();
  for (const useObjectStreams of [false, true]) {
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    for (const word of ['FILEKEPT', 'FILESECRET', 'FILESECRET']) pdf.addPage([400, 300]).drawText(word, { x: 40, y: 200, size: 12, font });
    for (const index of [1, 2]) addRedactionMark(PDFLib, pdf, pdf.getPage(index), { x: 30, y: 80, w: 200, h: 30 }, { width: 400, height: 300 });
    const bytes = new Uint8Array(await pdf.save({ useObjectStreams }));
    assert.deepEqual(api.redactionsByPageInBytes(pdfium, bytes), [0, 1, 1]);
    const applied = await api.applyRedactionsToBytes(pdfium, bytes);
    assert.equal(applied.appliedRedactions, 2);
    const text = await decodedPdfText(applied.bytes);
    assert.ok(holdsWord(text, 'FILEKEPT') || text.toLowerCase().includes(Buffer.from('FILEKEPT').toString('hex')));
    assert.equal(text.includes('FILESECRET') || text.toLowerCase().includes(Buffer.from('FILESECRET').toString('hex')), false);
  }
  assert.equal(api.redactionsByPageInBytes(pdfium, new TextEncoder().encode('no PDF')), null);
});

test('a mark over a shared soft-masked image and a shared Form with /Matrix changes only its own area', async () => {
  const bytes = await sharedImageFixture();
  // On the first page: over the directly drawn image, and over the Form's
  // text (Form space 10..~150 x 30..~50, /Matrix 0.5, cm 2 at 200,20).
  const marks = [{ left: 60, bottom: 180, right: 110, top: 220 }, { left: 205, bottom: 45, right: 380, top: 80 }];
  const exported = await withSession(bytes, async session => {
    await session.addRedactions(0, marks);
    return session.export();
  });
  assert.equal(exported.appliedRedactions, 2);
  assert.equal(await decodedPdfText(exported.bytes).then(text => text.includes('FORMSECRET')), true,
    'the Form on the third page keeps its text');
  for (const pageIndex of [1, 2]) {
    const difference = pixelDifference(await renderPage(bytes, pageIndex), await renderPage(exported.bytes, pageIndex), { pageHeight: 300 });
    assert.equal(difference.share, 0, `page ${pageIndex + 1} is unchanged (${difference.text})`);
  }
  // Whole image pixels under a mark are cleared; one is 2.5 pt wide here.
  const difference = pixelDifference(await renderPage(bytes, 0, 2), await renderPage(exported.bytes, 0, 2),
    { except: marks, margin: 3, pageHeight: 300 });
  assert.ok(difference.share < 0.002, `page 1 changes only under the marks (${difference.text})`);
  // The Form text under the mark is gone from page 1.
  const glyphs = await withSession(new Uint8Array(exported.bytes), session => session.request('pageTextGlyphs', { pageIndex: 0 }));
  const chars = [...glyphs.codes].map(code => String.fromCodePoint(code || 32)).join('');
  assert.equal(chars.includes('FORMSECRET'), false, chars);
  assert.ok(chars.includes('Page 1'));
});

test('native redaction isolates large shared and page-local images without JS copies', async () => {
  // Scans are big and used once: the native rewrite is right for them and a
  // rendered copy would only cost time. A shared background needs the copy,
  // and its size makes the copy grow the WebAssembly memory.
  const pdf = await PDFDocument.create();
  const width = 2000;
  const height = 2600;
  const gray = (seed) => {
    const data = new Uint8Array(width * height);
    for (let index = 0; index < data.length; index += 1) data[index] = (index * seed + (index >> 11)) & 0xff;
    return pdf.context.register(pdf.context.flateStream(data, {
      Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
  };
  const shared = gray(7);
  const scan = gray(13);
  const pages = [0, 1].map(() => pdf.addPage([400, 520]));
  for (const page of pages) {
    const name = page.node.newXObject('Bg', shared);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(200, 0, 0, 260, 0, 260), drawObject(name), popGraphicsState());
  }
  const scanName = pages[0].node.newXObject('Scan', scan);
  pages[0].pushOperators(pushGraphicsState(), concatTransformationMatrix(200, 0, 0, 260, 200, 0), drawObject(scanName), popGraphicsState());
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  const marks = [{ left: 50, bottom: 400, right: 120, top: 450 }, { left: 250, bottom: 100, right: 330, top: 150 }];
  const exported = await withSession(bytes, async session => {
    await session.addRedactions(0, marks);
    return session.export();
  });
  assert.equal(exported.redactionReport.isolatedImages, 0, 'native image isolation needs no JS bitmap copy');
  const second = pixelDifference(await renderPage(bytes, 1), await renderPage(exported.bytes, 1), { pageHeight: 520 });
  assert.equal(second.share, 0, `page 2 is unchanged (${second.text})`);
  const first = pixelDifference(await renderPage(bytes, 0), await renderPage(exported.bytes, 0),
    { except: marks, margin: 1, pageHeight: 520 });
  assert.ok(first.share < 0.002, `page 1 changes only under the marks (${first.text})`);
});

// A non-embedded CID TrueType font whose CIDToGIDMap points past the glyphs of
// PDFium's substitute font (like the Calibri and Arial subsets of the corpus
// files pdfjs/issue11915.pdf and pdfjs/issue20453.pdf). Its glyphs have no
// box: the native test sees zero-area glyphs at their origins, and object
// bounds have no height. The ToUnicode map gives the text page the letters.
async function noBoxFontFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const toUnicode = pdf.context.register(pdf.context.stream([
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Fw def',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    '1 beginbfrange <0041> <005A> <0041> endbfrange',
    'endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n')));
  const gidMap = new Uint8Array(0x5b * 2);
  for (let cid = 0x41; cid <= 0x5a; cid += 1) gidMap.set([0xea, cid], cid * 2);
  const descendant = pdf.context.register(pdf.context.obj({
    Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'FwMissingGlyphs',
    CIDSystemInfo: pdf.context.obj({ Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 }),
    DW: 600, CIDToGIDMap: pdf.context.register(pdf.context.flateStream(gidMap)),
  }));
  const font = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'FwMissingGlyphs',
    Encoding: 'Identity-H', DescendantFonts: [descendant], ToUnicode: toUnicode }));
  page.node.setFontDictionary(PDFName.of('F1'), font);
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(
    `BT /F1 12 Tf 60 200 Td <${hexUtf16('SECRETWORD')}> Tj ET BT /F1 12 Tf 60 100 Td <${hexUtf16('KEEPWORD')}> Tj ET`)));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('a page with a spot colour retains vector colour and unredacted text during native redaction', async () => {
  // PDFium's content generator writes no colour for Separation spaces, so
  // regenerating the page for the redaction painted the spot area black.
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 300]);
  const tint = pdf.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0.9, 0.1, 0.1], N: 1 });
  page.node.set(PDFName.of('Resources'), pdf.context.obj({
    ColorSpace: { CS0: [PDFName.of('Separation'), PDFName.of('Spot'), PDFName.of('DeviceRGB'), pdf.context.register(tint)] },
  }));
  page.drawText('Account number SPOTSECRET', { x: 40, y: 200, size: 14, font });
  page.drawText('Kept line', { x: 40, y: 60, size: 14, font });
  const spot = pdf.context.stream('q /CS0 cs 1 scn 220 40 140 60 re f Q');
  page.node.addContentStream(pdf.context.register(spot));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  const mark = { left: 30, bottom: 190, right: 280, top: 222 };

  const exported = await withSession(bytes, async session => {
    await session.addRedactions(0, [mark]);
    return session.export();
  });
  assert.equal(exported.appliedRedactions, 1);
  assert.equal(exported.redactionReport.rasterizedPages, 0);
  assert.match(await pageChars(exported.bytes), /Kept line/u);
  assert.doesNotMatch(await pageChars(exported.bytes), /SPOTSECRET/u);
  const before = await renderPage(bytes, 0, 1);
  const after = await renderPage(exported.bytes, 0, 1);
  const difference = pixelDifference(before, after, { except: [mark], margin: 3, pageHeight: 300, threshold: 40 });
  assert.ok(difference.share < 0.01, `outside the mark the page looks the same: ${difference.text}`);
  // The spot area keeps its red, the mark is black.
  const pixel = (image, x, y) => [...image.pixels.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
  const [blue, green, red] = pixel(after, 290, 300 - 70);
  assert.ok(red > 180 && green < 80 && blue < 80, `spot area is red, got ${[red, green, blue]}`);
  assert.deepEqual(pixel(after, 150, 300 - 206).map(value => value < 40), [true, true, true]);
});

test('native redaction removes text in a nested Form and retains unredacted text', async () => {
  // The native redactor composes Form matrices in the wrong order from the
  // second nesting level on; the text check then refused the whole Save.
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 300]);
  const inner = pdf.context.register(pdf.context.stream('BT /F1 14 Tf 10 20 Td (Deep DEEPSECRET line) Tj ET', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 60], Matrix: [1, 0, 0, 1, 15, 5],
    Resources: { Font: { F1: font.ref } },
  }));
  const outer = pdf.context.register(pdf.context.stream('q 1 0 0 1 5 5 cm /Inner Do Q', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 340, 80], Matrix: [1, 0, 0, 1, 20, 160],
    Resources: { XObject: { Inner: inner } },
  }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Outer: outer }, Font: { F1: font.ref } }));
  page.node.addContentStream(pdf.context.register(pdf.context.stream('/Outer Do BT /F1 14 Tf 40 60 Td (Kept line) Tj ET')));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  const mark = { left: 30, bottom: 180, right: 300, top: 215 };

  const exported = await withSession(bytes, async session => {
    await session.addRedactions(0, [mark]);
    return session.export();
  });
  assert.equal(exported.appliedRedactions, 1);
  assert.equal(exported.redactionReport.rasterizedPages, 0);
  const text = await decodedPdfText(exported.bytes);
  assert.equal(text.includes('DEEPSECRET'), false);
  assert.match(await pageChars(exported.bytes), /Kept line/u);
  const after = await renderPage(exported.bytes, 0, 1);
  const pixel = (x, y) => [...after.pixels.subarray((y * after.width + x) * 4, (y * after.width + x) * 4 + 3)];
  assert.deepEqual(pixel(150, 300 - 197).map(value => value < 40), [true, true, true], 'the mark is black');
});

for (const how of ['not drawn, over the picture', 'drawn, under the picture', 'drawn, under a picture of two strips in a form']) {
  test(`a word of a scan (its text ${how}), the line above reaches into it by a third: nothing of the word is left in the picture`, async () => {
    const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
    // One pixel per point: 40 where the word is, 120 where the line above it is.
    const pixels = new Uint8Array(400 * 300).fill(255);
    const paint = (value, [left, bottom, right, top]) => { for (let y = 300 - top; y < 300 - bottom; y += 1) pixels.fill(value, y * 400 + left, y * 400 + right); };
    paint(120, [62, 160, 200, 173]);
    paint(40, [63, 147, 58 + Math.floor(font.widthOfTextAtSize('Beispiel', 20)), 164]);
    const strip = (top, bottom) => pdf.context.register(pdf.context.flateStream(pixels.slice((300 - top) * 400, (300 - bottom) * 400),
      { Type: 'XObject', Subtype: 'Image', Width: 400, Height: top - bottom, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    const scan = how.endsWith('form')
      // The cut goes through the word. The form is drawn at half its size and doubled by the page.
      ? { cm: [2, 0, 0, 2, 0, 0], object: pdf.context.register(pdf.context.flateStream('q 200 0 0 72.5 0 77.5 cm /A Do Q q 200 0 0 77.5 0 0 cm /B Do Q',
        { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 150], Resources: { XObject: { A: strip(300, 155), B: strip(155, 0) } } })) }
      : { cm: [400, 0, 0, 300, 0, 0], object: strip(300, 0) };
    page.node.setXObject(PDFName.of('Scan'), scan.object);
    const drawScan = () => page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...scan.cm), drawObject('Scan'), popGraphicsState());
    const over = how.startsWith('not drawn');
    if (over) {
      drawScan();
      page.pushOperators(PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.Invisible));
    }
    page.drawText('gggggggggggg', { x: 60, y: 163, size: 20, font });
    page.drawText('Beispiel', { x: 60, y: 150, size: 20, font });
    if (!over) drawScan();
    const exported = await withSession(await pdf.save({ useObjectStreams: false }), async session => {
      const glyphs = glyphsFromTextGlyphResult(await session.request('pageTextGlyphs', { pageIndex: 0 }));
      assert.equal(glyphs.filter(glyph => glyph.hasBox && !glyph.generated).every(glyph => glyph.pictured), true);
      const [{ rects }] = findGlyphTextMatches(glyphs, 'Beispiel');
      await session.addRedactions(0, rects);
      return session.export();
    });
    const saved = await PDFDocument.load(exported.bytes);
    const pictures = saved.context.enumerateIndirectObjects().map(([, object]) => object)
      .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')).map(object => decodePDFRawStream(object).decode());
    assert.ok(pictures.some(left => left.includes(120)), 'the rest of the scan is there');
    // Every copy of the picture the file holds, drawn or not.
    assert.deepEqual(pictures.map(left => left.filter(value => value === 40).length), pictures.map(() => 0));
    assert.equal((await pageChars(exported.bytes)).includes('Beispiel'), false);
  });
}

test('text beside a picture is not taken for text of a scan', async () => {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
  page.node.setXObject(PDFName.of('Photo'), pdf.context.register(pdf.context.flateStream(new Uint8Array(100), { Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })));
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(100, 0, 0, 100, 200, 100), drawObject('Photo'), popGraphicsState());
  page.drawText('Beside', { x: 60, y: 150, size: 20, font });
  page.drawText('Caption', { x: 210, y: 150, size: 20, font });
  const glyphs = await withSession(await pdf.save(), async session => glyphsFromTextGlyphResult(await session.request('pageTextGlyphs', { pageIndex: 0 })));
  assert.equal(glyphs.filter(glyph => glyph.pictured).map(glyph => glyph.char).join(''), 'Caption');
});

function textObjectsOf(inspection) {
  return (inspection.objects || []).filter(object => (object.kind ?? object.type) === 1 || object.kind === 'text');
}

async function pageChars(bytes, pageIndex = 0) {
  const glyphs = await withSession(new Uint8Array(bytes), session => session.request('pageTextGlyphs', { pageIndex }));
  return [...glyphs.codes].map(code => String.fromCodePoint(code || 32)).join('');
}

async function redactSecretLine(rectFromBounds) {
  const bytes = await noBoxFontFixture();
  return withSession(bytes, async session => {
    const line = textObjectsOf(await session.inspect(0)).find(object => String(object.text).includes('SECRETWORD'));
    assert.ok(line, 'the fixture line is inspectable');
    await session.addRedactions(0, [rectFromBounds(line.bounds)]);
    return session.export();
  });
}

test('a mark whose edges lie on the glyph origins removes glyphs without font boxes', async () => {
  // Snapped marks and object bounds start exactly at the first origin and the
  // baseline, where a zero-area glyph box does not count as intersecting.
  const exported = await redactSecretLine(bounds => ({ ...bounds, top: bounds.bottom + 12 }));
  const chars = await pageChars(exported.bytes);
  assert.equal(/[SECRTWD]{2}/u.test(chars.replace('KEEPWORD', '')), false, chars);
  assert.ok(chars.includes('KEEPWORD'), chars);
});

test('a mark without area is applied instead of failing the Save', async () => {
  // The object bounds of such a line have no height (corpus files
  // pdfjs/issue3521.pdf and pdfjs/sci-notation.pdf failed Save with
  // "PDFium could not apply redaction 1 on page 1").
  const exported = await redactSecretLine(bounds => {
    assert.equal(bounds.top, bounds.bottom, 'the fixture reproduces a mark without height');
    return { ...bounds };
  });
  assert.equal(exported.appliedRedactions, 1);
  const chars = await pageChars(exported.bytes);
  assert.equal(/[SECRTWD]{2}/u.test(chars.replace('KEEPWORD', '')), false, chars);
  assert.ok(chars.includes('KEEPWORD'), chars);
});

test('the export reports nothing to do for a document without marks', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  const bytes = new Uint8Array(await pdf.save());
  const exported = await withSession(bytes, session => session.export());
  assert.equal(exported.appliedRedactions, 0);
  assert.equal(exported.redactionReport, undefined);
});

test('only an unbroken word in the same narrow frame joins across lines for Find and redact', async () => {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 400]);
  // The same layout, but only the first frame spells a single word. The last has stale metadata.
  const frame = (name, x, text) => {
    const form = pdf.context.flateStream('BT /F 16 Tf 0 60 Td (Pr) Tj 0 -22 Td (ob) Tj 0 -22 Td (e) Tj ET',
      { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 23, 85], Resources: { Font: { F: font.ref } } });
    page.node.setXObject(PDFName.of(name), pdf.context.register(form));
    const mark = text ? `/FWTextFrame BMC /FWTextFrameV1BoundsAlpha0 << /Text (${text}) >> BDC` : '';
    page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
      `q 1 0 0 1 ${x} 200 cm ${mark} /${name} Do ${text ? 'EMC EMC' : ''} Q\n`)));
  };
  frame('Words', 110, 'Pr ob e');
  frame('Plain', 190, '');
  frame('Stale', 270, 'Other');
  const saved = await withSession(await pdf.save(), async session => {
    await session.transaction([{ commandId: 'narrow', type: 'object.insert', targetId: 'word', payload: {
      pageIndex: 0, bounds: { left: 30, right: 51, bottom: 200, top: 285 }, kind: 'text', text: 'Probe', fontName: 'Helvetica',
      fontSize: 16, fillColor: { r: 17, g: 17, b: 17, a: 255 }, textBlock: true,
      block: { width: 21, height: 85, fontSize: 16, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' },
    } }]);
    const glyphs = glyphsFromTextGlyphResult(await session.request('pageTextGlyphs', { pageIndex: 0 }));
    const found = findGlyphTextMatches(glyphs, 'Probe', { wholeWord: true });
    assert.equal(found.length, 1, JSON.stringify(glyphs.map(g => g.char).join('')));
    assert.equal(found[0].rects.length, 3);
    assert.ok(found[0].rects.every(rect => rect.left >= 28 && rect.right < 60));
    const index = buildPageSearchIndex(pdfiumPageSearchItems(await session.request('extractPageText', { pageIndex: 0 })));
    assert.equal(findSearchMatches(index, 'probe').length, 1, index.text);
    await session.addRedactions(0, found[0].rects);
    return session.export();
  });
  const clean = await PDFDocument.load(saved.bytes);
  await removeRedactedRemainsFromPdf(PDFLib, clean, saved.redactionReport.pages);
  const bytes = await clean.save({ useObjectStreams: false });
  assert.equal((await pageChars(bytes)).replace(/\s/gu, ''), 'Probe'.repeat(3));
  assert.equal(holdsWord(await decodedPdfText(bytes), 'Probe'), false, 'no copy in the frame metadata');
});
