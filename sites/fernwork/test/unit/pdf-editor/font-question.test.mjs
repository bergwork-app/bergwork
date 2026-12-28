import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as hb from 'harfbuzzjs';
import { nextFontQuestion, offeredFace } from '../../../../../packages/pdf-editor/src/pdf-editor/model/font-question.js';

// The question "Choose a font to continue" behind a Thai line offered Helvetica Bold, which has no Thai letter; the text was lost with the
// second refusal (2026-12-25).
const ask = (draftText, more = {}) => ({ fontName: 'ABCDEF+Sabon-Bold', fontTraits: null, previousForCommit: { text: 'before' }, draftText, ...more });
const offer = (...given) => offeredFace(ask(...given))?.id ?? null;

test('the face on the button has every letter of the text', () => {
  assert.equal(offer('Überprüfung – 5 €'), 'timesBold');
  assert.equal(offer('Проверка und Text'), 'liberation-serif');
  assert.equal(offer('Έλεγχος'), 'liberation-serif');
  assert.equal(offer('Kiểm tra lần cuối, Đường'), 'liberation-serif');
  assert.equal(offer('Проверка', { fontName: 'Univers' }), 'liberation-sans');
  assert.equal(offer('erledigt ✓'), 'dejavu-sans', 'a sign only DejaVu has');
  assert.equal(offer('zwei\nZeilen'), 'timesBold', 'a line break is no letter');
});

test('no face: none is offered', () => {
  for (const text of ['กูกินก้งRechnung', 'ᚠ', 'হ্যালো', '漢字', 'مرحبا']) assert.equal(offer(text), null, text);
});

test('without typed text the line itself has to be written', () => {
  assert.equal(offeredFace({ fontName: 'Sabon', previousForCommit: { currentText: 'กูกิน' } }), null);
});

test('a face that failed for this text is not offered again', () => {
  assert.equal(offer('Text', { refusedOffers: ['timesBold'] }), 'liberation-serif');
  assert.equal(offer('Text', { refusedOffers: ['timesBold', 'liberation-serif', 'dejavu-sans'] }), null);
});

test('the typed text stays with the question through every refusal', () => {
  const place = { documentId: 'd', sourceId: 'line', pageId: 'p', previousForCommit: { text: 'กูกิน' } };
  const first = nextFontQuestion(null, { fontName: 'Noto', fontTraits: { bold: true } }, { ...place, text: 'กูกินRechnung', options: { gestureReason: 'text-commit' } });
  assert.equal(first.draftText, 'กูกินRechnung');
  const offered = nextFontQuestion(first, { fontName: 'Helvetica-Bold' }, { ...place, text: 'กูกินRechnung!', options: { gestureReason: 'font-action-offered-font', offeredFont: 'helveticaBold' } });
  assert.deepEqual([offered.draftText, offered.fontName, offered.fontTraits, offered.refusedOffers], ['กูกินRechnung!', 'Noto', { bold: true }, ['helveticaBold']]);
  // A font picked in Properties is tried on the line as it is in the file.
  const picked = nextFontQuestion(offered, { fontName: 'Roboto' }, { ...place, text: 'กูกิน', options: { gestureReason: 'text-font-upload' } });
  assert.deepEqual([picked.draftText, picked.refusedOffers], ['กูกินRechnung!', ['helveticaBold']]);
  assert.deepEqual(nextFontQuestion(picked, { fontName: 'Noto' }, { ...place, text: 'neu', options: { gestureReason: 'text-commit' } }).refusedOffers, [], 'another text');
  assert.equal(nextFontQuestion(first, { fontName: 'X' }, { ...place, sourceId: 'other', text: 'b', options: { gestureReason: 'text-font-style' } }).draftText, undefined, 'another line');
});

test('every letter the families are offered for is in each of their faces', () => {
  const lettersOf = file => {
    const blob = new hb.Blob(readFileSync(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${file}.ttf`, import.meta.url)));
    return new Set(new hb.Face(blob, 0).collectUnicodes());
  };
  const styles = { 'liberation-serif': ['Regular', 'Bold', 'Italic', 'BoldItalic'].flatMap(style => ['Sans', 'Serif', 'Mono'].map(kind => `Liberation${kind}-${style}`)),
    'dejavu-sans': ['DejaVuSans', 'DejaVuSans-Bold', 'DejaVuSans-Oblique', 'DejaVuSans-BoldOblique'] };
  for (const [id, files] of Object.entries(styles)) {
    const others = ['timesBold', 'liberation-serif', 'dejavu-sans'].filter(other => other !== id);
    const faces = files.map(lettersOf); let asked = 0;
    for (let code = 0x20; code < 0xffff; code += 1) {
      const letter = String.fromCodePoint(code);
      if ((code >= 0xd800 && code < 0xe000) || !/[^\p{C}\p{Z}]/u.test(letter) || offer(letter, { refusedOffers: others }) !== id) continue;
      asked += 1;
      for (const [index, face] of faces.entries()) assert.ok(face.has(code), `${files[index]} has no U+${code.toString(16)} ${letter}`);
    }
    assert.ok(asked > 1000, `${id}: ${asked} letters`);
  }
});
