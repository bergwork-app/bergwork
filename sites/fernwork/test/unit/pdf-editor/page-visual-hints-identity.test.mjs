// Umbau U5e E2: a page re-reads its PDF.js text after every change. handlePageVisualHints (pdf-tools-shell.jsx) keeps
// the page's objects for hints equal by content and keeps the document state when all hints are equal; before, every
// change made one more document with a new run list. Pendel2: the helpers live in model/page-visual-hints.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  mergePageVisualHints, sameVisualHint,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/page-visual-hints.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const slice = (startMarker, endMarker) => {
  const start = shell.indexOf(startMarker);
  assert.ok(start >= 0, startMarker);
  const end = shell.indexOf(endMarker, start);
  assert.ok(end > start, endMarker);
  return shell.slice(start, end);
};

const run = index => ({ id: `r${index}`, text: `Weg ${index}`, bbox: { x: index, y: 2, w: 3, h: 4 } });

test('equal run lists, blocks and summaries are the same hint; a changed one is not', () => {
  const runs = [run(1), run(2)];
  assert.equal(sameVisualHint(runs, [run(1), run(2)]), true);
  assert.equal(sameVisualHint(runs, [run(1), { ...run(2), text: 'Feld' }]), false);
  assert.equal(sameVisualHint({ blocks: [1] }, { blocks: [1] }), true);
  assert.equal(sameVisualHint('ready', 'ready'), true);
  assert.equal(sameVisualHint('ready', 'failed'), false);
  assert.equal(sameVisualHint([], {}), false);
  assert.equal(sameVisualHint(null, []), false);
});

test('the handler keeps the document when every hint is equal', () => {
  const body = slice('const handlePageVisualHints = useCallback(', '\n  }, []);');
  assert.match(body, /mergePageVisualHints\(workspaceSnapshotRef\.current\.docs, docId, pageId, hints\)/u);
  assert.match(body, /setPageVisualHints\(setDocs, docId, pageId, hints\)/u);
  const docs = [{ id: 'd', scene: { pages: { p: { textRuns: [run(1)] } } } }];
  assert.equal(mergePageVisualHints(docs, 'd', 'p', { textRuns: [run(1)] }), docs);
  const next = mergePageVisualHints(docs, 'd', 'p', { textRuns: [run(1)], textIndexStatus: 'ready' });
  assert.notEqual(next, docs);
  assert.equal(next[0].scene.pages.p.textRuns, docs[0].scene.pages.p.textRuns);
  assert.equal(next[0].scene.pages.p.textIndexStatus, 'ready');
});
