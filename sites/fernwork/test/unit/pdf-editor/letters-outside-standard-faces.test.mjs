// Letters Helvetica, Times and Courier have no code for (ł, ř, ğ, Greek, Cyrillic), in every way text gets into a file.
// Main wrote "ÿ" on the page, "?" in a stamp, nothing in a FreeText, and stacked them in a form field. Read back with Poppler.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { calloutWrite, stampWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { base14RichResources } from '../../../../../packages/pdf-editor/src/pdf-editor/text/base14-rich-frame.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { PAGE_STAMP_KINDS, stampPdfPages } from '../../../../../packages/pdf-editor/src/pdf-editor/model/page-stamps.js';
import { standardFaceForName, wrapLetters } from '../../../../../packages/pdf-editor/src/pdf-editor/text/letters-outside-standard-faces.js';

const TEXT = 'Łódź Dvořák Iğdır Ωμέγα Жук';
const poppler = ['pdftotext', 'pdffonts', 'qpdf'].every(tool => !spawnSync(tool, ['--version']).error);
const work = mkdtempSync(join(tmpdir(), 'letters-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

/** The text a file shows, annotations drawn into the page; every added font must be in the file. */
function shown(bytes) {
  const file = join(work, 'saved.pdf'), flat = join(work, 'flat.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
  return execFileSync('pdftotext', ['-layout', flat, '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\s+/gu, ' ').trim();
}
async function blank(field) {
  const document = await PDFLib.PDFDocument.create(), page = document.addPage([595, 300]);
  const font = await document.embedFont(PDFLib.StandardFonts.Helvetica);
  if (field) {
    const text = document.getForm().createTextField('name');
    if (field.multiline) text.enableMultiline();
    text.addToPage(page, { x: 40, y: 100, width: 400, height: field.height || 28, font });
    text.setFontSize(field.size ?? 14);
    text.updateAppearances(font);
  }
  return new Uint8Array(await document.save({ useObjectStreams: false, updateFieldAppearances: false }));
}
const bounds = { left: 40, bottom: 200, right: 540, top: 230 };
const insert = text => ({ type: 'object.insert', targetId: 'a', payload: { pageIndex: 0, kind: 'text', text, fontName: 'Helvetica', fontSize: 14, fillColor: '#111111', bounds,
  textBlock: true, block: { width: 500, height: 30, fontSize: 14, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' } } });
const freeText = text => ({ targetId: 'a', payload: { pageIndex: 0, subtypeName: 'freetext', bounds, contents: text, fontSize: 14, fontColor: '#111111', fontFamily: 4,
  borderColor: '#e03131', backgroundColor: '#ffffff', borderWidth: 1 } });
const WAYS = {
  'text on the page': insert,
  'a text box': freeText,
  'a callout': text => ({ targetId: 'a', payload: { pageIndex: 0, ...calloutWrite({ tip: { x: 40, y: 60 }, anchor: { x: 120, y: 200 }, value: text, style: { boxWidth: 400 } }).payload } }),
  'a stamp with a name': text => ({ targetId: 'a', payload: { pageIndex: 0, ...stampWrite({ center: { x: 250, y: 200 }, detail: text }).payload } }),
};

test('page text, text box, callout and stamp show every letter; a character no font has is refused by name', { skip: !poppler && 'poppler or qpdf missing' }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  for (const [way, command] of Object.entries(WAYS)) {
    const session = worker.open(await blank(), way.replace(/\W/gu, ''));
    await assert.rejects(worker.apply(session, [command('Kran 🚧')]), error => /“🚧”/u.test(error.message) && error.details?.code === 'character-without-font', way);
    assert.equal(session.revision, 0, `${way}: nothing changed`);
    await worker.apply(session, [command(TEXT)]);
    assert.ok(shown(await worker.save(session)).includes(TEXT), `${way}: ${shown(await worker.save(session))}`);
    worker.runtime.closeEngineSession(worker.pdfium, session);
  }
});

test('a form field: one line, sized to fit, several lines; back to Latin it is PDFium\'s again', { skip: !poppler && 'poppler or qpdf missing' }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  for (const field of [{}, { size: 0 }, { multiline: true, height: 90 }]) {
    const session = worker.open(await blank(field), `field${JSON.stringify(field)}`.replace(/\W/gu, ''));
    const saved = await PDFLib.PDFDocument.load(await worker.save(session));
    const objectNumber = saved.getPages()[0].node.Annots().get(0).objectNumber;
    const fill = value => worker.apply(session, [{ type: 'form.set-value', targetId: 'f', payload: { pageIndex: 0, objectNumber, kind: 'text', value } }]);
    await assert.rejects(fill('Kran 🚧'), /“🚧”/u);
    await fill(TEXT);
    const text = shown(await worker.save(session));
    assert.equal(text.split(TEXT).length - 1, 1, `${JSON.stringify(field)}: ${text}`);
    await fill('Latin');
    assert.equal(shown(await worker.save(session)).split('Latin').length - 1, 1);
    worker.runtime.closeEngineSession(worker.pdfium, session);
  }
});

test('a text box with such letters can be changed again, and moved', { skip: !poppler && 'poppler or qpdf missing' }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  const session = worker.open(await blank(), 'again');
  await worker.apply(session, [freeText(TEXT)]);
  const cold = worker.open(await worker.save(session), 'cold');
  const { annotationObjectNumber, ...rest } = { ...freeText('Příliš žluťoučký kůň').payload,
    annotationObjectNumber: (await PDFLib.PDFDocument.load(await worker.save(cold))).getPages()[0].node.Annots().get(0).objectNumber };
  await worker.apply(cold, [{ targetId: 'b', payload: { ...rest, annotationObjectNumber } }]);
  assert.ok(shown(await worker.save(cold)).includes('Příliš žluťoučký kůň'));
  await worker.apply(cold, [{ targetId: 'b', payload: { pageIndex: 0, annotationObjectNumber, subtypeName: 'freetext', bounds: { left: 60, bottom: 100, right: 540, top: 160 }, fontSize: 20 } }]);
  assert.ok(shown(await worker.save(cold)).includes('Příliš žluťoučký kůň'), 'a new size without its text named keeps the letters');
  await worker.apply(cold, [{ targetId: 'b', payload: { ...freeText('Plain').payload, annotationObjectNumber } }]);
  assert.ok(shown(await worker.save(cold)).includes('Plain'));
});

test('our letters stand where PDFium puts its own', { skip: !poppler && 'poppler missing' }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  // The ink of "HH": the same place with a letter behind it that Helvetica lacks.
  const ink = async command => {
    const session = worker.open(await blank(), `ink${worker.sequence = (worker.sequence || 0) + 1}`);
    await worker.apply(session, [command]);
    const file = join(work, 'ink.pdf');
    writeFileSync(file, await worker.save(session));
    worker.runtime.closeEngineSession(worker.pdfium, session);
    execFileSync('pdftoppm', ['-r', '288', '-singlefile', file, join(work, 'ink')]);
    const image = readFileSync(join(work, 'ink.ppm')), header = /^P6\s+(\d+)\s+(\d+)\s+255\s/u.exec(image.subarray(0, 40).toString('latin1'));
    const [width, height, pixels] = [Number(header[1]), Number(header[2]), image.subarray(header[0].length)];
    let [left, top, bottom] = [Infinity, Infinity, 0];
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 3;
      if (pixels[at] < 90 && pixels[at + 1] < 90 && pixels[at + 2] < 90) { left = Math.min(left, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
    }
    return { left, top, bottom };
  };
  for (const way of ['a text box', 'a callout']) {
    const [ours, theirs] = [await ink(WAYS[way]('HHłH')), await ink(WAYS[way]('HHlH'))];
    for (const edge of ['left', 'top', 'bottom']) assert.ok(Math.abs(ours[edge] - theirs[edge]) <= 2, `${way} ${edge}: ${ours[edge]} / ${theirs[edge]} (quarter points)`);
  }
});

test('watermark and header carry the letters in an embedded face', { skip: !poppler && 'poppler missing' }, async () => {
  const face = name => readFileSync(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${name}.ttf`, import.meta.url));
  for (const [stamp, wanted] of [
    [{ kind: PAGE_STAMP_KINDS.watermark, text: TEXT, faceBytes: face('LiberationSans-Bold') }, TEXT],
    [{ kind: PAGE_STAMP_KINDS.pageHeader, pageText: index => `${TEXT} ${index + 1}`, faceBytes: face('LiberationSans-Regular') }, `${TEXT} 1`],
  ]) {
    const { bytes } = await stampPdfPages(PDFLib, await blank(), stamp);
    assert.ok(shown(bytes).includes(wanted), shown(bytes));
    assert.match(execFileSync('pdffonts', [join(work, 'saved.pdf')], { encoding: 'utf8' }), /LiberationSans\S*\s+CID TrueType\s+Identity-H\s+yes yes yes/u);
  }
  await assert.rejects(stampPdfPages(PDFLib, await blank(), { kind: PAGE_STAMP_KINDS.watermark, text: 'Kran 🚧', faceBytes: face('LiberationSans-Bold') }), /“🚧”/u);
});

test('the standard face a name stands for; lines break at spaces, a long word inside itself', () => {
  for (const [name, face] of [['Helv', 'Helvetica'], ['/HeBo', 'Helvetica-Bold'], ['TiRo', 'Times-Roman'], ['CoBO', 'Courier-Bold'], ['ABCDEF+TimesNewRomanPS-BoldMT', 'Times-Bold'],
    ['ArialMT', 'Helvetica'], ['Arial,BoldItalic', 'Helvetica-BoldOblique'], ['CourierNew', 'Courier'], ['OpenSans-Italic', 'Helvetica-Oblique'], ['', 'Helvetica']]) {
    assert.equal(standardFaceForName(name), face, name);
  }
  const measure = text => text.length * 10;
  assert.deepEqual(wrapLetters('one two three', 80, measure), ['one two', 'three']);
  assert.deepEqual(wrapLetters('a verylongword b', 50, measure), ['a', 'veryl', 'ongwo', 'rd b']);
  assert.deepEqual(wrapLetters('a\n\nb', 50, measure), ['a', '', 'b']);
});

test('a field on several pages shows its value on each of them: text, choice, several fields a page', { skip: !poppler && 'poppler missing' }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create(), font = await document.embedFont('Helvetica'), form = document.getForm();
  const name = form.createTextField('name'), colour = form.createDropdown('farbe'), other = form.createTextField('anders'), list = form.createOptionList('liste');
  colour.setOptions(['Rot', 'Blau', 'Weiß']);
  list.setOptions(['eins', 'zwei', 'drei']);
  for (let index = 0; index < 4; index += 1) {
    const page = document.addPage([595, 300]);
    if (index === 2) continue; // a page without fields between them
    name.addToPage(page, { x: 40, y: 100, width: 300, height: 28, font });
    name.addToPage(page, { x: 40, y: 20, width: 300, height: 28, font });
    colour.addToPage(page, { x: 40, y: 200, width: 120, height: 24, font });
    other.addToPage(page, { x: 200, y: 200, width: 120, height: 24, font });
    list.addToPage(page, { x: 400, y: 100, width: 100, height: 60, font });
  }
  form.updateFieldAppearances(font);
  const session = worker.open(new Uint8Array(await document.save({ updateFieldAppearances: false })), 'pages');
  const annots = (await PDFLib.PDFDocument.load(await worker.save(session))).getPages()[0].node.Annots();
  const fill = (index, payload) => worker.apply(session, [{ type: 'form.set-value', targetId: 'f', payload: { pageIndex: 0, objectNumber: annots.get(index).objectNumber, ...payload } }]);
  const pages = async () => {
    const file = join(work, 'pages.pdf'), flat = join(work, 'pages-flat.pdf');
    writeFileSync(file, await worker.save(session));
    execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
    return ['1', '2', '3', '4'].map(page => execFileSync('pdftotext', ['-layout', '-f', page, '-l', page, flat, '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\s+/gu, ' ').trim());
  };
  const count = (text, word) => text.split(word).length - 1;
  for (const value of ['Berta Größe', 'Łukasz Жук', 'Berta Größe', ' vorn und hinten ']) {
    const { dirtyPages } = await fill(0, { kind: 'text', value });
    assert.equal(dirtyPages.length, 3, 'the three pages with the field are drawn anew, no other');
    const shownPages = await pages();
    assert.deepEqual(shownPages.map(text => count(text, value.trim())), [2, 2, 0, 2], `${value}: ${JSON.stringify(shownPages)}`);
  }
  // Entered on the last page it stands on the first.
  const last = (await PDFLib.PDFDocument.load(await worker.save(session))).getPages()[3].node.Annots().get(1).objectNumber;
  await worker.apply(session, [{ type: 'form.set-value', targetId: 'f', payload: { pageIndex: 3, objectNumber: last, kind: 'text', value: 'von hinten' } }]);
  assert.deepEqual((await pages()).map(text => count(text, 'von hinten')), [2, 2, 0, 2]);
  await fill(2, { kind: 'choice', value: 'Blau', optionIndex: 1 });
  assert.deepEqual((await pages()).map(text => count(text, 'Blau')), [1, 1, 0, 1]);
  await fill(2, { kind: 'choice', value: 'Weiß', optionIndex: 2 });
  assert.deepEqual((await pages()).map(text => [count(text, 'Blau'), count(text, 'Weiß')].join()), ['0,1', '0,1', '0,0', '0,1']);
  await fill(0, { kind: 'text', value: '' });
  assert.ok((await pages()).every(text => !text.includes('hinten')), 'emptied on every page');
  const saved = (await PDFLib.PDFDocument.load(await worker.save(session))).getForm();
  assert.deepEqual([saved.getTextField('name').getText() || '', saved.getDropdown('farbe').getSelected()[0], saved.getTextField('anders').getText() || ''], ['', 'Weiß', '']);
});

test('a text box changed again, with styles of its own: Latin, other letters, Latin, and Undo\'s way back', { skip: !poppler && 'poppler missing' }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  const session = worker.open(await blank(), 'changedagain');
  await worker.apply(session, [insert('Feld')]);
  const style = (resourceId, weight) => ({ resourceId, family: 'Helvetica', weight, style: 'normal', fontSize: 14, color: '#111111ff' });
  const replace = (text, bold = 0) => ({ type: 'text-block.replace', targetId: 'a', payload: { pageIndex: 0, textFrame: true, text, fontSize: 14, fontKey: 'helvetica', fontWeight: '400', fontStyle: 'normal',
    fontOverride: false, fontResourceHash: '', fontResourceHashes: [], color: '#111111', block: { width: 500, height: 30, fontSize: 14, align: 'left', verticalAlign: 'top', lineHeight: 1.2, overflow: 'visible' },
    richTextDocument: { version: 1, ...createRichTextDocument({ text, fontResources: base14RichResources().filter(item => item.family === 'Helvetica' && item.style === 'normal'),
      defaultCharacterStyle: style(regular, '400'), runs: bold ? [{ start: 0, end: bold, style: style(boldFace, '700') }, { start: bold, end: text.length, style: style(regular, '400') }] : [{ start: 0, end: text.length, style: style(regular, '400') }] }) } } });
  const [regular, boldFace] = ['400', '700'].map(weight => base14RichResources().find(item => item.family === 'Helvetica' && item.weight === weight && item.style === 'normal').resourceId);
  for (const [text, bold] of [[TEXT, 0], ['Zurück', 0], [TEXT, 4], [`${TEXT} noch einmal`, 0], ['Schluss', 0]]) {
    await worker.apply(session, [replace(text, bold)]);
    assert.equal(shown(await worker.save(session)), text);
    if (bold) assert.match(execFileSync('pdffonts', [join(work, 'saved.pdf')], { encoding: 'utf8' }), /LiberationSans-Bold/u, 'bold stays bold');
  }
  await assert.rejects(worker.apply(session, [replace('Kran 🚧')]), /“🚧”/u);
  assert.equal(shown(await worker.save(session)), 'Schluss');
});
