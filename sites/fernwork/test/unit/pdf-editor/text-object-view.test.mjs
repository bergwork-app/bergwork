// Umbau U2b (docs/pdf/UMBAU-2026-11.md, "U2"): one read view of a text object. PDFium's value, overlaid by the user's
// open change; the PDF.js row only for what it reads from the same PDF; unknown stays null, never 0, black or Helvetica.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TEXT_VIEW_ORIGIN, itemWithTextObjectView, textObjectView, textViewHex,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-object-view.js';

const { CONFIRMED, DRAFT, PAGE, UNKNOWN } = TEXT_VIEW_ORIGIN;
const blueLine = {
  typeName: 'text', stableId: 's7', fillColor: { r: 31, g: 95, b: 191, a: 255 }, fillOpacity: 1, fontSize: 11,
  font: { name: 'BAAAAA+LiberationSans', family: 'Liberation Sans', embedded: true, bold: false, italic: false },
};
const pdfJsRow = { text: 'Rückfrage an die Statik', x: 72, y: 500, w: 120, h: 13, fontSize: 11.02, sourceFontName: 'g_d0_f2',
  embeddedFontFamily: 'Liberation Sans', fontWeight: '400', fontStyle: 'normal' };

test('PDFium confirms the look; the PDF.js row gives only text and place', () => {
  const view = textObjectView({ descriptor: blueLine, item: pdfJsRow });
  assert.equal(view.fields.color, '#1f5fbf');
  assert.equal(view.origin.color, CONFIRMED);
  assert.equal(view.fields.fontSize, 11);
  assert.equal(view.origin.fontSize, CONFIRMED);
  assert.equal(view.fields.bold, false);
  assert.equal(view.fields.italic, false);
  assert.equal(view.fields.fontName, 'LiberationSans');
  assert.equal(view.fields.underline, false);
  assert.equal(view.fields.text, 'Rückfrage an die Statik');
  assert.equal(view.origin.text, PAGE);
  assert.equal(view.fields.opacity, 1);
  assert.equal(view.waiting, false);
  assert.equal(view.colorDefault, false);
});

test("the user's open change overlays PDFium, field by field", () => {
  const edit = { fontSize: 15, fontWeight: '700', color: '#346ec5', x: 112, text: 'Rückfrage an die Statik' };
  const view = textObjectView({ edit, descriptor: blueLine, item: pdfJsRow });
  assert.equal(view.fields.fontSize, 15);
  assert.equal(view.origin.fontSize, DRAFT);
  assert.equal(view.fields.bold, true);
  assert.equal(view.origin.bold, DRAFT);
  assert.equal(view.fields.x, 112);
  // A colour in the edit nobody chose (a pixel probe) is not a value: PDFium's stays.
  assert.equal(view.fields.color, '#1f5fbf');
  assert.equal(view.origin.color, CONFIRMED);
  const chosen = textObjectView({ edit: { color: '#ff0000', colorOverride: true }, descriptor: blueLine });
  assert.equal(chosen.fields.color, '#ff0000');
  assert.equal(chosen.origin.color, DRAFT);
});

test('a text object without a colour is black by the PDF specification, marked as the default', () => {
  const view = textObjectView({ descriptor: { ...blueLine, fillColor: null }, item: pdfJsRow });
  assert.equal(view.fields.color, '#000000');
  assert.equal(view.origin.color, CONFIRMED);
  assert.equal(view.colorDefault, true);
  // PDFium's own reading of the initial colour (FPDFPageObj_GetFillColor succeeds with 0,0,0) is not a default mark.
  const read = textObjectView({ descriptor: { ...blueLine, fillColor: { r: 0, g: 0, b: 0, a: 255 } } });
  assert.equal(read.fields.color, '#000000');
  assert.equal(read.colorDefault, false);
});

test('before the inspection: unknown stays unknown and the view waits', () => {
  const view = textObjectView({ item: { text: 'Hello', x: 1, y: 2, w: 3, h: 4 } });
  assert.equal(view.waiting, true);
  for (const key of ['color', 'fontSize', 'bold', 'italic', 'opacity', 'underline', 'fontName']) {
    assert.equal(view.fields[key], null, key);
    assert.equal(view.origin[key], UNKNOWN, key);
  }
  const item = itemWithTextObjectView({ sourceId: 'p1:t3', fontSize: 0, color: '#111111', fontWeight: '400' }, view);
  // Shown as unknown: empty, never 0, black or a face.
  assert.equal(item.fontSize, '');
  assert.equal(item.color, '');
  assert.equal(item.fontWeight, '');
  assert.equal(item.fontStyle, '');
  assert.equal(item.sourceId, 'p1:t3');
});

test('the PDF.js row fills in a size it read; zero is no size', () => {
  const view = textObjectView({ item: { ...pdfJsRow, fontSize: 0 } });
  assert.equal(view.fields.fontSize, null);
  const read = textObjectView({ item: pdfJsRow });
  assert.equal(read.fields.fontSize, 11.02);
  assert.equal(read.origin.fontSize, PAGE);
});

test('a text frame shows its recorded character style; a mixed frame is unknown where it differs', () => {
  const frame = { typeName: 'form', textFrame: true, fillColor: { r: 0, g: 0, b: 0 }, richTextDocument: {
    text: 'Rückfrage an die Statik',
    defaultCharacterStyle: { family: 'Liberation Sans', weight: '400', style: 'normal', fontSize: 11, color: '#1f5fbfff' },
    runs: [{ start: 0, end: 23, style: { family: 'Liberation Sans', weight: '700', style: 'normal', fontSize: 13,
      color: '#1f5fbfff', decoration: { underline: true } } }],
  } };
  const view = textObjectView({ descriptor: frame });
  assert.equal(view.fields.color, '#1f5fbf');
  assert.equal(view.fields.fontSize, 13);
  assert.equal(view.fields.bold, true);
  assert.equal(view.fields.underline, true);
  assert.equal(view.fields.fontFamily, 'Liberation Sans');
  assert.equal(view.colorDefault, false);
  const mixed = textObjectView({ descriptor: { ...frame, richTextDocument: { ...frame.richTextDocument, runs: [
    frame.richTextDocument.runs[0], { start: 23, end: 30, style: { ...frame.richTextDocument.runs[0].style, weight: '400', fontSize: 11 } },
  ] } } });
  assert.equal(mixed.fields.bold, null);
  assert.equal(mixed.fields.fontSize, null);
  assert.equal(mixed.fields.color, '#1f5fbf');
});

test('the PDFium line behind textSource=pdfium is confirmed, not a page row', () => {
  const view = textObjectView({ descriptor: blueLine, line: { text: 'Seite 1', x: 10, y: 20, w: 30, h: 8, fontSize: 9 } });
  assert.equal(view.origin.text, CONFIRMED);
  assert.equal(view.origin.x, CONFIRMED);
  assert.equal(view.fields.fontSize, 11);
});

test('colours read as #rrggbb', () => {
  assert.equal(textViewHex({ r: 31, g: 95, b: 191 }), '#1f5fbf');
  assert.equal(textViewHex('#1F5FBFFF'), '#1f5fbf');
  assert.equal(textViewHex(''), null);
  assert.equal(textViewHex(null), null);
});

test('Properties and the mini toolbar read the view, not stand-ins (source guard)', () => {
  const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const from = shell.indexOf('function Inspector({');
  const inspector = shell.slice(from, shell.indexOf('\nfunction ', from + 20));
  assert.match(inspector, /const textView = layer\.type === 'text' \? textObjectView\(/u);
  assert.match(inspector, /const legacySourceItem = propertyItem;/u);
  // No size of 12 and no #111111 as stand-ins in the text controls.
  assert.doesNotMatch(inspector, /value=\{layer\.item\.fontSize \|\| 12\}/u);
  assert.doesNotMatch(inspector, /pdfiumColorToHex\(nativeTextFrameDescriptor\.fillColor, '#111111'\)/u);
  // Underline and Bold wait for the object's data instead of refusing (since U2c0 in the object's row, which also
  // holds a click while a change runs).
  // The condition lives in model/text-action-queue.js (textActionMustQueue, unit-tested there; Nachtrag N2).
  assert.match(inspector, /mustQueueTextAction\(\{[\s\S]{0,300}?waiting: Boolean\(textView\?\.waiting\), busy: nativeBusy,/u);
  assert.match(inspector, /if \(textActionMustQueue\(\)\) \{\s*queueTextAction\('decoration'/u);
  assert.match(inspector, /if \(textActionMustQueue\(\)\) \{\s*queueTextAction\('fontStyle'/u);
});

test('a descriptor without any colour (not the text object itself) still waits for the data', () => {
  const view = textObjectView({ descriptor: { typeName: 'form', stableId: 'f1' }, item: pdfJsRow });
  assert.equal(view.fields.color, null);
  assert.equal(view.waiting, true);
});


test('the opacity of a text frame is its letters\', not its Form\'s', () => {
  const opacity = descriptor => textObjectView({ descriptor }).fields.opacity;
  assert.equal(opacity({ typeName: 'text', textFrame: true, fillOpacity: 1, opacity: 0.4 }), 0.4);
  assert.equal(opacity({ typeName: 'text', fillOpacity: 0.4, opacity: 1 }), 0.4);
});
