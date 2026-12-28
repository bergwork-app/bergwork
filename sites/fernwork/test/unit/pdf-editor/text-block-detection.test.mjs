import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTextBlockCorrections,
  detectSemanticTextBlocks,
  mergeSemanticTextBlocks,
  splitSemanticTextBlock,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/block-detection.js';

const item = (id, text, x, y, w, h = 10, style = {}) => ({
  id,
  text,
  bbox: { x, y, w, h },
  fontSize: h,
  fontKey: 'helvetica',
  ...style,
});

test('semantic text detection keeps interleaved two-column content in reading-order blocks', () => {
  const detection = detectSemanticTextBlocks([
    item('left-1a', 'Left', 10, 10, 20),
    item('right-1a', 'Right', 210, 10, 25),
    item('left-1b', 'column', 34, 10, 35),
    item('right-1b', 'column', 239, 10, 35),
    item('right-2', 'continues', 210, 24, 45),
    item('left-2', 'continues', 10, 24, 45),
  ]);

  assert.equal(detection.columns.length, 2);
  assert.equal(detection.blocks.length, 2);
  assert.equal(detection.blocks[0].text, 'Left column\ncontinues');
  assert.equal(detection.blocks[1].text, 'Right column\ncontinues');
  assert.deepEqual(detection.blocks[0].itemIds, ['left-1a', 'left-1b', 'left-2']);
  assert.ok(detection.blocks.every(block => block.confidence.score >= 0.68));
});

test('semantic text detection retains style runs inside a shared line and paragraph', () => {
  const detection = detectSemanticTextBlocks([
    item('regular', 'Total:', 10, 10, 30),
    item('bold', '42.00', 44, 10, 30, 10, { fontWeight: '700' }),
    item('next', 'including tax', 10, 24, 62),
  ]);

  assert.equal(detection.blocks.length, 1);
  assert.equal(detection.blocks[0].lines.length, 2);
  assert.equal(detection.blocks[0].lines[0].runs.length, 2);
  assert.equal(detection.blocks[0].runs[1].style.fontWeight, '700');
  assert.equal(detection.blocks[0].text, 'Total: 42.00\nincluding tax');
});

test('semantic text detection records RTL direction and a vertical writing mode', () => {
  const rtl = detectSemanticTextBlocks([
    item('rtl-a', '\u05e2\u05d5\u05dc\u05dd', 50, 10, 28),
    item('rtl-b', '\u05e9\u05dc\u05d5\u05dd', 82, 10, 28),
  ]);
  const vertical = detectSemanticTextBlocks([
    item('vertical', '\u7e26\u66f8\u304d', 10, 10, 12, 42, { angle: Math.PI / 2 }),
  ]);

  assert.equal(rtl.blocks[0].direction, 'rtl');
  assert.equal(vertical.blocks[0].writingMode, 'vertical');
});

test('manual split and merge corrections preserve provenance and replay deterministically', () => {
  const detection = detectSemanticTextBlocks([
    item('one', 'One', 10, 10, 20),
    item('two', 'Two', 10, 24, 20),
    item('three', 'Three', 10, 38, 28),
  ]);
  const original = detection.blocks[0];
  const split = splitSemanticTextBlock(original, original.lines[0].id);
  assert.equal(split.length, 2);
  assert.equal(split[0].correction.kind, 'manual-split');
  assert.equal(split[1].text, 'Two\nThree');

  const merged = mergeSemanticTextBlocks(split);
  assert.equal(merged.text, original.text);
  assert.deepEqual(merged.correction.sourceBlockIds, split.map(block => block.id));

  const replayed = applyTextBlockCorrections(detection.blocks, [{
    kind: 'split',
    blockId: original.id,
    afterLineId: original.lines[0].id,
  }]);
  assert.deepEqual(replayed.map(block => block.text), ['One', 'Two\nThree']);
});
