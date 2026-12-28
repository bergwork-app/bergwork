// Which of the bundled fonts a text loads (12 MB together), and that a shape's text counts as typed text when it is refused.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackFamiliesFor } from '../../../../../packages/pdf-editor/src/pdf-editor/model/fallback-fonts.js';
import { carriesTypedText, textOfChange } from '../../../../../packages/pdf-editor/src/pdf-editor/model/refused-changes.js';

const ALL = ['Noto Sans', 'Noto Naskh Arabic', 'Noto Sans Hebrew', 'Noto Sans Devanagari', 'Noto Sans SC Regular'];

test('a text loads only the fonts its letters need', () => {
  for (const text of ['', 'Eingang West mit Schleuse', 'Größe 5 m² – „Tür“ … 20 °C, 3 €', 'crème brûlée', 'line\nbreak\ttab']) assert.deepEqual(fallbackFamiliesFor(text, ALL), [], text);
  for (const text of ['Łódź', 'Őr', 'αβγ', 'Жук', 'Tiếng Việt']) assert.deepEqual(fallbackFamiliesFor(text, ALL), ['Noto Sans'], text);
  assert.deepEqual(fallbackFamiliesFor('مدخل 5', ALL), ['Noto Sans', 'Noto Naskh Arabic']);
  assert.deepEqual(fallbackFamiliesFor('כניסה Ł', ALL), ['Noto Sans', 'Noto Sans Hebrew']);
  assert.deepEqual(fallbackFamiliesFor('प्रवेश', ALL), ['Noto Sans', 'Noto Sans Devanagari']);
});

test('Chinese, a sign of no known range and a caller without a text load all of them', () => {
  for (const text of ['入口', 'West 入口', '→', '☎', '\u{1f600}', null, undefined]) assert.deepEqual(fallbackFamiliesFor(text, ALL), ALL, String(text));
});

test('text typed in a shape is kept when its change is refused; a new colour of it is not typed text', () => {
  const before = { shapeText: { text: 'Tor 6', color: '#000000' } };
  assert.equal(carriesTypedText({ shapeText: { text: 'Tor 7' } }, before), true);
  assert.equal(carriesTypedText({ shapeText: { text: 'Tor 7' } }, {}), true);
  assert.equal(carriesTypedText({ shapeText: { text: 'Tor 6', color: '#ff0000' } }, before), false);
  assert.equal(carriesTypedText({ shapeText: undefined }, before), false);
  assert.equal(carriesTypedText({ text: 'neu' }, { text: 'alt' }), true);
  assert.equal(textOfChange({ shapeText: { text: 'Tor 7' } }), 'Tor 7');
});
