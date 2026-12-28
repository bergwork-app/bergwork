import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as runtime from '../../../tools/vendor/pdf-tools/harfbuzz/index.mjs';
import {
  createComplexTextShapingScope,
  expandTabsForPdfText,
  initializeComplexTextShaper,
  shapeComplexText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';

const counts = new Map(['Blob', 'Face', 'Font', 'Buffer'].map(name =>
  [name, { created:0, destroyed:0, live:0 }]));
const trackedRuntime = { ...runtime };
for (const name of counts.keys()) {
  trackedRuntime[name] = class extends runtime[name] {
    constructor(...args) {
      super(...args);
      const count = counts.get(name);
      count.created += 1; count.live += 1;
      const destroy = this.destroy.bind(this);
      let disposed = false;
      this.destroy = () => {
        destroy();
        if (!disposed) { disposed = true; count.destroyed += 1; count.live -= 1; }
      };
    }
  };
}
await initializeComplexTextShaper(() => trackedRuntime);

const paths = [
  ['Noto Sans', '../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf'],
  ['Noto Arabic', '../../../../../node_modules/@embedpdf/fonts-arabic/fonts/NotoNaskhArabic-Regular.ttf'],
  ['Noto Devanagari', '../../../../../packages/pdf-editor/assets/fallback-fonts/NotoSansDevanagari-Variable.ttf'],
];
const resources = await Promise.all(paths.map(async ([family, path], index) => ({
  family, resourceId:String(index + 1).repeat(64), kind:'embedded', weight:'400', style:'normal',
  bytes:new Uint8Array(await readFile(new URL(path, import.meta.url))),
})));
const comparable = result => JSON.parse(JSON.stringify(result));

test('scoped HarfBuzz shaping is exact across bidi, fallback, styles and ligatures and owns its bytes', () => {
  const text = 'office नमस्ते مرحبا';
  const styleRuns = [{ start:0, end:text.length, style:{ resourceId:'1'.repeat(64),
    fallbackResourceIds:['2'.repeat(64), '3'.repeat(64)], family:'Noto Sans', weight:'400', style:'normal',
    fontSize:12, color:'#123456ff' } }];
  const options = { text, fontResources:resources, fontSize:12, styleRuns };
  const expected = shapeComplexText(options);
  const scope = createComplexTextShapingScope(resources);
  const originalByte = resources[0].bytes[100];
  resources[0].bytes[100] ^= 0xff;
  try {
    assert.deepEqual(comparable(scope.shape({ ...options, fontResources:undefined })), comparable(expected));
    assert.deepEqual(comparable(scope.shape({ ...options, fontResources:undefined })), comparable(expected));
  } finally {
    resources[0].bytes[100] = originalByte;
    scope.dispose();
  }
  assert.throws(() => scope.shape({ text:'x', fontSize:12 }), /scope is disposed/);
  for (const [name, count] of counts) assert.equal(count.live, 0, `${name} leaked`);
});

test('scoped HarfBuzz shaping disposes after shaping errors and partial invalid-font construction', () => {
  const scope = createComplexTextShapingScope(resources);
  assert.equal(scope.shape({ text:'\t', fontSize:12 }).text, '    ');
  scope.dispose();
  assert.throws(() => createComplexTextShapingScope([
    resources[0], { family:'invalid', bytes:new Uint8Array() },
  ]));
  for (const [name, count] of counts) {
    assert.equal(count.live, 0, `${name} leaked on exceptional path`);
    assert.equal(count.created, count.destroyed, `${name} allocation/free imbalance`);
  }
});

test('tabs expand to four-column stops and retain contiguous rich-text styles', () => {
  const input = 'ab\tc\n\td';
  const result = expandTabsForPdfText(input, [
    { start:0, end:3, style:{ id:'first' } },
    { start:3, end:input.length, style:{ id:'second' } },
  ]);
  assert.equal(result.text, 'ab  c\n    d');
  assert.deepEqual(result.styleRuns.map(run => [run.start, run.end, run.style.id]), [
    [0, 4, 'first'], [4, 11, 'second'],
  ]);
});

test('one scope constructs each font once across forty measurements', () => {
  const fontsBefore = counts.get('Font').created;
  const scope = createComplexTextShapingScope(resources);
  assert.equal(counts.get('Font').created - fontsBefore, resources.length);
  for (let index = 1; index <= 40; index += 1) {
    scope.shape({ text:`office ${'A'.repeat(index)}`, fontSize:8 + index / 10 });
  }
  assert.equal(counts.get('Font').created - fontsBefore, resources.length,
    'measurements must not reconstruct scoped fonts');
  scope.dispose();
  for (const [name, count] of counts) assert.equal(count.live, 0, `${name} leaked`);
});

test('nested scopes keep interleaved sizes and feature sets independent', () => {
  const ligaOn = runtime.Feature.fromString('liga=1');
  const ligaOff = runtime.Feature.fromString('liga=0');
  const left = createComplexTextShapingScope(resources);
  const right = createComplexTextShapingScope(resources);
  try {
    const cases = [
      { text:'office', fontSize:9, features:[ligaOn] },
      { text:'office', fontSize:18, features:[ligaOff] },
      { text:'مرحبا office', fontSize:12, features:[ligaOn] },
    ];
    for (let index = 0; index < cases.length; index += 1) {
      const scope = index % 2 ? right : left;
      const expected = shapeComplexText({ ...cases[index], fontResources:resources });
      assert.deepEqual(comparable(scope.shape(cases[index])), comparable(expected));
    }
    left.dispose();
    assert.throws(() => left.shape({ text:'office', fontSize:9 }), /scope is disposed/);
    assert.deepEqual(
      comparable(right.shape({ text:'office', fontSize:11, features:[ligaOff] })),
      comparable(shapeComplexText({ text:'office', fontResources:resources, fontSize:11, features:[ligaOff] })),
    );
  } finally {
    left.dispose();
    right.dispose();
  }
  for (const [name, count] of counts) assert.equal(count.live, 0, `${name} leaked`);
});
