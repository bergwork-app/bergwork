import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { layoutTextBlock } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-layout.js';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function insertSessionObject(');
const end = source.indexOf('\nfunction reorderTopLevelSessionObject(', start);
assert.ok(start >= 0 && end > start);

test('insertion preflight rejects invalid native floats instead of silently changing the requested font size', () => {
  const helperStart = source.indexOf('function validatedTextInsertionFontSize(');
  assert.ok(helperStart >= 0 && helperStart < start);
  const validate = new Function('pdfEngineError', 'EngineErrorCode',
    `${source.slice(helperStart, start)}; return validatedTextInsertionFontSize;`)(
    (_code, message) => new Error(message), { TRANSACTION_REJECTED: 'rejected' });
  assert.equal(validate({}), 12);
  assert.equal(validate({ fontSize: 0.5 }), 0.5);
  assert.equal(validate({ block: { fontSize: 0.5, width: 0.6, height: 0.75, minFontSize: 0.25 } }), 0.5);
  for (const invalid of [0, -1, NaN, Infinity, -Infinity, 1e100, 1e-100]) {
    assert.throws(() => validate({ fontSize: invalid }), /finite positive/);
    assert.throws(() => validate({ block: { width: invalid } }), /finite positive/);
    assert.throws(() => validate({ block: { height: invalid } }), /finite positive/);
    assert.throws(() => validate({ block: { minFontSize: invalid } }), /finite positive/);
  }
  const preflight = source.slice(source.indexOf('async function preflightSessionTransaction('),
    source.indexOf('\nfunction writePdfRect('));
  assert.match(preflight, /edit\.fontSize = validatedTextInsertionFontSize\(edit\)/);
});

for (const mode of ['standard frame', 'reusable-font frame', 'plain native text']) {
  test(`${mode} insertion preserves physical dimensions below 1 pt`, () => {
    const stop = new Error('native creation boundary observed');
    const calls = { sizes: [], frame: null };
    const seed = (_document, _font, size) => {
      calls.sizes.push(size);
      if (mode === 'plain native text') throw stop;
      return 3;
    };
    const pdfium = {
      FPDFPageObj_NewTextObj: seed, FPDFPageObj_CreateTextObj: seed,
      FPDFText_LoadStandardFont: () => 2, FPDFFont_Close: () => {},
      FPDFText_SetText: () => true,
      FPDFPageObj_Transform: () => {}, FPDFPage_InsertObject: () => {},
      FPDFPage_RemoveObject: () => {}, FPDFPageObj_Destroy: () => {},
      FPDFPage_CountObjects: () => 1,
      pdfium: { wasmExports: { free: () => {} } },
    };
    const dependencies = {
      inferStandardFontName: () => 'Helvetica',
      writeUtf16: () => ({ ptr: 8 }),
      setExistingTextObjectText: () => true,
      objectBounds: () => ({ left: 10, bottom: 20, right: 10.2, top: 20.4 }),
      textCommitPolicy: () => ({}),
      layoutTextBlock,
      // Glyph widths need a real font; without them the layout keeps its estimate.
      createStandardTextLayoutMeasurer: () => null,
      createStandardTextBlockForm: (...args) => {
        calls.frame = { block: args[6].block, layout: args[7] };
        throw stop;
      },
      createComplexTextForm: (...args) => {
        calls.frame = { block: args[6].block, layout: args[8] };
        throw stop;
      },
    };
    const insert = new Function(...Object.keys(dependencies),
      `${source.slice(start, end)}; return insertSessionObject;`)(...Object.values(dependencies));
    const edit = {
      kind: 'text', text: 'A', pageIndex: 0, fontSize: 0.5,
      bounds: { left: 10, bottom: 20, width: 0.6, height: 0.75 },
      block: { width: 0.6, height: 0.75, fontSize: 0.5, minFontSize: 0.25, overflow: 'visible' },
    };
    assert.throws(() => insert(pdfium, { documentHandle: 1, deletedObjects: new Map() },
      2, { targetId: 'fine-print' }, edit, mode === 'reusable-font frame', mode === 'standard frame'),
    error => error === stop);
    assert.deepEqual(calls.sizes, [0.5]);
    if (calls.frame) {
      assert.equal(calls.frame.block.width, 0.6);
      assert.equal(calls.frame.block.height, 0.75);
      assert.equal(calls.frame.layout.fontSize, 0.5);
    }
  });
}
