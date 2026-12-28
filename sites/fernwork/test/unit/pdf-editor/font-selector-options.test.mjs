import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPdfFontOptionGroups,
  embeddedStandardChoice,
  PDF_STANDARD_FONT_OPTIONS,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/font-selector-options.js';

test('whole-text and rich-text selectors share the complete four-group font catalogue', () => {
  const groups = buildPdfFontOptionGroups({
    allowLibrary: true,
    documentOptions: [{ value: 'Document Family', label: 'Document Family' }],
  });
  assert.deepEqual(groups.map(group => group.label), [
    'This PDF', 'Standard PDF fonts', 'Fits Office fonts', 'Library',
  ]);
  assert.deepEqual(groups[0].options, [{ value: 'Document Family', label: 'Document Family' }]);
  assert.equal(groups[1].options.length, PDF_STANDARD_FONT_OPTIONS.length);
  assert.equal(groups[2].options.length + groups[3].options.length, 53);
  assert.ok(groups[3].options.some(option => option.value === 'lib:montserrat' && option.label === 'Montserrat'));
});

test('standard faces on embedded words use their matching library family and explicit cuts', () => {
  for (const option of PDF_STANDARD_FONT_OPTIONS) {
    const { entry, face } = embeddedStandardChoice(option.id);
    const family = option.pdf.startsWith('times') ? 'Serif' : option.pdf.startsWith('courier') ? 'Mono' : 'Sans';
    assert.equal(entry.family, 'Liberation ' + family, option.label);
    if (['helvetica', 'times', 'courier'].includes(option.id)) assert.equal(face, null);
    else {
      assert.equal(face.weight, option.pdf.includes('Bold') ? '700' : '400', option.label);
      assert.equal(face.style, option.pdf.includes('Italic') ? 'italic' : 'normal', option.label);
    }
  }
  assert.equal(embeddedStandardChoice('lib:montserrat'), null);
});
