import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const creator = source.indexOf('function createComplexTextForm(');
const start = source.indexOf('    const detachedSourceObjects = [];', creator);
const end = source.indexOf("    diagnosticPhase = 'binding-and-result';", start);
assert.ok(creator >= 0 && start > creator && end > start);
// Execute the native replace section, not a reimplementation of its ordering.
const helpersStart = source.indexOf('function removeObjectFromContentHolder(');
const helpersEnd = source.indexOf('\nfunction localizeInsertedObjectForNestedHolder(', helpersStart);
assert.ok(helpersStart >= 0 && helpersEnd > helpersStart);
const replace = new Function('pdfium', 'sourceObjects', 'pdfEngineError', 'EngineErrorCode',
  `${source.slice(helpersStart, helpersEnd)}
   const pageHandle = 42, formHandle = 99, insertIndex = 1, match = { nested: false }; let inserted = false;
   ${source.slice(start, end)}; return inserted;`);

function run(faultAt = '') {
  const state = { objects: [10, 11, 12, 13, 14], destroyed: [], events: [] };
  const originals = [
    { objectIndex: 3, objectHandle: 13 },
    { objectIndex: 1, objectHandle: 11 },
  ];
  const pdfium = {
    FPDFPage_RemoveObject: (_page, handle) => {
      state.events.push(`remove:${handle}`);
      if (`remove:${handle}` === faultAt) return false;
      const index = state.objects.indexOf(handle);
      assert.ok(index >= 0, 'remove only a currently attached exact handle');
      state.objects.splice(index, 1);
      return true;
    },
    FPDFPage_InsertObjectAtIndex: (_page, handle, index) => {
      state.events.push(`insert:${handle}:${index}`);
      if (handle === 99 && faultAt === 'insert') return false;
      assert.ok(!state.objects.includes(handle), 'never attach a duplicate handle');
      assert.ok(index >= 0 && index <= state.objects.length);
      state.objects.splice(index, 0, handle);
      return true;
    },
    FPDFPageObj_Destroy: handle => {
      assert.ok(!state.objects.includes(handle), 'never destroy an attached original');
      state.events.push(`destroy:${handle}`);
      state.destroyed.push(handle);
    },
  };
  const execute = () => replace(pdfium, originals,
    (_code, message) => new Error(message), { PDFIUM_FAILURE: 'native-error' });
  return { state, execute };
}

test('complex font conversion removes every exact group fragment and preserves unrelated object order', () => {
  const { state, execute } = run();
  assert.equal(execute(), true);
  assert.deepEqual(state.objects, [10, 99, 12, 14]);
  assert.deepEqual(state.destroyed, [13, 11]);
  assert.deepEqual(state.events, [
    'remove:13', 'remove:11', 'insert:99:1', 'destroy:13', 'destroy:11',
  ]);
});

for (const fault of ['remove:13', 'remove:11', 'insert']) {
  test(`complex group replacement restores exact handles and order on ${fault} failure`, () => {
    const { state, execute } = run(fault);
    assert.throws(execute, /Could not (detach|insert)/);
    assert.deepEqual(state.objects, [10, 11, 12, 13, 14]);
    assert.deepEqual(state.destroyed, []);
  });
}
