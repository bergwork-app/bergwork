import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Umbau U5b3: textWidthPatchForEdit moved into model/text-frame-geometry.js, followed there by textLineLeavesPage.
const source = readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8')
  .replace(/^export /gmu, '');
const start = source.indexOf('function textWidthPatchForEdit(');
const end = source.indexOf('function textLineLeavesPage(', start);
assert.ok(start > 0 && end > start);
const patch = new Function('physicalTextAxisMetrics', 'measuredTextMetrics',
  `${source.slice(start, end)}; return textWidthPatchForEdit;`)(
  item => ({ inlineSize: item.inlineSize, blockSize: item.blockSize }),
  () => { throw new Error('Explicit paragraph promotion must not resize from browser font metrics.'); },
);

test('explicit paragraphs promote original text without changing frame dimensions or font size', () => {
  const original = { inlineSize: 190, blockSize: 24, fontSize: 18, angle: 90 };
  for (const text of ['first\nsecond', 'first\r\nsecond']) {
    assert.deepEqual(patch(text, original, 'first'), { textBlock: true, inlineSize: 190, blockSize: 24 });
    assert.equal(original.fontSize, 18);
  }
});

test('the new line takes the distance of the lines around it, unless the text has one of its own', () => {
  const line = { inlineSize: 190, blockSize: 24, fontSize: 18, lineSpacing: 1.35 };
  assert.equal(patch('first\nsecond', line, 'first').lineHeight, 1.35);
  assert.equal('lineHeight' in patch('first\nsecond', { ...line, lineHeight: 1.5 }, 'first'), false);
});

test('already owned frames and unchanged original text retain their manual geometry', () => {
  assert.deepEqual(patch('a\nb', { textFrame: true }, 'a'), {});
  assert.deepEqual(patch('a\nb', { textBlock: true }, 'a'), {});
  assert.deepEqual(patch('a', {}, 'a'), {});
});
