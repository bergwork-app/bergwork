import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('native text preview leases depend on visibility values, not recreated indexing arrays', () => {
  const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  for (const name of ['loadTextFrameDragPreview', 'loadTextFrameReflowPreview']) {
    const start = source.indexOf(`const ${name} = useScopeFreeCallback`);
    assert.ok(start >= 0);
    const dependencies = source.indexOf('\n  }, [', start);
    assert.ok(dependencies > start);
    const end = source.indexOf(']);', dependencies);
    const callback = source.slice(start, end + 3);
    assert.match(callback, /\}, \[hiddenVisibilityKey, page\.id, page\.rotation, page\.sourceIndex, pdfiumRuntime, zoom\]\);$/u);
  }
  assert.match(source, /hiddenNativeStableIds\]\.sort\(\)\.join/u);
});
