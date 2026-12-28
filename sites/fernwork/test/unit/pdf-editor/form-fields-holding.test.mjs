import assert from 'node:assert/strict';
import test from 'node:test';
import { formFieldsHolding } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';
import { annotationsHolding, notSearchedSentences } from '../../../../../packages/pdf-editor/src/pdf-editor/model/redaction-search.js';
import { textContainsQuery } from '../../../../../packages/pdf-editor/src/pdf-editor/model/redaction-geometry.js';

test('Find and redact finds what is filled into a form, as it is shown and as it is stored', () => {
  const field = (name, kind, entries = {}) => ({ name, kind, sourceValue: '', options: [], alternativeText: name, defaultValue: '', ...entries });
  const widgets = [
    field('Stored', 'text', { sourceValue: 'Hans Müller' }), field('Entered', 'text', { sourceValue: 'x' }), field('Replaced', 'text', { sourceValue: 'Müller' }),
    field('Preset', 'text', { defaultValue: 'Müller' }), field('Choice', 'choice', { sourceValue: '7', options: [{ value: '7', label: 'Frau Müller' }] }),
    field('Secret', 'text', { sourceValue: 'müller1', password: true }), field('Box', 'checkbox', { sourceValue: 'Müller' }),
  ];
  const holds = value => textContainsQuery(value, 'müller', {});
  assert.deepEqual(formFieldsHolding(widgets, { Entered: 'Müller, Anna', Replaced: 'Schmidt' }, holds).map(({ name, text }) => [name, text]), [
    ['Stored', 'Hans Müller'], ['Entered', 'Müller, Anna'], ['Preset', 'Müller'], ['Choice', 'Frau Müller'], ['Secret', '••••'],
  ]);
});

test('a field shown in several places is found in each of them', () => {
  const widget = { name: 'Name', kind: 'text', sourceValue: '', options: [], alternativeText: '', defaultValue: '' };
  const found = formFieldsHolding([{ ...widget, pageIndex: 0 }, { ...widget, pageIndex: 4 }], { Name: 'Müller' }, value => value === 'Müller');
  assert.deepEqual(found.map(item => item.widget.pageIndex), [0, 4]);
});

test('comments and stamps with the words are places to mark; a stamp that is only a picture is counted', () => {
  const rect = [10, 10, 60, 30], text = str => ({ contentsObj: { str } }), holds = value => value.includes('Müller');
  const annotations = [
    { subtype: 'Text', rect, ...text('Müller') }, { subtype: 'FreeText', rect, textContent: ['Herr', 'Müller'] }, { subtype: 'Stamp', rect, ...text('Müller') },
    { subtype: 'Stamp', rect, ...text('') }, { subtype: 'Highlight', rect, titleObj: { str: 'Müller' } }, { subtype: 'Caret', rect: [5, 5, 5, 5], ...text('Müller') },
    { subtype: 'Square', rect, ...text('Müller') }, { subtype: 'Text', rect, ...text('kurz'), richText: ' Herr  Müller ' },
    { subtype: 'Popup', rect, ...text('Müller') }, { subtype: 'Widget', rect, ...text('Müller') }, { subtype: 'Link', rect, ...text('Müller') },
  ];
  const read = skip => { const { found, unread } = annotationsHolding(annotations, holds, skip); return [found.map(item => item.kind), unread]; };
  assert.deepEqual(read(), [['note', 'text box', 'stamp', 'drawing', 'shape', 'note'], 2]);
  assert.deepEqual(read(annotation => ['Text', 'FreeText', 'Highlight'].includes(annotation.subtype)), [['stamp', 'shape'], 2]);
});

test('what could not be searched is said in plain words, and nothing when all was searched', () => {
  assert.deepEqual(notSearchedSentences({ withoutText: [], fields: [], stamps: [], comments: false }), []);
  assert.deepEqual(notSearchedSentences({ withoutText: [1, 2], stamps: [0] }), [
    'Pages 2, 3 have no text to search. If they are scans, run Make searchable first, or mark the place by hand.',
    'Page 1: a stamp is a picture and was not searched. Look at it yourself.']);
});
