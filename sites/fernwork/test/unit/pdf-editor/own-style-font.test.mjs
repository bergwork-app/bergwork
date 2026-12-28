import assert from 'node:assert/strict';
import test from 'node:test';

import { fontFamilyStem, ownBoldThickening, ownStyleFontName, ownStyleOfFontName, slantedContours } from '../../../../../packages/pdf-editor/src/pdf-editor/text/own-style-font.js';

test('the name of the font says family, style and the style of its line', () => {
  for (const [base, style, line, name] of [
    ['BCDEEE+Aptos', { bold: true }, {}, 'FWSNBA+Aptos,Bold'],
    ['DIN-Regular', { italic: true }, {}, 'FWSNIA+DIN-Regular,Italic'],
    ['LiberationSans-Italic', { bold: true, italic: true }, { italic: true }, 'FWSIZA+LiberationSans,BoldItalic'],
    ['LiberationSans-Italic', {}, { italic: true }, 'FWSINA+LiberationSans'],
    ['TimesNewRomanPS-BoldItalicMT', { bold: true }, { bold: true, italic: true }, 'FWSZBA+TimesNewRomanPSMT,Bold'],
    ['NimbusRomNo9L-Medi', { bold: true, italic: true }, { bold: true }, 'FWSBZA+NimbusRomNo9L,BoldItalic'],
  ]) {
    assert.equal(ownStyleFontName(base, style, line), name);
    const read = ownStyleOfFontName(name);
    assert.deepEqual([read.bold, read.italic], [style.bold === true, style.italic === true]);
    assert.equal(fontFamilyStem(read.base), fontFamilyStem(base), `${base} is found again`);
  }
  assert.equal(ownStyleOfFontName('ABCDEF+Aptos,Bold'), null);
});

test('families are told apart: Aptos and Aptos Light, but not Aptos and its bold face', () => {
  assert.equal(fontFamilyStem('BCDGEE+Aptos,Bold'), fontFamilyStem('Aptos'));
  assert.notEqual(fontFamilyStem('Aptos Light'), fontFamilyStem('Aptos'));
  assert.equal(fontFamilyStem('CTAILX+NimbusRomNo9L-Medi'), fontFamilyStem('BVZQFF+NimbusRomNo9L-Regu'));
});

test('thin fonts get heavier strokes than heavy ones, a serif face less than a sans one', () => {
  assert.ok(ownBoldThickening(0.045) > ownBoldThickening(0.07) && ownBoldThickening(0.07) > ownBoldThickening(0.09));
  assert.ok(ownBoldThickening(0.063, { serif: true }) < ownBoldThickening(0.063));
  assert.ok(ownBoldThickening(NaN) > 0.02);
});

test('slanted letters lean about the baseline', () => {
  const [[move, line]] = slantedContours([[{ type: 'move', to: { x: 0.1, y: 0 } }, { type: 'line', to: { x: 0.1, y: 1 } }]]);
  assert.equal(move.to.x, 0.1);
  assert.ok(Math.abs(line.to.x - 0.1 - Math.tan(Math.PI / 15)) < 1e-9);
});
