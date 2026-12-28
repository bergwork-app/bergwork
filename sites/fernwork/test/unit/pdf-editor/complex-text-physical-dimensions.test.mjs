import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { layoutTextBlock } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-layout.js';
import { createComplexTextShapingScope, initializeComplexTextShaper, shapeComplexText } from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';

const worker = await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const functionSource = (name, next) => {
  const start = worker.indexOf(`function ${name}(`);
  const end = worker.indexOf(`\nfunction ${next}(`, start);
  assert.ok(start >= 0 && end > start);
  return worker.slice(start, end);
};
await initializeComplexTextShaper();
const font = { bytes: new Uint8Array(await readFile(new URL(
  '../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf', import.meta.url,
))) };
// Execute the same orchestration functions as the worker with real HarfBuzz
// metrics. A CSS hit target or temporary page minimum is not a PDF frame size.
const blockSource = functionSource('shapeComplexTextBlock', 'loadComplexCidFonts');
const richStyleRunsSource = functionSource('richStyleRunsForRange', 'richShapingResources');
const richShapingResourcesSource = functionSource('richShapingResources', 'shapeComplexFramePayload');
const payloadSource = functionSource('shapeComplexFramePayload', 'createContinuationGlyphPath');
const shapeFrame = new Function('layoutTextBlock', 'shapeComplexText', 'createComplexTextShapingScope',
  `${blockSource}\n${richStyleRunsSource}\n${richShapingResourcesSource}\n${payloadSource}\nreturn shapeComplexFramePayload;`)(
  layoutTextBlock, shapeComplexText, createComplexTextShapingScope,
);

test('reusable-font layout retains sub-point frame width and independent glyph size', () => {
  const result = shapeFrame('A', [font], 0.5, {
    width: 0.5, height: 0.75, overflow: 'visible', align: 'center',
  });
  assert.equal(result.layout.lines.length, 1);
  assert.equal(result.layout.fontSize, 0.5);
  assert.equal(result.shaped.width, 0.5);
  const native = shapeComplexText({ text: 'A', fontResources: [font], fontSize: 0.5 });
  assert.equal(result.shaped.glyphs.length, 1);
  assert.equal(result.shaped.glyphs[0].advance, native.glyphs[0].advance);
  assert.equal(result.shaped.glyphs[0].x, (0.5 - native.width) / 2);
  assert.throws(() => shapeFrame('A', [font], 0.5, {
    width: 1e-100, height: 0.75, overflow: 'visible',
  }), /finite positive PDF coordinates/);
});

test('complex native conversion passes the physical font size to shaping without a 1 pt floor', () => {
  const start = worker.indexOf('function createComplexTextForm(');
  const end = worker.indexOf('\nfunction ', start + 1);
  const stop = new Error('stop after observing the actual shaping call');
  let observed;
  const create = new Function('requireSessionFontResources', 'nestedPageSpaceTextAppearance', 'objectBounds',
    'shapeComplexFrameBeforeWriting', 'complexFrameSourceHorizontalScale', 'complexFrameSourceSpacing', 'lineGainsParagraphs', 'lineFrameKeepsItsLines',
    `${worker.slice(start, end)}; return createComplexTextForm;`)(
    () => [font], () => ({ fontSize: 0.5 }), () => ({}),
    (_text, _resources, size) => { observed = size; throw stop; }, () => 1,
    // Tc/Tw of the source line (read from PDFium glyph origins, not available here): none, as for most lines.
    () => ({}), () => false, () => false,
  );
  assert.throws(() => create({}, { complexTexts: new Map() }, 0, 0,
    { targetId: 'fine-print' }, { typeName: 'text', objectIndex: 0,
      bounds: { left: 0, bottom: 0, right: 0.5, top: 0.75 } }, {}, 'A', null), error => error === stop);
  assert.equal(observed, 0.5);
});
