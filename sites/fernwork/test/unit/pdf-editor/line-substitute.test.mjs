import assert from 'node:assert/strict';
import test from 'node:test';
import { familyOfLineFont, isSignFont, lineSubstitute } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-font-supplement.js';
import { librarySubstitutionNotice } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/bundled-font-library.js';

// On a map with only part of Univers in it, typing stopped with "Choose a font to continue"; the same text in a font with a known
// relative was written with a short note (2026-12-25).
test('a font without a known relative gets the general face of its kind, with a note that names it', () => {
  const face = (name, traits) => { const { entry, weight, style, tier } = lineSubstitute(name, traits); return [entry.id, weight, style, tier]; };
  assert.deepEqual(face('ABCDEF+Univers'), ['liberation-sans', '400', 'normal', 'general-line']);
  assert.deepEqual(face('Frutiger-BoldItalic'), ['liberation-sans', '700', 'italic', 'general-line']);
  assert.deepEqual(face('Sabon-Roman'), ['liberation-serif', '400', 'normal', 'general-line']);
  assert.deepEqual(face('LetterGothicTypewriter'), ['liberation-mono', '400', 'normal', 'general-line']);
  // The name says nothing: what was measured on its letters counts.
  assert.deepEqual(face('Hausschrift', { measured: { serif: true, fixedPitch: false } })[0], 'liberation-serif');
  assert.deepEqual(face('Hausschrift', { measured: { fixedPitch: true } })[0], 'liberation-mono');
  assert.equal(librarySubstitutionNotice(lineSubstitute('ABCDEF+Univers')), 'This PDF holds only part of Univers. This text is now in Liberation Sans.');
  assert.equal(lineSubstitute('ABCDEF+Calibri').entry.id, 'carlito', 'a known relative goes first');
});

test('a font of signs gets none: its signs would become letters, the person chooses', () => {
  for (const name of ['Symbol', 'ABCDEF+SymbolMT', 'Wingdings-Regular', 'Wingdings 3', 'Webdings', 'ZapfDingbats', 'ITCZapfDingbats', 'Marlett', 'FontAwesome5Free-Solid', 'Material Icons', 'MT Extra',
    'Code39', 'Libre Barcode 128', 'EAN-13', 'IDAutomationHC39M-Barcode', 'Sonata', 'Bravura', 'Maestro', 'MusicalSymbols', 'CMSY10', 'CMMI7', 'CMEX10', 'MSBM10', 'CambriaMath', 'NotoEmoji']) {
    assert.equal(isSignFont(name), true, name);
    if (!['CambriaMath'].includes(name)) assert.ok(lineSubstitute(name) === null || lineSubstitute(name).tier !== 'general-line', name);
  }
  for (const name of ['Univers', 'Lexicon-Roman', 'Silicon', 'OceanSans', 'Meta-Normal', 'CMR10', 'Optima', 'Bodoni', 'SourceCodePro', 'Opulent', 'Mathilde']) assert.equal(isSignFont(name), false, name);
});

test('a name that says nothing: the family in the font program counts', () => {
  const id = font => familyOfLineFont({ bold: true, italic: false, serif: true, fixedPitch: false, ...font }).id;
  assert.equal(id({ name: 'CIDFont+F2', family: 'Courier New' }), 'liberation-mono');
  assert.equal(id({ name: 'ABCDEF+Calibri-Bold', family: 'Courier New' }), 'carlito', 'a name that says something goes first');
  assert.equal(id({ name: 'CIDFont+F2', family: 'Hausschrift' }), 'liberation-serif');
  assert.equal(id({ name: 'CIDFont+F2', family: '' }), 'liberation-serif');
});
