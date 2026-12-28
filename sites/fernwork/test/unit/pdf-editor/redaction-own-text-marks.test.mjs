import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

// Click test of 27 December: the text of an own text box was redacted, and the unpacked file still had it. The editor writes the whole text of a box and of
// an edited line once more into marks at the object, to write it anew later (interne Notiz redacted-content-left-in-the-file).

const WORD = 'GEHEIMWORT', LINE = `Vorne ${WORD} hinten`, KEPT = 'Bleibt BEARBEITBAR stehen';

async function runtime(t) {
  serveBundledFontsToWorker(t);
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), filename = fileURLToPath(url);
  const bundle = await build({
    stdin: { contents: `${await readFile(url, 'utf8')}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, inspectSessionPage, putSessionResource, applySessionTransaction, saveDocument, prepareComplexFrameValidation, exportDocumentWithAppliedRedactions, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return instance.exports;
}

async function lines() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(LINE, { x: 40, y: 200, size: 16, font });
  page.drawText(KEPT, { x: 40, y: 80, size: 16, font });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

const paragraph = { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null };
function withBoldWord(text) {
  const face = (name, weight) => ({ resourceId: `base14:${name}`, kind: 'base14', family: 'Helvetica', weight, style: 'normal' });
  const regular = face('Helvetica', '400'), bold = face('Helvetica-Bold', '700');
  const style = { ...regular, fontSize: 16, color: '#000000ff' }, strong = { ...bold, fontSize: 16, color: '#000000ff' };
  return { version: 1, ...createRichTextDocument({ text, fontResources: [regular, bold], defaultCharacterStyle: style, defaultParagraphStyle: paragraph,
    runs: [{ start: 0, end: 6, style }, { start: 6, end: 12, style: strong }, { start: 12, end: text.length, style }] }) };
}
const block = { width: 300, height: 24, fontSize: 16, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
const KINDS = {
  'a plain box': text => ({ type: 'text-block.replace', payload: { sourceText: text, text, block } }),
  'a box with a bold word': text => ({ type: 'text-block.replace', payload: { sourceText: text, text, richTextDocument: withBoldWord(text), block } }),
  'a line edited in an embedded font': (text, hash) => ({ type: 'text.replace', payload: { text, fontResourceHash: hash, fontResourceHashes: [hash], fontOverride: true } }),
};

/** Every object of the file unpacked, as letters. */
async function unpacked(bytes) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.context.enumerateIndirectObjects().map(([, object]) => {
    if (!(object instanceof PDFRawStream)) return String(object);
    let content = '';
    try { content = Buffer.from(decodePDFRawStream(object).decode()).toString('latin1'); } catch { /* a picture */ }
    return `${object.dict}\n${content}`;
  }).join('\n');
}
const holds = (text, word) => {
  const wide = Buffer.from(word, 'utf16le').swap16(), low = text.toLowerCase();
  return text.includes(word) || text.includes(wide.toString('latin1')) || low.includes(wide.toString('hex')) || low.includes(Buffer.from(word).toString('hex'));
};

for (const [kind, command] of Object.entries(KINDS)) {
  test(`${kind}: redacted, its words are nowhere in the file, fresh and opened again, as a whole and one word of it`, async t => {
    const api = await runtime(t);
    await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
    const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
    pdfium.PDFiumExt_Init();
    const fontBytes = new Uint8Array(await readFile(new URL('../../../../../packages/pdf-editor/assets/fallback-fonts/latin/NotoSans-Regular.ttf', import.meta.url)));
    const hash = createHash('sha256').update(fontBytes).digest('hex');
    let serial = 0;
    const open = async bytes => {
      const session = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: `own-marks-${serial += 1}`, warmFidelityBaseline: false } });
      await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', fallback: true, bytes: fontBytes });
      session.defaultFontResourceHashes = Object.freeze([hash]);
      return session;
    };
    const run = (session, commands) => api.applySessionTransaction(pdfium, session, { transactionId: `t${serial += 1}`, revision: session.revision, payload: { commands } });
    const edited = await open(await lines());
    for (const text of [LINE, KEPT]) {
      const source = api.inspectSessionPage(pdfium, edited, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested && object.text.trim() === text);
      const { type, payload } = command(text, hash);
      await run(edited, [{ commandId: `edit-${serial += 1}`, type, targetId: source.stableId, payload: { pageIndex: 0, semanticSourceId: text, ...payload } }]);
    }
    const stored = api.saveDocument(pdfium, edited.documentHandle).slice();
    assert.ok(holds(await unpacked(stored), WORD), 'the file to start with tells the words');
    const reopened = await open(stored);
    await api.prepareComplexFrameValidation(pdfium, reopened, 0);
    for (const session of [edited, reopened]) {
      const before = api.saveDocument(pdfium, session.documentHandle).slice();
      for (const [left, right] of [[30, 390], [90, 190]]) {
        const marked = await open(before.slice());
        await run(marked, [{ commandId: `mark-${serial += 1}`, type: 'annotation.set', targetId: `mark-${serial}`,
          payload: { pageIndex: 0, subtypeName: 'redact', bounds: { left, bottom: 192, right, top: 218 }, opacity: 1, fillColor: '#000000', strokeColor: '#000000', fillEnabled: true, strokeEnabled: true, borderWidth: 0 } }]);
        const { bytes, appliedRedactions } = await api.exportDocumentWithAppliedRedactions(pdfium, marked.documentHandle);
        assert.equal(appliedRedactions, 1);
        assert.equal(holds(await unpacked(bytes), WORD), false, `${session === edited ? 'fresh' : 'opened again'}, mark from ${left}`);
        // The box beside it is still a box, with its whole text.
        const after = await open(bytes.slice());
        await api.prepareComplexFrameValidation(pdfium, after, 0);
        const frames = api.inspectSessionPage(pdfium, after, { pageIndex: 0 }).objects.filter(object => object.textFrame && !object.nested);
        assert.deepEqual(frames.map(frame => frame.text), [KEPT]);
        for (const done of [marked, after]) api.closeEngineSession(pdfium, done);
      }
    }
    for (const done of [edited, reopened]) api.closeEngineSession(pdfium, done);
  });
}
