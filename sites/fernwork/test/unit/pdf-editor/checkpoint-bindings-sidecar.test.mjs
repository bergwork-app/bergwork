import test from 'node:test';
import assert from 'node:assert/strict';

import { createBindingsSidecarEncoder } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/checkpoint-bindings-sidecar.js';

// The sidecar must be byte for byte what JSON.stringify gives, whatever changed between two checkpoints
// (PDF-A15 step 4: blocks are reused between checkpoints instead of encoding 43 641 records each time).

const decoder = new TextDecoder();
const expected = records => new TextEncoder().encode(JSON.stringify(records));

function binding(index, pageId = `page-${index % 3}`) {
  return {
    stableId: `native-${pageId}-${index}`,
    pageId,
    pageIndex: Number(pageId.split('-')[1]),
    locator: Object.freeze({ objectId: `o${index}`, objectIndex: index, formPath: Object.freeze([]), typeName: 'path' }),
    fingerprint: Object.freeze({ kind: 'path', matrix: Object.freeze([1, 0, 0, 1, index, 0]) }),
    kind: 'path',
  };
}

// The worker's record shape: fresh objects and arrays every checkpoint, nested values shared with the bindings.
function records(bindings, semantic = new Map(), complex = new Map()) {
  return bindings.map(item => ({
    stableId: item.stableId, pageId: item.pageId, pageIndex: item.pageIndex, pageEpoch: 0, kind: item.kind,
    locator: item.locator, fingerprint: item.fingerprint, status: 'bound', conflicts: [],
    ...(item.logicalTextGroup ? { logicalTextGroup: item.logicalTextGroup } : {}),
    semanticSourceIds: [...(semantic.get(item.stableId) || [])],
    ...(complex.get(item.stableId) ? { complexText: complex.get(item.stableId) } : {}),
  }));
}

test('checkpoint sidecar equals JSON.stringify and reuses unchanged blocks', () => {
  const encoder = createBindingsSidecarEncoder();
  const count = 20000;
  const bindings = Array.from({ length: count }, (_, index) => binding(index, `page-${Math.floor(index / 7000)}`));
  const first = encoder.encode(records(bindings));
  assert.deepEqual(first.bytes, expected(records(bindings)));
  assert.equal(first.reusedRecords, 0);
  assert.equal(first.blocks.reduce((total, block) => total + block.length + 1, 1), first.bytes.byteLength);
  const second = encoder.encode(records(bindings));
  assert.deepEqual(second.bytes, expected(records(bindings)));
  assert.equal(second.reusedRecords, count);
  assert.deepEqual(second.blocks, first.blocks, 'unchanged blocks keep their IDs');

  // One record changes: everything else is reused, the output follows the change, the changed block gets a new ID.
  bindings[15000] = { ...bindings[15000], locator: Object.freeze({ ...bindings[15000].locator, objectIndex: 9999 }) };
  const third = encoder.encode(records(bindings));
  assert.deepEqual(third.bytes, expected(records(bindings)));
  assert.ok(third.reusedRecords >= count - 2048 && third.reusedRecords < count, String(third.reusedRecords));
  const known = new Set(second.blocks.map(block => block.id));
  assert.equal(third.blocks.filter(block => !known.has(block.id)).length, 1);

  // A deletion in the middle and an appended record do not shift the other blocks.
  bindings.splice(7700, 1);
  bindings.push(binding(50000, 'page-0'));
  const fourth = encoder.encode(records(bindings));
  assert.deepEqual(fourth.bytes, expected(records(bindings)));
  assert.ok(fourth.reusedRecords >= count - 2 * 2048, String(fourth.reusedRecords));
});

test('checkpoint sidecar never reuses a block whose values changed in place', () => {
  const encoder = createBindingsSidecarEncoder();
  const shared = { kind: 'text', members: ['a'] }; // not frozen: may change in place
  const semantic = new Map([['native-page-0-3', ['source-1']]]);
  const bindings = Array.from({ length: 600 }, (_, index) => binding(index, 'page-0'));
  bindings[10].logicalTextGroup = shared;
  encoder.encode(records(bindings, semantic));
  shared.members.push('b');
  semantic.get('native-page-0-3').push('source-2');
  const list = records(bindings, semantic);
  const bytes = encoder.encode(list).bytes;
  assert.equal(decoder.decode(bytes), JSON.stringify(list));
  // An array the caller keeps and changes later cannot make a remembered block look current.
  list[3].semanticSourceIds.push('source-3');
  const again = records(bindings, semantic);
  semantic.get('native-page-0-3').push('source-3');
  const changed = records(bindings, semantic);
  assert.equal(decoder.decode(encoder.encode(again).bytes), JSON.stringify(again));
  assert.equal(decoder.decode(encoder.encode(changed).bytes), JSON.stringify(changed));
});

test('checkpoint sidecar matches JSON.stringify over random edits', () => {
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const encoder = createBindingsSidecarEncoder();
  const complex = new Map();
  const semantic = new Map();
  let bindings = Array.from({ length: 2000 }, (_, index) => binding(index));
  let next = 2000;
  for (let round = 0; round < 40; round += 1) {
    for (let edit = 0; edit < 5; edit += 1) {
      const at = Math.floor(random() * bindings.length);
      const roll = random();
      if (roll < 0.2) bindings.splice(at, 1);
      else if (roll < 0.4) bindings.splice(at, 0, binding(next++));
      else if (roll < 0.6) bindings[at] = { ...bindings[at], pageIndex: bindings[at].pageIndex + 1 };
      else if (roll < 0.7) complex.set(bindings[at].stableId, Object.freeze({ text: `t${round}`, runs: Object.freeze([1, 2]) }));
      else if (roll < 0.8) semantic.set(bindings[at].stableId, [`s${round}`]);
      else if (roll < 0.9) bindings[at].kind = bindings[at].kind === 'path' ? 'text' : 'path'; // in place
      else bindings = [...bindings.slice(at), ...bindings.slice(0, at)];
    }
    const list = records(bindings, semantic, complex);
    assert.deepEqual(encoder.encode(list).bytes, expected(list), `round ${round}`);
  }
  assert.equal(decoder.decode(encoder.encode([]).bytes), '[]');
});
