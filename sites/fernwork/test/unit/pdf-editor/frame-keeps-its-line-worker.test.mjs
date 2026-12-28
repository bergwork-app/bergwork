import assert from 'node:assert/strict';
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
import { subsetTrueTypeFont } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { mupdfGlyphs } from '../../support/text-edit-measure.mjs';

// A word made bold, or a line typed below with Enter, makes a text frame of a line. Until 2026-12-24 that closed the word gaps
// of a LaTeX line ("issearchedforwaskept") and squeezed a PowerPoint line, on the screen and in the file: the spacing was
// guessed as one Tc and Tw. The frame keeps where each letter stood now (text/kept-line.js), and reopened it still does.

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const filename = fileURLToPath(workerUrl);
const names = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage',
  'putSessionResource', 'saveDocument', 'prepareComplexFrameValidation', 'bindSessionSemanticTextWithCapabilities', 'fidelityBaselineYieldChannel'];
const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { ${names.join(', ')} };`,
  resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs',
external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
await api.initializeComplexTextShaper(() => import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href));
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
const faces = await Promise.all(['Regular', 'Bold'].map(async style => {
  const bytes = new Uint8Array(await readFile(new URL(`packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-${style}.ttf`, root)));
  return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
}));
const folder = mkdtempSync(join(tmpdir(), 'fw-kept-line-'));
test.after(() => rmSync(folder, { recursive: true, force: true }));

const LINES = {
  // TeX: no space glyph, the words are apart by offsets, wider than usual (justified), one pair is kerned.
  'justified, without space glyphs': '/F0 10 Tf 60 150 Td [(is)-700(sear)20(ched)-700(for)-640(w)15(as)] TJ',
  // PowerPoint: a bullet of its own size before the text.
  'behind a larger bullet': '/F0 14 Tf 52 150 Td (\\225) Tj /F0 10 Tf 8 0 Td (is searched for was) Tj',
  'letters apart (Tc)': '1.5 Tc /F0 10 Tf 60 150 Td (is searched for was) Tj',
};
async function source(content) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const name = page.node.newFontDictionary('F0', (await doc.embedFont(StandardFonts.Helvetica)).ref);
  page.node.addContentStream(doc.context.register(doc.context.flateStream(`BT ${content.replaceAll('/F0', String(name))} ET`)));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}
let counter = 0;
async function open(bytes) {
  counter += 1;
  const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(bytes), requestedSessionId: `k${counter}`, warmFidelityBaseline: false } });
  for (const { hash, bytes: program } of faces) await api.putSessionResource(pdfium, session, { hash, kind: 'font', bytes: new Uint8Array(program), format: 'ttf' });
  return session;
}
async function glyphs(bytes) {
  counter += 1;
  const file = join(folder, `${counter}.pdf`);
  writeFileSync(file, bytes);
  return (await mupdfGlyphs(file, 1)).filter(glyph => glyph.visible && glyph.text.trim());
}
const row = (all, y) => all.filter(glyph => Math.abs(glyph.y - y) < 0.5).sort((left, right) => left.x - right.x);
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 0.02, `${what}: ${actual.toFixed(3)}, expected ${expected.toFixed(3)}`);
/** The saved file reopened: the frame is recognised, with its text. */
async function reopened(bytes, text) {
  const session = await open(bytes);
  try {
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const frame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
    assert.equal(frame?.text, text, JSON.stringify(session.lastComplexFrameValidationFailure));
  } finally { api.closeEngineSession(pdfium, session); }
}
const run = (session, target, type, payload) => {
  counter += 1;
  return api.applySessionTransaction(pdfium, session, { transactionId: `t${counter}`, revision: session.revision,
    payload: { commands: [{ commandId: `c${counter}`, type, targetId: target.stableId, payload }] } });
};
const textOf = session => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines[0];

for (const [name, content] of Object.entries(LINES)) {
  test(`${name}: a word made bold, the other letters stay where they are or move along`, async () => {
    const pdf = await source(content);
    const before = await glyphs(pdf);
    const session = await open(pdf);
    try {
      const line = textOf(session);
      const at = line.text.indexOf('searched');
      const face = session.resources.get(faces[0].hash).face;
      const bold = session.resources.get(faces[1].hash).face;
      const style = (hash, { family, weight, style: slant }) => ({ resourceId: hash, family, weight, style: slant, fontSize: 10, color: '#000000ff', decoration: { underline: false, strike: false } });
      const runs = [[0, at, 0], [at, at + 8, 1], [at + 8, line.text.length, 0]].filter(([from, to]) => to > from)
        .map(([start, end, index]) => ({ start, end, style: style(faces[index].hash, [face, bold][index]) }));
      await run(session, line, 'text.replace', { text: line.text, sourceText: line.text, semanticText: true, fontSize: 10, fontOverride: true, allowNaturalWidth: true,
        fontResourceHash: faces[0].hash, fontResourceHashes: faces.map(item => item.hash),
        richTextDocument: { version: 1, text: line.text, runs, defaultCharacterStyle: style(faces[0].hash, face), defaultParagraphStyle: { alignment: 'start', lineHeight: 1.2 },
          fontResources: [face, bold].map((item, index) => ({ resourceId: faces[index].hash, kind: 'embedded', family: item.family, weight: item.weight, style: item.style })) } });
      const saved = api.saveDocument(pdfium, session.documentHandle);
      const after = row(await glyphs(saved), before[0].y);
      assert.equal(after.map(glyph => glyph.text).join(''), before.map(glyph => glyph.text).join(''));
      const first = before.findIndex(glyph => glyph.text === 's' && glyph.x > before.find(item => item.text === 'i').x + 8);
      const wider = after[first + 8].x - before[first + 8].x;
      assert.ok(wider > 0.5, `the bold word is wider: ${wider}`);
      before.forEach((glyph, index) => {
        if (index <= first) near(after[index].x, glyph.x, `letter ${index}`);
        else if (index >= first + 8) near(after[index].x, glyph.x + wider, `letter ${index}, moved along`);
      });
      await reopened(saved, line.text);
    } finally { api.closeEngineSession(pdfium, session); }
  });

  for (const own of [true, false]) test(`${name}: Enter and a line below, ${own ? 'in the font of the line' : 'in a substitute'}; the line does not move`, async () => {
    const pdf = await source(content);
    const before = await glyphs(pdf);
    const session = await open(pdf);
    try {
      const line = textOf(session);
      const enter = text => run(session, line, 'text-block.replace', { text, sourceText: line.text, semanticText: true, textBlock: true, fontSize: 10, sourceFontName: 'Helvetica', pdfFontName: 'Helvetica',
        sourceX: 52, sourceY: 141, sourceW: 250, sourceH: 12, targetSourceX: 52, targetSourceY: 141, targetSourceW: 250, targetSourceH: 12,
        ...(own ? {} : { fontOverride: true, fontResourceHash: faces[0].hash, fontResourceHashes: [faces[0].hash] }),
        block: { width: 250, height: 12, fontSize: 10, lineHeight: 1.5, align: 'left', verticalAlign: 'top', overflow: 'visible' } });
      await enter(`${line.text}\nfor us`);
      const check = async added => {
        const saved = api.saveDocument(pdfium, session.documentHandle);
        const now = await glyphs(saved);
        row(now, before[0].y).forEach((glyph, index) => { assert.equal(glyph.text, before[index].text); near(glyph.x, before[index].x, `letter ${index}`); near(glyph.y, before[0].y, 'baseline'); });
        const below = row(now, before[0].y + 15);
        assert.equal(below.map(glyph => glyph.text).join(''), added);
        const gap = (below[3].x - below[2].x) / 10 - 0.333;
        assert.ok(gap > 0.2 && gap < 0.6, `word gap ${gap.toFixed(2)} em`);
        return saved;
      };
      const saved = await check('forus');
      if (!own) await reopened(saved, `${line.text}\nfor us`);
      // Typing goes on in the frame.
      await enter(`${line.text}\nfor use`);
      await check('foruse');
    } finally { api.closeEngineSession(pdfium, session); }
  });
}

test('Enter in a font without the new letters, "Use Helvetica" chosen: two lines in Helvetica; a letter Helvetica lacks is still asked for', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const program = doc.context.register(doc.context.flateStream(subsetTrueTypeFont(faces[0].bytes, [...new Set('squashing bugs')].map(letter => letter.codePointAt(0))).bytes));
  const font = doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+Aptos', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126, Widths: Array(95).fill(556),
    FontDescriptor: doc.context.register(doc.context.obj({ Type: 'FontDescriptor', FontName: 'ABCDEF+Aptos', Flags: 32, FontBBox: [-200, -220, 1000, 900], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 716, StemV: 80, FontFile2: program })) }));
  page.node.addContentStream(doc.context.register(doc.context.flateStream(`BT ${page.node.newFontDictionary('F0', font)} 10 Tf 60 150 Td (squashing bugs) Tj ET`)));
  const pdf = new Uint8Array(await doc.save({ useObjectStreams: false }));
  const before = await glyphs(pdf);
  const session = await open(pdf);
  try {
    const line = textOf(session);
    const choose = text => run(session, line, 'text-block.replace', { text, sourceText: line.text, semanticText: true, textBlock: true, fontSize: 10, sourceFontName: 'Aptos', pdfFontName: 'Aptos',
      fontOverride: true, fontKey: 'helvetica', fontWeight: '400', fontStyle: 'normal',
      sourceX: 60, sourceY: 142, sourceW: 70, sourceH: 10, targetSourceX: 60, targetSourceY: 142, targetSourceW: 70, targetSourceH: 10,
      block: { width: 70, height: 10, fontSize: 10, lineHeight: 1.5, align: 'left', verticalAlign: 'top', overflow: 'visible' } });
    await assert.rejects(choose(`${line.text}\nα`), error => error.details?.requiresExplicitFontChoice === true && error.details.missingCharacters.join('') === 'α');
    await choose(`${line.text}\nNew 12`);
    const now = await glyphs(api.saveDocument(pdfium, session.documentHandle));
    assert.equal(row(now, before[0].y).map(glyph => glyph.text).join(''), 'squashingbugs');
    assert.equal(row(now, before[0].y + 15).map(glyph => glyph.text).join(''), 'New12');
    assert.deepEqual([...new Set(now.map(glyph => glyph.font))], ['Helvetica']);
  } finally { api.closeEngineSession(pdfium, session); }
});

test('the size of a line is that of most of its letters, not an average with its bullet', async () => {
  const session = await open(await source(LINES['behind a larger bullet']));
  try {
    const { fontSize, stableId, members } = textOf(session);
    assert.equal(fontSize, 10);
    // Clicked, the objects of the line are bound as one text; its first one is the bullet.
    await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId, memberStableIds: members.map(member => member.stableId) });
    assert.equal(api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.stableId === stableId).fontSize, 10);
  } finally { api.closeEngineSession(pdfium, session); }
});

// govdocs1/001387.pdf, "D.4.14-1": a line moved in by spaces that are not part of its text went to the left edge in another font.
test('a line moved in by spaces stays where its first letter stands', async () => {
  const pdf = await source('/F0 10 Tf 60 150 Td (          is searched for was) Tj');
  const before = await glyphs(pdf);
  const session = await open(pdf);
  try {
    const line = textOf(session);
    const text = line.text.trim();
    assert.equal(text, 'is searched for was');
    await run(session, line, 'text.replace', { text, sourceText: text, semanticText: true, fontSize: 10, fontOverride: true, allowNaturalWidth: true, fontResourceHash: faces[0].hash, fontResourceHashes: [faces[0].hash] });
    const after = row(await glyphs(api.saveDocument(pdfium, session.documentHandle)), before[0].y);
    assert.equal(after.map(glyph => glyph.text).join(''), before.map(glyph => glyph.text).join(''));
    assert.ok(before[0].x > 85);
    near(after[0].x, before[0].x, 'the first letter');
  } finally { api.closeEngineSession(pdfium, session); }
});
