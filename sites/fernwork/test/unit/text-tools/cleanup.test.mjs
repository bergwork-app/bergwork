import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanTextWhitespace, deduplicateTextLines, findAndReplace, numberTextLines, sortTextLines,
} from '../../../tools/js/text-tools-core.js';

test('finds and replaces literal or regular-expression matches', () => {
  assert.equal(findAndReplace('Cat cat scatter', 'cat', 'dog'), 'dog dog sdogter');
  assert.equal(findAndReplace('a1 b22', '\\d+', '#', { useRegex: true }), 'a# b#');
  assert.throws(() => findAndReplace('text', '[', '', { useRegex: true }), SyntaxError);
});

test('sorts naturally and deduplicates while preserving first occurrence', () => {
  assert.equal(sortTextLines('item10\nitem2\nitem1'), 'item1\nitem2\nitem10');
  assert.equal(deduplicateTextLines(' Alpha \nalpha\nBeta', { trim: true }), 'Alpha\nBeta');
});

test('cleans whitespace and numbers normalized lines', () => {
  assert.equal(cleanTextWhitespace('  one   two\r\n\r\n three ', { removeEmpty: true }), 'one two\nthree');
  assert.equal(numberTextLines('a\r\nb', { start: 9, separator: ': ' }), '09: a\n10: b');
});
