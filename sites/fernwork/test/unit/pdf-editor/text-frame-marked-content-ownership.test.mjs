import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { exactTextFrameMarkedContentOwnership, hasExactTextFrameOwnerMark } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-marked-content-ownership.js';

const id = '9401c4044a2028c78e60a6920346d767';
const owner = `FWTextFrameOwner_${id}`;
const verified = { textFrame: true, nested: false, frameResourceId: id, markNames: [
  'FWTextFrame', 'FWTextFrameV1BoundsAlpha0', owner,
] };
const begin = tag => ({ type: 'beginMarkedContent', tag });
const end = { type: 'endMarkedContent' };
const textItem = str => ({ str });
const shellSource = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

test('exact owner suppresses a wrapped frame without comparing its visual text', () => {
  const items = [
    begin(owner), begin('FWTextFrameV1BoundsAlpha0'),
    textItem('MIXED STYLE'), textItem(' '), textItem('TEXT'), end, end,
    textItem('MIXED STYLE TEXT'),
  ];
  const result = exactTextFrameMarkedContentOwnership(items, [
    { ...verified, visualText: 'MIXED STYLETEXT' },
  ]);
  assert.deepEqual([...result.ownedIndexes], [2, 3, 4]);
  assert.equal(result.ownedIndexes.has(7), false, 'an unrelated identical-text neighbor remains visible');
});

test('unknown, malformed and duplicate owners fail closed', () => {
  const cases = [
    { tag: `FWTextFrameOwner_${'a'.repeat(32)}`, descriptors: [verified] },
    { tag: 'FWTextFrameOwner_NOT_HEX', descriptors: [verified] },
    { tag: owner, descriptors: [verified, { ...verified }] },
  ];
  for (const sample of cases) {
    const result = exactTextFrameMarkedContentOwnership([begin(sample.tag), textItem('same'), end], sample.descriptors);
    assert.deepEqual([...result.ownedIndexes], []);
    assert.deepEqual([...result.ownerScopedIndexes], [1]);
  }
});

test('duplicate invocations of one owner fail closed', () => {
  const result = exactTextFrameMarkedContentOwnership([
    begin(owner), textItem('first'), end, begin(owner), textItem('second'), end,
  ], [verified]);
  assert.deepEqual([...result.ownedIndexes], []);
  assert.deepEqual([...result.ownerScopedIndexes], [1, 4]);
});

test('nested owner scopes and truncated or unbalanced streams fail closed', () => {
  const unknownOwner = `FWTextFrameOwner_${'a'.repeat(32)}`;
  const samples = [
    [begin(owner), textItem('outer'), begin(unknownOwner), textItem('nested'), end, end],
    [begin(owner), textItem('truncated')],
    [end, begin(owner), textItem('after underflow'), end],
  ];
  for (const items of samples) {
    const result = exactTextFrameMarkedContentOwnership(items, [verified]);
    assert.deepEqual([...result.ownedIndexes], []);
    assert.ok(result.ownerScopedIndexes.size > 0);
  }
});

test('a legacy descriptor cannot lend its resource id to an external owner scope', () => {
  const legacy = {
    textFrame: true, frameResourceId: id,
    markNames: ['FWTextFrame', 'FWTextFrameV1BoundsAlpha0'],
  };
  const result = exactTextFrameMarkedContentOwnership([
    begin(owner), textItem('must remain visible'), end,
  ], [legacy]);
  assert.deepEqual([...result.ownedIndexes], []);
  assert.deepEqual([...result.ownerScopedIndexes], [1]);
});

test('only the independently matching owner mark removes a descriptor from legacy candidates', () => {
  assert.equal(hasExactTextFrameOwnerMark({
    frameResourceId: id, markNames: ['FWTextFrame', 'FWTextFrameV1BoundsAlpha0', owner],
  }), true);
  assert.equal(hasExactTextFrameOwnerMark({
    frameResourceId: id, markNames: ['FWTextFrame', 'FWTextFrameV1BoundsAlpha0'],
  }), false);
  assert.equal(hasExactTextFrameOwnerMark({
    frameResourceId: id, markNames: ['FWTextFrame', `FWTextFrameOwner_${'a'.repeat(32)}`],
  }), false);
  assert.equal(hasExactTextFrameOwnerMark({
    frameResourceId: id,
    textFrameValidation: { markNames: ['FWTextFrame', 'FWTextFrameV1BoundsAlpha0', owner] },
  }), true, 'the worker exposes verified outer marks inside textFrameValidation');
});

test('fresh PDF.js rows wait for current native ownership before publication', () => {
  const start = shellSource.indexOf('const currentInspection = pdfiumRuntime?.ensurePageInspection');
  const end = shellSource.indexOf('const normalizedItems = normalizePdfTextItems', start);
  assert.ok(start > 0 && end > start);
  const effect = shellSource.slice(start, end);
  assert.match(effect, /await pdfiumRuntime\.ensurePageInspection\(page, pageIndex\)/u);
  assert.match(effect, /pdfTextItemsOutsideValidatedFrames\(textContent\.items, currentNativeObjects\)/u);
  assert.ok(effect.indexOf('await pdfiumRuntime.ensurePageInspection') < effect.indexOf('pdfPage.getTextContent'));
  // XC-6: rows indexed against a click's hit inspection only on a page whose PDF.js text holds no frame marks.
  assert.match(effect, /if \(hitInspection && hasValidatedFrames\) return;/u);
  assert.match(effect, /if \(hitInspection && textContent\.items\.some\(item => String\(item\?\.tag \|\| ''\)\.startsWith\('FWTextFrame'\)\)\) return;/u);
});
