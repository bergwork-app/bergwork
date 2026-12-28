import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shell = readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url),
  'utf8',
);

test('custom FreeText exposes text only after the worker verified native preservation', () => {
  assert.match(shell, /appearanceTextPreservable: annotation\.appearanceTextPreservable === true/u);
  assert.match(
    shell,
    /importedCustomFreeTextTextEditable = importedCustomFreeText && ann\.appearanceTextPreservable === true/u,
  );
  assert.match(
    shell,
    /ann\.type === 'text' && \(!importedCustomFreeText \|\| importedCustomFreeTextTextEditable\) && !locked/u,
  );
  assert.match(
    shell,
    /appearanceReconstructible === false && layer\.item\.appearanceTextPreservable !== true/u,
  );
  assert.match(shell, /verified embedded font permits text-only edits/u);

  // Text preservation is not permission to regenerate or resize the custom AP.
  assert.match(shell, /canResizeGeometry = !\(layer\.type === 'annotation' && layer\.item\.imported &&[\s\S]*appearanceReconstructible === false\)/u);
  assert.match(shell, /selected && !importedCustomFreeText && \(\['text', 'signature'/u);
  assert.match(shell, /importedCustomFreeText[\s\S]*<LazyImageBitmap/u);
});
