import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import {
  buildCidFontTables,
  initializeComplexTextShaper,
  shapeComplexText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';
import { layoutTextBlock } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-layout.js';

await initializeComplexTextShaper();

const latinBytes = new Uint8Array(await readFile(new URL(
  '../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf',
  import.meta.url,
)));
const arabicBytes = new Uint8Array(await readFile(new URL(
  '../../../../../node_modules/@embedpdf/fonts-arabic/fonts/NotoNaskhArabic-Regular.ttf',
  import.meta.url,
)));
const devanagariBytes = new Uint8Array(await readFile(new URL(
  '../../../../../packages/pdf-editor/assets/fallback-fonts/NotoSansDevanagari-Variable.ttf',
  import.meta.url,
)));
const cjkBytes = new Uint8Array(await readFile(new URL(
  '../../../../../packages/pdf-editor/assets/fallback-fonts/NotoSansSC-Regular.ttf',
  import.meta.url,
)));

const workerSource = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const shapeBlockStart = workerSource.indexOf('function shapeComplexTextBlock(');
const shapeBlockEnd = workerSource.indexOf('function loadComplexCidFonts(', shapeBlockStart);
const shapeComplexTextBlockForTest = new Function(
  'shapeComplexText',
  'richStyleRunsForRange',
  `${workerSource.slice(shapeBlockStart, shapeBlockEnd)}; return shapeComplexTextBlock;`,
)(shapeComplexText, () => null);
const richRunsStart = workerSource.indexOf('function richStyleRunsForRange(');
const richRunsEnd = workerSource.indexOf('\nfunction richShapingResources(', richRunsStart);
const richStyleRunsForRangeForTest = new Function(
  `${workerSource.slice(richRunsStart, richRunsEnd)}; return richStyleRunsForRange;`,
)();
const shapeRichComplexTextBlockForTest = new Function(
  'shapeComplexText', 'richStyleRunsForRange',
  `${workerSource.slice(shapeBlockStart, shapeBlockEnd)}; return shapeComplexTextBlock;`,
)(shapeComplexText, richStyleRunsForRangeForTest);
const latinANoSpaceBytes = new Uint8Array(await readFile(new URL(
  '../../fixtures/NotoSans-A-no-space.ttf',
  import.meta.url,
)));
const styledResources = [
  { bytes: latinBytes, resourceId: '1'.repeat(64), kind: 'embedded', family: 'Noto Sans', weight: '400', style: 'normal' },
  { bytes: arabicBytes, resourceId: '2'.repeat(64), kind: 'embedded', family: 'Noto Naskh Arabic', weight: '400', style: 'normal' },
];
const LATIN_RESOURCE_ID = styledResources[0].resourceId;
const ARABIC_RESOURCE_ID = styledResources[1].resourceId;
const styled = (start, end, resourceId, extra = {}) => ({ start, end, style: {
  resourceId, fontSize: 20, color: '#112233ff', ...extra,
} });

test('used font metadata is derived only from shaped glyph resource indices', () => {
  const start = workerSource.indexOf('function usedComplexFontMetadata(');
  const end = workerSource.indexOf('\nfunction shapeComplexFramePayload(', start);
  const usedComplexFontMetadata = new Function(
    'pdfEngineError', 'EngineErrorCode',
    `${workerSource.slice(start, end)}; return usedComplexFontMetadata;`,
  )((_code, message) => new Error(message), { TRANSACTION_REJECTED: 'rejected' });
  const resources = [
    { hash: 'a'.repeat(64), family: 'Requested subset' },
    { hash: 'b'.repeat(64), family: 'Noto Sans' },
    { hash: 'c'.repeat(64), family: 'Unused fallback' },
  ];
  assert.deepEqual(usedComplexFontMetadata([
    { fontIndex: 1 }, { fontIndex: 0 }, { fontIndex: 1 },
  ], resources), {
    indices: [0, 1], hashes: ['a'.repeat(64), 'b'.repeat(64)],
    families: ['Requested subset', 'Noto Sans'],
  });
  assert.throws(() => usedComplexFontMetadata([{ fontIndex: 4 }], resources), /provenance is invalid/);
});

test('complex frame metadata always persists its effective font size and geometry', async () => {
  const workerSource = await readFile(new URL(
    '../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url,
  ), 'utf8');
  const start = workerSource.indexOf('function complexFrameBlockMetadata');
  const end = workerSource.indexOf('\nfunction createComplexTextForm', start);
  assert.ok(start >= 0 && end > start);
  const metadata = new Function(
    `${workerSource.slice(start, end)}; return complexFrameBlockMetadata;`,
  )()({ align: 'center' }, 160, 48, 0.5, 22);
  assert.deepEqual(metadata, {
    align: 'center', width: 160, height: 48, fontSize: 0.5, contentHeight: 22,
  });
});

test('HarfBuzz shaping selects a covering fallback per Unicode Bidi run', () => {
  const shaped = shapeComplexText({
    text: '\u0645\u0631\u062d\u0628\u0627 Fernwork 123',
    fontResources: [{ bytes: arabicBytes }, { bytes: latinBytes }],
    fontSize: 18,
  });

  assert.equal(shaped.direction, 'rtl');
  assert.deepEqual(new Set(shaped.runs.map(run => run.direction)), new Set(['ltr', 'rtl']));
  assert.deepEqual(new Set(shaped.runs.map(run => run.fontIndex)), new Set([0, 1]));
  assert.ok(shaped.glyphs.length > 10);
  assert.ok(shaped.glyphs.every(glyph => glyph.glyphId > 0));
  assert.ok(shaped.width > 100);
});

test('HarfBuzz produces contextual Arabic glyphs and deterministic caret clusters', () => {
  const shaped = shapeComplexText({
    text: '\u0644\u0627\u0645',
    fontResources: [{ bytes: arabicBytes }],
    fontSize: 20,
    language: 'ar',
  });

  assert.equal(shaped.runs.length, 1);
  assert.equal(shaped.runs[0].direction, 'rtl');
  assert.ok(shaped.glyphs.length <= 3);
  assert.deepEqual(
    shaped.caretStops.map(stop => stop.cluster),
    [...shaped.caretStops.map(stop => stop.cluster)].sort((left, right) => left - right),
  );
});

test('HarfBuzz selects multiple fallback fonts inside one LTR Bidi run', () => {
  const shaped = shapeComplexText({
    text: 'Fernwork नमस्ते 编辑',
    fontResources: [
      { bytes: latinBytes, family: 'Noto Sans' },
      { bytes: devanagariBytes, family: 'Noto Sans Devanagari' },
      { bytes: cjkBytes, family: 'Noto Sans SC' },
    ],
    fontSize: 18,
  });

  assert.deepEqual(new Set(shaped.runs.map(run => run.fontIndex)), new Set([0, 1, 2]));
  assert.equal(shaped.missingGlyphCount, 0);
  assert.ok(shaped.glyphs.every(glyph => glyph.glyphId > 0));
  const continuation = shaped.glyphs.filter(glyph => glyph.unicode === '');
  assert.ok(continuation.length > 0);
  assert.ok(continuation.every(glyph => Array.isArray(glyph.outline) && glyph.outline.length > 0));
  assert.ok(continuation.every(glyph => glyph.outline.every(segment =>
    typeof segment.type === 'string' && segment.values.every(Number.isFinite))));
});

test('styled shaping preserves Arabic joining across a color-only boundary with absolute clusters', () => {
  const text = 'لام';
  const mixed = shapeComplexText({ text, fontResources: styledResources, fontSize: 20, language: 'ar', styleRuns: [
    styled(0, 1, ARABIC_RESOURCE_ID, { color: '#ff0000ff' }),
    styled(1, text.length, ARABIC_RESOURCE_ID, { color: '#0000ffff' }),
  ] });
  const isolated = ['ل', 'ام'].flatMap(part => shapeComplexText({
    text: part, fontResources: styledResources, fontSize: 20,
    styleRuns: [styled(0, part.length, ARABIC_RESOURCE_ID)], language: 'ar',
  }).glyphs.map(glyph => glyph.glyphId));
  assert.notDeepEqual(mixed.glyphs.map(glyph => glyph.glyphId), isolated,
    'full pre/post context must select joined forms rather than isolated slice glyphs');
  assert.deepEqual([...new Set(mixed.glyphs.map(glyph => glyph.cluster))].sort((a, b) => a - b), [0, 1, 2],
    'a style boundary prevents a cross-style ligature without losing Arabic joining context');
  assert.ok(mixed.glyphs.every(glyph => glyph.cluster >= 0 && glyph.cluster < text.length));
  assert.deepEqual(new Set(mixed.glyphs.map(glyph => glyph.color)), new Set(['#ff0000ff', '#0000ffff']));
});

test('styled shaping keeps global Bidi order with exact requested and fallback resource provenance', () => {
  const text = 'AB مرحبا CD';
  const arabicStart = text.indexOf('م');
  const arabicEnd = arabicStart + 5;
  const shaped = shapeComplexText({ text, fontResources: styledResources, fontSize: 20, styleRuns: [
    styled(0, arabicStart, LATIN_RESOURCE_ID, { fontSize: 10, color: '#ff0000ff' }),
    styled(arabicStart, arabicEnd, LATIN_RESOURCE_ID, { fontSize: 18, color: '#00ff00ff', fallbackResourceIds: [ARABIC_RESOURCE_ID] }),
    styled(arabicEnd, text.length, LATIN_RESOURCE_ID, { fontSize: 14, color: '#0000ffff' }),
  ] });
  assert.deepEqual(new Set(shaped.runs.map(run => run.direction)), new Set(['ltr', 'rtl']));
  const arabicGlyphs = shaped.glyphs.filter(glyph => glyph.cluster >= arabicStart && glyph.cluster < arabicEnd);
  assert.ok(arabicGlyphs.length && arabicGlyphs.every(glyph => glyph.fontIndex === 1 && glyph.resourceId === ARABIC_RESOURCE_ID));
  assert.ok(arabicGlyphs.every(glyph => glyph.requestedResourceId === LATIN_RESOURCE_ID && glyph.fontSize === 18));
  assert.ok(shaped.glyphs.filter(glyph => glyph.cluster < arabicStart).every(glyph => glyph.fontSize === 10));
  assert.ok(shaped.glyphs.filter(glyph => glyph.cluster >= arabicEnd).every(glyph => glyph.fontSize === 14));
  assert.ok(shaped.caretStops.every((stop, index, stops) => !index || stop.cluster >= stops[index - 1].cluster));
});

test('native complex block projection preserves absolute canonical clusters across wrapped styled lines', () => {
  const text = 'AB AB\nمرحبا';
  const split = text.indexOf('\n') + 1;
  const document = {
    text,
    fontResources: styledResources.map(({ resourceId, kind, family, weight, style }) =>
      ({ resourceId, kind, family, weight, style })),
    runs: [styled(0, split, LATIN_RESOURCE_ID, { fontSize: 11, color: '#aa0000ff' }),
      styled(split, text.length, ARABIC_RESOURCE_ID, { fontSize: 19, color: '#0000aaff' })],
  };
  const layout = layoutTextBlock({ text, width: 30, height: 100, fontSize: 19,
    overflow: 'visible', measureText: (value, _size) => value.length * 7 });
  const shaped = shapeRichComplexTextBlockForTest({ text, resources: styledResources, fontSize: 19,
    layout: { ...layout, width: 30, height: 100, overflow: 'visible' },
    richTextDocument: document, allowMissingGlyphs: false });
  assert.ok(shaped.glyphs.filter(glyph => glyph.cluster < split)
    .every(glyph => glyph.fontSize === 11 && glyph.color === '#aa0000ff'));
  assert.ok(shaped.glyphs.filter(glyph => glyph.cluster >= split)
    .every(glyph => glyph.fontSize === 19 && glyph.color === '#0000aaff'));
  assert.ok(shaped.glyphs.some(glyph => glyph.cluster === split));
  assert.ok(shaped.glyphs.every(glyph => glyph.cluster >= 0 && glyph.cluster < text.length));
});

test('uniform styled Latin shaping is geometrically equivalent and CID mappings retain Unicode', () => {
  const text = 'FERNWORK';
  const legacy = shapeComplexText({ text, fontResources: styledResources, fontSize: 16 });
  const styledResult = shapeComplexText({ text, fontResources: styledResources, fontSize: 16,
    styleRuns: [styled(0, text.length, LATIN_RESOURCE_ID, { fontSize: 16 })] });
  assert.deepEqual(styledResult.glyphs.map(glyph => [glyph.glyphId, glyph.cluster, glyph.x, glyph.y, glyph.advance]),
    legacy.glyphs.map(glyph => [glyph.glyphId, glyph.cluster, glyph.x, glyph.y, glyph.advance]));
  const tables = buildCidFontTables(styledResult, { fontIndex: 0 });
  assert.match(tables.toUnicodeCMap, /0046/);
  assert.equal(tables.cidToGid.length, (styledResult.glyphs.at(-1).cid + 1) * 2);
});

test('uniform styled RTL punctuation and numbers exactly match the legacy visual shaping path', () => {
  const text = 'مرحبا (123)';
  const resources = [styledResources[1], styledResources[0]];
  const legacy = shapeComplexText({ text, fontResources: resources, fontSize: 16 });
  const styledResult = shapeComplexText({ text, fontResources: resources, fontSize: 16,
    styleRuns: [styled(0, text.length, ARABIC_RESOURCE_ID,
      { fontSize: 16, fallbackResourceIds: [LATIN_RESOURCE_ID] })] });
  const projection = result => result.glyphs.map(glyph =>
    [glyph.glyphId, glyph.cluster, glyph.x, glyph.y, glyph.advance, glyph.unicode]);
  assert.deepEqual(projection(styledResult), projection(legacy));
});

test('styled shaping bounds full-context work for long text with many style runs', () => {
  const text = 'A'.repeat(4096);
  const result = shapeComplexText({ text, fontResources: styledResources, fontSize: 12,
    styleRuns: [styled(0, text.length, LATIN_RESOURCE_ID)] });
  assert.equal(result.glyphs.length, text.length);
  assert.equal(result.shapingStats.coverageProbeCount, text.length);
  assert.equal(result.shapingStats.contextShapeCount, 1);
  assert.equal(result.shapingStats.contextCodeUnits, text.length,
    'a long uniform style copies the complete shaping context once');
  const fragmentedText = 'A'.repeat(20000);
  const fragmentedRuns = Array.from({ length: 401 }, (_, index) =>
    styled(index * 49, index === 400 ? fragmentedText.length : index * 49 + 49, LATIN_RESOURCE_ID));
  assert.throws(() => shapeComplexText({ text: fragmentedText, fontResources: styledResources, fontSize: 12,
    styleRuns: fragmentedRuns }), /context workload exceeds the safe limit/);

  const alternatingFallbackText = 'Aم'.repeat(1500);
  assert.throws(() => shapeComplexText({ text: alternatingFallbackText,
    fontResources: styledResources, fontSize: 12, styleRuns: [
      styled(0, alternatingFallbackText.length, LATIN_RESOURCE_ID,
        { fallbackResourceIds: [ARABIC_RESOURCE_ID] }),
    ] }), /resolved context workload exceeds the safe limit/,
  'one style can still resolve into a quadratic number of alternating font/Bidi items');
});

test('styled full-context projection matches uniform shaping across distant Arabic marks and emoji boundaries', () => {
  const text = `${'مَ'.repeat(40)}🙂${'لُ'.repeat(40)}`;
  const boundaries = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
    .map(entry => entry.index).concat(text.length);
  const runs = boundaries.slice(0, -1).map((start, index) => styled(start, boundaries[index + 1],
    ARABIC_RESOURCE_ID, { color: index % 2 ? '#102030ff' : '#405060ff',
      fallbackResourceIds: [LATIN_RESOURCE_ID], fontSize: 15 }));
  const mixed = shapeComplexText({ text, fontResources: styledResources, fontSize: 15,
    styleRuns: runs, allowMissingGlyphs: true });
  const expectedClusters = boundaries.slice(0, -1);
  assert.deepEqual([...new Set(mixed.glyphs.map(glyph => glyph.cluster))].sort((a, b) => a - b), expectedClusters);
  assert.ok(mixed.glyphs.every(glyph => glyph.glyphId >= 0 && Number.isFinite(glyph.x) && Number.isFinite(glyph.y)));
  assert.equal(new Set(mixed.glyphs.map(glyph => glyph.color)).size, 2);
  assert.equal(mixed.shapingStats.contextShapeCount, runs.length);
  assert.equal(mixed.shapingStats.contextCodeUnits, text.length * runs.length);
});

test('styled shaping rejects non-grapheme ranges and unavailable resources before returning glyphs', () => {
  const combined = 'éX';
  assert.throws(() => shapeComplexText({ text: combined, fontResources: styledResources, fontSize: 12, styleRuns: [
    styled(0, 1, LATIN_RESOURCE_ID), styled(1, combined.length, LATIN_RESOURCE_ID),
  ] }), /grapheme boundaries/);
  assert.throws(() => shapeComplexText({ text: 'AB', fontResources: styledResources, fontSize: 12,
    styleRuns: [styled(0, 2, 'missing')] }), /unavailable/);
  assert.throws(() => shapeComplexText({ text: 'AB', fontResources: styledResources, fontSize: 12,
    styleRuns: [styled(0, 1, LATIN_RESOURCE_ID)] }), /complete text/);
  assert.throws(() => shapeComplexText({ text: 'AB', fontResources: styledResources, fontSize: 12,
    styleRuns: [styled(0, 2, LATIN_RESOURCE_ID, { family: 'Invented Face' })] }), /unavailable face/);
  assert.throws(() => shapeComplexText({ text: 'AB', fontResources: [styledResources[0], {
    ...styledResources[1], resourceId: LATIN_RESOURCE_ID,
  }], fontSize: 12, styleRuns: [styled(0, 2, LATIN_RESOURCE_ID)] }), /invalid or ambiguous/);
  assert.throws(() => shapeComplexText({ text: 'AB', fontResources: [{
    ...styledResources[0], resourceId: 'not-a-hash',
  }], fontSize: 12, styleRuns: [styled(0, 2, 'not-a-hash')] }), /identity is invalid/);
  assert.throws(() => shapeComplexText({ text: 'AB', fontResources: [{
    ...styledResources[0], kind: 'invented',
  }], fontSize: 12, styleRuns: [styled(0, 2, LATIN_RESOURCE_ID)] }), /identity is invalid/);
  assert.throws(() => shapeComplexText({ text: 'AB', fontResources: styledResources, fontSize: 12,
    styleRuns: [styled(0, 2, LATIN_RESOURCE_ID, { fallbackResourceIds: 'wrong' })] }), /fallback resource list/);
  assert.throws(() => shapeComplexText({ text: '\ud800', fontResources: styledResources, fontSize: 12,
    styleRuns: [styled(0, 1, LATIN_RESOURCE_ID)] }), /unpaired surrogate/);
  for (const coordinates of [{ originX: Infinity }, { originX: -Infinity }, { baselineY: NaN }]) {
    assert.throws(() => shapeComplexText({ text: 'A', fontResources: styledResources, fontSize: 12,
      styleRuns: [styled(0, 1, LATIN_RESOURCE_ID)], ...coordinates }), /finite coordinates/);
  }
  const negativeOrigin = shapeComplexText({ text: 'A', fontResources: styledResources, fontSize: 12,
    styleRuns: [styled(0, 1, LATIN_RESOURCE_ID)], originX: -4, baselineY: -2 });
  assert.equal(negativeOrigin.glyphs[0].x, -4, 'finite negative PDF-space origins remain valid');
  for (const invalidSize of [0, -1, Infinity, NaN]) {
    assert.throws(() => shapeComplexText({ text: 'A', fontResources: styledResources,
      fontSize: invalidSize, styleRuns: [styled(0, 1, LATIN_RESOURCE_ID, { fontSize: invalidSize })] }),
    /positive native font size|invalid or unavailable face attributes/);
  }
});

test('font fallback treats a missing whitespace glyph as missing instead of emitting .notdef', async () => {
  const complexTextSource = await readFile(new URL(
    '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js', import.meta.url,
  ), 'utf8');
  const fallbackStart = complexTextSource.indexOf('function shapeFontFallbackSegments');
  const fallbackEnd = complexTextSource.indexOf('\n/**', fallbackStart);
  const fallbackImplementation = complexTextSource.slice(fallbackStart, fallbackEnd);
  assert.ok(fallbackStart >= 0 && fallbackEnd > fallbackStart);
  assert.equal((fallbackImplementation.match(/glyph\.glyphId === 0/g) || []).length, 2);
  assert.doesNotMatch(fallbackImplementation, /glyphId === 0 && !\/\^\\s/);

  const shaped = shapeComplexText({
    text: 'A A',
    fontResources: [
      { bytes: latinANoSpaceBytes, family: 'Noto Sans A subset' },
      { bytes: latinBytes, family: 'Noto Sans' },
    ],
    fontSize: 12,
  });
  const spaces = shaped.glyphs.filter(glyph => glyph.unicode === ' ');
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].fontIndex, 1);
  assert.ok(spaces[0].glyphId > 0);
  assert.ok(shaped.glyphs.filter(glyph => glyph.unicode === 'A').every(glyph => glyph.fontIndex === 0));
  const tabbed = shapeComplexText({
    text: 'A\tA',
    fontResources: [{ bytes: latinBytes, family: 'Noto Sans' }],
    fontSize: 12,
  });
  assert.equal(tabbed.text, 'A   A');
  assert.equal(tabbed.glyphs.filter(glyph => glyph.unicode === ' ').length, 3);
});

test('complex shaping follows real layout shrink size and top/middle/bottom baselines', () => {
  const resources = [{ bytes: latinBytes, family: 'Noto Sans' }];
  const text = 'Alpha\nBeta';
  const shapeFor = (verticalAlign, overflow = 'visible') => {
    const layout = layoutTextBlock({
      text,
      width: 90,
      height: overflow === 'shrink' ? 14 : 100,
      fontSize: 20,
      minFontSize: 5,
      lineHeight: 1.2,
      verticalAlign,
      overflow,
      measureText: (value, size) => shapeComplexText({
        text: value,
        fontResources: resources,
        fontSize: size,
      }).width,
    });
    const shaped = shapeComplexTextBlockForTest({
      text: layout.lines.map(line => line.text).join('\n'),
      resources,
      fontSize: layout.fontSize,
      layout: { width: 90, height: overflow === 'shrink' ? 14 : 100, lineHeight: 1.2,
        align: 'left', overflow, lines: layout.lines },
    });
    return { layout, shaped };
  };
  const top = shapeFor('top');
  const middle = shapeFor('middle');
  const bottom = shapeFor('bottom');
  const firstBaseline = result => result.shaped.glyphs.find(glyph => glyph.lineIndex === 0).y;
  assert.ok(firstBaseline(top) > firstBaseline(middle));
  assert.ok(firstBaseline(middle) > firstBaseline(bottom));
  for (const result of [top, middle, bottom]) {
    for (let index = 0; index < result.layout.lines.length; index += 1) {
      assert.equal(
        result.shaped.glyphs.find(glyph => glyph.lineIndex === index).y,
        result.shaped.height - result.layout.lines[index].baselineY,
      );
    }
  }
  const shrunk = shapeFor('top', 'shrink');
  assert.ok(shrunk.layout.fontSize < 20);
  assert.equal(shrunk.shaped.fontSize, shrunk.layout.fontSize);
});

test('last-resort fallback keeps unknown glyphs editable and searchable when permitted', () => {
  const shaped = shapeComplexText({
    text: '\u{1E4D0}',
    fontResources: [{ bytes: latinBytes }],
    fontSize: 18,
    allowMissingGlyphs: true,
  });

  assert.equal(shaped.missingGlyphCount, 1);
  assert.equal(shaped.glyphs[0].glyphId, 0);
  assert.throws(() => shapeComplexText({
    text: '\u{1E4D0}',
    fontResources: [{ bytes: latinBytes }],
    fontSize: 18,
  }), /No uploaded or bundled fallback font/u);
  assert.match(buildCidFontTables(shaped).toUnicodeCMap, /D839DCD0/u);
});

test('lam and alef drawn as one glyph are told as one character: read backwards, their two letters came out swapped', () => {
  for (const [letters, character] of [['\u0644\u0627', 'FEFB'], ['\u0644\u0622', 'FEF5'], ['\u0644\u0623', 'FEF7'], ['\u0644\u0625', 'FEF9']]) {
    const shaped = shapeComplexText({ text: `\u0633${letters}\u0645`, fontResources: [{ bytes: arabicBytes }], fontSize: 14 });
    assert.ok(shaped.glyphs.some(glyph => glyph.unicode === letters), 'one glyph for both letters');
    const map = buildCidFontTables(shaped).toUnicodeCMap;
    assert.match(map, new RegExp(`> <${character}>`, 'u'));
    assert.doesNotMatch(map, /<0644[0-9A-F]{4}>/u);
    assert.equal(String.fromCharCode(parseInt(character, 16)).normalize('NFKC'), letters);
  }
});

test('CID tables retain global CIDs and logical ToUnicode mappings per fallback font', () => {
  const shaped = shapeComplexText({
    text: '\u0645\u0631\u062d\u0628\u0627 Fernwork',
    fontResources: [{ bytes: arabicBytes }, { bytes: latinBytes }],
    fontSize: 14,
  });
  const arabic = buildCidFontTables(shaped, { fontIndex: 0 });
  const latin = buildCidFontTables(shaped, { fontIndex: 1 });
  const maxArabicCid = Math.max(
    ...shaped.glyphs.filter(glyph => glyph.fontIndex === 0).map(glyph => glyph.cid),
  );

  assert.ok(arabic.cidToGid.byteLength >= (maxArabicCid + 1) * 2);
  assert.match(arabic.toUnicodeCMap, /beginbfchar/u);
  assert.match(latin.toUnicodeCMap, /0046/u);
  assert.ok(
    ['0645', '0631', '062D', '0628', '0627']
      .some(codePoint => arabic.toUnicodeCMap.includes(codePoint)),
  );
});
