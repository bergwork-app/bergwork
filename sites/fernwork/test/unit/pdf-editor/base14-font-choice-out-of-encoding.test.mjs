import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { charactersOutsideWinAnsi } from '../../../../../packages/pdf-editor/src/pdf-editor/text/base14-range-encoding.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

// A line in an embedded CID font with "α" (test/fixtures/generate-greek-cid-font-fixture.py) and a standard face
// chosen from the font menu (text.replace, fontOverride, fontKey, no font resource): the Base14 writer wrote α as
// code 0xFF ("ÿ"). Now the preflight refuses it with the letter named, and the shell's retry with the bundled twin
// (commitQueuedTextEdit: Liberation Serif for Times) writes it. A WinAnsi text still takes the standard face.

const TEXT = 'Zweite Zeile Welt α';

async function workerRuntime(t) {
  serveBundledFontsToWorker(t);
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const bundle = await build({
    stdin: {
      contents: `${await readFile(url, 'utf8')}\nexport { init, initializeComplexTextShaper, ensureDefaultFontResources, openEngineSession, closeEngineSession, inspectSessionPage, putSessionResource, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`,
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

const fixture = () => new Uint8Array(Buffer.from(
  readFileSync(new URL('../../fixtures/pdf-greek-cid-font.pdf.base64', import.meta.url), 'utf8'), 'base64'));

let havePdftotext = true;
try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { havePdftotext = false; }

function extractedText(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'fw-base14-choice-'));
  try {
    writeFileSync(join(dir, 'in.pdf'), bytes);
    execFileSync('pdftotext', ['-enc', 'UTF-8', join(dir, 'in.pdf'), join(dir, 'out.txt')]);
    return readFileSync(join(dir, 'out.txt'), 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const texts = (api, pdfium, session) => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
  .filter(object => (object.typeName === 'text' || object.textFrame) && !object.nested && object.text);

// The shell's command for a standard face from the font menu (captured from the inspector, 2026-11-27).
const menuChoice = (target, text, fontKey, extra = {}) => ({
  commandId: `choose-${fontKey}`, type: 'text.replace', targetId: target.stableId,
  payload: { pageIndex: 0, sourceText: target.text, text, fontKey, fontOverride: true, fontSizeOverride: false,
    fontWeight: '400', fontStyle: 'normal', pdfFontName: 'FWGRKS+GreekSans', sourceFontName: 'FWGRKS+GreekSans',
    complexText: false, textBlock: false, textFrame: false, ...extra },
});

test('charactersOutsideWinAnsi names the letters a standard face cannot encode', () => {
  assert.deepEqual(charactersOutsideWinAnsi('Zweite Zeile Welt α € Œ ÿ ™ Ж ő ‘x’'), ['α', 'Ж', 'ő']);
  assert.deepEqual(charactersOutsideWinAnsi('Grüße, 12,50 € – „gut“'), []);
});

test('Times chosen for a CID line with "α" is refused in Base14 and written with the font twin', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: fixture(), requestedSessionId: 'base14-choice-times', warmFidelityBaseline: false },
  });
  t.after(() => api.closeEngineSession(pdfium, session));
  const line = texts(api, pdfium, session).find(object => object.text === TEXT);
  assert.ok(line, JSON.stringify(texts(api, pdfium, session).map(object => object.text)));

  await assert.rejects(api.applySessionTransaction(pdfium, session, {
    transactionId: 'menu-times', revision: 0, payload: { commands: [menuChoice(line, TEXT, 'times')] },
  }), error => {
    assert.equal(error.details?.code, 'text-replace-exact-font-required', error.message);
    assert.equal(error.details.fontName, 'Times-Roman');
    assert.equal(error.details.requiresExplicitFontChoice, true);
    assert.deepEqual(error.details.missingCharacters, ['α']);
    assert.match(error.message, /The standard Times-Roman font has no glyph for “α”/u);
    return true;
  });
  assert.equal(session.revision, 0);
  assert.deepEqual(texts(api, pdfium, session).map(object => object.text), ['Erste Zeile Hallo', TEXT]);
  if (havePdftotext) assert.equal(extractedText(api.saveDocument(pdfium, session.documentHandle)).includes('ÿ'), false);

  // The shell's retry (commitQueuedTextEdit): the bundled twin of Times, Liberation Serif.
  const twin = new Uint8Array(await readFile(new URL(
    '../../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSerif-Regular.ttf', import.meta.url)));
  const hash = createHash('sha256').update(twin).digest('hex');
  await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', family: 'Liberation Serif', bytes: twin });
  await api.ensureDefaultFontResources(pdfium, session);
  const retried = await api.applySessionTransaction(pdfium, session, {
    transactionId: 'menu-times-twin', revision: 0, payload: { commands: [menuChoice(line, TEXT, 'times', {
      fontResourceHash: hash, fontResourceHashes: [hash], embeddedFontFamily: 'Liberation Serif',
      fontFamily: 'Liberation Serif', preserveSourceAppearance: false,
    })] },
  });
  assert.equal(retried.committedRevision, 1);
  assert.ok(texts(api, pdfium, session).some(object => object.text === TEXT));
  if (havePdftotext) {
    const extracted = extractedText(api.saveDocument(pdfium, session.documentHandle));
    assert.ok(extracted.includes(TEXT), extracted);
    assert.equal(extracted.includes('ÿ'), false, extracted);
  }
});

test('Courier chosen for a WinAnsi text still takes the standard face', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: fixture(), requestedSessionId: 'base14-choice-winansi', warmFidelityBaseline: false },
  });
  t.after(() => api.closeEngineSession(pdfium, session));
  const line = texts(api, pdfium, session).find(object => object.text === 'Erste Zeile Hallo');
  const result = await api.applySessionTransaction(pdfium, session, {
    transactionId: 'menu-courier', revision: 0,
    payload: { commands: [menuChoice(line, 'Erste Zeile Hallo €', 'courier')] },
  });
  assert.equal(result.committedRevision, 1);
  assert.equal(result.effects[0].fontPolicy, 'standard-font-fallback');
  assert.ok(texts(api, pdfium, session).some(object => object.text === 'Erste Zeile Hallo €'));
});
