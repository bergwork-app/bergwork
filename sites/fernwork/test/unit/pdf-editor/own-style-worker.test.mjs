import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { glyphLine, letters, mupdfGlyphs } from '../../support/text-edit-measure.mjs';

// Bold and italic for one word in the letters of its own font: the rest of the line keeps font and place, the line stays one
// line, its font says what it is, and taking the style off gives the font back. The saved file is read by MuPDF, not by PDFium.

const root = new URL('../../../../../', import.meta.url);
const fixture = await readFile(new URL('../../fixtures/text-edit/no-space-glyph.pdf', import.meta.url));

async function runtime(t, pdf = fixture) {
  const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
  const filename = fileURLToPath(workerUrl);
  const names = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction',
    'inspectSessionPage', 'putSessionResource', 'fidelityBaselineYieldChannel', 'saveDocument', 'readFontLook'];
  const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { ${names.join(', ')} };`,
    resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs',
  external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  t.after(() => {
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  });
  await api.initializeComplexTextShaper(() => import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(pdf), requestedSessionId: 'line-fonts', warmFidelityBaseline: false } });
  return { api, pdfium, session };
}

const glyphsOf = async bytes => {
  const folder = mkdtempSync(join(tmpdir(), 'fw-line-fonts-'));
  try {
    writeFileSync(join(folder, 'a.pdf'), bytes);
    return await mupdfGlyphs(join(folder, 'a.pdf'), 1);
  } finally { rmSync(folder, { recursive: true, force: true }); }
};
const headingLine = (glyphs, baseline) => glyphLine(glyphs, { baseline, em: 32 });

let counter = 0;
async function replaceLine({ api, pdfium, session }, line, text, extra = {}) {
  counter += 1;
  return api.applySessionTransaction(pdfium, session, { transactionId: `t${counter}`, revision: session.revision,
    payload: { commands: [{ commandId: `c${counter}`, type: 'text.replace', targetId: line.stableId,
      payload: { text, sourceText: line.text, semanticText: true, fontOverride: false, allowNaturalWidth: true, ...extra } }] } });
}

const styleWord = (w, line, word, style) => { const start = line.text.indexOf(word); return replaceLine(w, line, line.text, { characterStyle: { start, end: start + word.length, ...style } }); };
const heading = w => w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines.find(item => item.text.startsWith('Beratung'));
const savedHeading = async w => headingLine(await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle)), 841.89 - 640);
const same = (left, right) => { assert.equal(left.map(item => item.text).join(''), right.map(item => item.text).join('')); left.forEach((item, index) => assert.ok(Math.abs(item.x - right[index].x) < 0.05, `letter ${index} stands where it stood`)); };

for (const [name, style, suffix] of [['bold', { bold: true }, 'Bold'], ['italic', { italic: true }, 'Italic'], ['bold italic', { bold: true, italic: true }, 'BoldItalic']]) {
  test(`${name} for a word: its own letters, nothing else changes, and off again`, async t => {
    const w = await runtime(t);
    const before = headingLine(await glyphsOf(fixture), 841.89 - 640);
    const line = heading(w);
    await styleWord(w, line, 'Beratung', style);
    const after = await savedHeading(w);
    same(after, before);
    const styled = after.slice(0, 8);
    assert.ok(styled.every(glyph => glyph.font === styled[0].font) && styled[0].font !== before[0].font);
    assert.ok(after.slice(8).every((glyph, index) => glyph.font === before[index + 8].font), 'the other words keep their font');
    const now = heading(w);
    assert.equal(now.text, line.text, 'still one line');
    assert.deepEqual(now.characterStyles, [{ start: 0, end: 8, bold: style.bold === true, italic: style.italic === true }], 'the line says which word');
    assert.equal(now.font.name, line.font.name, 'the line itself is not bold');
    const names = w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).objects.filter(object => object.typeName === 'text').map(object => object.font?.name || '');
    assert.ok(names.some(value => value.startsWith('FWS') && value.endsWith(`,${suffix}`)), names.join(' '));
    await styleWord(w, now, 'Beratung', Object.fromEntries(Object.keys(style).map(key => [key, false])));
    const off = await savedHeading(w);
    same(off, before);
    assert.ok(off.every((glyph, index) => glyph.font === before[index].font), 'the font of the file is back');
  });
}

test('a word in the middle: the line says where it is, and the letters typed into another word leave it bold', async t => {
  const w = await runtime(t);
  const line = heading(w);
  await styleWord(w, line, 'Bad', { bold: true });
  const start = line.text.indexOf('Bad');
  assert.deepEqual(heading(w).characterStyles, [{ start, end: start + 3, bold: true, italic: false }]);
  await replaceLine(w, heading(w), line.text.replace('Beratung', 'Beratungen'));
  assert.deepEqual(heading(w).characterStyles, [{ start: start + 2, end: start + 5, bold: true, italic: false }]);
});

test('letters typed into a bold word are drawn as the word is, the rest of the line stays', async t => {
  const w = await runtime(t);
  const line = heading(w);
  await styleWord(w, line, 'Beratung', { bold: true });
  await replaceLine(w, heading(w), line.text.replace('Beratung', 'Bera tung'));
  const names = () => w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).objects.filter(object => object.typeName === 'text' && object.text.trim() && /[Bt]/u.test(object.text)).map(object => `${object.font?.name}~${object.text.trim()}`);
  assert.ok(names().filter(value => /~(?:Bera|tung)/u.test(value)).every(value => value.startsWith('FWS')), names().slice(0, 6).join(' '));
  assert.equal(w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines.find(item => item.text.startsWith('Bera tung')).font.name, line.font.name);
});

// LibreOffice embeds a subset for each piece of text: a whole line made bold is the only place its font was used.
test('a line whose font stands nowhere else: bold, italic too, bold off, italic off', async t => {
  const pdf = Buffer.from((await readFile(new URL('../../fixtures/office-report.pdf.base64', import.meta.url), 'utf8')).trim(), 'base64');
  const w = await runtime(t, pdf);
  const hint = () => w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines.find(item => item.text.startsWith('Hinweis'));
  const place = async () => (await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle))).filter(glyph => glyph.text.trim());
  const before = await place();
  const text = hint().text;
  for (const [style, want] of [[{ bold: true }, [true, false]], [{ italic: true }, [true, true]], [{ bold: false }, [false, true]], [{ italic: false }, [false, false]]]) {
    await styleWord(w, hint(), text, style);
    const [own] = hint().characterStyles;
    assert.deepEqual([own.bold, own.italic], want);
    assert.equal(hint().text, text);
  }
  same(await place(), before);
});

test('typing into a line behind /ActualText, whose letters all have one place, keeps the line', async t => {
  const { PDFDocument, PDFName, PDFRawStream, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 200]);
  const key = page.node.newFontDictionary('F', (await doc.embedFont(StandardFonts.Helvetica)).ref);
  const content = `BT ${key} 14 Tf 40 120 Td /Span <</ActualText (Alpha Beta Gamma)>> BDC (Alpha Beta Gamma) Tj EMC ET`;
  page.node.set(PDFName.of('Contents'), doc.context.register(PDFRawStream.of(doc.context.obj({ Length: content.length }), new TextEncoder().encode(content))));
  const w = await runtime(t, await doc.save({ useObjectStreams: false }));
  const line = w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines[0];
  await replaceLine(w, line, `${line.text}s`);
  const glyphs = (await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle))).filter(glyph => glyph.text.trim());
  assert.equal(glyphs.map(glyph => glyph.text).join(''), 'AlphaBetaGammas');
  assert.ok(glyphs.at(-1).x - glyphs[0].x > 80, 'the letters stand beside each other');
});

test('a letter the font lacks, typed into a bold word, is made bold with it: one font, and it goes plain with the word', async t => {
  const w = await runtime(t);
  const bytes = new Uint8Array(await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/SourceSerif4-Regular.ttf', root)));
  const hash = createHash('sha256').update(bytes).digest('hex');
  await w.api.putSessionResource(w.pdfium, w.session, { hash, kind: 'font', bytes, format: 'ttf', family: 'Source Serif 4' });
  const line = heading(w);
  await styleWord(w, line, 'Beratung', { bold: true });
  await assert.rejects(() => replaceLine(w, heading(w), line.text.replace('Beratung', 'BeratungQ')), /no glyph for .Q/u, 'asked for first');
  await replaceLine(w, heading(w), line.text.replace('Beratung', 'BeratungQ'), { fontSupplement: { hashes: [hash], sameFamily: true } });
  assert.deepEqual(heading(w).characterStyles, [{ start: 0, end: 9, bold: true, italic: false }]);
  await styleWord(w, heading(w), 'BeratungQ', { bold: false });
  assert.deepEqual(heading(w).characterStyles.map(style => style.bold), [false]);
  assert.equal(heading(w).text, line.text.replace('Beratung', 'BeratungQ'));
});

test('a word set in a real bold face and plain again: every letter is back in its place', async t => {
  const w = await runtime(t);
  const bytes = new Uint8Array(await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/SourceSerif4-Bold.ttf', root)));
  const hash = createHash('sha256').update(bytes).digest('hex');
  await w.api.putSessionResource(w.pdfium, w.session, { hash, kind: 'font', bytes, format: 'ttf', family: 'Source Serif 4' });
  const before = headingLine(await glyphsOf(fixture), 841.89 - 640);
  const text = heading(w).text;
  await styleWord(w, heading(w), text, { bold: true, face: hash, faceLook: { bold: true, italic: false } });
  const bold = await savedHeading(w);
  const wordStarts = [0, 8, 11];
  for (const index of wordStarts) assert.ok(Math.abs(bold[index].x - before[index].x) < 0.05, `word at ${index}`);
  assert.ok(bold.some((glyph, index) => Math.abs(glyph.x - before[index].x) > 0.1), 'a real face: its letters have other widths');
  await styleWord(w, heading(w), text, { bold: false });
  same(await savedHeading(w), before);
});

test('a merely similar face is taken when the caller says it is the last way, not before', async t => {
  const w = await runtime(t);
  const bytes = new Uint8Array(await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/LiberationMono-Bold.ttf', root)));
  const hash = createHash('sha256').update(bytes).digest('hex');
  await w.api.putSessionResource(w.pdfium, w.session, { hash, kind: 'font', bytes, format: 'ttf', family: 'Liberation Mono' });
  const before = headingLine(await glyphsOf(fixture), 841.89 - 640);
  const spread = async similar => {
    await styleWord(w, heading(w), 'Beratung', { bold: true, face: hash, faceLook: { bold: true, italic: false }, ...(similar ? { similar } : {}) });
    const after = await savedHeading(w);
    await styleWord(w, heading(w), 'Beratung', { bold: false });
    return after.slice(0, 8).some((glyph, index) => Math.abs(glyph.x - before[index].x) > 0.1);
  };
  assert.equal(await spread(false), false, 'its own letters, each in its place');
  assert.equal(await spread(true), true, 'the letters of the other face');
  same((await savedHeading(w)).slice(8), before.slice(8));
});
