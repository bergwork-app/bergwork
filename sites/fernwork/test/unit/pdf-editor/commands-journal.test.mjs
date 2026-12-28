import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CommandType,
  canonicalSerialize,
  createPdfCommand,
  createPdfTransaction,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import {
  JournalStatus,
  appendPendingTransaction,
  commitTransaction,
  committedTransactions,
  createCommandJournal,
  rejectTransaction,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal.js';

function transaction(transactionId = 'tx-1') {
  return createPdfTransaction({
    transactionId,
    sessionId: 'session-1',
    baseRevision: 0,
    createdAt: 1,
    commands: [
      createPdfCommand({
        commandId: `${transactionId}-command`,
        type: CommandType.OBJECT_TRANSFORM,
        targetId: 'object-1',
        payload: { matrix: [1, 0, 0, 1, 12, 24] },
      }),
    ],
  });
}

test('commands and transactions are deeply immutable and deterministically serialized', () => {
  const tx = transaction();
  assert.ok(Object.isFrozen(tx));
  assert.ok(Object.isFrozen(tx.commands));
  assert.ok(Object.isFrozen(tx.commands[0].payload.matrix));
  assert.equal(
    canonicalSerialize({ z: 1, a: { y: 2, b: 3 } }),
    '{"a":{"b":3,"y":2},"z":1}',
  );
});

test('non-finite journal values report their nested path without leaking the value', () => {
  assert.throws(() => createPdfCommand({
    commandId: 'invalid-numeric-command',
    type: CommandType.TEXT_BLOCK_REPLACE,
    targetId: 'text-1',
    payload: { block: { runs: [{ advance: Number.NaN }] } },
  }), error => {
    assert.match(error.message, /payload\.block\.runs\[0\]\.advance: number/u);
    assert.doesNotMatch(error.message, /NaN|Infinity/u);
    return true;
  });
});

test('rich-text replacement commands canonicalize versioned styles while retaining exact plain text', () => {
  const resourceId = 'a'.repeat(64);
  const style = { resourceId, family: 'Embedded Exact', fontSize: 9.5,
    weight: '400', style: 'normal', color: '#123456ff' };
  const command = createPdfCommand({ commandId: 'rich-1', type: CommandType.TEXT_BLOCK_REPLACE,
    targetId: 'text-1', payload: { text: 'A\nب', richTextDocument: {
      version: 1, text: 'A\r\nب',
      fontResources: [{ resourceId, kind: 'embedded', family: 'Embedded Exact', weight: '400', style: 'normal' }],
      defaultCharacterStyle: style,
      runs: [{ start: 0, end: 3, style }],
    } } });
  assert.equal(command.payload.text, 'A\nب');
  assert.equal(command.payload.richTextDocument.version, 1);
  assert.equal(command.payload.richTextDocument.text, command.payload.text);
  assert.ok(Object.isFrozen(command.payload.richTextDocument.runs[0].style));
  assert.throws(() => createPdfCommand({ commandId: 'rich-bad', type: CommandType.TEXT_BLOCK_REPLACE,
    targetId: 'text-1', payload: { text: 'different', richTextDocument: {
      version: 1, text: 'A', fontResources: command.payload.richTextDocument.fontResources,
      defaultCharacterStyle: style,
    } } }), /plain-text projection/);
});

test('page rotations are typed, deterministic quarter-turn commands', () => {
  const command = createPdfCommand({
    commandId: 'rotate-page-1',
    type: CommandType.PAGE_ROTATE,
    targetId: 'page-1',
    payload: { rotation: 1, pageIndex: 0 },
  });
  assert.equal(
    canonicalSerialize(command),
    '{"commandId":"rotate-page-1","payload":{"pageIndex":0,"rotation":1},"targetId":"page-1","type":"page.rotate"}',
  );
  assert.throws(() => createPdfCommand({
    commandId: 'invalid-rotation',
    type: CommandType.PAGE_ROTATE,
    targetId: 'page-1',
    payload: { pageIndex: 0, rotation: 90 },
  }), /0\.\.3 quarter rotation/u);
});

test('native page-topology commands use stable page IDs and bounded payloads', () => {
  const hash = 'a'.repeat(64);
  assert.equal(createPdfCommand({ commandId: 'move', type: CommandType.PAGE_MOVE,
    targetId: 'page-a', payload: { destinationIndex: 2 } }).payload.destinationIndex, 2);
  assert.deepEqual(createPdfCommand({ commandId: 'new', type: CommandType.PAGE_NEW,
    targetId: 'page-new', payload: { pageIndex: 1, width: 612, height: 792 } }).payload,
  { height: 792, pageIndex: 1, width: 612 });
  assert.equal(createPdfCommand({ commandId: 'delete', type: CommandType.PAGE_DELETE,
    targetId: 'page-a', payload: {} }).type, 'page.delete');
  assert.equal(createPdfCommand({ commandId: 'duplicate', type: CommandType.PAGE_DUPLICATE,
    targetId: 'page-a', payload: { pageIndex: 2, newPageId: 'page-copy' } }).payload.newPageId, 'page-copy');
  assert.deepEqual(createPdfCommand({ commandId: 'import', type: CommandType.PAGE_IMPORT,
    targetId: 'document', payload: { pageIndex: 2, resourceHash: hash,
      sourcePageIndices: [0, 2], pageIds: ['page-i1', 'page-i2'] } }).payload.pageIds,
  ['page-i1', 'page-i2']);
  assert.throws(() => createPdfCommand({ commandId: 'bad-import', type: CommandType.PAGE_IMPORT,
    targetId: 'document', payload: { pageIndex: 0, resourceHash: hash,
      sourcePageIndices: [0], pageIds: [] } }), /Page import commands/u);
});

test('native object ordering commands require explicit finite page geometry and lineage', () => {
  const reorder = createPdfCommand({
    commandId: 'reorder-object-1',
    type: CommandType.OBJECT_REORDER,
    targetId: 'object-1',
    payload: { pageIndex: 0, destinationIndex: 3 },
  });
  assert.deepEqual(reorder.payload, { destinationIndex: 3, pageIndex: 0 });
  assert.throws(() => createPdfCommand({
    commandId: 'reorder-object-invalid',
    type: CommandType.OBJECT_REORDER,
    targetId: 'object-1',
    payload: { pageIndex: 0, destinationIndex: 1.5 },
  }), /non-negative page and destination indexes/u);

  const duplicate = createPdfCommand({
    commandId: 'duplicate-object-1',
    type: CommandType.OBJECT_DUPLICATE,
    targetId: 'object-1',
    payload: { pageIndex: 0, newStableId: 'object-copy-1', dx: 16, dy: -16 },
  });
  assert.deepEqual(duplicate.payload, {
    dx: 16,
    dy: -16,
    newStableId: 'object-copy-1',
    pageIndex: 0,
  });
  assert.throws(() => createPdfCommand({
    commandId: 'duplicate-object-invalid',
    type: CommandType.OBJECT_DUPLICATE,
    targetId: 'object-1',
    payload: { pageIndex: 0, newStableId: '', dx: 16, dy: -16 },
  }), /page index, a new Stable ID, and finite offsets/u);
});

test('journal persists pending before commit and makes duplicate ack idempotent', () => {
  const tx = transaction();
  const pending = appendPendingTransaction(createCommandJournal('session-1'), tx);
  assert.equal(pending.entries[0].status, JournalStatus.PENDING);
  const committed = commitTransaction(pending, tx.transactionId, 1, 'effect-1');
  const duplicate = commitTransaction(committed, tx.transactionId, 1, 'effect-1');
  assert.equal(duplicate.entries[0].status, JournalStatus.COMMITTED);
  assert.deepEqual(committedTransactions(duplicate), [tx]);
});

test('native paste is snapshot-addressed, immutable and rejects singular transforms', () => {
  const payload = { resourceHash: 'a'.repeat(64), sourceStableId: 'copied-object', pageIndex: 1,
    transform: [0, 1, -1, 0, 420, 16] };
  const command = createPdfCommand({ commandId: 'paste-1', type: CommandType.OBJECT_PASTE,
    targetId: 'pasted-object', payload });
  payload.transform[4] = 99;
  assert.equal(command.payload.transform[4], 420);
  for (const invalid of [
    { resourceHash: '' }, { sourceStableId: '' }, { pageIndex: -1 },
    { sourceText: {} }, { sourceText: 'x'.repeat(100001) },
    { transform: [1, 0, 1, 0, 0, 0] }, { transform: [1, 0, 0, 1, NaN, 0] },
  ]) assert.throws(() => createPdfCommand({ commandId: 'invalid-paste', type: CommandType.OBJECT_PASTE,
    targetId: 'pasted-object', payload: { ...payload, ...invalid } }), TypeError);
});

test('OCR insertion requires bounded words and an immutable font resource', () => {
  const payload = { pageIndex: 1, pageId: 'page-2', language: 'deu',
    fontResourceHash: 'b'.repeat(64),
    words: [{ text: 'Übergröße', basis: { origin: [12.5, 18], baseline: [96, 18], ascent: [12.5, 32] } }] };
  const command = createPdfCommand({ commandId: 'ocr-page-2', type: CommandType.OCR_INSERT,
    targetId: 'ocr-layer-page-2', payload });
  payload.words[0].text = 'mutated';
  assert.equal(command.payload.words[0].text, 'Übergröße');
  for (const invalid of [
    { pageIndex: -1 }, { fontResourceHash: 'not-a-hash' }, { words: [] },
    { words: [{ text: '', basis: { origin: [1, 1], baseline: [2, 1], ascent: [1, 2] } }] },
    { words: [{ text: 'bad', basis: { origin: [1, 1], baseline: [2, 1], ascent: [3, 1] } }] },
  ]) assert.throws(() => createPdfCommand({ commandId: 'invalid-ocr', type: CommandType.OCR_INSERT,
    targetId: 'ocr-layer', payload: { ...payload, ...invalid } }), TypeError);
});

test('journal rejects conflicting duplicate acknowledgements', () => {
  const tx = transaction();
  const committed = commitTransaction(
    appendPendingTransaction(createCommandJournal('session-1'), tx),
    tx.transactionId,
    1,
    'effect-1',
  );
  assert.throws(
    () => commitTransaction(committed, tx.transactionId, 2, 'effect-2'),
    /Conflicting duplicate commit/,
  );
});

test('committed transactions cannot become rejected', () => {
  const tx = transaction();
  const committed = commitTransaction(
    appendPendingTransaction(createCommandJournal('session-1'), tx),
    tx.transactionId,
    1,
    'effect-1',
  );
  assert.throws(
    () => rejectTransaction(committed, tx.transactionId, { code: 'late', message: 'Too late.' }),
    /cannot be rejected/,
  );
});
