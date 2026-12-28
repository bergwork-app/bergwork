import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NativeEnvelopeApplyError,
  applyNativeEnvelopeTextReplacement,
  prepareNativeEnvelopeTextReplacement,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-envelope-api.js';

function mockRuntime({ prepare = 1, apply = 1, map = [0, 1, 2, -1, -1, 3], freshPage = 900, freshTarget = 702,
  throwApply = false, throwClose = false, failAllocationAt = -1 } = {}) {
  let next = 100;
  let allocation = 0;
  const memory = new Map();
  const freed = [];
  const closed = [];
  const calls = [];
  const runtime = {
    _malloc(bytes) { allocation += 1; if (allocation === failAllocationAt) return 0; const ptr = next; next += bytes + 16; return ptr; },
    _free(ptr) { freed.push(ptr); },
    setValue(ptr, value) { memory.set(ptr, value); },
    getValue(ptr) { return memory.get(ptr) ?? 0; },
    PDFiumExt_PrepareOwnedTextEnvelopeReplacement(...args) {
      calls.push(['prepare', ...args]);
      assert.equal(args.length, 8);
      assert.equal(args[4], 3);
      if (prepare) memory.set(args[7], map.length);
      return prepare;
    },
    PDFiumExt_ApplyOwnedTextEnvelopeReplacement(...args) {
      calls.push(['apply', ...args]);
      assert.equal(args.length, 12);
      assert.equal(args[4], 3);
      if (throwApply) throw new Error('native trap');
      if (!apply) return 0;
      const mapPtr = args[7];
      map.forEach((value, index) => memory.set(mapPtr + index * 4, value));
      memory.set(args[9], freshPage);
      memory.set(args[10], freshTarget);
      memory.set(args[11], map.length);
      return 1;
    },
    FPDFPage_CountObjects(page) { assert.equal(page, freshPage); return 4; },
    FPDFPage_GetObject(page, index) { assert.equal(page, freshPage); return [700, 701, 702, 703][index]; },
    FPDF_ClosePage(page) { closed.push(page); if (throwClose) throw new Error('close trap'); },
  };
  return { runtime, freed, closed, calls, memory };
}

const options = () => ({
  documentHandle: 10,
  pageHandle: 20,
  pageIndex: 0,
  selected: [
    { objectHandle: 502, objectIndex: 2 },
    { objectHandle: 503, objectIndex: 3 },
    { objectHandle: 504, objectIndex: 4 },
  ],
  replacement: 'Fresh text',
});

test('prepare is read-only, reports exact count or clean non-admission, and frees every allocation', () => {
  const accepted = mockRuntime();
  assert.deepEqual(prepareNativeEnvelopeTextReplacement(accepted.runtime, options()), { oldCount: 6 });
  assert.equal(accepted.calls[0][7], options().replacement.length, 'Prepare length excludes terminator');
  assert.equal(accepted.freed.length, 3);
  assert.deepEqual(accepted.closed, []);
  const declined = mockRuntime({ prepare: 0 });
  assert.equal(prepareNativeEnvelopeTextReplacement(declined.runtime, options()), null);
  assert.equal(declined.freed.length, 3);
});

test('apply allocates first, validates the exact map and transfers only fresh-page ownership', () => {
  const mock = mockRuntime();
  const result = applyNativeEnvelopeTextReplacement(mock.runtime, { ...options(), oldCount: 6 });
  assert.equal(result.freshPage, 900);
  assert.equal(result.freshTarget, 702);
  assert.equal(result.targetIndex, 2);
  assert.deepEqual(result.indexMap.oldToNew, [0, 1, 2, -1, -1, 3]);
  assert.equal(mock.calls[0][7], options().replacement.length, 'Apply length excludes terminator');
  assert.equal(mock.calls[0][9], 6, 'Apply map capacity is the exact prepared old count');
  assert.equal(mock.freed.length, 6);
  assert.deepEqual(mock.closed, [], 'successful bridge never closes old or transferred fresh page');
});

test('allocation failure occurs before apply and frees prior allocations', () => {
  for (let position = 1; position <= 6; position += 1) {
    const mock = mockRuntime({ failAllocationAt: position });
    assert.throws(() => applyNativeEnvelopeTextReplacement(mock.runtime, { ...options(), oldCount: 6 }), error => {
      assert.equal(error instanceof NativeEnvelopeApplyError, true);
      assert.equal(error.mutationUncertain, false);
      return true;
    });
    assert.equal(mock.calls.some(call => call[0] === 'apply'), false);
    assert.equal(mock.freed.length, position - 1);
    assert.deepEqual(mock.closed, []);
  }
});

test('prepare allocation failures free every prior allocation without native dispatch', () => {
  for (let position = 1; position <= 3; position += 1) {
    const mock = mockRuntime({ failAllocationAt: position });
    assert.throws(() => prepareNativeEnvelopeTextReplacement(mock.runtime, options()));
    assert.equal(mock.calls.length, 0);
    assert.equal(mock.freed.length, position - 1);
  }
});

test('zero apply is explicit non-mutating failure and native exceptions are uncertain', () => {
  const declined = mockRuntime({ apply: 0 });
  assert.throws(() => applyNativeEnvelopeTextReplacement(declined.runtime, { ...options(), oldCount: 6 }), error => {
    assert.equal(error.mutationUncertain, false); return true;
  });
  assert.deepEqual(declined.closed, []);
  const trapped = mockRuntime({ throwApply: true });
  assert.throws(() => applyNativeEnvelopeTextReplacement(trapped.runtime, { ...options(), oldCount: 6 }), error => {
    assert.equal(error.mutationUncertain, true); return true;
  });
  assert.deepEqual(trapped.closed, []);
});

test('bridge validates exact wasm handles and UTF-16 and writes surrogate code units plus terminator', () => {
  for (const value of [0, -1, 1.5, NaN, '10', 0x1_0000_0000]) {
    assert.throws(() => prepareNativeEnvelopeTextReplacement(mockRuntime().runtime, { ...options(), documentHandle: value }));
    assert.throws(() => prepareNativeEnvelopeTextReplacement(mockRuntime().runtime, {
      ...options(), selected: [{ objectHandle: value, objectIndex: 0 }],
    }));
  }
  for (const replacement of ['a\0b', 'a\nb', '\ud800', '\udc00']) {
    assert.throws(() => prepareNativeEnvelopeTextReplacement(mockRuntime().runtime, { ...options(), replacement }));
  }
  const mock = mockRuntime();
  const unicode = { ...options(), replacement: 'A😀B' };
  prepareNativeEnvelopeTextReplacement(mock.runtime, unicode);
  const call = mock.calls.find(item => item[0] === 'prepare');
  const replacementPtr = call[6];
  assert.equal(call[7], 4, 'native replacement length excludes the terminator');
  assert.deepEqual([0, 1, 2, 3, 4].map(index => mock.memory.get(replacementPtr + index * 2)),
    [0x41, 0xd83d, 0xde00, 0x42, 0]);
});

test('fresh-page cleanup failure preserves explicit mutation uncertainty', () => {
  const mock = mockRuntime({ freshTarget: 999, throwClose: true });
  assert.throws(() => applyNativeEnvelopeTextReplacement(mock.runtime, { ...options(), oldCount: 6 }), error => {
    assert.equal(error instanceof NativeEnvelopeApplyError, true);
    assert.equal(error.mutationUncertain, true);
    assert.match(error.message, /cleanup also failed: close trap/u);
    return true;
  });
  assert.deepEqual(mock.closed, [900]);
});

test('post-success malformed maps, counts and targets close only the fresh page and mark uncertainty', () => {
  const cases = [
    mockRuntime({ map: [0, 1, 2, -1, 2, 3] }),
    mockRuntime({ map: [0, 1, 2, -1, -1] }),
    mockRuntime({ freshTarget: 999 }),
    mockRuntime({ freshPage: 20 }),
  ];
  for (const mock of cases) {
    assert.throws(() => applyNativeEnvelopeTextReplacement(mock.runtime, { ...options(), oldCount: 6 }), error => {
      assert.equal(error.mutationUncertain, true); return true;
    });
    if (mock.closed.length) assert.notEqual(mock.closed[0], 20, 'old caller page must never be closed');
  }
  assert.deepEqual(cases[0].closed, [900]);
  assert.deepEqual(cases[2].closed, [900]);
  assert.deepEqual(cases[3].closed, [], 'an invalid alias must not be closed as though it were fresh');
});

test('rejects unsorted selections and invalid prepared counts before native apply', () => {
  const mock = mockRuntime();
  assert.throws(() => applyNativeEnvelopeTextReplacement(mock.runtime, {
    ...options(), oldCount: 6, selected: [options().selected[1], options().selected[0]],
  }));
  assert.throws(() => applyNativeEnvelopeTextReplacement(mock.runtime, { ...options(), oldCount: 4 }));
  assert.equal(mock.calls.length, 0);
});
