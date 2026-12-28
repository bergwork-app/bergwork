import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

// A non-embedded Helvetica label (pdf-lib StandardFonts.Helvetica, WinAnsiEncoding) and a letter outside WinAnsi
// (α, Ж, ő): PDFium's FPDFText_SetText wrote code 0xFF for it, so the page showed "Zweite Zeile Welt ÿ" and the next
// edit of the label was refused ("The bound PDF text does not match the selected semantic text."). The source font
// now refuses such a text like a subset without the glyph, and the commit's retry with the bundled twin
// (commitQueuedTextEdit: Liberation Sans for Helvetica) writes it; every WinAnsi character still edits in place.

async function workerRuntime(t) {
  serveBundledFontsToWorker(t);
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, initializeComplexTextShaper, ensureDefaultFontResources, openEngineSession, closeEngineSession, inspectSessionPage, putSessionResource, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename,
    },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  const api = module.exports;
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
  return { api, pdfium };
}

async function lightPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([842, 595]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 80, y: 480, size: 24, font, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 80, y: 420, size: 24, font, color: rgb(0, 0, 0) });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

let havePdftotext = true;
try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { havePdftotext = false; }

function extractedText(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'fw-base14-encoding-'));
  try {
    writeFileSync(join(dir, 'in.pdf'), bytes);
    execFileSync('pdftotext', ['-enc', 'UTF-8', join(dir, 'in.pdf'), join(dir, 'out.txt')]);
    return readFileSync(join(dir, 'out.txt'), 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The page's text-show operands that a non-embedded font writes as one byte per character. */
async function shownBytes(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = document.getPage(0);
  const contents = page.node.Contents();
  const refs = contents?.asArray ? contents.asArray() : [contents];
  const content = refs.map(ref => {
    const stream = document.context.lookup(ref);
    const raw = stream instanceof PDFRawStream ? stream.contents : stream.getContents?.();
    const filter = String(stream.dict.get(PDFName.of('Filter')) || '');
    return (filter.includes('FlateDecode') ? inflateSync(Buffer.from(raw)) : Buffer.from(raw)).toString('latin1');
  }).join('\n');
  return [...content.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/gu)].map(match => match[1].toUpperCase());
}

const texts = (api, pdfium, session) => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
  .filter(object => (object.typeName === 'text' || object.textFrame) && !object.nested && object.text);

function replace(api, pdfium, session, id, targetId, revision, payload) {
  return api.applySessionTransaction(pdfium, session, {
    transactionId: id, revision,
    payload: { commands: [{ commandId: id, type: 'text.replace', targetId, payload: { pageIndex: 0, ...payload } }] },
  });
}

for (const letter of ['α', 'Ж', 'ő']) {
  test(`a Helvetica label takes "${letter}" through the font twin, not as "ÿ", and edits again`, async t => {
    const { api, pdfium } = await workerRuntime(t);
    const source = await lightPdf();
    const session = api.openEngineSession(pdfium, {
      payload: { bytes: source, requestedSessionId: `base14-encoding-${letter}`, warmFidelityBaseline: false },
    });
    t.after(() => api.closeEngineSession(pdfium, session));
    const label = texts(api, pdfium, session).find(object => object.text === 'Zweite Zeile Welt');
    assert.ok(label);
    const typed = `Zweite Zeile Welt ${letter}`;

    // The source font cannot encode the letter: a clear refusal that names it, and nothing changed.
    await assert.rejects(
      replace(api, pdfium, session, 'plain', label.stableId, 0,
        { sourceText: label.text, text: typed, fontOverride: false, fontSizeOverride: false }),
      error => {
        assert.equal(error.details?.code, 'text-replace-exact-font-required', error.message);
        assert.equal(error.details.fontName, 'Helvetica');
        assert.equal(error.details.requiresExplicitFontChoice, true);
        assert.deepEqual(error.details.missingCharacters, [letter]);
        assert.match(error.message, new RegExp(`The Helvetica font of this text has no glyph for “${letter}”`, 'u'));
        return true;
      },
    );
    assert.equal(session.revision, 0);
    assert.deepEqual(texts(api, pdfium, session).map(object => object.text), ['Erste Zeile Hallo', 'Zweite Zeile Welt']);
    assert.equal((await shownBytes(api.saveDocument(pdfium, session.documentHandle))).some(hex => hex.endsWith('FF')), false);

    // The shell's retry (commitQueuedTextEdit): the bundled twin of Helvetica, Liberation Sans.
    const twin = new Uint8Array(await readFile(new URL(
      '../../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', import.meta.url)));
    const hash = createHash('sha256').update(twin).digest('hex');
    await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', family: 'Liberation Sans', bytes: twin });
    await api.ensureDefaultFontResources(pdfium, session);
    const retried = await replace(api, pdfium, session, 'twin', label.stableId, 0, {
      sourceText: label.text, text: typed, fontOverride: true, fontSizeOverride: false,
      fontResourceHash: hash, fontResourceHashes: [hash], embeddedFontFamily: 'Liberation Sans',
      fontFamily: 'Liberation Sans', fontWeight: '400', fontStyle: 'normal', preserveSourceAppearance: false,
    });
    assert.equal(retried.committedRevision, 1);
    const edited = texts(api, pdfium, session).find(object => object.text.startsWith('Zweite'));
    assert.equal(edited?.text, typed);
    let saved = api.saveDocument(pdfium, session.documentHandle);
    assert.equal((await shownBytes(saved)).some(hex => hex === '5A7765697465205A65696C652057656C7420FF'), false);
    if (havePdftotext) {
      const extracted = extractedText(saved);
      assert.ok(extracted.includes(typed), extracted);
      assert.equal(extracted.includes('ÿ'), false, extracted);
    }

    // The next edit of the same label is taken (before the fix: semantic-target-text-mismatch).
    const again = await replace(api, pdfium, session, 'again', edited.stableId, 1, {
      sourceText: typed, text: `${typed} β`, fontOverride: false, fontSizeOverride: false,
    });
    assert.equal(again.committedRevision, 2);
    assert.equal(texts(api, pdfium, session).find(object => object.text.startsWith('Zweite'))?.text, `${typed} β`);
    saved = api.saveDocument(pdfium, session.documentHandle);
    if (havePdftotext) {
      const extracted = extractedText(saved);
      assert.ok(extracted.includes(`${typed} β`), extracted);
      assert.equal(extracted.includes('ÿ'), false, extracted);
    }
  });
}

test('a Helvetica label turned into a text frame refuses "α" in Base14 and takes it through the font twin', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: await lightPdf(), requestedSessionId: 'base14-encoding-frame', warmFidelityBaseline: false },
  });
  t.after(() => api.closeEngineSession(pdfium, session));
  const label = texts(api, pdfium, session).find(object => object.text === 'Zweite Zeile Welt');
  const typed = 'Zweite Zeile Welt α';
  const frame = (id, extra = {}) => api.applySessionTransaction(pdfium, session, {
    transactionId: id, revision: 0,
    payload: { commands: [{ commandId: id, type: 'text-block.replace', targetId: label.stableId, payload: {
      pageIndex: 0, sourceText: label.text, text: typed, textBlock: true,
      block: { width: 400, height: 40, fontSize: label.fontSize, lineHeight: 1.2, align: 'left', verticalAlign: 'top',
        overflow: 'visible' },
      ...extra,
    } }] },
  });
  await assert.rejects(frame('frame-plain'), error => {
    assert.equal(error.details?.code, 'text-reflow-exact-font-required', error.message);
    assert.equal(error.details.requiresExplicitFontChoice, true);
    assert.deepEqual(error.details.missingCharacters, ['α']);
    return true;
  });
  assert.equal(session.revision, 0);
  assert.deepEqual(texts(api, pdfium, session).map(object => object.text), ['Erste Zeile Hallo', 'Zweite Zeile Welt']);

  const twin = new Uint8Array(await readFile(new URL(
    '../../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', import.meta.url)));
  const hash = createHash('sha256').update(twin).digest('hex');
  await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', family: 'Liberation Sans', bytes: twin });
  await api.ensureDefaultFontResources(pdfium, session);
  const retried = await frame('frame-twin', { fontOverride: true, fontResourceHash: hash, fontResourceHashes: [hash],
    embeddedFontFamily: 'Liberation Sans', fontFamily: 'Liberation Sans', preserveSourceAppearance: false });
  assert.equal(retried.committedRevision, 1);
  const saved = api.saveDocument(pdfium, session.documentHandle);
  if (havePdftotext) {
    const extracted = extractedText(saved);
    assert.ok(extracted.includes(typed), extracted);
    assert.equal(extracted.includes('ÿ'), false, extracted);
  }
});

test('every WinAnsi character is typed into a Helvetica label in its own font', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: await lightPdf(), requestedSessionId: 'base14-encoding-winansi', warmFidelityBaseline: false },
  });
  t.after(() => api.closeEngineSession(pdfium, session));
  const label = texts(api, pdfium, session).find(object => object.text === 'Zweite Zeile Welt');
  // Printable ASCII, Latin-1 (without NBSP and soft hyphen, which WinAnsi maps to space and hyphen) and 0x80–0x9F.
  const winAnsi = [
    ...Array.from({ length: 0x7f - 0x21 }, (_, index) => String.fromCodePoint(0x21 + index)),
    ...Array.from({ length: 0x100 - 0xa1 }, (_, index) => String.fromCodePoint(0xa1 + index)).filter(c => c !== '­'),
    ...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ',
  ].join('');
  const typed = `Zweite Zeile Welt ${winAnsi}`;
  const result = await replace(api, pdfium, session, 'winansi', label.stableId, 0,
    { sourceText: label.text, text: typed, fontOverride: false, fontSizeOverride: false });
  assert.equal(result.effects[0].fontPolicy, 'line-fonts-kept');
  assert.equal(texts(api, pdfium, session).find(object => object.stableId === label.stableId)?.text, typed);
});
