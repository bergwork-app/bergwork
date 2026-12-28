import assert from 'node:assert/strict';
import test from 'node:test';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { replaceRichTextDocumentWholeFont } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-whole-font.js';

test('whole-font conversion removes Base14 provenance while preserving text, paragraphs, sizes and colors', () => {
  const regular = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
  const bold = { resourceId: 'base14:Helvetica-Bold', kind: 'base14', family: 'Helvetica', weight: '700', style: 'normal' };
  const a = { ...regular, fontSize: 18, color: '#112233ff' };
  const b = { ...bold, fontSize: 26, color: '#cc2200ff' };
  const source = { version: 1, ...createRichTextDocument({
    text: 'AB\nCD', fontResources: [regular, bold], defaultCharacterStyle: a,
    defaultParagraphStyle: { alignment: 'center', lineHeight: 1.4 },
    runs: [{ start: 0, end: 2, style: a }, { start: 2, end: 5, style: b }],
  }) };
  const embedded = { resourceId: 'a'.repeat(64), kind: 'embedded', family: 'Liberation Sans', weight: '400', style: 'normal' };
  const result = replaceRichTextDocumentWholeFont(source, embedded);
  assert.equal(result.version, 1);
  assert.equal(result.text, source.text);
  assert.deepEqual(result.fontResources, [embedded]);
  assert.deepEqual(result.runs.map(run => [run.start, run.end, run.style.fontSize, run.style.color]), [
    [0, 2, 18, '#112233ff'], [2, 5, 26, '#cc2200ff'],
  ]);
  assert.ok(result.runs.every(run => run.style.resourceId === embedded.resourceId && run.style.family === embedded.family));
  assert.deepEqual(result.paragraphs, source.paragraphs);
  assert.ok(source.fontResources.every(resource => resource.kind === 'base14'), 'source remains immutable');
});

test('whole-font conversion rejects non-embedded replacement identities', () => {
  const regular = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
  const style = { ...regular, fontSize: 18, color: '#000000ff' };
  const source = { version: 1, ...createRichTextDocument({ text: 'A', fontResources: [regular], defaultCharacterStyle: style }) };
  assert.throws(() => replaceRichTextDocumentWholeFont(source, regular), /embedded font face/u);
});
