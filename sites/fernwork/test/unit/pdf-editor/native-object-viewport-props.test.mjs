import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8').replace(/^export /gmu, '');

test('viewport filtering passes stable memoized native object and edit props', () => {
  assert.match(shell, /const displayNativeObjects = useMemo\([\s\S]*keepAspectRatio = objectAspectRatioForItem\(doc, id, display, false\)[\s\S]*\{ \.\.\.display, keepAspectRatio \}/u);
  assert.match(shell, /const nativeObjectRenderEdits = useMemo\(\(\) => new Map/u);
  assert.match(shell, /object=\{object\}/u);
  assert.match(shell, /const edit = nativeObjectRenderEdits\.get\(id\)/u);
  assert.match(shell, /edit=\{edit\}/u);
  assert.doesNotMatch(shell, /object=\{\{ \.\.\.object, keepAspectRatio: objectAspectRatioForItem\(doc, id, object/u);
});

test('viewport window still retains selected and isolated native objects', () => {
  assert.match(shell, /pathIsolation\?\.sourceId === id \|\|\s*selectionIncludes\(selected, \{ type: 'nativeObject', sourceId: id \}\)/u);
});
