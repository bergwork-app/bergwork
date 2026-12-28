// Test impact (docs/testing/STRATEGY.md): source map decoding, coverage ranges to lines, diff parsing and the line
// translation that lets an older impact map answer for today's diff.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  crossSection, decodeMappings, diffWords, globToRegExp, lineStarts, parseUnifiedDiff, rangesToLines, rangesToSourceLines, relevance,
  packLineTests, runsContain, segmentOffsets, specsNamedIn, testsAtLine, testText, toRuns, touchedOldLines, translateLines, words, wordScores,
} from '../../impact/impact-lib.mjs';

test('decodes source map mappings into generated and source positions', () => {
  // "AAAA" = col 0, source 0, line 0, col 0; ";AACA" = next generated line, source line +1; "IAAI" = col +4, col +4.
  assert.deepEqual(decodeMappings('AAAA;AACA,IAAI'), [[0, 0, 0, 0], [1, 0, 0, 1], [1, 4, 0, 1]]);
  // Negative deltas and a second source: "CCCC" = +1 each, "ADDD" = -1 for source, line and column.
  assert.deepEqual(decodeMappings('AAAA,CCCC;ADDD'), [[0, 0, 0, 0], [0, 1, 1, 1], [1, 0, 0, 0]]);
  // Segments with only a generated column carry no source.
  assert.deepEqual(decodeMappings('A,CAAC'), [[0, 1, 0, 0]]);
});

test('byte ranges become 1-based lines, raw and through a source map', () => {
  const text = 'ab\ncd\nef\n';
  const starts = lineStarts(text);
  assert.deepEqual(starts, [0, 3, 6, 9]);
  assert.deepEqual([...rangesToLines([[0, 2]], starts)], [1]);
  assert.deepEqual([...rangesToLines([[1, 4]], starts)].sort(), [1, 2]);
  assert.deepEqual([...rangesToLines([[3, 6]], starts)], [2]);
  // Generated line 0 col 0 -> source line 10, col 1 -> source line 20, line 1 col 0 -> source line 30.
  const segments = [[0, 0, 0, 9], [0, 1, 0, 19], [1, 0, 0, 29]];
  const offsets = segmentOffsets(segments, starts);
  assert.deepEqual([...rangesToSourceLines([[1, 2]], segments, offsets).get(0)], [20]);
  assert.deepEqual([...rangesToSourceLines([[0, 4]], segments, offsets).get(0)].sort(), [10, 20, 30]);
});

test('line runs', () => {
  const runs = toRuns(new Set([5, 3, 4, 9, 10, 1]));
  assert.deepEqual(runs, [1, 1, 3, 5, 9, 10]);
  for (const line of [1, 3, 4, 5, 9, 10]) assert.equal(runsContain(runs, line), true, `line ${line}`);
  for (const line of [0, 2, 6, 8, 11]) assert.equal(runsContain(runs, line), false, `line ${line}`);
});

const diff = `diff --git a/a.js b/a.js
index 1..2 100644
--- a/a.js
+++ b/a.js
@@ -3 +3,2 @@ ctx
-old three
+new three
+new four
@@ -10,0 +12 @@ ctx
+inserted after old ten
@@ -20,2 +21,0 @@ ctx
-gone 20
-gone 21
diff --git a/new.js b/new.js
new file mode 100644
--- /dev/null
+++ b/new.js
@@ -0,0 +1,2 @@
+x
+y
`;

test('parses a -U0 diff and finds the old lines it touches', () => {
  const files = parseUnifiedDiff(diff);
  assert.deepEqual([...files.keys()], ['a.js', 'new.js']);
  const a = files.get('a.js');
  assert.deepEqual(a.old, [[3, 1], [10, 0], [20, 2]]);
  assert.deepEqual(a.new, [[3, 2], [12, 1], [21, 0]]);
  assert.deepEqual([...touchedOldLines(a)].sort((x, y) => x - y), [3, 10, 11, 20, 21]);
  assert.equal(files.get('new.js').added, true);
});

test('translates new-side lines back to the old side', () => {
  const a = parseUnifiedDiff(diff).get('a.js');
  const back = line => [...translateLines([line], a)].sort((x, y) => x - y);
  assert.deepEqual(back(1), [1]);
  assert.deepEqual(back(3), [3]); // changed line -> the hunk's old line
  assert.deepEqual(back(4), [3]);
  assert.deepEqual(back(5), [4]); // after a hunk that added one line
  assert.deepEqual(back(11), [10]);
  assert.deepEqual(back(12), [10, 11]); // inserted line -> its neighbours
  assert.deepEqual(back(13), [11]);
  assert.deepEqual(back(21), [19]);
  assert.deepEqual(back(22), [22]); // two lines added before, two deleted
});

test('globs', () => {
  assert.ok(globToRegExp('packages/pdf-editor/src/**/*.css').test('packages/pdf-editor/src/ui/ui.css'));
  assert.ok(globToRegExp('packages/pdf-editor/src/**/*.css').test('packages/pdf-editor/src/a.css'));
  assert.ok(!globToRegExp('packages/pdf-editor/src/*.css').test('packages/pdf-editor/src/ui/ui.css'));
  assert.ok(globToRegExp('sites/fernwork/test/e2e/games*.spec.ts').test('sites/fernwork/test/e2e/games-help.spec.ts'));
});

test('words of code and of a diff', () => {
  assert.deepEqual(words('commitFormValue pdf-form_field PDFium x1'), ['commit', 'form', 'value', 'pdf', 'form', 'field', 'fium']);
  const counts = diffWords('--- a/shell.jsx\n+++ b/shell.jsx\n@@ -1 +1 @@ function placeCaret() {\n-  old\n+  newCaret\n context');
  assert.deepEqual([...counts], [['function', 1], ['place', 1], ['caret', 2], ['old', 1], ['new', 1]]);
});

test('specs about the change come before specs that only pass through', () => {
  const documents = new Map([
    ['pdf-form-caret.spec.ts', 'a tap into a form field places the caret'],
    ['pdf-zoom.spec.ts', 'zooming keeps the page sharp'],
    ['pdf-open.spec.ts', 'the page opens'],
  ]);
  const all = [...documents.keys()];
  const byWords = wordScores(new Map([['caret', 2], ['page', 1]]), documents);
  assert.ok(byWords.get('pdf-form-caret.spec.ts') > byWords.get('pdf-zoom.spec.ts'));
  // A line everybody runs carries no weight; one that two of three run lifts those two; the words decide between them.
  const order = relevance([{ specs: all, of: 3 }, { specs: all.slice(0, 2), of: 3 }], byWords);
  assert.deepEqual([...order].sort((a, b) => b[1] - a[1]).map(([spec]) => spec),
    ['pdf-form-caret.spec.ts', 'pdf-zoom.spec.ts', 'pdf-open.spec.ts']);
  // Only lines everybody runs: still an order, no NaN.
  assert.ok([...relevance([{ specs: all, of: 3 }], new Map()).values()].every(value => value === 0));
});

test('lines and the tests that ran them, packed and read back', () => {
  const byLine = new Map([[3, [0, 9]], [4, [9, 0]], [5, [2]], [7, [0, 9]], [8, [11]]]);
  const packed = packLineTests(byLine, 12);
  assert.equal(packed.sets.length, 3); // lines 3, 4 and 7 share one set
  assert.deepEqual(packed.runs, [3, 4, 0, 5, 5, 1, 7, 7, 0, 8, 8, 2]);
  assert.deepEqual([3, 4, 5, 6, 7, 8, 9].map(line => testsAtLine(packed, line)), [[0, 9], [0, 9], [2], [], [0, 9], [11], []]);
});

test('a cross-section takes the tests that together run the most different code, within the budget', () => {
  // Tests 0 and 1 run the same 100 lines, test 2 other 40, test 3 only 2 lines; test 4 is no candidate.
  const lines = (from, to, ids) => Array.from({ length: to - from + 1 }, (_, i) => [from + i, ids]);
  const files = [packLineTests(new Map([...lines(1, 100, [0, 1]), ...lines(200, 201, [3]), ...lines(300, 900, [4])]), 5), packLineTests(new Map(lines(1, 40, [2])), 5)];
  const cost = id => [10, 12, 10, 1, 1][id], pick = budgetMs => crossSection({ files, count: 5, candidates: [0, 1, 2, 3], cost, budgetMs });
  assert.deepEqual(pick(100), { picked: [0, 2, 3], spent: 21 }, 'test 1 adds nothing to test 0');
  assert.deepEqual(pick(11), { picked: [0, 3], spent: 11 }, 'what does not fit is passed over, not the end');
  assert.deepEqual(pick(0), { picked: [], spent: 0 });
});

test('the source of one test is found by its title, also inside a group and with a title put together', () => {
  const source = [
    "test('first line keeps its place', async () => {", '  one();', '});', '',
    "test.describe('group', () => {", '  for (const name of names) {', '    test(`second case typed into ${name} then bold`, async () => {', '      two();', '    });', '  }', '});', '',
  ].join('\n');
  const first = testText(source, 'first line keeps its place');
  assert.match(first, /one\(\)/);
  assert.doesNotMatch(first, /two\(\)/);
  assert.match(testText(source, 'group › second case typed into a heading then bold'), /two\(\)/);
  assert.equal(testText(source, 'nothing of this kind anywhere'), '');
});

test('a note names its specs: with or without a path, once each, only those that exist', () => {
  const known = ['pdf-link.spec.ts', 'pdf-link-border.spec.ts', 'system/plan.spec.ts'];
  assert.deepEqual(specsNamedIn('Test: `pdf-link-border.spec.ts`, again pdf-link-border.spec.ts:12', known), ['pdf-link-border.spec.ts']);
  assert.deepEqual(specsNamedIn('sites/fernwork/test/e2e/system/plan.spec.ts and gone.spec.ts', known), ['system/plan.spec.ts']);
  assert.deepEqual(specsNamedIn('unit test link.test.mjs only', known), []);
});
