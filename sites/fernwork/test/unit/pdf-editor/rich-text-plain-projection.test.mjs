import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRichTextDocument, replaceRichTextPlainProjection } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { richTextDocumentForSourceCommit } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const regular = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
const bold = { resourceId: 'base14:Times-Bold', kind: 'base14', family: 'Times', weight: '700', style: 'normal' };
const defaults = { ...regular, fontSize: 12, color: '#112233ff' };
const make = (text = 'ABCD') => ({ version: 1, ...createRichTextDocument({ text,
  fontResources: [regular, bold], defaultCharacterStyle: defaults,
  runs: text === 'ABCD' ? [{ start: 0, end: 2, style: defaults },
    { start: 2, end: 4, style: { ...bold, fontSize: 24, color: '#aabbccff' } }] : undefined,
}) });
const spans = doc => doc.runs.map(run => [doc.text.slice(run.start, run.end), run.style]);

test('plain replacement preserves exact style runs outside its changed span', () => {
  const doc = make();
  const before = structuredClone(doc);
  const changed = replaceRichTextPlainProjection(doc, 'AXYD');
  assert.equal(changed.text, 'AXYD');
  assert.deepEqual(spans(changed), [['A', doc.runs[0].style], ['XYD', doc.runs[1].style]]);
  assert.deepEqual(doc, before);
  const inserted = replaceRichTextPlainProjection(doc, 'AB!CD');
  assert.deepEqual(spans(inserted), [['AB', doc.runs[0].style], ['!CD', doc.runs[1].style]]);
  assert.deepEqual(spans(replaceRichTextPlainProjection(doc, 'AD')), [['A', doc.runs[0].style], ['D', doc.runs[1].style]]);
  assert.equal(replaceRichTextPlainProjection(doc, 'ABCD'), doc);
});

test('plain projection respects both old and new Unicode grapheme boundaries', () => {
  for (const [before, after] of [['A😀Z', 'A😎Z'], ['AéZ', 'AèZ'], ['A👩‍💻Z', 'A👩‍🚀Z'], ['AZ', 'ÁZ']]) {
    assert.equal(replaceRichTextPlainProjection(make(before), after).text, after);
  }
  assert.equal(replaceRichTextPlainProjection(make('AB'), 'A\r\nB').text, 'A\nB');
  assert.throws(() => replaceRichTextPlainProjection(make(), '\ud800'), /unpaired surrogate/);
  assert.throws(() => replaceRichTextPlainProjection(make(), 'x'.repeat(1_000_001)), /too large/);
});

test('explicit edit disambiguates repeated text and rejects contradictory projections', () => {
  const doc = make('AAAA');
  assert.equal(replaceRichTextPlainProjection(doc, 'AAA', { start: 1, end: 2, replacement: '' }).text, 'AAA');
  assert.deepEqual(replaceRichTextPlainProjection(doc, 'AAA'), replaceRichTextPlainProjection(doc, 'AAA'));
  assert.throws(() => replaceRichTextPlainProjection(doc, 'WRONG', { start: 1, end: 2, replacement: '' }), /does not match/);
  assert.throws(() => replaceRichTextPlainProjection(make('A😀Z'), 'AZ', { start: 2, end: 3, replacement: '' }), /grapheme boundaries/);
});

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-committer.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
// Umbau U5a1: richTextDocumentForSourceCommit moved from the shell into the live-commit runtime module.
const reconcile = richTextDocumentForSourceCommit;

test('actual source commit reconciles original and inherited legacy documents only', () => {
  const doc = make();
  const original = { typeName: 'text', textFrame: true, nativeTypeName: 'form', richTextDocument: doc };
  const expected = { version: 1, ...replaceRichTextPlainProjection(doc, 'AXYD') };
  assert.deepEqual(reconcile({ text: 'AXYD' }, original, 'ABCD', 'AXYD', true), expected);
  assert.deepEqual(reconcile({ text: 'AXYD', richTextDocument: doc }, original, 'ABCD', 'AXYD', true), expected);
  assert.equal(reconcile({ richTextDocument: expected }, original, 'ABCD', 'AXYD', false), expected);
  assert.equal(reconcile({}, original, 'ABCD', 'ABCD', false), doc);
  assert.equal(reconcile({}, {}, 'ABCD', 'AXYD', true), undefined);
  assert.equal(reconcile({ text: 'AXYD' }, { ...original, textFrame: false, nativeTypeName: 'text' },
    'ABCD', 'AXYD', true), undefined, 'plain native editing must not request rich Form promotion');
  assert.throws(() => reconcile({ richTextDocument: make('OTHER') }, original, 'ABCD', 'AXYD', true), /confirmed formatting/);
  assert.match(shell, /legacyTextCommit && typeof nextEdit\.text === 'string'[\s\S]*nextEdit\.text\.replace/u);
  // textCommandForEdit builds the commit's text payload (nextText = the commit's semanticNativeNextText).
  assert.match(shell, /richTextDocument: richTextDocumentForSourceCommit\(nextEdit, currentObject,[\s\S]*previousText, nextText, legacyTextCommit\)/u);
  assert.match(shell, /textCommandForEdit\(\{ nextEdit, previous, currentObject,[\s\S]*?nextText: semanticNativeNextText, legacyTextCommit,/u);
  assert.match(shell, /richTextDocument: previous\.richTextDocument \|\| currentObject\?\.richTextDocument \|\| undefined/u);
});
