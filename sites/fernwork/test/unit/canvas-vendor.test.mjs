import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('Canvas vendors the patched Excalidraw release and local diagram runtimes', () => {
  const pkg = readJson('../../vendor/build/package.json');
  const lock = readJson('../../vendor/build/package-lock.json');
  const canvasSource = readFileSync(new URL('../../tools/js/canvas.js', import.meta.url), 'utf8');

  assert.equal(pkg.devDependencies['@excalidraw/excalidraw'], '0.18.1');
  assert.equal(lock.packages['node_modules/@excalidraw/excalidraw'].version, '0.18.1');
  assert.equal(lock.packages['node_modules/@excalidraw/mermaid-to-excalidraw'].version, '2.2.2');
  assert.doesNotMatch(canvasSource, /cdn\.jsdelivr\.net|esm\.sh|esm\.run/);
  for (const relative of [
    '../../tools/vendor/markmap/markmap.esm.js',
    '../../tools/vendor/markmap/LICENSE',
    '../../tools/vendor/mermaid/mermaid.esm.js',
    '../../tools/vendor/mermaid/LICENSE',
    '../../tools/vendor/excalidraw/fonts/Assistant/Assistant-Regular.woff2',
  ]) {
    assert.ok(statSync(new URL(relative, import.meta.url)).size > 0, `${relative} is empty`);
  }
});
