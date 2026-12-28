import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as runtime from '../../../tools/vendor/pdf-tools/harfbuzz/index.mjs';
import { initializeComplexTextShaper, shapeComplexText } from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';

// Exercise the actual shipped WASM/shim, not only a mocked finalizer. Each
// shaping call must release its native resources before returning: none of
// these assertions depends on the browser or Node deciding to run GC.
const counts = new Map(['Blob', 'Face', 'Font', 'Buffer'].map(name =>
  [name, { created: 0, destroyed: 0, live: 0 }]));
const trackedRuntime = { ...runtime };
for (const name of counts.keys()) {
  trackedRuntime[name] = class extends runtime[name] {
    constructor(...args) {
      super(...args);
      assert.equal(typeof this.destroy, 'function', `${name} needs shipped deterministic disposal`);
      const count = counts.get(name);
      count.created += 1;
      count.live += 1;
      const destroy = this.destroy.bind(this);
      let disposed = false;
      this.destroy = () => {
        destroy();
        if (!disposed) {
          disposed = true;
          count.destroyed += 1;
          count.live -= 1;
        }
      };
    }
  };
}
await initializeComplexTextShaper(() => trackedRuntime);
const paths = [
  ['Noto Sans', '../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf'],
  ['Noto Arabic', '../../../../../node_modules/@embedpdf/fonts-arabic/fonts/NotoNaskhArabic-Regular.ttf'],
  ['Noto Devanagari', '../../../../../packages/pdf-editor/assets/fallback-fonts/NotoSansDevanagari-Variable.ttf'],
  ['Noto Sans SC', '../../../../../packages/pdf-editor/assets/fallback-fonts/NotoSansSC-Regular.ttf'],
];
const fontResources = await Promise.all(paths.map(async ([family, path]) => ({
  family, bytes: new Uint8Array(await readFile(new URL(path, import.meta.url))),
})));
const assertReleased = () => {
  for (const [name, count] of counts) {
    assert.equal(count.live, 0, `${name} retained after shaping`);
    assert.equal(count.created, count.destroyed, `${name} allocation/free imbalance`);
  }
};

test('shipped HarfBuzz releases native fonts, buffers and outlines under repeated multilingual shaping', () => {
  const longText = `REUSED GLYPHS ${'A'.repeat(700)} Ω Ж 编 नमस्ते مرحبا`;
  let expected = null;
  for (let index = 0; index < 32; index += 1) {
    const shaped = shapeComplexText({ text: longText, fontResources, fontSize: 6 });
    assert.equal(shaped.text, longText);
    assert.equal(shaped.missingGlyphCount, 0);
    assert.ok(shaped.glyphs.length > 700);
    assert.ok(shaped.glyphs.some(glyph => glyph.outline?.length));
    const signature = shaped.glyphs.map(glyph =>
      [glyph.glyphId, glyph.fontIndex, glyph.unicode, glyph.x, glyph.y, glyph.advance]);
    if (expected) assert.deepEqual(signature, expected);
    else expected = signature;
    assertReleased();
  }
  assert.ok(counts.get('Buffer').created > 20_000);
  assert.ok(counts.get('Font').created >= 128);
  // The exceptional path must also relinquish already-constructed font faces.
  assert.throws(() => shapeComplexText({
    text: '\u{1E4D0}', fontResources: [fontResources[0]], fontSize: 6,
  }), /No uploaded or bundled fallback font/);
  assertReleased();
});
