import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8')
  .replace(/\r\n/gu, '\n');
const start = shell.indexOf('function annotationPaintOwner(');
const draftStart = shell.indexOf('function annotationDraftPaintOwner(', start);
const end = shell.indexOf('\n}\n', draftStart);
assert.ok(start >= 0 && end > start, 'shared annotation paint owner exists');
const { annotationPaintOwner, annotationDraftPaintOwner } = new Function(
  `${shell.slice(start, end + 2)}; return { annotationPaintOwner, annotationDraftPaintOwner };`,
)();

test('visible semantic annotations and FreeText appearance bitmaps own their DOM paint', () => {
  for (const ann of [
    { type: 'comment', liveCommitted: true, annotationIndex: 3 },
    { type: 'text', liveCommitted: true, imported: true, annotationIndex: 2 },
    { type: 'signature', liveCommitted: true, imported: true, annotationIndex: 4 },
    { type: 'text', liveCommitted: false },
    { type: 'draw', liveCommitted: false },
  ]) assert.equal(annotationPaintOwner(ann), 'dom', ann.type);
});

test('canvas-backed annotations never draft a duplicate DOM copy', () => {
  for (const type of ['rect', 'ellipse', 'arrow', 'draw', 'highlight', 'image', 'redact']) {
    assert.equal(annotationDraftPaintOwner({ type, liveCommitted: true }), 'canvas', type);
  }
  const unboundText = { type: 'text', liveCommitted: true,
    imported: false, annotationIndex: null };
  assert.equal(annotationPaintOwner(unboundText), 'dom', 'text remains visible before page binding');
  assert.equal(annotationDraftPaintOwner(unboundText), 'canvas', 'unbound created text does not move a duplicate');
  const unboundSignature = { type: 'signature', liveCommitted: true,
    imported: false, annotationIndex: null };
  assert.equal(annotationPaintOwner(unboundSignature), 'dom', 'FreeText signature stays visible');
  assert.equal(annotationDraftPaintOwner(unboundSignature), 'dom', 'FreeText signature moves with group');
  assert.equal(annotationPaintOwner({ type: 'text', liveCommitted: true,
    imported: true, annotationIndex: 4 }, { pageContentBacked: true }), 'canvas');
  assert.equal(annotationDraftPaintOwner({ type: 'text', liveCommitted: true,
    imported: true, annotationIndex: 4 }, { pageContentBacked: true }), 'canvas');
});
