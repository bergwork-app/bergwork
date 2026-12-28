import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
// Umbau U5a1: firstFinite moved from the shell into the live-commit runtime module.
import { firstFinite } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const shellSource = readFileSync(new URL(
  '../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx',
  import.meta.url,
), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const canonicalTextStart = shellSource.indexOf('function canonicalRichTextPlainText(');
const canonicalTextEnd = shellSource.indexOf('\nfunction ', canonicalTextStart + 1);
assert.ok(canonicalTextStart >= 0 && canonicalTextEnd > canonicalTextStart);
const canonicalRichTextPlainText = new Function(
  `${shellSource.slice(canonicalTextStart, canonicalTextEnd)}; return canonicalRichTextPlainText;`,
)();
const semanticTextStart = shellSource.indexOf('function canonicalSemanticSourceText(');
const semanticTextEnd = shellSource.indexOf('\nfunction ', semanticTextStart + 1);
const canonicalSemanticSourceText = new Function(
  'canonicalRichTextPlainText',
  `${shellSource.slice(semanticTextStart, semanticTextEnd)}; return canonicalSemanticSourceText;`,
)(canonicalRichTextPlainText);
const originalSemanticStart = shellSource.indexOf('function originalNativeSemanticText(');
// Umbau U5a2: the function after it moved out; end at its closing brace.
const originalSemanticEnd = shellSource.indexOf('\n}\n', originalSemanticStart) + 2;
const originalNativeSemanticText = new Function(
  `${shellSource.slice(originalSemanticStart, originalSemanticEnd)}; return originalNativeSemanticText;`,
)();
const start = shellSource.indexOf('const inverseTextPayload = {');
const end = shellSource.indexOf('\n    const gestureKind =', start);
assert.ok(start >= 0 && end > start, 'Could not extract the product inverseTextPayload builder.');
assert.equal(shellSource.indexOf('const inverseTextPayload = {', start + 1), -1);
const inverseBuilderSource = shellSource.slice(start, end);

const decisionStart = shellSource.indexOf('const firstNativeTextFramePromotion =');
const decisionEnd = shellSource.indexOf('\n      if (needsExactAppearanceInverse)', decisionStart);
assert.ok(decisionStart >= 0 && decisionEnd > decisionStart,
  'Could not extract the product exact-inverse decision.');
const exactInverseDecisionSource = shellSource.slice(decisionStart, decisionEnd);

const buildInverse = new Function(
  'textPayload',
  'textCommandType',
  'CommandType',
  'previous',
  'currentObject',
  'previousPrimitiveFontSize',
  'previousText',
  'semanticNativeNextText',
  'beforeSemanticLocator',
  'afterSemanticLocator',
  'changesFontSize',
  'nextEdit',
  'firstFinite',
  `${inverseBuilderSource}; return inverseTextPayload;`,
);

const CommandType = Object.freeze({ TEXT_BLOCK_REPLACE: 'text-block.replace', TEXT_REPLACE: 'text.replace' });
const needsExactInverse = new Function(
  'textCommandType', 'CommandType', 'currentObject',
  'changesFontFamily', 'changesFontSize', 'changesTextFrameColor',
  'changesRichText = false', 'semanticNextText = \'same\'', 'uiPreviousText = \'same\'',
  'rotatedRichTextFrameResize = false', 'characterStyle = null',
  `${exactInverseDecisionSource}; return { firstNativeTextFramePromotion, needsExactAppearanceInverse };`,
);

function inverseFor({ forwardBlock, previous, currentBlock = null, fontSize = 20 }) {
  return buildInverse(
    { block: forwardBlock, fontSize, fontSizeOverride: false },
    CommandType.TEXT_BLOCK_REPLACE,
    CommandType,
    previous,
    currentBlock ? { block: currentBlock } : {},
    fontSize,
    'BEFORE',
    'AFTER',
    { sourceX: 3, sourceY: 4, sourceW: previous.sourceW || 100, sourceH: previous.sourceH || 40 },
    { sourceX: 10, sourceY: 20, sourceW: forwardBlock.width, sourceH: forwardBlock.height },
    false,
    {},
    firstFinite,
  );
}

test('first native text-frame resize inverse restores preceding local axes and font size', () => {
  const inverse = inverseFor({
    forwardBlock: { width: 205.875, height: 18.875, fontSize: 20, lineHeight: 1.2 },
    previous: {
      inlineSize: 164.7,
      blockSize: 15.1,
      sourceW: 180,
      sourceH: 24,
    },
  });
  assert.deepEqual(inverse.block, {
    width: 164.7,
    height: 15.1,
    fontSize: 20,
    lineHeight: 1.2,
    align: 'left',
    verticalAlign: 'top',
    overflow: 'visible',
    maxLines: undefined,
  });
  assert.equal(inverse.fontSizeOverride, false);
});

test('character formatting gets an exact appearance inverse and never borrows forward styles', () => {
  const currentObject = { typeName: 'text', nativeTypeName: 'form', textFrame: true,
    richTextDocument: { version: 1, text: 'BEFORE', marker: 'confirmed styles' } };
  assert.equal(needsExactInverse(CommandType.TEXT_BLOCK_REPLACE, CommandType, currentObject,
    false, false, false, true).needsExactAppearanceInverse, true);
  const forward = { version: 1, text: 'AFTER', marker: 'new styles' };
  const inverse = buildInverse({ block: { width: 100, height: 40 }, richTextDocument: forward },
    CommandType.TEXT_BLOCK_REPLACE, CommandType, {}, currentObject, 12, 'BEFORE', 'AFTER',
    { sourceX: 3, sourceY: 4, sourceW: 100, sourceH: 40 },
    { sourceX: 10, sourceY: 20, sourceW: 100, sourceH: 40 }, false, { richTextDocument: forward }, firstFinite);
  assert.equal(inverse.richTextDocument, currentObject.richTextDocument);
  const plainInverse = buildInverse({ richTextDocument: forward }, 'text.replace', CommandType,
    {}, {}, 12, 'BEFORE', 'AFTER', {}, {}, false, { richTextDocument: forward }, firstFinite);
  assert.equal(plainInverse.richTextDocument, undefined);
});

test('frame resize inverse targets the exact preceding placement while sourcing the expanded frame', () => {
  const forward = {
    block: { width: 240, height: 60, fontSize: 18 },
    targetSourceX: 74, targetSourceY: 174, targetSourceW: 240, targetSourceH: 60,
    targetSourceBaselineX: 74, targetSourceBaselineY: 192,
  };
  const before = { sourceX: 74, sourceY: 174, sourceW: 240, sourceH: 22 };
  const after = { sourceX: 74, sourceY: 174, sourceW: 240, sourceH: 60 };
  const previous = { sourceBaselineX: 74, sourceBaselineY: 192, blockSize: 22, inlineSize: 240 };
  const inverse = buildInverse(forward, CommandType.TEXT_BLOCK_REPLACE, CommandType,
    previous, { block: { width: 240, height: 22 } }, 18, 'SAME FONT', 'SAME FONT',
    before, after, false, {}, firstFinite);
  assert.deepEqual({
    sourceX: inverse.sourceX, sourceY: inverse.sourceY,
    sourceW: inverse.sourceW, sourceH: inverse.sourceH,
  }, after);
  assert.deepEqual({
    targetSourceX: inverse.targetSourceX, targetSourceY: inverse.targetSourceY,
    targetSourceW: inverse.targetSourceW, targetSourceH: inverse.targetSourceH,
    targetSourceBaselineX: inverse.targetSourceBaselineX,
    targetSourceBaselineY: inverse.targetSourceBaselineY,
  }, {
    targetSourceX: before.sourceX, targetSourceY: before.sourceY,
    targetSourceW: before.sourceW, targetSourceH: before.sourceH,
    targetSourceBaselineX: previous.sourceBaselineX,
    targetSourceBaselineY: previous.sourceBaselineY,
  });
});

test('successive rotated-frame resizes invert to the immediately preceding local block', () => {
  const inverse = inverseFor({
    forwardBlock: { width: 260, height: 96, fontSize: 22, lineHeight: 1.35 },
    previous: {
      // These are local frame axes; page/object rotation must not swap them.
      inlineSize: 210,
      blockSize: 72,
      sourceInlineSize: 190,
      sourceBlockSize: 60,
      sourceW: 230,
      sourceH: 150,
    },
    currentBlock: { width: 210, height: 72 },
    fontSize: 22,
  });
  assert.equal(inverse.block.width, 210);
  assert.equal(inverse.block.height, 72);
  assert.equal(inverse.block.fontSize, 22);
  assert.equal(inverse.fontSizeOverride, false);
});

test('frame layout inverse restores alignment, overflow, line height and max lines', () => {
  const inverse = inverseFor({
    forwardBlock: { width: 240, height: 22, fontSize: 18, align: 'right',
      verticalAlign: 'bottom', overflow: 'clip', lineHeight: 1.8, maxLines: 2 },
    previous: { inlineSize: 240, blockSize: 22, textAlign: 'center', verticalAlign: 'middle',
      textOverflow: 'visible', lineHeight: 1.35, maxLines: 4 },
    currentBlock: { width: 240, height: 22, align: 'left', verticalAlign: 'top',
      overflow: 'clip', lineHeight: 1.1, maxLines: 1 },
    fontSize: 18,
  });
  assert.deepEqual(inverse.block, { width: 240, height: 22, fontSize: 18,
    align: 'center', verticalAlign: 'middle', overflow: 'visible', lineHeight: 1.35, maxLines: 4 });
});

test('layout-only rich edits use canonical paragraph text instead of flattened native extraction', () => {
  const rich = { richTextDocument: { version: 1, text: 'FIRST LINE\nSECOND LINE' },
    text: 'FIRST LINE SECOND LINE' };
  assert.equal(canonicalRichTextPlainText(rich, rich.text), 'FIRST LINE\nSECOND LINE');
  assert.equal(canonicalRichTextPlainText({ text: 'PLAIN' }, 'PLAIN'), 'PLAIN');
});

test('original semantic text ignores member-only rich/source projections while frames stay canonical', () => {
  const memberProjection = {
    richTextDocument: { version: 1, text: 'folgt der ' },
    sourceText: 'folgt der ',
  };
  const full = 'folgt der letzten Ausgabe von 2019.';
  assert.equal(canonicalSemanticSourceText(memberProjection, false, full), full);
  assert.equal(canonicalSemanticSourceText(memberProjection, true, full), 'folgt der ');
});

test('initial member projection cannot replace the full PDF.js run, but a real edit can', () => {
  const run = { text: 'folgt der letzten Ausgabe von 2019.' };
  assert.equal(originalNativeSemanticText(run, {
    originalText: 'folgt der ', sourceText: 'folgt der ', text: 'folgt der ',
  }), run.text);
  assert.equal(originalNativeSemanticText(run, {
    originalText: 'folgt der ', sourceText: 'folgt der ', text: 'REPLACED',
  }), 'REPLACED');
});

test('original native replacement discards a member-only derived rich document before contradiction checks', () => {
  const start = shellSource.indexOf('function richTextDocumentForSourceCommit(');
  const end = shellSource.indexOf('\nfunction ', start + 1);
  const body = shellSource.slice(start, end);
  const nativeReturn = body.indexOf("currentObject?.typeName === 'text'");
  const contradiction = body.indexOf('document.text !== previousText');
  assert.ok(nativeReturn >= 0 && nativeReturn < contradiction);
  assert.match(body, /nativeTypeName !== 'form'\) return undefined/);
});

test('initial frame promotion uses native text unless the UI carries an explicit empty baseline', () => {
  const sourceEditStart = shellSource.indexOf('const uiPreviousText = canonicalSemanticSourceText(previous, currentIsRichFrame,');
  const sourceEdit = shellSource.slice(
    sourceEditStart,
    shellSource.indexOf('const compactUiPreviousText', sourceEditStart),
  );
  assert.match(sourceEdit,
    /previous\.currentText, previous\.liveCommitted\?\.text, previous\.text, previous\.sourceText,[\s\S]*nextEdit\.originalText, nextEdit\.sourceText,[\s\S]*currentObject\?\.richTextDocument\?\.text, currentObject\?\.text/);
  assert.equal(canonicalRichTextPlainText({}, undefined, undefined, undefined, undefined, 'Hello World'), 'Hello World');
  assert.equal(canonicalRichTextPlainText({}, '', undefined, undefined, undefined, 'Hello World'), '');
  assert.equal(canonicalSemanticSourceText({}, false,
    undefined, undefined, undefined, undefined,
    'folgt der letzten Ausgabe von 2019.', undefined, 'folgt der ', 'folgt der '),
  'folgt der letzten Ausgabe von 2019.');
});

test('layout-only frame gestures participate in native text mutation dispatch', () => {
  assert.match(shellSource, /changesTextFrameLayout = nextEdit\.textBlock === true && \([\s\S]*?previous\.textBlock !== true && currentObject\?\.textBlock !== true[\s\S]*?nextEdit\.textOverflow[\s\S]*?changesRichText \|\| changesTextFrameLayout/);
});

test('promotion and frame text replacement select the exact snapshot inverse', () => {
  const decide = currentObject => needsExactInverse(
    CommandType.TEXT_BLOCK_REPLACE, CommandType, currentObject, false, false, false,
  );
  assert.deepEqual(decide({ typeName: 'text', nativeTypeName: 'text', textFrame: false }), {
    firstNativeTextFramePromotion: true,
    needsExactAppearanceInverse: true,
  });
  for (const existingFrame of [
    { typeName: 'form', nativeTypeName: 'form', textFrame: true },
    { typeName: 'text', nativeTypeName: 'form', textFrame: true },
  ]) {
    // The semantic inverse rebuilt a frame from its page rectangle, so a line overflowing the frame came back one
    // line lower: replacing a frame's text restores the exact document state too.
    assert.deepEqual(decide(existingFrame), {
      firstNativeTextFramePromotion: false,
      needsExactAppearanceInverse: true,
    });
  }
  assert.equal(needsExactInverse(
    'text.replace', CommandType,
    { typeName: 'text', nativeTypeName: 'text', textFrame: false },
    false, false, false,
  ).needsExactAppearanceInverse, false);
  // Retyping a native run cannot be inverted by another text replacement:
  // TJ kerning and word offsets are only preserved by the exact snapshot.
  assert.equal(needsExactInverse(
    'text.replace', CommandType,
    { typeName: 'text', nativeTypeName: 'text', textFrame: false },
    false, false, false, false, 'Tracing-based', 'Trace-based',
  ).needsExactAppearanceInverse, true);
  for (const frame of [
    { typeName: 'text', nativeTypeName: 'form', textFrame: true },
    { typeName: 'text', nativeTypeName: 'text', complexText: true },
  ]) {
    assert.equal(needsExactInverse('text.replace', CommandType, frame,
      false, false, false, false, 'after', 'before').needsExactAppearanceInverse, false);
  }
  assert.equal(needsExactInverse(
    CommandType.TEXT_BLOCK_REPLACE, CommandType,
    { typeName: 'text', nativeTypeName: 'text', textFrame: false },
    true, false, false,
  ).needsExactAppearanceInverse, true);
});

test('rotated rich-frame resize selects an exact snapshot inverse', () => {
  assert.equal(needsExactInverse(
    CommandType.TEXT_BLOCK_REPLACE,
    CommandType,
    { typeName: 'text', nativeTypeName: 'form', textFrame: true, complexText: true },
    false,
    false,
    false,
    false,
    'same',
    'same',
    true,
  ).needsExactAppearanceInverse, true);
});
