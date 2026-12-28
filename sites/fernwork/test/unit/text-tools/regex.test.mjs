import test from 'node:test';
import assert from 'node:assert/strict';
import { executeRegex } from '../../../tools/js/text-tools-core.js';

test('matches Unicode code points and property escapes', () => {
  assert.equal(executeRegex('.', '👩', 'gu').matches.length, 1);
  assert.deepEqual(executeRegex('\\p{L}+', 'Grüße שלום 中文', 'gu').matches.map(match => match[0]), [
    'Grüße', 'שלום', '中文',
  ]);
});

test('exposes named groups, replacement, extraction, and indices', () => {
  const result = executeRegex('(?<word>\\p{L}+)', 'one 2 two', 'gud', { replacement: '<$<word>>' });
  assert.deepEqual(result.matches.map(match => match.groups.word), ['one', 'two']);
  assert.deepEqual(result.matches.map(match => match.indices[0]), [[0, 3], [6, 9]]);
  assert.equal(result.replacement, '<one> 2 <two>');
  assert.equal(result.extracted, 'one\ntwo');
});

test('caps rendered matches instead of producing unbounded output', () => {
  const result = executeRegex('a', 'a'.repeat(5000), 'g', { limit: 1000 });
  assert.equal(result.matches.length, 1000);
  assert.equal(result.truncated, true);
});

test('throws useful native errors for invalid expressions', () => {
  assert.throws(() => executeRegex('[', 'text', 'gu'), SyntaxError);
});
