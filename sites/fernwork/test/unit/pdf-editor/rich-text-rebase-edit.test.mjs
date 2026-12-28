// frame-text-in-properties-blocked-during-commit: text typed into a frame's text box while a change of the frame
// landed is applied to the frame as that change left it, once.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyCharacterFormatting, createRichTextDocument, rebaseRichTextEdit, replaceRichText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

const regular = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
const oblique = { resourceId: 'base14:Helvetica-Oblique', kind: 'base14', family: 'Helvetica', weight: '400', style: 'oblique' };
const defaults = { ...regular, fontSize: 18, color: '#000000ff' };
const make = text => createRichTextDocument({ text, fontResources: [regular, oblique], defaultCharacterStyle: defaults });
const italic = { resourceId: oblique.resourceId, family: 'Helvetica', weight: '400', style: 'oblique' };
const spans = doc => doc.runs.map(run => [doc.text.slice(run.start, run.end), run.style.style]);

test('a move landed (same content): the draft stays as typed', () => {
  const base = make('FRAME TEXT');
  const draft = replaceRichText(base, { start: 10, end: 10 }, ' MORE');
  const landed = createRichTextDocument(base);
  assert.equal(rebaseRichTextEdit(base, draft, landed), draft);
});

test('nothing typed: the landed document is taken', () => {
  const base = make('FRAME TEXT');
  const landed = applyCharacterFormatting(base, { start: 0, end: 10 }, italic);
  assert.equal(rebaseRichTextEdit(base, base, landed), landed);
});

test('a style landed: the typed text goes into the landed text and takes its style there', () => {
  const base = make('FRAME TEXT');
  const landed = applyCharacterFormatting(base, { start: 0, end: 10 }, italic);
  const typedAtEnd = rebaseRichTextEdit(base, replaceRichText(base, { start: 10, end: 10 }, ' MORE'), landed);
  assert.equal(typedAtEnd.text, 'FRAME TEXT MORE');
  assert.deepEqual(spans(typedAtEnd), [['FRAME TEXT MORE', 'oblique']]);
  const replaced = rebaseRichTextEdit(base, replaceRichText(base, { start: 0, end: 5 }, 'BOX'), landed);
  assert.equal(replaced.text, 'BOX TEXT');
  assert.deepEqual(spans(replaced), [['BOX TEXT', 'oblique']]);
  const deleted = rebaseRichTextEdit(base, replaceRichText(base, { start: 5, end: 10 }, ''), landed);
  assert.deepEqual(spans(deleted), [['FRAME', 'oblique']]);
});

test('text typed with a style of its own keeps it', () => {
  const base = make('FRAME TEXT');
  const landed = applyCharacterFormatting(base, { start: 0, end: 5 }, { fontSize: 24 });
  const draft = replaceRichText(base, { start: 10, end: 10 }, '!', italic);
  const rebased = rebaseRichTextEdit(base, draft, landed);
  assert.equal(rebased.text, 'FRAME TEXT!');
  assert.deepEqual(spans(rebased).at(-1), ['!', 'oblique']);
  assert.equal(rebased.runs[0].style.fontSize, 24);
});

test('no single answer: a formatted range in the draft, or the text changed by the landed change', () => {
  const base = make('FRAME TEXT');
  const landed = applyCharacterFormatting(base, { start: 0, end: 10 }, { fontSize: 24 });
  const formatted = applyCharacterFormatting(replaceRichText(base, { start: 10, end: 10 }, ' MORE'), { start: 0, end: 5 }, italic);
  assert.equal(rebaseRichTextEdit(base, formatted, landed), null);
  assert.equal(rebaseRichTextEdit(base, applyCharacterFormatting(base, { start: 0, end: 5 }, italic), landed), null);
  const draft = replaceRichText(base, { start: 10, end: 10 }, ' MORE');
  assert.equal(rebaseRichTextEdit(base, draft, make('FRAME')), null);
});
