import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import {
  TEXT_BOX_FREE_TEXT_SWITCH,
  dropDetachedTextBoxFreeTexts,
  isTextBoxFreeTextCommand,
  isTextBoxFreeTextName,
  textBoxFreeTextEnabled,
  textBoxFreeTextGenerationTarget,
  textBoxFreeTextName,
  textBoxMeetsDrawnShape,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-box-free-text.js';

const storage = value => ({ getItem: key => (key === TEXT_BOX_FREE_TEXT_SWITCH ? value : null) });

test('the text box FreeText switch is on unless set to off', () => {
  assert.equal(textBoxFreeTextEnabled(storage(null)), true);
  assert.equal(textBoxFreeTextEnabled(storage('freetext')), true);
  assert.equal(textBoxFreeTextEnabled(storage('off')), false);
  assert.equal(textBoxFreeTextEnabled({ getItem() { throw new Error('blocked'); } }), true);
  assert.equal(textBoxFreeTextEnabled(null), true);
});

test('a text box meets any drawn shape of its page by box, filled or not', () => {
  const subtype = item => ({ rect: 'square', ellipse: 'circle', arrow: 'line', draw: 'ink', text: 'freetext' })[item.type];
  const box = { id: 't', pageId: 'p1', x: 100, y: 100, w: 80, h: 20 };
  const shape = (type, x, y, extra = {}) => ({ id: `${type}-${x}`, type, pageId: 'p1', x, y, w: 50, h: 50, ...extra });
  assert.equal(textBoxMeetsDrawnShape([shape('rect', 150, 90)], box, subtype), true);
  assert.equal(textBoxMeetsDrawnShape([shape('ellipse', 60, 60)], box, subtype), true);
  assert.equal(textBoxMeetsDrawnShape([shape('draw', 170, 110)], box, subtype), true);
  // A horizontal arrow has no height: it still counts.
  assert.equal(textBoxMeetsDrawnShape([shape('arrow', 90, 110, { h: 0 })], box, subtype), true);
  assert.equal(textBoxMeetsDrawnShape([shape('rect', 300, 300)], box, subtype), false);
  assert.equal(textBoxMeetsDrawnShape([shape('rect', 150, 90, { pageId: 'p2' })], box, subtype), false);
  assert.equal(textBoxMeetsDrawnShape([shape('rect', 150, 90, { deleted: true })], box, subtype), false);
  // Another text box is no drawn shape.
  assert.equal(textBoxMeetsDrawnShape([shape('text', 150, 90)], box, subtype), false);
});

test('names, generation targets and commands of a text box FreeText', () => {
  assert.equal(textBoxFreeTextName('a-1'), 'fwtb-a-1');
  assert.equal(textBoxFreeTextName('a (b)'), 'fwtb-a__b_');
  assert.equal(isTextBoxFreeTextName('fwtb-a-1'), true);
  assert.equal(isTextBoxFreeTextName('fwtb-'), false);
  assert.equal(isTextBoxFreeTextName('other'), false);
  assert.notEqual(textBoxFreeTextGenerationTarget('a', 'x'), textBoxFreeTextGenerationTarget('a', 'y'));
  assert.equal(isTextBoxFreeTextCommand({ payload: { textBoxAppearance: true } }), true);
  assert.equal(isTextBoxFreeTextCommand({ payload: { subtypeName: 'freetext' } }), false);
});

async function fileWithGenerations() {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const context = pdf.context;
  const name = key => PDFLib.PDFName.of(key);
  const generation = (label, withFont) => {
    const font = withFont ? context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: `Gen${label}` })) : null;
    const resources = font ? context.obj({ Font: { F1: font } }) : context.obj({});
    const stream = context.register(context.stream(`BT /F1 12 Tf (${label}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20], Resources: resources }));
    const annotation = context.obj({
      Type: 'Annot', Subtype: 'FreeText', Rect: [10, 10, 110, 30], P: page.ref,
      NM: PDFLib.PDFString.of('fwtb-a1'), AP: { N: stream },
    });
    return { ref: context.register(annotation), stream, font };
  };
  const attached = generation('now', true);
  const detached = generation('before', true);
  const detachedPlain = generation('undone', false);
  // A detached annotation of another kind stays (it is not ours to remove).
  const foreign = context.register(context.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [0, 0, 1, 1], NM: PDFLib.PDFString.of('other') }));
  page.node.set(name('Annots'), context.obj([attached.ref]));
  return { pdf, attached, detached, detachedPlain, foreign };
}

test('Save drops detached text box FreeText generations and only what they alone use', async () => {
  const { pdf, attached, detached, detachedPlain, foreign } = await fileWithGenerations();
  const removed = dropDetachedTextBoxFreeTexts(pdf, PDFLib);
  assert.equal(removed, 5);
  const has = ref => Boolean(pdf.context.lookup(ref));
  for (const ref of [attached.ref, attached.stream, attached.font, foreign]) assert.equal(has(ref), true);
  for (const ref of [detached.ref, detached.stream, detached.font, detachedPlain.ref, detachedPlain.stream]) {
    assert.equal(has(ref), false);
  }
  // The page the generations point to (/P) stays.
  assert.equal(pdf.getPageCount(), 1);
  const reloaded = await PDFLib.PDFDocument.load(await pdf.save({ useObjectStreams: false }));
  assert.equal(reloaded.getPageCount(), 1);
  assert.equal(dropDetachedTextBoxFreeTexts(reloaded, PDFLib), 0);
});

test('a font a detached generation shares with the attached one stays', async () => {
  const { pdf, attached, detached } = await fileWithGenerations();
  const resources = pdf.context.lookup(detached.stream).dict.get(PDFLib.PDFName.of('Resources'));
  resources.set(PDFLib.PDFName.of('Font'), pdf.context.obj({ F1: attached.font }));
  dropDetachedTextBoxFreeTexts(pdf, PDFLib);
  assert.ok(pdf.context.lookup(attached.font));
  assert.equal(pdf.context.lookup(detached.stream), undefined);
});

test('a text box record is ours only with our name, its text and the size of its /Rect', async () => {
  const { textBoxFreeTextRecord, parseTextBoxFreeTextRecord } =
    await import('../../../../../packages/pdf-editor/src/pdf-editor/model/text-box-free-text.js');
  const record = JSON.stringify(textBoxFreeTextRecord({
    frame: { left: 100, bottom: 200, right: 300, top: 230 },
    apBounds: { left: 99, bottom: 199, right: 301, top: 231 },
    textBox: { text: 'Raum', fontSize: 22, color: '#111111', unknown: 'dropped' },
  }));
  const rect = { left: 109, bottom: 189, right: 311, top: 221 };
  const ours = parseTextBoxFreeTextRecord({ name: 'fwtb-a', record, contents: 'Raum', rect });
  // Moved by another program: the frame moves along.
  assert.deepEqual(ours.frame, { left: 110, bottom: 190, right: 310, top: 220 });
  assert.deepEqual(ours.style, { fontSize: 22, color: '#111111' });
  for (const foreign of [
    { name: 'other', record, contents: 'Raum', rect },
    { name: 'fwtb-a', record: 'not json', contents: 'Raum', rect },
    { name: 'fwtb-a', record: JSON.stringify({ v: 2 }), contents: 'Raum', rect },
    { name: 'fwtb-a', record, contents: 'Raum (edited elsewhere)', rect },
    { name: 'fwtb-a', record, contents: 'Raum', rect: { left: 109, bottom: 189, right: 400, top: 221 } },
    { name: 'fwtb-a', record: undefined, contents: 'Raum', rect },
  ]) assert.equal(parseTextBoxFreeTextRecord(foreign), null, JSON.stringify(foreign).slice(0, 80));
});

test('/RC writes one span per style run and one paragraph per line, /DS the default style', async () => {
  const { textBoxRichTextEntries } =
    await import('../../../../../packages/pdf-editor/src/pdf-editor/model/text-box-free-text.js');
  const style = weight => ({ family: 'Montserrat', fontSize: 22, weight, style: 'normal', color: '#112233ff' });
  const { rc, ds } = textBoxRichTextEntries({
    text: 'a <b>\nc',
    richTextDocument: {
      text: 'a <b>\nc', defaultCharacterStyle: style('400'),
      runs: [{ start: 0, end: 2, style: style('400') }, { start: 2, end: 5, style: style('700') }, { start: 5, end: 7, style: style('400') }],
      paragraphs: [{ style: { alignment: 'center' } }, { style: { alignment: 'start' } }],
    },
    fallback: { family: 'Helvetica', fontSize: 12, color: '#000000' },
  });
  assert.match(rc, /^<\?xml version="1.0"\?><body xmlns="http:\/\/www.w3.org\/1999\/xhtml"/);
  assert.match(rc, /<p dir="ltr" style="text-align:center"><span [^>]*font-weight:normal[^>]*>a <\/span><span [^>]*font-weight:bold[^>]*>&lt;b&gt;<\/span><\/p>/);
  assert.match(rc, /<p dir="ltr" style="text-align:left"><span [^>]*color:#112233[^>]*>c<\/span><\/p><\/body>$/);
  assert.equal(ds, 'font: 22pt Montserrat; text-align:center; color:#112233');
  const plain = textBoxRichTextEntries({ text: 'x', fallback: { family: 'Times', fontSize: 9.5, weight: '700', color: '#ff0000' } });
  assert.match(plain.rc, /font-family:Times;font-size:9.5pt;font-weight:bold/);
  assert.equal(plain.ds, 'font: bold 9.5pt Times; text-align:left; color:#ff0000');
});

test('a Text box record (kind textbox) keeps its face and frame style and comes back as that kind', async () => {
  const { textBoxFreeTextRecord, parseTextBoxFreeTextRecord, isTextBoxFreeTextCommand } =
    await import('../../../../../packages/pdf-editor/src/pdf-editor/model/text-box-free-text.js');
  const bounds = { left: 10, bottom: 20, right: 210, top: 50 };
  const record = JSON.stringify({ ...textBoxFreeTextRecord({ frame: bounds, apBounds: bounds, textBox: {
    text: 'Box', fontSize: 16, fontFamily: 'Montserrat', embeddedFontFamily: 'Montserrat', fontResourceHash: 'a'.repeat(64),
    createdFreeText: 'box', backgroundColor: '#ffffff', borderColor: '#e03131', borderWidth: 1, x: 99,
  } }), kind: 'textbox' });
  const parsed = parseTextBoxFreeTextRecord({ name: 'fwtb-b', record, contents: 'Box', rect: bounds });
  assert.equal(parsed.kind, 'textbox');
  assert.deepEqual(parsed.style, { fontSize: 16, fontFamily: 'Montserrat', embeddedFontFamily: 'Montserrat',
    fontResourceHash: 'a'.repeat(64), createdFreeText: 'box', backgroundColor: '#ffffff', borderColor: '#e03131', borderWidth: 1 });
  assert.equal(parseTextBoxFreeTextRecord({ name: 'fwtb-b', record: record.replace('"textbox"', '"text"'), contents: 'Box', rect: bounds }).kind, 'text');
  assert.equal(isTextBoxFreeTextCommand({ payload: { textOverlay: { resourceHash: 'x' } } }), true);
});
