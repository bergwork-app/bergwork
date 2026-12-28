import assert from 'node:assert/strict';
import test from 'node:test';
import { classifySourceFont, standardFontFallback } from '../../../../../packages/pdf-editor/src/pdf-editor/text/standard-font-fallback.js';
import { metricCompatibleLibraryFont, resolveLibraryFontSubstitution } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/bundled-font-library.js';

test('a bold serif source falls back to Times Bold, not plain Helvetica', () => {
  assert.deepEqual(standardFontFallback('RCUMTF+NimbusRomNo9L-Medi'), { fontKey: 'timesBold', fontWeight: '700', fontStyle: 'normal' });
  assert.deepEqual(standardFontFallback('EUXVCJ+MiloSlabADAC-Bold'), { fontKey: 'timesBold', fontWeight: '700', fontStyle: 'normal' });
  assert.deepEqual(standardFontFallback('ABCDEF+CMBX12'), { fontKey: 'timesBold', fontWeight: '700', fontStyle: 'normal' });
});

test('descriptor traits decide when the name says nothing', () => {
  assert.equal(standardFontFallback('ABCDEF+F1', { serif: true, bold: false, italic: true }).fontKey, 'timesItalic');
  assert.equal(standardFontFallback('ABCDEF+F1', { fixedPitch: true }).fontKey, 'courier');
  assert.equal(standardFontFallback('ABCDEF+F1', null).fontKey, 'helvetica');
});

test('an explicit sans name wins over a stray Serif flag', () => {
  assert.equal(classifySourceFont('XYZABC+MiloNarADAC-Bold', { serif: true }).family, 'times');
  assert.equal(classifySourceFont('XYZABC+OpenSans-Regular', { serif: true }).family, 'helvetica');
  assert.equal(classifySourceFont('XEXHSJ+SFTT1000').family, 'courier');
  assert.equal(classifySourceFont('HelveticaNeue-BoldCond').bold, true);
});

test('the declared weight and style of the edit are kept', () => {
  assert.deepEqual(standardFontFallback('ABCDEF+Frutiger', null, { fontWeight: '700', fontStyle: 'italic' }),
    { fontKey: 'helveticaBoldItalic', fontWeight: '700', fontStyle: 'italic' });
});

test('URW Nimbus and TeX Gyre map to their metric-compatible bundled family', () => {
  const medi = metricCompatibleLibraryFont('RCUMTF+NimbusRomNo9L-Medi');
  assert.equal(medi.entry.id, 'liberation-serif');
  assert.equal(medi.weight, '700');
  assert.equal(medi.face.file, 'LiberationSerif-Bold.ttf');
  const italic = metricCompatibleLibraryFont('AECCXO+NimbusRomNo9L-ReguItal');
  assert.deepEqual([italic.weight, italic.style], ['400', 'italic']);
  assert.equal(metricCompatibleLibraryFont('NimbusSanL-Regu').entry.id, 'liberation-sans');
  assert.equal(metricCompatibleLibraryFont('NimbusMonL-Bold').entry.id, 'liberation-mono');
  assert.equal(metricCompatibleLibraryFont('TeXGyreTermes-Regular').entry.id, 'liberation-serif');
  const helveticaNeue = resolveLibraryFontSubstitution('HelveticaNeue-Medium');
  assert.deepEqual([helveticaNeue.entry.id, helveticaNeue.tier, helveticaNeue.weight], ['inter', 'visual-equivalent', '400']);
});

// Names as they stand in real PDFs. "Roman" is the plain cut of many sans families, "mono" stands in "Monotype": a heading in
// SourceSans3-Roman got its new word in a serif face (Florian, 2026-12-23).
for (const [family, names] of [
  ['helvetica', ['IHAIZV+SourceSans3-Roman', 'SourceSans3Roman-Bold', 'HelveticaNeue-Roman', 'HelveticaNeueLTStd-Roman', 'HelveticaNeue LT 55 Roman',
    'Univers-Roman', 'Avenir-Roman', 'Frutiger-Roman', 'NewsGothicBT-Roman', 'BitstreamVeraSans-Roman', 'Syntax-Roman', 'CenturyGothic-Bold',
    'MicrosoftSansSerif', 'MSReferenceSansSerif', 'GMMPFM+MonotypeCorsiva', 'ArialMT', 'OpenSans-Regular']],
  ['times', ['TimesNewRomanPSMT', 'TimesNewRomanPS-ItalicMT', 'Times New Roman,Italic', 'Times-Roman', 'TimesLTStd-Roman', 'Palatino-Roman',
    'PalatinoLinotype-Roman', 'NewCenturySchlbk-Roman', 'CenturySchoolbook,Bold', 'BeraSerif-Roman', 'LMRoman10-Regular', 'NimbusRomNo9L-ReguItal',
    'Cambria-BoldItalic', 'SourceSerif4-Regular', 'CMR10']],
  ['courier', ['CourierNewPSMT', 'Consolas-Italic', 'BeraSansMono-Roman', 'DejaVuSansMono', 'LiberationMono-Bold', 'RobotoMono-Regular', 'NimbusMonL-Regu',
    'CMTT10']],
]) test(`real font names: ${names.length} of the kind ${family}`, () => {
  assert.deepEqual(names.filter(name => classifySourceFont(name).family !== family), []);
});

test('a family is found although its plain cut is called Roman', () => {
  for (const name of ['IHAIZV+SourceSans3-Roman', 'SourceSans3Roman-Bold']) {
    const match = resolveLibraryFontSubstitution(name);
    assert.deepEqual([match?.entry.label, match?.tier], ['Source Sans 3', 'same-family'], name);
  }
  assert.equal(resolveLibraryFontSubstitution('TimesNewRomanPSMT').entry.label, 'Liberation Serif');
});

test('the letters outrank the flags and the name; no feet prove nothing on an italic face', () => {
  const kind = (name, measured, traits = {}) => classifySourceFont(name, { ...traits, measured }).family;
  assert.equal(kind('ABCDEF+F1', { serif: true }), 'times');
  assert.equal(kind('SomeSans-Roman', { serif: true }), 'times');
  assert.equal(kind('GeorgiaLike', { serif: false }, { serif: true }), 'helvetica');
  assert.equal(kind('ABCDEF+F2', { fixedPitch: true, serif: true }), 'courier');
  assert.equal(kind('MonoLisaText', { fixedPitch: false, serif: false }), 'helvetica');
  assert.equal(kind('TimesNewRoman,Italic', { serif: false }), 'times');
  assert.equal(classifySourceFont('Helvetica', { fixedPitch: true }).family, 'helvetica', 'a stray FixedPitch flag');
});
