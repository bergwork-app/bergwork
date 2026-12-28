import assert from 'node:assert/strict';
import test from 'node:test';
import { richTextDocumentWithOpacity, richTextOpacityState, textColorWithOpacity } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-opacity.js';

const document = Object.freeze({
  version: 1,
  text: 'AB',
  fontResources: [
    { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' },
    { resourceId: 'base14:Times-BoldItalic', kind: 'base14', family: 'Times', weight: '700', style: 'italic' },
  ],
  defaultCharacterStyle: { resourceId: 'base14:Helvetica', family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#11223300', decoration: { underline: false, strike: false } },
  defaultParagraphStyle: { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null },
  runs: [
    { start: 0, end: 1, style: { resourceId: 'base14:Helvetica', family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#11223366', decoration: { underline: true, strike: false } } },
    { start: 1, end: 2, style: { resourceId: 'base14:Times-BoldItalic', family: 'Times', weight: '700', style: 'italic', fontSize: 18, color: '#abcdefcc', decoration: { underline: false, strike: true } } },
  ],
  paragraphs: [{ start: 0, end: 2, style: { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null } }],
});

test('rich opacity reports mixed alpha and maps an absolute alpha without changing RGB, fonts, sizes, or ranges', () => {
  assert.deepEqual(richTextOpacityState(document), { mixed: true, value: 102 / 255 });
  const changed = richTextDocumentWithOpacity(document, 0.4);
  assert.deepEqual(richTextOpacityState(changed), { mixed: false, value: 102 / 255 });
  assert.equal(changed.defaultCharacterStyle.color, '#11223366');
  assert.equal(changed.runs[0].style.color, '#11223366');
  assert.equal(changed.runs[1].style.color, '#abcdef66');
  assert.deepEqual(changed.fontResources, document.fontResources);
  assert.deepEqual(changed.runs.map(({ start, end, style }) => ({ start, end, ...style, color: undefined })),
    document.runs.map(({ start, end, style }) => ({ start, end, ...style, color: undefined })));
});

test('rich opacity preserves recoverable zero and rejects malformed values and colors', () => {
  const zero = richTextDocumentWithOpacity(richTextDocumentWithOpacity(document, 1), 0);
  assert.deepEqual(richTextOpacityState(zero), { mixed: false, value: 0 });
  assert.equal(zero.runs[1].style.color, '#abcdef00');
  assert.throws(() => richTextDocumentWithOpacity(document, Number.NaN), /finite number/);
  assert.throws(() => richTextDocumentWithOpacity(document, 1.01), /from 0 to 1/);
  assert.throws(() => richTextOpacityState({ ...document, runs: [{ ...document.runs[0], style: { ...document.runs[0].style, color: 'red' } }] }), /color is invalid|canonical RGB/);
  assert.equal(textColorWithOpacity('#0066cc', 0.4), '#0066cc66');
  assert.equal(textColorWithOpacity('#0066cc00', 1), '#0066ccff');
});
