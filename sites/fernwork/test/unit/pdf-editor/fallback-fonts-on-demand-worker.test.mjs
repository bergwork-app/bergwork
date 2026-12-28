// The Chinese fallback font is 10.6 MB. It loaded with every text the editor shapes, a bold word was enough, and held up the
// picture and Save for 5 to 16 s on fernwork.net. The worker loads a fallback font for a character that needs it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

const root = new URL('../../../../../', import.meta.url);
const url = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const names = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'ensureDefaultFontResources',
  'fidelityBaselineYieldChannel'];
const bundle = await build({ stdin: { contents: `${await readFile(url, 'utf8')}\nexport { ${names.join(', ')} };`,
  resolveDir: path.dirname(url.pathname), sourcefile: url.pathname }, bundle: true, write: false, platform: 'node', format: 'cjs',
external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(url.href) }, logLevel: 'error' });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, url.pathname, path.dirname(url.pathname));
const api = instance.exports;
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
await api.initializeComplexTextShaper(() => import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href));
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
const pdf = new Uint8Array(await readFile(new URL('../../fixtures/text-edit/no-space-glyph.pdf', import.meta.url)));
const LATIN = 'Noto Sans';
const ALL = [LATIN, 'Noto Naskh Arabic', 'Noto Sans Hebrew', 'Noto Sans Devanagari', 'Noto Sans SC Regular'];

/** The families the session holds after each of `steps` (the commands of one transaction each). */
async function families(t, ...steps) {
  serveBundledFontsToWorker(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: pdf, requestedSessionId: t.name, warmFidelityBaseline: false } });
  t.after(() => api.closeEngineSession(pdfium, session));
  const out = [];
  for (const commands of steps) {
    const hashes = await api.ensureDefaultFontResources(pdfium, session, typeof commands === 'function' ? commands(session) : commands);
    assert.deepEqual(hashes, session.defaultFontResourceHashes);
    out.push(hashes.map(hash => session.resources.get(hash).family));
  }
  return out;
}
/** A font the session holds, as one chosen from the list. */
const hold = session => { const hash = 'b'.repeat(64); session.resources.set(hash, { hash, kind: 'font', family: 'Montserrat', bytes: new Uint8Array(1) }); return hash; };
const say = (text, more = {}) => [{ type: 'text.replace', payload: { text, ...more } }];

test('European text needs Noto Sans only', async t => {
  assert.deepEqual(await families(t, say('Übergröße 5 € – „Łódź“ Ωμέγα Привет')), [[LATIN]]);
});
test('a script brings its own font, not the Chinese one', async t => {
  assert.deepEqual(await families(t, say('سلام'), say('שלום'), say('नमस्ते')),
    [[LATIN, ALL[1]], [LATIN, ALL[1], ALL[2]], ALL.slice(0, 4)]);
});
test('text the standard faces can write needs none; Chinese typed later still gets its font, in the usual order', async t => {
  assert.deepEqual(await families(t, say('Haus, Größe 5 €'), say('שלום'), say('Haus 漢字')), [[], [LATIN, ALL[2]], ALL]);
});
test('scripts asked for in any order stand in the usual one', async t => {
  assert.deepEqual(await families(t, say('नमस्ते'), say('سلام')), [[LATIN, ALL[3]], [LATIN, ALL[1], ALL[3]]]);
});
test('Noto Sans comes along where a font is named that the session holds: it may lack a letter', async t => {
  assert.deepEqual(await families(t, session => say('Haus €', { fontResourceHashes: [[...session.resources.keys()][0] || hold(session)] })), [[LATIN]]);
});
test('the text of a rich text counts too', async t => {
  assert.deepEqual(await families(t, say('Haus', { richTextDocument: { text: 'سلام' } })), [[LATIN, ALL[1]]]);
});
test('a character none of the small fonts has asks for the large one', async t => {
  assert.deepEqual(await families(t, say('Haus ★')), [ALL]);
});
test('a command without its text, or with a font the session does not hold, gets all of them', async t => {
  assert.deepEqual(await families(t, [{ type: 'text-block.replace', payload: {} }]), [ALL]);
});
test('a frame of a saved file that lists the fallbacks it was written with gets all of them', async t => {
  assert.deepEqual(await families(t, say('Haus', { fontResourceHashes: ['a'.repeat(64)] })), [ALL]);
});
