import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// A line set in another font is looked at once more before it is written (refuseLineThatDoesNotFit). In a presentation a Hebrew line
// is made of pieces, read in another order than they stand: a new font or a typed letter mixed up its words and turned the date
// 14.11.2013 into 4114411.41 (2026-12-25). Lines that are read as they stand go on as before, with numbers and Latin words in them.

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const filename = fileURLToPath(workerUrl);
const names = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage', 'putSessionResource', 'saveDocument',
  'refuseLineThatDoesNotFit', 'fidelityBaselineYieldChannel'];
const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { ${names.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
await api.initializeComplexTextShaper(() => import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href));
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
const face = new Uint8Array(await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', root)));
const hash = createHash('sha256').update(face).digest('hex');
const pdf = new Uint8Array(await readFile(new URL('../../fixtures/smoke/right-to-left-lines.pdf', import.meta.url)));

/** The line at this place of the page with `added` typed at its end, in another font. */
async function change(index, added) {
  const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(pdf), requestedSessionId: `r${index}${added}`, warmFidelityBaseline: false } });
  try {
    await api.putSessionResource(pdfium, session, { hash, kind: 'font', bytes: new Uint8Array(face), format: 'ttf' });
    const line = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines[index];
    let moved = null;
    const error = await api.applySessionTransaction(pdfium, session, { transactionId: 't', revision: session.revision, payload: { commands: [{ commandId: 'c', type: 'text.replace', targetId: line.stableId,
      payload: { text: line.text + added, sourceText: line.text, semanticText: true, pageIndex: 0, fontSize: 18, fontOverride: true, allowNaturalWidth: true, fontResourceHash: hash, fontResourceHashes: [hash] } }] } }).then(({ effects: [effect] }) => { moved = Math.abs(effect.afterBounds.left - effect.beforeBounds.left); return null; }, reason => reason);
    return { moved, text: line.text, pieces: line.members.length, message: error?.message || '', tainted: session.tainted === true };
  } finally { api.closeEngineSession(pdfium, session); }
}

for (const added of ['', 'א']) test(`right-to-left lines, ${added ? 'a letter typed' : 'another font'}: read as they stand they are written, else refused with nothing changed`, async () => {
  const results = [];
  for (let index = 0; index < 6; index += 1) results.push(await change(index, added));
  assert.deepEqual(results.map(({ text, message }) => [text, message ? 'refused' : 'written']), [
    ['שלום חשבון', 'written'], ['שלום 123', 'written'], ['שלום חשבון ABC', 'written'], ['שלום 14.11.2013 חשבון', 'written'],
    // It stands as "12 ABC", its text would be written as "ABC 12".
    ['חשבון ABC 12', 'refused'],
    // Two pieces, read from left to right.
    ['חשבון שלום', 'refused'],
  ]);
  assert.equal(results[5].pieces, 2);
  for (const { text, moved } of results.slice(0, 4)) assert.ok(moved < 3, `"${text}" stays in its place: ${moved}`);
  for (const { message, tainted } of results.slice(4)) {
    assert.match(message, /^This right-to-left line .* Nothing was changed\.$/u);
    assert.equal(tainted, false, 'the document can still be changed and saved');
  }
});

test('a line that would become two, or whose letters would stand on each other, is refused', () => {
  const glyphs = Array.from({ length: 10 }, (_, index) => ({ advance: 6, x: index * 6, unicode: 'a' }));
  const look = (shaped, options = {}) => () => api.refuseLineThatDoesNotFit({ glyphs, lineCount: 1, width: 60, ...shaped }, { text: 'aaaaaaaaaa', oneLine: true, source: null, ...options });
  assert.doesNotThrow(look({}));
  assert.doesNotThrow(look({ width: 48 }), 'a tight line');
  for (const shaped of [{ lineCount: 2 }, { width: 30 }]) assert.throws(look(shaped), error => /does not fit this line\. Nothing was changed/u.test(error.message) && error.nothingWritten === true);
  assert.doesNotThrow(look({ lineCount: 2 }, { text: 'aaaaa\naaaaa' }), 'a break that was typed');
  assert.doesNotThrow(look({ lineCount: 2 }, { oneLine: false }), 'a text block wraps');
});
