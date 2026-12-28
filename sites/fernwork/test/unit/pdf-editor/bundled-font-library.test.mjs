import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUNDLED_FONT_LIBRARY,
  parsePdfFontName,
  metricCompatibleLibraryFont,
  resolveLibraryFontSubstitution,
  librarySubstitutionNotice,
  libraryFontOptionValue,
  libraryFontIdFromOption,
  libraryFontById,
  libraryFace,
  fetchLibraryFontFile,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/bundled-font-library.js';

test('the catalogue contains 53 sorted families with real faces and licence metadata', () => {
  assert.equal(BUNDLED_FONT_LIBRARY.length, 53);
  assert.deepEqual(BUNDLED_FONT_LIBRARY.map(entry => entry.label),
    BUNDLED_FONT_LIBRARY.map(entry => entry.label).toSorted((a, b) => a.localeCompare(b)));
  assert.equal(new Set(BUNDLED_FONT_LIBRARY.map(entry => entry.id)).size, 53);
  for (const entry of BUNDLED_FONT_LIBRARY) {
    assert.ok(entry.faces.length > 0, entry.id);
    assert.equal(new Set(entry.faces.map(face => `${face.weight}/${face.style}`)).size, entry.faces.length, entry.id);
    assert.ok(entry.license.spdx && entry.license.file && entry.license.url, entry.id);
    assert.ok(entry.aliases.length > 0, entry.id);
  }
});

test('PDF font names parse into a stem plus weight/style traits', () => {
  const parsed = name => { const { rawStem: _rawStem, ...result } = parsePdfFontName(name); return result; };
  assert.deepEqual(parsed('ABCDEF+Calibri-BoldItalic'), { stem: 'calibri', weight: '700', style: 'italic' });
  assert.deepEqual(parsed('Calibri-Italic'), { stem: 'calibri', weight: '400', style: 'italic' });
  assert.deepEqual(parsed('Arial,Bold'), { stem: 'arial', weight: '700', style: 'normal' });
  assert.deepEqual(parsed('TimesNewRomanPS-ItalicMT'), { stem: 'timesnewroman', weight: '400', style: 'italic' });
  assert.deepEqual(parsed('CourierNewPSMT'), { stem: 'couriernew', weight: '400', style: 'normal' });
  assert.deepEqual(parsed(''), { stem: '', weight: '400', style: 'normal' });
});

test('subset-embedded proprietary faces map to their metric-compatible bundled family', () => {
  const calibri = metricCompatibleLibraryFont('ABCDEF+Calibri-Italic');
  assert.equal(calibri.entry.id, 'carlito');
  assert.equal(calibri.face.file, 'Carlito-Italic.ttf');
  assert.equal(metricCompatibleLibraryFont('Arial-BoldMT').entry.id, 'liberation-sans');
  assert.equal(metricCompatibleLibraryFont('Arial-BoldMT').face.file, 'LiberationSans-Bold.ttf');
  assert.equal(metricCompatibleLibraryFont('TimesNewRomanPSMT').entry.id, 'liberation-serif');
  assert.equal(metricCompatibleLibraryFont('Cambria').entry.id, 'caladea');
  assert.equal(metricCompatibleLibraryFont('CourierNewPS-BoldMT').face.file, 'LiberationMono-Bold.ttf');
  assert.equal(resolveLibraryFontSubstitution('Verdana-Bold').entry.id, 'dejavu-sans');
  assert.equal(resolveLibraryFontSubstitution('Verdana-Bold').tier, 'visual-equivalent');
});

// pypdf's commented.pdf: Enter in a heading in SFTI1440 set both lines upright. TeX names its cuts in its own way.
test('the cut a TeX font name says is the cut of the bundled face', () => {
  for (const [name, face] of [['HHXGQB+SFTI1440', 'Serif-Italic'], ['SFBX1095', 'Serif-Bold'], ['SFBI1000', 'Serif-BoldItalic'], ['SFRM0900', 'Serif-Regular'], ['ECTI1000', 'Serif-Italic'],
    ['CMTI10', 'Serif-Italic'], ['CMBX12', 'Serif-Bold'], ['CMR10', 'Serif-Regular'], ['CMSL10', 'Serif-Italic'], ['SFTT1000', 'Mono-Regular'], ['SFSX1200', 'Sans-Bold']]) {
    assert.equal(resolveLibraryFontSubstitution(name).face.file, `TeXModern${face}.ttf`, name);
  }
  // Nothing else is read as one: no digits, another family.
  for (const name of ['ECSquare-Regular', 'SFBiomass', 'Roboto-Medium']) assert.deepEqual({ ...parsePdfFontName(name), stem: '', rawStem: '' }, { stem: '', rawStem: '', weight: '400', style: 'normal' }, name);
});

test('the tiered dictionary resolves same-family, fits, visual equivalents and fallback', () => {
  const cases = [
    ['BCDEEF+Calibri-Bold', 'carlito', 'metric-compatible'],
    ['Garamond-Italic', 'eb-garamond', 'visual-equivalent'],
    ['ArialMT', 'liberation-sans', 'metric-compatible'],
    ['TimesNewRomanPSMT', 'liberation-serif', 'metric-compatible'],
    ['Georgia', 'gelasio', 'metric-compatible'],
    ['SegoeUI-Semibold', 'selawik', 'metric-compatible'],
    ['FuturaPT-Book', 'jost', 'visual-equivalent'],
    ['GothamRounded-Medium', 'montserrat', 'visual-equivalent'],
    ['MyriadPro-Regular', 'source-sans-3', 'visual-equivalent'],
    ['Montserrat-SemiBold', 'montserrat', 'same-family'],
    ['AAAAAA+Roboto-Regular', 'roboto', 'same-family'],
    ['Helvetica-Light', 'liberation-sans', 'visual-equivalent'],
  ];
  for (const [name, id, tier] of cases) {
    const result = resolveLibraryFontSubstitution(name);
    assert.deepEqual([result?.entry.id, result?.tier], [id, tier], name);
  }
  assert.equal(metricCompatibleLibraryFont('GillSansMT'), null);
  assert.equal(resolveLibraryFontSubstitution('GillSansMT')?.entry.id, 'fira-sans');
  assert.equal(metricCompatibleLibraryFont('Wingdings'), null);
  assert.equal(resolveLibraryFontSubstitution('Wingdings'), null);
});

test('substitution notices disclose the selected tier', () => {
  assert.match(librarySubstitutionNotice(resolveLibraryFontSubstitution('Roboto-Regular'), 'Roboto-Regular'), /same family/u);
  assert.match(librarySubstitutionNotice(resolveLibraryFontSubstitution('Georgia'), 'Georgia'), /uses Gelasio for Georgia \(same widths\)/u);
  assert.match(librarySubstitutionNotice(resolveLibraryFontSubstitution('Garamond-Italic'), 'Garamond-Italic'), /for Garamond; line widths may differ/u);
});

// PDF-F53: the notice is one short sentence without implementation words, for every font the library can substitute.
test('substitution notices are short and plain for the whole catalogue', () => {
  const names = BUNDLED_FONT_LIBRARY.flatMap(entry => [entry.label, ...entry.aliases, ...entry.fits, ...entry.like]
    .map(name => (typeof name === 'string' ? name : name?.name || name?.label || '')).filter(Boolean));
  let checked = 0;
  for (const name of new Set(names)) {
    const match = resolveLibraryFontSubstitution(name);
    if (!match) continue;
    const text = librarySubstitutionNotice(match, name);
    checked += 1;
    assert.ok(text.length <= 100, `${name}: "${text}" is ${text.length} characters`);
    assert.doesNotMatch(text, /advance|metric|glyph|embedded|subset/iu, `${name}: "${text}" names an implementation detail`);
  }
  assert.ok(checked > 10, 'the catalogue was walked');
});

test('option values round-trip and unknown ids resolve to null', () => {
  assert.equal(libraryFontIdFromOption(libraryFontOptionValue('carlito')), 'carlito');
  assert.equal(libraryFontIdFromOption('helvetica'), '');
  assert.equal(libraryFontIdFromOption('uploaded:abc'), '');
  assert.equal(libraryFontById('nope'), null);
  assert.equal(libraryFace(libraryFontById('lato'), '700', 'italic').file, 'Lato-BoldItalic.ttf');
  // Missing weight/style combinations fall back to the regular face.
  assert.equal(libraryFace(libraryFontById('lato'), '300', 'normal').file, 'Lato-Regular.ttf');
});

test('fetchLibraryFontFile builds a File the upload path accepts', async () => {
  const entry = libraryFontById('carlito');
  const face = libraryFace(entry, '700', 'italic');
  const calls = [];
  const fetchImpl = async url => { calls.push(url); return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer }; };
  const file = await fetchLibraryFontFile(entry, face, { fetchImpl, base: '/x/' });
  assert.deepEqual(calls, ['/x/Carlito-BoldItalic.ttf']);
  assert.equal(file.name, 'Carlito Bold Italic.ttf');
  assert.equal(file.size, 4);
  await assert.rejects(
    fetchLibraryFontFile(entry, face, { fetchImpl: async () => ({ ok: false }) }),
    /could not be loaded/u,
  );
});

// Text-loss fix leftovers (3): a face that never arrives no longer holds the edit queue without a limit.
test('fetchLibraryFontFile gives up on a face that does not arrive in time and aborts its request', async () => {
  const entry = libraryFontById('carlito');
  const face = libraryFace(entry, '700', 'normal');
  let signal = null;
  const fetchImpl = (_url, init) => { signal = init?.signal; return new Promise(() => {}); };
  // Without the limit this never settles and the test hangs; how late the 50 ms come on a full machine does not matter.
  await assert.rejects(fetchLibraryFontFile(entry, face, { fetchImpl, timeoutMs: 50 }), /Carlito Bold did not load in time/u);
  assert.equal(signal?.aborted, true);
  // A body that stalls after the headers counts too.
  const stalled = async () => ({ ok: true, arrayBuffer: () => new Promise(() => {}) });
  await assert.rejects(fetchLibraryFontFile(entry, face, { fetchImpl: stalled, timeoutMs: 50 }), /did not load in time/u);
});

test('Roboto is bundled for Skia/Chrome PDFs and its weight comes from the run width', async () => {
  const { metricCompatibleLibraryFont, inferWeightFromRunWidth } = await import('../../../../../packages/pdf-editor/src/pdf-editor/interaction/bundled-font-library.js');
  const match = metricCompatibleLibraryFont('AAAAAA+Roboto-Regular');
  assert.equal(match?.entry.id, 'roboto');
  assert.equal(match.entry.inferWeightFromWidth, true);
  assert.equal(metricCompatibleLibraryFont('RobotoCondensed-Regular'), null);
  assert.equal(metricCompatibleLibraryFont('RobotoMono-Regular'), null);
  // Widths taken from a real Chrome print: bold runs are ~2 % wider.
  const measure = (regular, bold) => weight => (weight === '700' ? bold : regular);
  assert.equal(inferWeightFromRunWidth({ text: 'Grosse Halle am Nordbahnhof', width: 241.7, measure: measure(237.7, 241.8) }), '700');
  assert.equal(inferWeightFromRunWidth({ text: '(unten) gezählt, dann die', width: 116.1, measure: measure(116.2, 118.4) }), '400');
  // Too short, or fitting neither face: no verdict.
  assert.equal(inferWeightFromRunWidth({ text: 'ä', width: 8, measure: measure(7.9, 8.2) }), null);
  assert.equal(inferWeightFromRunWidth({ text: 'Condensed headline', width: 90, measure: measure(120, 124) }), null);
});
