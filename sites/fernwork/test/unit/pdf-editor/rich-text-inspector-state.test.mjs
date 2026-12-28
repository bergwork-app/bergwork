import assert from 'node:assert/strict';
import test from 'node:test';
import {
  graphemeSelection,
  matchingFontFace,
  rangeStyleStep,
  selectedCharacterState,
  textareaReplacement,
  wholeTextStyleStep,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/rich-text-inspector-state.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

test('textarea replacement uses the actual selected occurrence in repeated Unicode text', () => {
  assert.deepEqual(graphemeSelection('A👩‍💻B', 3, 3), { start: 1, end: 1 });
  assert.deepEqual(graphemeSelection('A👩‍💻B', 2, 5), { start: 1, end: 6 });
  assert.deepEqual(textareaReplacement('same same', 'same Xsame', { start: 5, end: 5 }), {
    selection: { start: 5, end: 5 }, replacement: 'X',
  });
  assert.deepEqual(textareaReplacement('A👩‍💻B', 'AΩB', { start: 1, end: 6 }), {
    selection: { start: 1, end: 6 }, replacement: 'Ω',
  });
  assert.throws(() => textareaReplacement('abc', 'xbc', { start: 2, end: 2 }), /outside its selected range/);
  assert.deepEqual(textareaReplacement('A👩‍💻B', 'AB', {
    start: 6, end: 6, inputType: 'deleteContentBackward',
  }), { selection: { start: 1, end: 6 }, replacement: '' });
  assert.deepEqual(textareaReplacement('same same', 'same same', {
    start: 5, end: 5, inputType: 'historyUndo',
  }), { selection: { start: 5, end: 5 }, replacement: '' });
});

test('mixed state and exact face lookup never synthesize a missing style', () => {
  const regular = { resourceId: 'regular', family: 'Exact', weight: '400', style: 'normal' };
  const bold = { resourceId: 'bold', family: 'Exact', weight: '700', style: 'normal' };
  const document = { runs: [
    { start: 0, end: 1, style: { ...regular, fontSize: 12, color: '#000000ff' } },
    { start: 1, end: 2, style: { ...bold, fontSize: 12, color: '#000000ff' } },
  ] };
  const state = selectedCharacterState(document, { start: 0, end: 2 }, document.runs[0].style);
  assert.equal(state.mixed, true);
  assert.equal(state.weight, null);
  assert.deepEqual(state.decoration, { underline: false, strike: false });
  assert.equal(matchingFontFace([regular, bold], regular, { weight: '700' }), bold);
  assert.equal(matchingFontFace([regular, bold], regular, { style: 'italic' }), null);
});

test('decoration mixed state is tracked per independent toggle', () => {
  const common = { resourceId: 'regular', family: 'Exact', weight: '400', style: 'normal',
    fontSize: 12, color: '#000000ff' };
  const document = { runs: [
    { start: 0, end: 1, style: { ...common, decoration: { underline: true, strike: false } } },
    { start: 1, end: 2, style: { ...common, decoration: { underline: true, strike: true } } },
  ] };
  const state = selectedCharacterState(document, { start: 0, end: 2 }, document.runs[0].style);
  assert.deepEqual(state.decoration, { underline: true, strike: null });
  assert.equal(state.mixed, true);
});

test('slanted face lookup prefers exact style and otherwise uses the genuine family alternate', () => {
  const current = { resourceId: 'regular', family: 'Exact', weight: '400', style: 'normal' };
  const italic = { resourceId: 'italic', family: 'Exact', weight: '400', style: 'italic' };
  const oblique = { resourceId: 'oblique', family: 'Exact', weight: '400', style: 'oblique' };
  assert.equal(matchingFontFace([current, oblique], current, { style: 'italic' }), oblique);
  assert.equal(matchingFontFace([current, italic, oblique], current, { style: 'italic' }), italic);
  assert.equal(matchingFontFace([current, italic], current, { style: 'oblique' }), italic);
  assert.equal(matchingFontFace([current, italic], current, { style: 'normal' }), current);
});

// Umbau U2c0 (A17): a Bold/Italic that waited behind Underline runs on the frame Underline made, over its characters.
test('a whole-text step on a frame keeps the underline and changes every run\'s face; a missing face changes nothing', () => {
  const hex = n => String(n).repeat(64).slice(0, 64);
  const regular = { resourceId: hex(1), kind: 'embedded', family: 'Liberation Sans', weight: '400', style: 'normal' };
  const bold = { resourceId: hex(2), kind: 'embedded', family: 'Liberation Sans', weight: '700', style: 'normal' };
  const italic = { resourceId: hex(3), kind: 'embedded', family: 'Liberation Sans', weight: '400', style: 'italic' };
  const style = { ...regular, fontSize: 12, color: '#1f5fbfff', decoration: { underline: true } };
  const frame = createRichTextDocument({ text: 'Ort und Zeit', fontResources: [regular], defaultCharacterStyle: style,
    runs: [{ start: 0, end: 12, style }] });
  const pool = [regular, bold, italic];
  const b = wholeTextStyleStep(frame, pool, { kind: 'bold' });
  assert.deepEqual(b.runs.map(run => [run.style.weight, run.style.style, run.style.decoration.underline, run.style.color]),
    [['700', 'normal', true, '#1f5fbfff']]);
  assert.equal(b.defaultCharacterStyle.resourceId, bold.resourceId);
  // As the frame's toolbar: the embedded faces of the frame stay, the new one is added.
  assert.deepEqual(b.fontResources.map(resource => resource.resourceId), [regular.resourceId, bold.resourceId]);
  // Bold again toggles back.
  assert.equal(wholeTextStyleStep(b, pool, { kind: 'bold' }).runs[0].style.weight, '400');
  // Italic from regular; from bold the bold-italic face is missing: null, nothing changes.
  assert.equal(wholeTextStyleStep(frame, pool, { kind: 'italic' }).runs[0].style.style, 'italic');
  assert.equal(wholeTextStyleStep(b, pool, { kind: 'italic' }), null);
  // Decoration is set (not toggled), the face stays.
  const s = wholeTextStyleStep(b, pool, { kind: 'decoration', key: 'strike', enabled: true });
  assert.deepEqual(s.runs[0].style.decoration, { underline: true, strike: true });
  assert.equal(s.runs[0].style.weight, '700');
  assert.equal(wholeTextStyleStep(frame, pool, { kind: 'size' }), null);
});

// A subscript "Euklid" made bold (all of it) and then italic: "this text's font data did not fit together" (2026-12-24, 3 of 11 files).
test('italic after bold on a whole text whose frame is regular: both faces join the frame', () => {
  const face = (digit, weight, style) => ({ resourceId: digit.repeat(64), kind: 'embedded', family: 'Exact', weight, style });
  const [regular, bold, italic, boldItalic] = [face('a', '400', 'normal'), face('b', '700', 'normal'), face('c', '400', 'italic'), face('d', '700', 'italic')];
  const style = ({ kind, ...rest }) => ({ ...rest, fontSize: 10, color: '#000000ff' });
  const frame = createRichTextDocument({ text: 'Euklid', fontResources: [regular, bold], defaultCharacterStyle: style(regular), runs: [{ start: 0, end: 6, style: style(bold) }] });
  const next = wholeTextStyleStep(frame, [regular, bold, italic, boldItalic], { kind: 'italic' });
  assert.deepEqual([next.runs[0].style.weight, next.runs[0].style.style], ['700', 'italic']);
  assert.equal(next.defaultCharacterStyle.resourceId, italic.resourceId);
  // Without a regular italic face the text is slanted all the same.
  assert.equal(wholeTextStyleStep(frame, [regular, bold, boldItalic], { kind: 'italic' }).runs[0].style.style, 'italic');
});

test('a style step on marked characters changes them only, and builds on the step before', () => {
  const face = (resourceId, weight, style) => ({ resourceId, kind: 'embedded', family: 'Exact', weight, style });
  const faces = [face('a'.repeat(64), '400', 'normal'), face('b'.repeat(64), '700', 'normal'), face('c'.repeat(64), '400', 'italic'), face('d'.repeat(64), '700', 'italic')];
  const base = { ...faces[0], fontSize: 10, color: '#000000ff' };
  delete base.kind;
  const document = createRichTextDocument({ text: 'Liste rot', fontResources: [faces[0]], defaultCharacterStyle: base,
    runs: [{ start: 0, end: 9, style: base }] });
  const word = { start: 0, end: 5 };
  const steps = [{ kind: 'bold' }, { kind: 'italic' }, { kind: 'decoration', key: 'underline', enabled: 'toggle' },
    { kind: 'property', name: 'size', value: 12 }, { kind: 'property', name: 'color', value: '#ff0000' }];
  const styled = steps.reduce((current, step) => rangeStyleStep(current, faces, step, word), document);
  const of = (doc, range) => selectedCharacterState(doc, range, doc.defaultCharacterStyle);
  const marked = of(styled, word);
  assert.deepEqual([marked.weight, marked.style, marked.decoration.underline, marked.fontSize, marked.color],
    ['700', 'italic', true, 12, '#ff0000ff']);
  const rest = of(styled, { start: 5, end: 9 });
  assert.deepEqual([rest.weight, rest.style, rest.decoration.underline, rest.fontSize, rest.color],
    ['400', 'normal', false, 10, '#000000ff']);
  assert.equal(styled.defaultCharacterStyle.weight, '400');
  assert.equal(of(rangeStyleStep(styled, faces, { kind: 'bold' }, word), word).weight, '400', 'Bold again takes it off');
  assert.equal(rangeStyleStep(document, [faces[0]], { kind: 'bold' }, word), null, 'no bold face: nothing changes');
});
