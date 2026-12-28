import assert from 'node:assert/strict';
import test from 'node:test';
import * as Diff from '../../../../../node_modules/diff/lib/index.mjs';
import { buildPageTextDiffReport, diffHunks } from '../../../../../packages/pdf-editor/src/pdf-editor/model/compare-text-report.js';

const body = page => `Attention Is All You Need page ${page} The dominant sequence transduction models`;

test('a watermark added to every page is one hunk per page under a page header', () => {
  const left = [1, 2, 3].map(body);
  const right = [1, 2, 3].map(page => `${body(page)} COMPARE QA`);
  const report = buildPageTextDiffReport(Diff, left, right, 'word');
  assert.deepEqual(report.pages.map(page => page.label), ['Page 1', 'Page 2', 'Page 3']);
  assert.deepEqual(report.pages.map(page => page.hunks), [1, 2, 3].map(() => [{ removed: '', added: 'COMPARE QA' }]));
  assert.equal(report.text, 'Page 1\n+ COMPARE QA\n\nPage 2\n+ COMPARE QA\n\nPage 3\n+ COMPARE QA');
  assert.ok(report.added >= 3 * 'COMPARE QA'.length && report.removed === 0);
});

test('replacements keep removed and added words together and unchanged pages are skipped', () => {
  const report = buildPageTextDiffReport(
    Diff,
    ['Same page', 'The quick brown fox jumps'],
    ['Same page', 'The slow red fox jumps', 'New last page'],
    'word',
  );
  assert.equal(report.text, [
    'Page 2',
    '- quick brown',
    '+ slow red',
    '',
    'Page 3 (only in the right PDF)',
    '+ New last page',
  ].join('\n'));
});

test('separate changes on one page stay separate hunks', () => {
  const hunks = diffHunks(Diff.diffWords('alpha beta gamma delta epsilon', 'alpha BETA gamma delta EPSILON'));
  assert.deepEqual(hunks, [{ removed: 'beta', added: 'BETA' }, { removed: 'epsilon', added: 'EPSILON' }]);
});

test('identical documents produce an empty report', () => {
  const report = buildPageTextDiffReport(Diff, ['a b', 'c'], ['a  b', 'c'], 'word');
  assert.equal(report.text, '');
  assert.equal(report.added + report.removed, 0);
});
