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

// Changing a line of a subset font without a space glyph (XeTeX, test/fixtures/text-edit): a typed space is a gap and
// not the font's .notdef box, unchanged letters keep font and place, and only letters the font lacks come from another
// font. The saved file is read by MuPDF, not by PDFium.

const root = new URL('../../../../../', import.meta.url);
const fixture = await readFile(new URL('../../fixtures/text-edit/no-space-glyph.pdf', import.meta.url));
const face = await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/SourceSerif4-Regular.ttf', root));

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
const isBox = glyph => glyph.gid === '0' || glyph.gid === '.notdef';

let counter = 0;
async function replaceLine({ api, pdfium, session }, line, text, extra = {}) {
  counter += 1;
  return api.applySessionTransaction(pdfium, session, { transactionId: `t${counter}`, revision: session.revision,
    payload: { commands: [{ commandId: `c${counter}`, type: 'text.replace', targetId: line.stableId,
      payload: { text, sourceText: line.text, semanticText: true, fontOverride: false, allowNaturalWidth: true, ...extra } }] } });
}

test('a typed space is a gap, not the .notdef box, and the letters keep their distances', async t => {
  const w = await runtime(t);
  const before = headingLine(await glyphsOf(fixture), 841.89 - 640);
  const line = w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines.find(item => item.text.startsWith('Beratung'));
  await replaceLine(w, line, line.text.replace('Beratung', 'Bera tung'));
  const all = await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle));
  assert.equal(all.filter(isBox).length, 0, 'no box is drawn for the space');
  const after = headingLine(all, 841.89 - 640);
  assert.equal(after.map(item => item.text).join(''), 'BeratungfürBad');
  const gap = (after[4].x - after[3].x) - (before[4].x - before[3].x);
  assert.ok(gap > 0.09 * 32 && gap < 0.3 * 32, `the new gap is a word gap (${(gap / 32).toFixed(3)} em)`);
  for (let index = 5; index < after.length; index += 1) {
    assert.ok(Math.abs((after[index].x - before[index].x) - (after[4].x - before[4].x)) < 0.05, `letter ${index} keeps its distance`);
  }
});

test('a letter the font lacks comes from the supplement, every other letter keeps font and place', async t => {
  const w = await runtime(t);
  const hash = createHash('sha256').update(face).digest('hex');
  await w.api.putSessionResource(w.pdfium, w.session, { hash, kind: 'font', bytes: new Uint8Array(face), format: 'ttf' });
  const before = headingLine(await glyphsOf(fixture), 841.89 - 606);
  const line = w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines.find(item => item.text.endsWith('Oberfran-'));
  await replaceLine(w, line, line.text.replace('Oberfran', 'Unterfran'), { fontSupplement: { hashes: [hash], sameFamily: true } });
  const saved = w.api.saveDocument(w.pdfium, w.session.documentHandle);
  assert.ok(saved.length < fixture.length + 12_000, `only the added letters are embedded (${saved.length} bytes)`);
  const all = await glyphsOf(saved);
  assert.equal(all.filter(isBox).length, 0);
  const after = headingLine(all, 841.89 - 606);
  assert.equal(after.map(item => letters(item.text)).join(''), 'undKücheninUnterfran-');
  const added = after.findIndex(item => item.text === 'U');
  for (let index = 0; index < added; index += 1) {
    assert.ok(Math.abs(after[index].x - before[index].x) < 0.01 && after[index].font === before[index].font, `letter ${index} stays`);
  }
  assert.ok(after[added].x - (after[added - 1].x + after[added - 1].adv * 32) > 0.09 * 32, 'the word gap before the new word stays');
  assert.equal(after.at(-1).font, before.at(-1).font);
  assert.ok(Math.abs((after.at(-1).x - after.at(-5).x) - (before.at(-1).x - before.at(-5).x)) < 0.01, 'the letters behind keep their distances');
});

test('a line without a space glyph keeps its own font when it is typed anew, with or without the space it ended with', async t => {
  for (const text of ['gut ab', 'Ruf nett', 'gut Bau']) for (const end of ['', ' ']) {
    const w = await runtime(t);
    const line = w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines.find(item => item.text.startsWith('Beratung'));
    const fonts = [...new Set(headingLine(await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle)), 841.89 - 640).map(glyph => glyph.font))];
    await replaceLine(w, { ...line, text: line.text.trimEnd() + end }, text, {});
    const after = headingLine(await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle)), 841.89 - 640);
    assert.equal(after.map(glyph => glyph.text).join('').replace(/\s/gu, ''), text.replace(/\s/gu, ''));
    assert.deepEqual([...new Set(after.map(glyph => glyph.font))], fonts, `"${text}", source ends with "${end}"`);
  }
});

test('written anew in one other font, the words of a line without a space glyph stand apart', async t => {
  const w = await runtime(t);
  const hash = createHash('sha256').update(face).digest('hex');
  await w.api.putSessionResource(w.pdfium, w.session, { hash, kind: 'font', bytes: new Uint8Array(face), format: 'ttf' });
  const line = w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines.find(item => item.text.startsWith('Beratung'));
  await replaceLine(w, line, line.text, { fontOverride: true, fontResourceHash: hash, fontResourceHashes: [hash] });
  const after = headingLine(await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle)), 841.89 - 640);
  // The missing space counted as wide as the font's box, and every word moved back by that much.
  for (const [index, glyph] of after.entries()) {
    if (index) assert.ok(glyph.x > after[index - 1].x, `letter ${index} stands behind the one before it`);
  }
  const words = [...line.text.matchAll(/\s/gu)].map((match, count) => match.index - count);
  const ink = after.filter(glyph => letters(glyph.text));
  assert.ok(words.length > 0);
  for (const at of words) {
    const gap = ink[at].x - (ink[at - 1].x + ink[at - 1].adv * 32);
    assert.ok(gap > 0.09 * 32 && gap < 0.5 * 32, `a word gap before letter ${at} (${(gap / 32).toFixed(3)} em)`);
  }
});

test('a simple TrueType subset: letters it lacks are supplemented, not written as its box', async t => {
  const w = await runtime(t, await readFile(new URL('../../fixtures/text-edit/simple-subset.pdf', import.meta.url)));
  const line = w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 }).textLines[0];
  assert.equal(line.text, 'Neue Pläne für die Region');
  const text = line.text.replace('Pläne', 'Größen');
  await assert.rejects(() => replaceLine(w, line, text), error => error.details?.code === 'text-replace-exact-font-required');
  const hash = createHash('sha256').update(face).digest('hex');
  await w.api.putSessionResource(w.pdfium, w.session, { hash, kind: 'font', bytes: new Uint8Array(face), format: 'ttf' });
  await replaceLine(w, line, text, { fontSupplement: { hashes: [hash], sameFamily: true } });
  const all = await glyphsOf(w.api.saveDocument(w.pdfium, w.session.documentHandle));
  assert.equal(all.filter(isBox).length, 0);
  assert.equal(all.map(item => letters(item.text)).join(''), 'NeueGrößenfürdieRegion');
});

// ---- Lines a first edit has changed already ------------------------------------------------------------------------
const pdfLib = createRequire(new URL('sites/fernwork/package.json', root))('pdf-lib');
const liberation = await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', root));
const liberationHash = createHash('sha256').update(liberation).digest('hex');
const completed = { fontSupplement: { hashes: [liberationHash], sameFamily: true } };

async function helveticaPdf(content, { form = false } = {}) {
  const { PDFDocument, PDFName, StandardFonts } = pdfLib;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (form) {
    const holder = doc.context.register(doc.context.stream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 500, 140],
      Resources: { Font: { F0: font.ref } } }));
    const name = page.node.newXObject('Holder', holder);
    page.pushOperators(pdfLib.pushGraphicsState(), pdfLib.concatTransformationMatrix(1, 0, 0, 1, 40, 600), pdfLib.drawObject(name), pdfLib.popGraphicsState());
  } else {
    page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F0: font.ref } }));
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(content)));
  }
  return doc.save({ useObjectStreams: false });
}
async function helveticaRuntime(t, pdf) {
  const w = await runtime(t, pdf);
  await w.api.putSessionResource(w.pdfium, w.session, { hash: liberationHash, kind: 'font', bytes: new Uint8Array(liberation), format: 'ttf' });
  return w;
}
const pageOf = w => w.api.inspectSessionPage(w.pdfium, w.session, { pageIndex: 0 });
const saved = w => w.api.saveDocument(w.pdfium, w.session.documentHandle);
const append = (w, text) => { const line = pageOf(w).textLines[0]; return replaceLine(w, line, `${line.text}${text}`, completed); };

test('a value column stays where it is when the line is changed a second time', async t => {
  const pdf = await helveticaPdf('BT /F0 10 Tf 1 0 0 1 40 760 Tm [(Bezirk:) -2500 (Tuebingen)] TJ ET');
  const w = await helveticaRuntime(t, pdf);
  const column = async bytes => { const glyphs = await glyphsOf(bytes); return glyphs.find(glyph => glyph.text === 'T').x; };
  const place = await column(pdf);
  for (const change of [text => `${text} (BW)`, text => `X${text}`, text => `Y${text}`]) {
    const line = pageOf(w).textLines[0];
    await replaceLine(w, line, change(line.text), completed);
    assert.ok(Math.abs(await column(saved(w)) - place) < 0.02, `the value stays at ${place}`);
  }
});

test('a space typed behind a completed letter is as wide as the others and is a real one', async t => {
  const w = await helveticaRuntime(t, await helveticaPdf('BT /F0 24 Tf 1 0 0 1 80 420 Tm (Zweite Zeile Welt) Tj ET'));
  await append(w, ' α');
  await append(w, ' b');
  const glyphs = await glyphsOf(saved(w));
  assert.equal(glyphs.map(glyph => glyph.text).join(''), 'Zweite Zeile Welt α b');
  const [alpha, b] = [glyphs.find(glyph => glyph.text === 'α'), glyphs.at(-1)];
  assert.ok(b.x - alpha.x - alpha.adv * alpha.em > 0.2 * 24, 'the word gap is there');
});

test('a word typed behind the space a line ends with keeps its distance', async t => {
  // One word, so no space of the line shows how wide one is; the shell sends the space the program left at the end.
  const w = await helveticaRuntime(t, await helveticaPdf('BT /F0 24 Tf 1 0 0 1 80 420 Tm (Zeile) Tj ET'));
  const line = pageOf(w).textLines[0];
  await replaceLine(w, { ...line, text: 'Zeile ' }, 'Zeile Welt', completed);
  const glyphs = (await glyphsOf(saved(w))).filter(glyph => glyph.text.trim());
  const [e, W] = [glyphs[4], glyphs[5]];
  const gap = (W.x - e.x - e.adv * e.em) / 24;
  assert.ok(gap > 0.2 && gap < 0.4, `a word gap: ${gap.toFixed(3)} em`);
});

for (const form of [false, true]) {
  test(`completed letters stay part of their line, saved and opened again${form ? ', inside a Form' : ''}`, async t => {
    const w = await helveticaRuntime(t, await helveticaPdf(`BT /F0 24 Tf 1 0 0 1 ${form ? '20 96' : '80 420'} Tm (Zweite Zeile Welt) Tj ET`, { form }));
    const texts = () => pageOf(w).objects.filter(object => object.typeName === 'text').length;
    await append(w, ' α');
    const once = texts();
    for (const text of [' β', 'γ', ' δ', ' ε']) await append(w, text);
    assert.deepEqual(pageOf(w).textLines.map(line => line.text), ['Zweite Zeile Welt α βγ δ ε']);
    assert.equal(texts(), once, 'the line does not fall into more pieces with every change');
    const again = await helveticaRuntime(t, saved(w));
    assert.deepEqual(pageOf(again).textLines.map(line => line.text), ['Zweite Zeile Welt α βγ δ ε']);
    await append(again, ' ζ');
    assert.equal(pageOf(again).objects.filter(object => object.typeName === 'text').length, once);
    const fonts = new Set(pageOf(again).objects.map(object => object.font?.name).filter(Boolean));
    assert.equal(fonts.size, 2, `the line's font and one that completes it: ${[...fonts]}`);
  });
}

for (const form of [false, true]) {
  test(`a line with a completed letter moves and goes as a whole${form ? ', inside a Form' : ''}`, async t => {
    const w = await helveticaRuntime(t, await helveticaPdf(`BT /F0 24 Tf 1 0 0 1 ${form ? '20 96' : '60 696'} Tm (Zweite Zeile Welt) Tj ET`, { form }));
    await replaceLine(w, pageOf(w).textLines[0], 'Zweite Zeile α Welt', completed);
    const before = await glyphsOf(saved(w));
    const command = (type, payload) => {
      counter += 1;
      return w.api.applySessionTransaction(w.pdfium, w.session, { transactionId: `t${counter}`, revision: w.session.revision,
        payload: { commands: [{ commandId: `c${counter}`, type, targetId: pageOf(w).textLines[0].stableId, payload }] } });
    };
    await command('object.transform', { matrix: [1, 0, 0, 1, 90, 640] });
    const after = await glyphsOf(saved(w));
    assert.equal(after.map(glyph => glyph.text).join(''), 'Zweite Zeile α Welt');
    const [dx, dy] = [after[0].x - before[0].x, after[0].y - before[0].y];
    assert.ok(Math.abs(dx) > 5, 'it moved');
    after.forEach((glyph, index) => {
      assert.ok(Math.abs(glyph.x - before[index].x - dx) < 0.02 && Math.abs(glyph.y - before[index].y - dy) < 0.02, `letter ${index} moved along`);
      assert.equal(glyph.gid, before[index].gid, `letter ${index} is the same glyph`);
    });
    await command('object.delete', {});
    assert.equal((await glyphsOf(saved(w))).length, 0, 'nothing of the line stays behind');
  });
}

test('a bold serif line in an unknown font: completed from a subset, one line when opened again', async t => {
  const unknown = Buffer.from(await readFile(new URL('../../fixtures/pdf-edit-subset-font.pdf.base64', import.meta.url), 'utf8'), 'base64');
  const w = await runtime(t, unknown);
  const hashes = [];
  for (const name of ['LiberationSerif-Regular', 'LiberationSerif-Bold']) {
    const bytes = await readFile(new URL(`packages/pdf-editor/assets/fallback-fonts/latin/${name}.ttf`, root));
    hashes.push(createHash('sha256').update(bytes).digest('hex'));
    await w.api.putSessionResource(w.pdfium, w.session, { hash: hashes.at(-1), kind: 'font', bytes: new Uint8Array(bytes), format: 'ttf' });
  }
  const line = pageOf(w).textLines[0];
  await replaceLine(w, line, `${line.text} für Q3`, { fontSupplement: { hashes, sameFamily: false } });
  const bytes = saved(w);
  assert.ok(bytes.length < unknown.length + 40_000, `only the typed letters are embedded: ${bytes.length - unknown.length} bytes more`);
  assert.equal(pageOf(await runtime(t, bytes)).textLines[0].text, 'Quarterly report für Q3');
});

test('a line typed in many changes has no more pieces than its letters change between the two fonts', async t => {
  // Letters the font of the fixture has, and letters it lacks, in twelve commits; the number of pieces is bound by the text
  // (interne Notiz unknown-font-line-has-more-pieces-when-typed-in-steps), also after as many changes again.
  const unknown = Buffer.from(await readFile(new URL('../../fixtures/pdf-edit-subset-font.pdf.base64', import.meta.url), 'utf8'), 'base64');
  const bytes = await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/LiberationSerif-Bold.ttf', root));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const w = await runtime(t, unknown);
  await w.api.putSessionResource(w.pdfium, w.session, { hash, kind: 'font', bytes: new Uint8Array(bytes), format: 'ttf' });
  const has = new Set('QuarterlyreportSignedbytheboard');
  const pieces = () => pageOf(w).objects.filter(object => object.typeName === 'text').length - 1;
  const bound = text => { const kinds = [...text.replace(/\s/gu, '')].map(letter => has.has(letter)); return 1 + kinds.filter((kind, index) => index > 0 && kind !== kinds[index - 1]).length; };
  const write = text => replaceLine(w, pageOf(w).textLines[0], text, { fontSupplement: { hashes: [hash], sameFamily: false } });
  let text = pageOf(w).textLines[0].text;
  for (const step of [' X', 'a', 'V', 'Q', 'b', 'W', 'Y', 'n', 'o', 'ß', 'e', 'O']) {
    text += step;
    await write(text);
    assert.ok(pieces() <= bound(text), `${pieces()} pieces for "${text}", at most ${bound(text)}`);
  }
  // The same letter taken away and typed again, twelve times: the text is the same, so are the pieces.
  const before = pieces();
  for (let round = 0; round < 6; round += 1) { await write(text.slice(0, -1)); await write(text); }
  assert.equal(pieces(), before);
});

test('letters written one by one become one object again', async t => {
  const widths = { A: 667, l: 222, t: 278 };
  let x = 72;
  const line = [...'Alphabet'].map(char => { const at = x; x += (widths[char] || 556) * 0.016; return `1 0 0 1 ${at.toFixed(3)} 700 Tm (${char}) Tj`; }).join(' ');
  const w = await helveticaRuntime(t, await helveticaPdf(`BT /F0 16 Tf ${line} ET`));
  const before = pageOf(w).objects.length;
  assert.ok(before > 5);
  const first = pageOf(w).textLines[0];
  await replaceLine(w, first, `Neu ${first.text}`, completed);
  assert.equal(pageOf(w).objects.filter(object => object.typeName === 'text').length, 1);
  assert.match(pageOf(w).textLines[0].text, /^Neu /u);
});

test('the look of a font is read from its letters: feet, slant, one width', async t => {
  const w = await runtime(t);
  const read = async (file, look) => {
    const bytes = await readFile(new URL(`packages/pdf-editor/assets/fallback-fonts/latin/${file}`, root));
    const heap = w.pdfium.pdfium;
    const data = heap.wasmExports.malloc(bytes.length);
    heap.HEAPU8.set(bytes, data);
    const font = w.pdfium.FPDFText_LoadFont(w.session.documentHandle, data, bytes.length, 2, true);
    heap.wasmExports.free(data);
    const { serif, italic, fixedPitch } = w.api.readFontLook(w.pdfium, font);
    const found = { serif: !!serif, italic: !!italic, fixedPitch: !!fixedPitch };
    for (const [trait, value] of Object.entries(look)) assert.equal(found[trait], value, `${file}: ${trait}`);
  };
  await read('TeXModernSerif-Regular.ttf', { serif: true, italic: false, fixedPitch: false });
  await read('LiberationSerif-Italic.ttf', { serif: true, italic: true, fixedPitch: false });
  await read('LiberationSans-Regular.ttf', { serif: false, italic: false, fixedPitch: false });
  await read('SourceSans3-Regular.ttf', { serif: false, italic: false, fixedPitch: false });
  await read('LiberationMono-Bold.ttf', { italic: false, fixedPitch: true });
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
