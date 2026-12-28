import test from 'node:test';
import assert from 'node:assert/strict';
import { collapseUnchangedRows, diffTextLines } from '../../../tools/js/text-tools-core.js';

test('normalizes line endings and supports ignore rules', () => {
  assert.deepEqual(diffTextLines('Alpha\r\nspace here', 'alpha\nspace  here', {
    ignoreCase: true,
    ignoreWhitespace: true,
  }).map(row => row.type), ['same', 'same']);
});

test('pairs changed lines and identifies inline word changes', () => {
  const rows = diffTextLines('alpha beta\nkeep', 'alpha BETA\nkeep');
  assert.equal(rows[0].type, 'change');
  assert.deepEqual(rows[0].leftParts.map(part => [part.type, part.value]), [
    ['same', 'alpha'], ['same', ' '], ['remove', 'beta'],
  ]);
  assert.deepEqual(rows[0].rightParts.map(part => [part.type, part.value]), [
    ['same', 'alpha'], ['same', ' '], ['add', 'BETA'],
  ]);
});

test('collapses long unchanged runs with context', () => {
  const rows = diffTextLines(
    Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'),
    Array.from({ length: 20 }, (_, i) => i === 10 ? 'changed' : `line ${i}`).join('\n'),
  );
  const collapsed = collapseUnchangedRows(rows, 2);
  assert.equal(collapsed.filter(row => row.type === 'skip').length, 2);
  assert.equal(collapsed.reduce((sum, row) => sum + (row.type === 'skip' ? row.count : 1), 0), rows.length);
});

test('handles thousands of mostly equal lines without a quadratic matrix', () => {
  const left = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
  const right = left.replace('line 2500', 'line changed');
  const rows = diffTextLines(left, right);
  assert.equal(rows.length, 5000);
  assert.equal(rows.filter(row => row.type === 'change').length, 1);
});
