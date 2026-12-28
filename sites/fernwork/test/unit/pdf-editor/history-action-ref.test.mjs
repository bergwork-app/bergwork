// Umbau U5e E2 (13162bb0d): no closure of App captures runDocHistoryAction itself, only runDocHistoryActionRef. The
// action is rebuilt on every selection change; a closure holding it kept that older render's whole scope alive (V8
// shares one context per render), which chained one more document state per edit and Undo (heap guard
// pdf-history-heap.spec.ts, interne Notiz react-render-context-chain-2026-11-22). Undo and Redo are stable and
// run the current action; a caller that resumes after an await (the paragraph join's layout check) undoes only while
// its document is still the one shown (review U5e2, finding 1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const app = shell.slice(shell.indexOf('function App({ shell = null'), shell.indexOf('\nfunction PercentRange('));

test('no closure in App captures runDocHistoryAction; Undo and Redo go through the ref with no dependencies', () => {
  const uses = [...app.matchAll(/\brunDocHistoryAction\b(?!Ref)/gu)].map(match => {
    const line = app.slice(app.lastIndexOf('\n', match.index) + 1, app.indexOf('\n', match.index));
    return line.trim();
  });
  // Its definition, the ref's initial value and the assignment in the render body; comments aside.
  const code = uses.filter(line => !line.startsWith('//'));
  assert.deepEqual(code, [
    'const runDocHistoryAction = useCallback((direction, editingAtRequest = editingTextRef.current, request = null, together = 0) => {',
    'const runDocHistoryActionRef = useRef(runDocHistoryAction);',
    'runDocHistoryActionRef.current = runDocHistoryAction;',
  ]);
  assert.match(app, /const undoDoc = useCallback\(\(\) => runDocHistoryActionRef\.current\('undo'\), \[\]\);/u);
  assert.match(app, /const redoDoc = useCallback\(\(\) => runDocHistoryActionRef\.current\('redo'\), \[\]\);/u);
  assert.match(app, /onClick=\{\(\) => runDocHistoryActionRef\.current\(historyBlocked\.direction\)\}/u);
});

test('the paragraph join undoes its layout mismatch only while its document is still shown', () => {
  const start = app.indexOf("code: 'layout-mismatch'");
  assert.ok(start > 0);
  const body = app.slice(start, app.indexOf('return false;', start));
  assert.match(body,
    /const stillShown = workspaceSnapshotRef\.current\.activeDocId === activeDoc\.id &&\n\s+livePdfRuntimeRef\.current === runtime;\n\s+if \(stillShown\) void undoDoc\(\);/u);
  assert.equal(body.match(/undoDoc\(\)/gu).length, 1, 'no unguarded Undo after the await');
});
