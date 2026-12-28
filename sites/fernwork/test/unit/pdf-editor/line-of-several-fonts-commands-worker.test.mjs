import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { subsetTrueTypeFont } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { mupdfGlyphs } from '../../support/text-edit-measure.mjs';

// A line with completed letters is several PDF objects in several fonts (lineFontPlan). Whatever is done to it, it is
// done to all of it and no letter turns into another: moving such a line inside a Form, and a new size anywhere, once
// wrote "ÿ" for "α". Each command runs on the page and inside a Form, on the line just edited and on the file saved and
// opened again, bound as the shell binds it; the saved text is read by Poppler, the letters by MuPDF.

const root = new URL('../../../../../', import.meta.url);
const require = createRequire(new URL('sites/fernwork/package.json', root));
const { PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } = require('pdf-lib');
const face = async name => {
  const bytes = await readFile(new URL(`packages/pdf-editor/assets/fallback-fonts/latin/${name}`, root));
  return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
};
const [regular, bold] = [await face('LiberationSans-Regular.ttf'), await face('LiberationSans-Bold.ttf')];
// The program of the line's first font as the shell reads it out of the file: without the completed letters.
const own = { bytes: subsetTrueTypeFont(new Uint8Array(regular.bytes), [...new Set('Zweite Zeile Welt')].map(letter => letter.codePointAt(0))).bytes };
own.hash = createHash('sha256').update(own.bytes).digest('hex');
const LINE = 'Zweite α Zeile β Welt';
const NEIGHBOUR = 'Nachbar';

const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const filename = fileURLToPath(workerUrl);
const names = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage',
  'putSessionResource', 'saveDocument', 'bindSessionSemanticTextWithCapabilities', 'fidelityBaselineYieldChannel'];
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

let counter = 0;
const sessions = [];
test.afterEach(() => { for (const session of sessions.splice(0)) api.closeEngineSession(pdfium, session); });
async function open(bytes) {
  counter += 1;
  const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(bytes), requestedSessionId: `s${counter}`, warmFidelityBaseline: false } });
  sessions.push(session);
  for (const { hash, bytes: program } of [regular, bold, own]) {
    await api.putSessionResource(pdfium, session, { hash, kind: 'font', bytes: new Uint8Array(program), format: 'ttf' });
  }
  return session;
}
const save = session => api.saveDocument(pdfium, session.documentHandle);
const lines = session => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines;
const line = session => lines(session).find(item => item.text !== NEIGHBOUR);
function command(session, type, payload) {
  counter += 1;
  return api.applySessionTransaction(pdfium, session, { transactionId: `t${counter}`, revision: session.revision,
    payload: { commands: [{ commandId: `c${counter}`, type, targetId: line(session).stableId, payload }] } });
}
const write = (session, text, extra) => command(session, 'text.replace', { text, sourceText: line(session).text, semanticText: true,
  fontOverride: false, allowNaturalWidth: true, ...extra });
const completed = { fontSupplement: { hashes: [regular.hash], sameFamily: true } };

async function source(form, pieces = '(Zweite Zeile Welt) Tj') {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (form) {
    const holder = doc.context.register(doc.context.stream(
      `BT /F0 24 Tf 1 0 0 1 20 96 Tm ${pieces} ET BT /F0 12 Tf 1 0 0 1 20 40 Tm (${NEIGHBOUR}) Tj ET`,
      { Type: 'XObject', Subtype: 'Form', BBox: [0, -600, 555, 240], Resources: { Font: { F0: font.ref } } }));
    const name = page.node.newXObject('Holder', holder);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 40, 600), drawObject(name), popGraphicsState());
  } else {
    page.drawText('Zweite Zeile Welt', { x: 60, y: 696, size: 24, font });
    page.drawText(NEIGHBOUR, { x: 60, y: 640, size: 12, font });
  }
  return doc.save({ useObjectStreams: false });
}

async function read(bytes) {
  const folder = mkdtempSync(join(tmpdir(), 'fw-several-fonts-'));
  try {
    const file = join(folder, 'a.pdf');
    writeFileSync(file, bytes);
    execFileSync('qpdf', ['--check', file], { stdio: 'ignore' });
    const text = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    const all = await mupdfGlyphs(file, 1);
    return { text: text.filter(item => item !== NEIGHBOUR), neighbour: text.includes(NEIGHBOUR), all,
      glyphs: all.filter(glyph => glyph.text.trim() && glyph.size > 12.5) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const COMMANDS = {
  move: { run: session => command(session, 'object.transform', { matrix: [1, 0, 0, 1, 90, 600] }) },
  scale: { run: session => command(session, 'object.transform', { matrix: [1.5, 0, 0, 1.5, 60, 600] }), size: 1.5 },
  turn: { run: session => command(session, 'object.transform', { matrix: [0, 1, -1, 0, 300, 300] }), turned: true },
  copy: { run: session => command(session, 'object.duplicate', { newStableId: 'pdf-object-copy0001', dx: 0, dy: -100 }), copies: 2 },
  delete: { run: session => command(session, 'object.delete', {}), copies: 0 },
  colour: { run: session => command(session, 'object.set-properties', { fillColor: [200, 0, 0, 255] }), colour: true },
  'another size': { run: session => write(session, LINE, { fontSize: 30, fontSizeOverride: true }), size: 1.25 },
  bold: { run: session => write(session, LINE, { fontOverride: true, fontResourceHash: bold.hash, fontResourceHashes: [bold.hash], fontWeight: '700' }), size: 1 },
  'another size, with the font program the shell sends along': {
    run: session => write(session, LINE, { fontSize: 30, fontSizeOverride: true, fontResourceHash: own.hash, fontResourceHashes: [own.hash] }), size: 1.25 },
  'a style in the program of its first font': { run: async session => {
    const styled = { fontOverride: true, fontResourceHash: own.hash, fontResourceHashes: [own.hash] };
    // Never a box for a letter the line shows: the face for it is asked for, and the second try brings it.
    await assert.rejects(write(session, LINE, styled), error => error.details?.shownLetters === true &&
      error.details.missingCharacters.join('') === 'αβ' && error.details.requiresExplicitFontChoice === true);
    await write(session, LINE, { ...styled, ...completed });
  }, pieces: true },
  'more text': { run: session => write(session, `${LINE}γ`, completed), text: `${LINE}γ` },
};

for (const form of [false, true]) {
  const pdf = await source(form);
  const edited = async () => {
    const session = await open(pdf);
    await write(session, 'Zweite α Zeile Welt', completed);
    await write(session, LINE, completed);
    return session;
  };
  for (const reopened of [false, true]) {
    for (const [name, { run, copies = 1, size = 1, text = LINE, colour, pieces, turned }] of Object.entries(COMMANDS)) {
      test(`${name}: a line of several fonts${form ? ' inside a Form' : ''}${reopened ? ', saved and opened again' : ''}`, async () => {
        let session = await edited();
        if (reopened) session = await open(save(session));
        const before = await read(save(session));
        assert.deepEqual(before.text, [LINE]);
        assert.equal(lines(session).length, 2, 'the line and its neighbour');
        const { stableId, members } = line(session);
        assert.ok(members.length > 1, 'the line is several objects');
        await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId,
          memberStableIds: members.map(member => member.stableId) });
        assert.equal(line(session).text, LINE, 'bound, the line reads the same');
        await run(session);
        const after = await read(save(session));
        // Poppler before 26 gives every word of a turned line a line of its own (24.02 on the test machine).
        assert.deepEqual(turned ? [after.text.join(' ')] : after.text, Array(copies).fill(text));
        const spaces = glyphs => glyphs.filter(glyph => !glyph.text.trim()).length;
        assert.equal(spaces(after.all), copies * spaces(before.all), 'no space is added or lost');
        assert.ok(after.neighbour, 'the neighbour stays');
        // A frame of two fonts inside a Form is several fields still (interne Notiz frame-of-two-fonts-inside-a-form-is-several-fields).
        if (!(form && pieces)) assert.equal(lines(session).length, copies + 1, 'every copy is one line');
        assert.ok(after.glyphs.every(glyph => glyph.gid !== '0' && Math.abs(glyph.em - 24 * size) < 0.1), 'every letter is drawn, at one size');
        if (colour) assert.equal(new Set(after.glyphs.map(glyph => glyph.color)).size, 1, 'every letter has the new colour');
      });
    }
  }
}

test('pieces of one font inside a Form become one object when moved, and the line can still be edited', async () => {
  const session = await open(await source(true, '(Zweite ) Tj (Zeile ) Tj (Welt) Tj'));
  const bind = async () => {
    const { stableId, members } = line(session);
    await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId,
      memberStableIds: members.map(member => member.stableId) });
    return members.length;
  };
  assert.equal(await bind(), 3);
  await command(session, 'object.transform', { matrix: [1, 0, 0, 1, 90, 600], semanticText: true, sourceText: 'Zweite Zeile Welt' });
  // The binding kept the three pieces it knew: the moved line showed a lock and took no double click.
  assert.equal(await bind(), 1);
  await write(session, 'Zweite Zeile neu', completed);
  assert.deepEqual((await read(save(session))).text, ['Zweite Zeile neu']);
});

test('a new size and a colour in one step on a line of pieces: the colour goes on the line the size wrote', async () => {
  // "Smaller" after a colour sends both. The colour looked for the pieces that were gone, and the session closed for editing and saving.
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const key = page.node.newFontDictionary('F0', (await doc.embedFont(StandardFonts.Helvetica)).ref).asString().slice(1);
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(
    `BT /${key} 24 Tf 1 0 0 1 60 696 Tm (Zweite ) Tj (Zeile ) Tj (Welt) Tj ET BT /${key} 12 Tf 1 0 0 1 60 640 Tm (${NEIGHBOUR}) Tj ET`)));
  const session = await open(await doc.save({ useObjectStreams: false }));
  const { stableId, members } = line(session);
  assert.equal(members.length, 3);
  await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId,
    memberStableIds: members.map(member => member.stableId) });
  await api.applySessionTransaction(pdfium, session, { transactionId: 'both', revision: session.revision, payload: { commands: [
    { commandId: 'size', type: 'text.replace', targetId: stableId, payload: { text: 'Zweite Zeile Welt', sourceText: 'Zweite Zeile Welt',
      semanticText: true, fontOverride: false, allowNaturalWidth: true, fontSize: 30, fontSizeOverride: true } },
    { commandId: 'colour', type: 'object.set-properties', targetId: stableId, payload: { semanticText: true, fillColor: [200, 0, 0, 255] } },
  ] } });
  const after = await read(save(session));
  assert.deepEqual(after.text, ['Zweite Zeile Welt']);
  assert.ok(after.neighbour);
  assert.ok(after.glyphs.every(glyph => Math.abs(glyph.em - 30) < 0.1), 'the new size');
  assert.deepEqual([...new Set(after.glyphs.map(glyph => glyph.color))].length, 1, 'one colour');
});

test('a line with a raised "th" in it keeps its space when it is bound, coloured and made smaller', async () => {
  // The space is a gap (its own little object is no part of the line): bound, the line read "240Ausgabe", and the next change wrote it so.
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const key = page.node.newFontDictionary('F0', font.ref).asString().slice(1);
  let x = 60;
  const parts = [['folgt der 240', 24, 696], ['th', 12, 706], [' ', 24, 696], ['Ausgabe', 24, 696]].map(([text, size, y]) => {
    const part = `q BT /${key} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${text}) Tj ET Q`;
    x += font.widthOfTextAtSize(text, size);
    return part;
  });
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(parts.join('\n'))));
  const session = await open(await doc.save({ useObjectStreams: false }));
  const listed = () => lines(session).find(item => item.text.startsWith('folgt'));
  const TEXT = 'folgt der 240 Ausgabe';
  assert.equal(listed().text, TEXT);
  const { stableId, members } = listed();
  assert.equal(members.length, 2);
  const bound = await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId,
    memberStableIds: members.map(member => member.stableId) });
  assert.equal(bound.descriptor.text, TEXT, 'bound');
  const step = (type, payload) => api.applySessionTransaction(pdfium, session, { transactionId: type, revision: session.revision,
    payload: { commands: [{ commandId: type, type, targetId: stableId, payload: { semanticText: true, sourceText: TEXT, ...payload } }] } });
  await step('object.set-properties', { fillColor: [200, 0, 0, 255] });
  assert.equal(listed().text, TEXT, 'coloured');
  await step('text.replace', { text: listed().text, fontOverride: false, allowNaturalWidth: true, fontSize: 22, fontSizeOverride: true });
  assert.equal(listed().text, TEXT, 'smaller');
  // Poppler reads the raised letters in between, on a row of their own or not.
  assert.equal((await read(save(session))).text.join(' ').replace(/ ?th/u, ''), TEXT, 'in the file');
});

test('a new size leaves every letter and gap of a line as it is drawn, scaled', async () => {
  // Written anew by its text the line lost them: its font has no space, as in LaTeX files, and only a ToUnicode table says which
  // letters its codes are.
  const LETTERS = { Z: 'С', w: 'в', e: 'е', i: 'и', t: 'т', l: 'л' };
  const program = subsetTrueTypeFont(new Uint8Array(regular.bytes), [...'ZweitZl'].map(letter => letter.codePointAt(0))).bytes;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const { context } = doc;
  const descriptor = context.register(context.obj({ Type: 'FontDescriptor', FontName: 'ABCDEF+NoSpace', Flags: 4, FontBBox: [-543, -303, 1301, 981],
    ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 687, StemV: 80,
    FontFile2: context.register(context.flateStream(program, { Length1: program.byteLength })) }));
  const hex = value => value.toString(16).padStart(4, '0');
  const toUnicode = context.register(context.stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange ${Object.keys(LETTERS).length} beginbfchar
${Object.entries(LETTERS).map(([code, letter]) => `<${code.codePointAt(0).toString(16)}> <${hex(letter.codePointAt(0))}>`).join('\n')}
endbfchar endcmap end end`));
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+NoSpace', ToUnicode: toUnicode,
    FirstChar: 90, LastChar: 119, Widths: Array.from({ length: 30 }, (_, index) => ({ Z: 611, e: 556, i: 222, l: 222, t: 278, w: 722 })[String.fromCharCode(90 + index)] || 0),
    FontDescriptor: descriptor }));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F0: font } }));
  page.node.set(PDFName.of('Contents'), context.register(context.stream('BT /F0 24 Tf 1 0 0 1 60 696 Tm (Zweite) Tj ET BT /F0 24 Tf 1 0 0 1 144 696 Tm [(Zei) -5 (le) -300 (Zeile)] TJ ET')));
  const session = await open(await doc.save({ useObjectStreams: false }));
  const before = await read(save(session));
  assert.deepEqual(before.text, ['Свеите Сеиле Сеиле']);
  const { stableId, text, members } = line(session);
  assert.equal(members.length, 2);
  await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId,
    memberStableIds: members.map(member => member.stableId) });
  await api.applySessionTransaction(pdfium, session, { transactionId: 'smaller', revision: session.revision, payload: { commands: [
    { commandId: 'smaller', type: 'text.replace', targetId: stableId, payload: { text, sourceText: text, semanticText: true, fontOverride: false,
      allowNaturalWidth: true, fontSize: 12.6, fontSizeOverride: true } }] } });
  const after = await read(save(session));
  assert.deepEqual(after.text, ['Свеите Сеиле Сеиле']);
  assert.deepEqual(after.glyphs.map(glyph => glyph.gid), before.glyphs.map(glyph => glyph.gid), 'the same glyphs');
  assert.ok(after.glyphs.every((glyph, index) => Math.abs(glyph.x - 60 - (before.glyphs[index].x - 60) * 12.6 / 24) < 0.05), 'each at its place, scaled');
  assert.ok(Math.abs(line(session).fontSize - 12.6) < 0.001);
});

test('letters drawn as capitals behind /ActualText stay when text is added to their line', async () => {
  // A form writes "Name" as N and AME and says /ActualText "ame": PDFium tells all three letters at the A. "ME" was lost.
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const key = page.node.newFontDictionary('F0', font.ref).asString().slice(1);
  const at = (60 + font.widthOfTextAtSize('N', 24)).toFixed(3);
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(
    `BT /${key} 24 Tf 1 0 0 1 60 696 Tm (N) Tj ET /Span <</ActualText (ame)>> BDC BT /${key} 24 Tf 1 0 0 1 ${at} 696 Tm (AME) Tj ET EMC`)));
  const session = await open(await doc.save({ useObjectStreams: false }));
  const before = await read(save(session));
  assert.equal(line(session).text, 'Name');
  await write(session, 'Name neu', completed);
  const after = await read(save(session));
  assert.deepEqual(after.glyphs.slice(0, 4).map(glyph => glyph.gid), before.glyphs.map(glyph => glyph.gid), 'NAME is still drawn');
  assert.ok(after.glyphs.slice(0, 4).every((glyph, index) => Math.abs(glyph.x - before.glyphs[index].x) < 0.05), 'at its place');
  assert.deepEqual(after.text, ['NAME neu']);
});

for (const order of ['in place', 'first', 'last']) test(`spaces drawn ${order} as objects of their own go along when a line gets another size`, async () => {
  // Google Docs writes every letter and every space as an object. Left at their places the spaces stood between other letters.
  const TEXT = 'Simple is better than complex';
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const key = page.node.newFontDictionary('F0', font.ref).asString().slice(1);
  let x = 60;
  const pieces = [...TEXT].map(letter => {
    const part = `BT /${key} 24 Tf 1 0 0 1 ${x.toFixed(3)} 696 Tm (${letter}) Tj ET`;
    x += font.widthOfTextAtSize(letter, 24);
    return { part, space: letter === ' ' };
  });
  if (order !== 'in place') pieces.sort((a, b) => (Number(a.space) - Number(b.space)) * (order === 'last' ? 1 : -1));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(pieces.map(p => p.part).join('\n'))));
  const session = await open(await doc.save({ useObjectStreams: false }));
  const { stableId, text, members } = line(session);
  assert.equal(text, TEXT);
  await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId,
    memberStableIds: members.map(member => member.stableId) });
  await write(session, TEXT, { fontSize: 18, fontSizeOverride: true });
  const saved = await open(save(session));
  assert.deepEqual(lines(saved).map(item => item.text), [TEXT]);
  const after = await read(save(session));
  const byPosition = [...after.all].sort((a, b) => a.x - b.x);
  assert.deepEqual(byPosition.map(glyph => glyph.text).join(''), TEXT);
  if (order === 'in place') assert.deepEqual(after.all.map(glyph => glyph.text).join(''), TEXT);
  assert.ok(after.all.every(glyph => Math.abs(glyph.em - 18) < 0.05), 'the spaces, too');
});

test('a line of a standard font made larger is read in its new size when the file is opened again', async () => {
  // Scaled, the Size field showed the font operator's 22 after opening, and the next style went on from it.
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.drawText('Probe Text', { x: 60, y: 696, size: 22, font: await doc.embedFont(StandardFonts.Courier) });
  page.drawText(NEIGHBOUR, { x: 60, y: 640, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  const session = await open(await doc.save({ useObjectStreams: false }));
  const sizes = async from => {
    const { stableId, members, fontSize } = line(from);
    const bound = await api.bindSessionSemanticTextWithCapabilities(pdfium, from, { pageIndex: 0, carrierStableId: stableId,
      memberStableIds: members.map(member => member.stableId) });
    return [fontSize, bound.descriptor.richTextDocument.defaultCharacterStyle.fontSize].map(Math.round);
  };
  assert.deepEqual(await sizes(session), [22, 22]);
  await write(session, 'Probe Text', { fontSize: 30, fontSizeOverride: true });
  assert.deepEqual(await sizes(session), [30, 30]);
  assert.deepEqual(await sizes(await open(save(session))), [30, 30]);
});

/** "Zweite Zeile Welt" at 24 in a font of the file with just these letters. */
function embeddedLine(doc, page) {
  const { context } = doc;
  const descriptor = context.register(context.obj({ Type: 'FontDescriptor', FontName: 'ABCDEF+Own', Flags: 32, FontBBox: [-543, -303, 1301, 981],
    ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 687, StemV: 80,
    FontFile2: context.register(context.flateStream(own.bytes, { Length1: own.bytes.byteLength })) }));
  const widths = { ' ': 278, W: 944, Z: 611, e: 556, i: 222, l: 222, t: 278, w: 722 };
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+Own', Encoding: 'WinAnsiEncoding', FirstChar: 32,
    LastChar: 119, Widths: Array.from({ length: 88 }, (_, index) => widths[String.fromCharCode(32 + index)] || 0), FontDescriptor: descriptor }));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F0: font } }));
  page.node.set(PDFName.of('Contents'), context.register(context.stream('BT /F0 24 Tf 1 0 0 1 60 696 Tm (Zweite Zeile Welt) Tj ET')));
}

test('a second new size after opening the file goes on from the first, in a standard font and in a font of the file', async () => {
  for (const embedded of [false, true]) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    if (embedded) embeddedLine(doc, page);
    else page.drawText('Zweite Zeile Welt', { x: 60, y: 696, size: 24, font: await doc.embedFont(StandardFonts.Helvetica) });
    const seen = async session => {
      const { stableId, members, fontSize, text } = line(session);
      const { descriptor } = await api.bindSessionSemanticTextWithCapabilities(pdfium, session, { pageIndex: 0, carrierStableId: stableId,
        memberStableIds: members.map(member => member.stableId) });
      return { text, sizes: [fontSize, descriptor.fontSize, descriptor.richTextDocument?.defaultCharacterStyle.fontSize ?? fontSize].map(size => Number(size.toFixed(3))) };
    };
    let session = await open(await doc.save({ useObjectStreams: false }));
    for (const size of [23, 22]) {
      await seen(session);
      await write(session, 'Zweite Zeile Welt', { fontSize: size, fontSizeOverride: true });
      session = await open(save(session));
      assert.deepEqual(await seen(session), { text: 'Zweite Zeile Welt', sizes: [size, size, size] }, `${embedded ? 'font of the file' : 'standard font'}, ${size}`);
      const drawn = (await read(save(session))).glyphs;
      assert.equal(drawn.length, 15);
      assert.ok(drawn.every(glyph => Math.abs(glyph.em - size) < 0.01), 'drawn in it');
    }
  }
});

test('a new size and then another font: the file is opened with the size that is seen', async () => {
  // The size scaled the letters, Courier took the scale along, and the Size field read the font operator: 10.55 for 15.55.
  const doc = await PDFDocument.create();
  embeddedLine(doc, doc.addPage([595, 842]));
  const session = await open(await doc.save({ useObjectStreams: false }));
  await write(session, 'Zweite Zeile Welt', { fontSize: 30, fontSizeOverride: true });
  await write(session, 'Zweite Zeile Welt', { fontOverride: true, fontKey: 'courier', fontSize: 30 });
  const reopened = await open(save(session));
  const { stableId, members, fontSize } = line(reopened);
  assert.ok(Math.abs(fontSize - 30) < 0.01);
  const { descriptor } = await api.bindSessionSemanticTextWithCapabilities(pdfium, reopened, { pageIndex: 0, carrierStableId: stableId,
    memberStableIds: members.map(member => member.stableId) });
  assert.ok(Math.abs((descriptor.richTextDocument?.defaultCharacterStyle.fontSize ?? fontSize) - 30) < 0.01, 'the size in the field');
});
