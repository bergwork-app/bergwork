import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import {
  initializeComplexTextShaper,
  shapeComplexText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';

// Regressions for the second corpus-suite round on text that the save checks
// did not find (interne Notiz 2026-10-26-corpus-r2-text).

const fallbackFont = name => readFile(new URL(`../../../tools/vendor/pdf-tools/fallback-fonts/${name}`, import.meta.url))
  .then(bytes => new Uint8Array(bytes));

test('RTL runs are placed in HarfBuzz visual order, so the first logical letter is rightmost', async () => {
  await initializeComplexTextShaper();
  const hebrew = await fallbackFont('NotoSansHebrew-Regular.ttf');
  const shaped = shapeComplexText({ text: 'שלום', fontResources: [{ bytes: hebrew }], fontSize: 20 });
  const byCluster = [...shaped.glyphs].sort((left, right) => left.cluster - right.cluster);
  assert.deepEqual(byCluster.map(glyph => glyph.unicode).join(''), 'שלום');
  for (let index = 1; index < byCluster.length; index += 1) {
    assert.ok(byCluster[index].x < byCluster[index - 1].x,
      `logical letter ${index} must paint left of letter ${index - 1} (${byCluster[index].x} vs ${byCluster[index - 1].x})`);
  }
  // The glyphs still tile the run from its origin without gaps or overlap.
  const visual = [...shaped.glyphs].sort((left, right) => left.x - right.x);
  assert.ok(Math.abs(visual[0].x) < 1e-6);
  for (let index = 1; index < visual.length; index += 1) {
    assert.ok(Math.abs(visual[index].x - (visual[index - 1].x + visual[index - 1].advance)) < 1e-6);
  }
  assert.ok(Math.abs(shaped.width - visual.reduce((sum, glyph) => sum + glyph.advance, 0)) < 1e-6);

  // A mixed line keeps its LTR words readable left to right.
  const latin = await fallbackFont('NotoSans-Regular.ttf');
  const mixed = shapeComplexText({ text: 'abc שלום', fontResources: [{ bytes: latin }, { bytes: hebrew }], fontSize: 20 });
  const x = cluster => mixed.glyphs.find(glyph => glyph.cluster === cluster).x;
  assert.ok(x(0) < x(1) && x(1) < x(2), 'Latin letters advance to the right');
  assert.ok(x(4) > x(7), 'Hebrew letters advance to the left');
});

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction',
    'inspectSessionPage', 'putSessionResource', 'fidelityBaselineYieldChannel', 'saveDocument'];
  const bundle = await build({ stdin: { contents: `${source}\nexport { ${exported.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  t.after(() => {
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  });
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

function pageText(pdfium, documentHandle) {
  const page = pdfium.FPDF_LoadPage(documentHandle, 0);
  const textPage = pdfium.FPDFText_LoadPage(page);
  try {
    let text = '';
    const count = Number(pdfium.FPDFText_CountChars(textPage));
    for (let index = 0; index < count; index += 1) text += String.fromCodePoint(Number(pdfium.FPDFText_GetUnicode(textPage, index)));
    return text;
  } finally {
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);
  }
}

function popplerText(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'fw-rtl-'));
  try {
    const file = join(dir, 'edited.pdf');
    writeFileSync(file, bytes);
    return execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a Hebrew text edit paints and extracts in logical order (PDFium and poppler)', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([400, 200]).drawText('Hello world', { x: 60, y: 100, size: 20, font });
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: new Uint8Array(await pdf.save({ useObjectStreams: false })), requestedSessionId: 'rtl-edit', warmFidelityBaseline: false,
  } });
  try {
    const hashes = [];
    for (const name of ['NotoSans-Regular.ttf', 'NotoSansHebrew-Regular.ttf']) {
      const bytes = await fallbackFont(name);
      const hash = createHash('sha256').update(bytes).digest('hex');
      await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', fallback: true, bytes });
      hashes.push(hash);
    }
    session.defaultFontResourceHashes = Object.freeze(hashes);
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    const replacement = 'שלום עולם';
    await api.applySessionTransaction(pdfium, session, { transactionId: 'rtl', revision: 0,
      payload: { commands: [{ commandId: 'rtl', type: 'text.replace', targetId: source.stableId,
        payload: { text: replacement, language: 'he' } }] } });
    const extracted = pageText(pdfium, session.documentHandle).replace(/\s+/gu, ' ');
    // Before the fix every word was mirrored: "םולש".
    assert.match(extracted, /שלום/u, `PDFium reads ${JSON.stringify(extracted)}`);
    assert.match(extracted, /עולם/u, `PDFium reads ${JSON.stringify(extracted)}`);
    const poppler = popplerText(api.saveDocument(pdfium, session.documentHandle));
    if (poppler != null) {
      assert.match(poppler, /שלום/u, `poppler reads ${JSON.stringify(poppler)}`);
      assert.match(poppler, /עולם/u, `poppler reads ${JSON.stringify(poppler)}`);
    }
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
