import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyCharacterFormatting,
  applyCharacterRgbFormatting,
  applyParagraphFormatting,
  characterColorWithRgb,
  createRichTextDocument,
  replaceRichText,
  resolveTypingStyle,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

const regular = Object.freeze({ resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' });
const bold = Object.freeze({ resourceId: 'base14:Helvetica-Bold', kind: 'base14', family: 'Helvetica', weight: '700', style: 'normal' });
const embedded = Object.freeze({ resourceId: 'a'.repeat(64), kind: 'embedded', family: 'Exact Imported', weight: '400', style: 'italic' });
const defaults = Object.freeze({ resourceId: regular.resourceId, family: regular.family, fontSize: 12,
  weight: regular.weight, style: regular.style, color: '#112233ff' });
const make = input => createRichTextDocument({ fontResources: [regular, bold, embedded], defaultCharacterStyle: defaults, ...input });

test('canonical document normalizes CRLF once, resolves inherited styles and merges equal spans', () => {
  const input = { text: 'AB\r\nCD', runs: [
    { start: 0, end: 1, style: {} }, { start: 1, end: 2, style: {} },
    { start: 3, end: 5, style: { resourceId: bold.resourceId, family: bold.family, weight: '700' } },
  ] };
  const before = structuredClone(input);
  const doc = make(input);
  assert.deepEqual(input, before, 'constructor mutated caller input');
  assert.equal(doc.text, 'AB\nCD');
  assert.deepEqual(doc.runs.map(run => [run.start, run.end, run.style.resourceId]), [
    [0, 3, regular.resourceId], [3, 5, bold.resourceId],
  ]);
  assert.ok(Object.isFrozen(doc) && Object.isFrozen(doc.runs) && Object.isFrozen(doc.runs[0].style));
});

test('range formatting splits exact grapheme-bounded spans and leaves outside Unicode untouched', () => {
  const text = `A👩‍💻é אבגZ`;
  const doc = make({ text });
  const start = 1;
  const end = 'A👩‍💻é'.length;
  const formatted = applyCharacterFormatting(doc, { start, end }, {
    resourceId: bold.resourceId, family: bold.family, weight: bold.weight, style: bold.style, color: '#ff0000ff',
  });
  assert.equal(formatted.text, text);
  assert.deepEqual(formatted.runs.map(run => [doc.text.slice(run.start, run.end), run.style.resourceId]), [
    ['A', regular.resourceId], ['👩‍💻é', bold.resourceId], [' אבגZ', regular.resourceId],
  ]);
  assert.throws(() => applyCharacterFormatting(doc, { start: 2, end }, {}), /grapheme boundaries/);
  assert.throws(() => applyCharacterFormatting(doc, { start, end }, { weight: '700' }), /available exact font face/);
  assert.equal(applyCharacterFormatting(formatted, { start, end }, formatted.runs[1].style), formatted);
});

test('character decoration is canonical, independently toggleable and inherited by typed text', () => {
  const legacy = make({ text: 'legacy' });
  assert.deepEqual(legacy.defaultCharacterStyle.decoration, { underline: false, strike: false });
  assert.deepEqual(legacy.runs[0].style.decoration, { underline: false, strike: false });

  const underlined = applyCharacterFormatting(legacy, { start: 0, end: 3 }, {
    decoration: { underline: true },
  });
  assert.deepEqual(underlined.runs.map(run => [run.start, run.end, run.style.decoration]), [
    [0, 3, { underline: true, strike: false }],
    [3, 6, { underline: false, strike: false }],
  ]);
  const both = applyCharacterFormatting(underlined, { start: 1, end: 5 }, {
    decoration: { strike: true },
  });
  assert.deepEqual(both.runs.map(run => [run.start, run.end, run.style.decoration]), [
    [0, 1, { underline: true, strike: false }],
    [1, 3, { underline: true, strike: true }],
    [3, 5, { underline: false, strike: true }],
    [5, 6, { underline: false, strike: false }],
  ]);
  const typing = resolveTypingStyle(both, { start: 2, end: 2 }, {
    decoration: { underline: false },
  });
  assert.deepEqual(typing.decoration, { underline: false, strike: true });
  const inserted = replaceRichText(both, { start: 2, end: 2 }, 'X', typing);
  assert.deepEqual(inserted.runs.find(run => run.start <= 2 && run.end > 2).style.decoration,
    { underline: false, strike: true });
  assert.throws(() => make({ text: 'bad', defaultCharacterStyle: {
    ...defaults, decoration: { underline: 'yes' },
  } }), /decoration/i);
  assert.throws(() => make({ text: 'bad', defaultCharacterStyle: {
    ...defaults, decoration: { underline: false, shadow: true },
  } }), /decoration/i);
});

test('RGB-only range formatting preserves each run alpha, face, size and exact range', () => {
  const doc = make({ text: 'ABCD', runs: [
    { start: 0, end: 1, style: { color: '#11223366' } },
    { start: 1, end: 3, style: { resourceId: bold.resourceId, family: bold.family, weight: bold.weight, fontSize: 24, color: '#445566cc' } },
    { start: 3, end: 4, style: { resourceId: embedded.resourceId, family: embedded.family, weight: embedded.weight, style: embedded.style, fontSize: 18, color: '#77889900' } },
  ] });
  const changed = applyCharacterRgbFormatting(doc, { start: 0, end: 4 }, '#abcdef');
  assert.deepEqual(changed.runs.map(run => ({ start: run.start, end: run.end, ...run.style })), [
    { start: 0, end: 1, ...doc.runs[0].style, color: '#abcdef66' },
    { start: 1, end: 3, ...doc.runs[1].style, color: '#abcdefcc' },
    { start: 3, end: 4, ...doc.runs[2].style, color: '#abcdef00' },
  ]);
  assert.equal(doc.runs[0].style.color, '#11223366', 'input remains immutable');
  assert.equal(characterColorWithRgb('#12345666', '#fedcba'), '#fedcba66');
  assert.throws(() => applyCharacterRgbFormatting(doc, { start: 0, end: 4 }, '#abc'), /canonical RGB/);
  assert.throws(() => characterColorWithRgb('#123456', '#abcdef'), /canonical RGB/);
});

test('collapsed formatting is persisted no-op while typing style is validated ephemerally', () => {
  const doc = make({ text: 'AB' });
  assert.equal(applyCharacterFormatting(doc, { start: 1, end: 1 }, { color: '#ffffffff' }), doc);
  const typing = resolveTypingStyle(doc, { start: 1, end: 1 }, {
    resourceId: embedded.resourceId, family: embedded.family, weight: embedded.weight, style: embedded.style,
  });
  assert.equal(typing.resourceId, embedded.resourceId);
  assert.equal(doc.runs[0].style.resourceId, regular.resourceId);
});

test('replacement preserves outside styles, uses caret typing style and normalizes inserted CRLF', () => {
  const doc = make({ text: 'ABCD', runs: [
    { start: 0, end: 2, style: {} },
    { start: 2, end: 4, style: { resourceId: bold.resourceId, family: bold.family, weight: bold.weight } },
  ] });
  const replaced = replaceRichText(doc, { start: 1, end: 3 }, '👩‍💻\r\n', {
    resourceId: embedded.resourceId, family: embedded.family, weight: embedded.weight, style: embedded.style,
  });
  assert.equal(replaced.text, 'A👩‍💻\nD');
  assert.deepEqual(replaced.runs.map(run => [replaced.text.slice(run.start, run.end), run.style.resourceId]), [
    ['A', regular.resourceId], ['👩‍💻\n', embedded.resourceId], ['D', bold.resourceId],
  ]);
  assert.equal(doc.text, 'ABCD');
  const caret = replaceRichText(doc, { start: 2, end: 2 }, 'X');
  assert.equal(caret.runs.find(run => run.start <= 2 && 2 < run.end).style.resourceId, bold.resourceId);
  assert.equal(replaceRichText(doc, { start: 2, end: 2 }, ''), doc);
  assert.equal(replaceRichText(doc, { start: 1, end: 3 }, 'BC'), doc, 'semantic no-op preserves snapshot identity');
  const retyped = replaceRichText(doc, { start: 1, end: 3 }, 'BC', {
    resourceId: embedded.resourceId, family: embedded.family, weight: embedded.weight, style: embedded.style,
  });
  assert.deepEqual(retyped.runs.map(run => [retyped.text.slice(run.start, run.end), run.style.resourceId]), [
    ['A', regular.resourceId], ['BC', embedded.resourceId], ['D', bold.resourceId],
  ]);
  assert.throws(() => replaceRichText(doc, { start: 1, end: 3 }, 'BC', { resourceId: 'missing' }),
    /available exact font face/);
});

test('replacement resegments joined graphemes without splitting style ranges', () => {
  const doc = make({ text: 'eX', runs: [
    { start: 0, end: 1, style: {} },
    { start: 1, end: 2, style: { resourceId: bold.resourceId, family: bold.family, weight: bold.weight } },
  ] });
  const joined = replaceRichText(doc, { start: 1, end: 1 }, '\u0301');
  assert.equal(joined.text, 'éX');
  assert.deepEqual(joined.runs.map(run => [joined.text.slice(run.start, run.end), run.style.resourceId]), [
    ['é', regular.resourceId], ['X', bold.resourceId],
  ]);
  assert.throws(() => replaceRichText(doc, { start: 1, end: 1 }, '\ud800'), /unpaired surrogate/);
  assert.throws(() => make({ text: '\udc00' }), /unpaired surrogate/);
});

test('paragraph formatting covers intersected empty and trailing paragraphs with stable bounds', () => {
  const doc = make({ text: 'one\n\nאבג\n' });
  assert.deepEqual(doc.paragraphs.map(item => [item.start, item.end]), [[0, 3], [4, 4], [5, 8], [9, 9]]);
  const empty = applyParagraphFormatting(doc, { start: 4, end: 4 }, { alignment: 'center', lineHeight: 1.5 });
  assert.equal(empty.paragraphs[1].style.alignment, 'center');
  assert.equal(empty.paragraphs[0].style.alignment, 'start');
  const trailing = applyParagraphFormatting(empty, { start: 9, end: 9 }, {
    spaceBefore: 6, spaceAfter: 2, indentStart: 12, firstLineIndent: -4,
    list: { type: 'unordered', level: 1 },
  });
  assert.deepEqual(trailing.paragraphs[3].style.list, { type: 'unordered', level: 1 });
  const unlisted = applyParagraphFormatting(trailing, { start: 9, end: 9 }, { list: null });
  assert.equal(unlisted.paragraphs[3].style.list, null);
  assert.equal(applyParagraphFormatting(trailing, { start: 9, end: 9 }, trailing.paragraphs[3].style), trailing);
});

test('rejects malformed resources, selections, runs and finite-limit violations', () => {
  assert.throws(() => createRichTextDocument({ text: 'A', fontResources: [{ ...regular, resourceId: 'fake' }],
    defaultCharacterStyle: defaults }), /Font resource identity/);
  assert.throws(() => make({ text: 'A', runs: [{ start: 0, end: 2, style: {} }] }), /Character runs/);
  assert.throws(() => make({ text: 'A', defaultCharacterStyle: { ...defaults, fontSize: Infinity } }), /size or color/);
  assert.equal(make({ text: 'A', defaultCharacterStyle: { ...defaults, fontSize: 0.0001 } }).runs[0].style.fontSize, 0.0001);
  assert.throws(() => make({ text: 'A', defaultCharacterStyle: { ...defaults, fontSize: 1e-50 } }), /size or color/);
  assert.throws(() => createRichTextDocument({ text: 'A', fontResources: [{ ...regular, resourceId: 'base14:MadeUp' }],
    defaultCharacterStyle: { ...defaults, resourceId: 'base14:MadeUp' } }), /Font resource identity/);
  const doc = make({ text: 'A' });
  assert.throws(() => replaceRichText(doc, { start: -1, end: 0 }, 'B'), /outside/);
  assert.throws(() => applyParagraphFormatting(doc, { start: 0, end: 1 }, { lineHeight: 0 }), /Paragraph style/);
  assert.throws(() => applyParagraphFormatting(doc, { start: 0, end: 1 }, { list: { type: 'ordered', level: 9 } }), /Paragraph style/);
});

test('empty documents remain immutable canonical snapshots without persisted caret state', () => {
  const doc = make({ text: '' });
  assert.deepEqual(doc.runs, []);
  assert.deepEqual(doc.paragraphs.map(item => [item.start, item.end]), [[0, 0]]);
  assert.equal(applyCharacterFormatting(doc, { start: 0, end: 0 }, { color: '#ffffffff' }), doc);
  assert.equal(resolveTypingStyle(doc, { start: 0, end: 0 }, { color: '#ffffffff' }).color, '#ffffffff');
  assert.equal(replaceRichText(doc, { start: 0, end: 0 }, 'A').text, 'A');
});

test('long text replacement merges canonical runs and remaps many paragraphs with linear access', () => {
  const plain = make({ text: 'a'.repeat(120_000) });
  const extended = replaceRichText(plain, { start: 60_000, end: 60_000 }, 'b');
  assert.equal(extended.text.length, 120_001);
  assert.equal(extended.runs.length, 1, 'A long plain paragraph must not become one style run per grapheme.');

  const text = 'abcdefghij\n'.repeat(2_000);
  const runs = Array.from({ length: 2_000 }, (_, index) => ({
    start: index * 11, end: (index + 1) * 11,
    style: index % 2 ? { resourceId: bold.resourceId, family: bold.family, weight: bold.weight } : {},
  }));
  const doc = make({ text, runs });
  let indexedReads = 0;
  const counted = array => new Proxy(array, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/u.test(key)) indexedReads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  const observed = { ...doc, runs: counted(doc.runs), paragraphs: counted(doc.paragraphs) };
  const result = replaceRichText(observed, { start: 11_005, end: 11_006 }, 'XYZ');
  assert.equal(result.text, text.slice(0, 11_005) + 'XYZ' + text.slice(11_006));
  assert.equal(result.paragraphs.length, doc.paragraphs.length);
  assert.equal(result.runs.length, doc.runs.length);
  assert.ok(indexedReads < 30 * (doc.runs.length + doc.paragraphs.length),
    `Replacement repeatedly searched the complete run/paragraph lists: ${indexedReads} indexed reads.`);
});
