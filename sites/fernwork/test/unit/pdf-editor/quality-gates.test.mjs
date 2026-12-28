import test from 'node:test';
import assert from 'node:assert/strict';
import { uhr } from '../../../../../packages/test-tempo/tempo.mjs';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';

test('1,000 serial edits remain typed commands without document byte or JSON snapshots', async () => {
  let persisted = null;
  const store = {
    async load() {
      return persisted;
    },
    async save(_key, state) {
      persisted = state;
      return state;
    },
  };
  const engine = {
    sessionId: 'quality-session',
    revision: 0,
    async applyTransaction(transaction) {
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `quality-${this.revision}`,
        dirtyPages: ['page-quality'],
        effects: [],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([this.revision % 256]), bindings: [] };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'quality-document',
    checkpointEvery: 0,
  });
  const commitTime = uhr(); // own computing time: a full machine does not add to it
  for (let index = 0; index < 1_000; index += 1) {
    await kernel.execute({
      commands: [createPdfCommand({
        commandId: `quality-command-${index}`,
        type: CommandType.OBJECT_TRANSFORM,
        targetId: 'stable-object-quality',
        payload: { matrix: [1, 0, 0, 1, index, index % 17] },
      })],
      inverseCommands: [createPdfCommand({
        commandId: `quality-inverse-${index}`,
        type: CommandType.OBJECT_TRANSFORM,
        targetId: 'stable-object-quality',
        payload: { matrix: [1, 0, 0, 1, Math.max(0, index - 1), (index - 1) % 17] },
      })],
    });
  }
  const elapsedMs = commitTime();
  assert.equal(engine.revision, 1_000);
  assert.equal(kernel.entries.length, 1_000);
  assert.equal(persisted.entries.length, 1_000);
  assert.equal('documentBytes' in persisted, false);
  assert.equal('documentSnapshot' in persisted, false);
  assert.ok(elapsedMs < 15_000, `1,000 command commits took ${elapsedMs.toFixed(1)}ms of computing`);

  const historyTime = uhr();
  for (let index = 0; index < 1_000; index += 1) {
    assert.ok(await kernel.undo(), `Undo ${index + 1} was unavailable`);
  }
  assert.equal(kernel.canUndo, false);
  assert.equal(kernel.canRedo, true);
  for (let index = 0; index < 1_000; index += 1) {
    assert.ok(await kernel.redo(), `Redo ${index + 1} was unavailable`);
  }
  const historyElapsedMs = historyTime();
  assert.equal(engine.revision, 3_000);
  assert.equal(kernel.canUndo, true);
  assert.equal(kernel.canRedo, false);
  assert.equal('documentBytes' in persisted, false);
  assert.equal('documentSnapshot' in persisted, false);
  assert.ok(
    historyElapsedMs < 30_000,
    `1,000 undo + 1,000 redo transactions took ${historyElapsedMs.toFixed(1)}ms of computing`,
  );
});

test('checkpoint recovery skips checkpointed commands and replays only the tail', async () => {
  const records = {
    checkpointRevision: 2,
    checkpointBytes: new Uint8Array([37, 80, 68, 70]),
    checkpointBindings: [{ stableId: 'stable-text', pageIndex: 0 }],
    resources: [],
    entries: [1, 2, 3].map(revision => ({
      label: `Edit ${revision}`,
      transactionId: `old-${revision}`,
      createdAt: revision,
      commands: [createPdfCommand({
        commandId: `old-command-${revision}`,
        type: CommandType.TEXT_REPLACE,
        targetId: 'stable-text',
        payload: { text: `revision-${revision}` },
      })],
      inverseCommands: [createPdfCommand({
        commandId: `old-inverse-${revision}`,
        type: CommandType.TEXT_REPLACE,
        targetId: 'stable-text',
        payload: { text: `revision-${revision - 1}` },
      })],
      resourceHashes: [],
      status: 'committed',
      committedRevision: revision,
      effectDigest: `old-effect-${revision}`,
    })),
  };
  const applied = [];
  const engine = {
    sessionId: 'checkpoint-session',
    revision: 0,
    async applyTransaction(transaction) {
      applied.push(transaction.commands[0].payload.text);
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `new-effect-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([1]), bindings: [] };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store: {
      async load() { return records; },
      async save(_key, state) { return state; },
    },
    documentKey: 'checkpoint-doc',
    checkpointEvery: 0,
  });
  const recovery = await kernel.recover({ fromCheckpointRevision: 2 });
  assert.deepEqual(applied, ['revision-3']);
  assert.equal(recovery.checkpointedTransactions, 2);
  assert.equal(recovery.recoveredTransactions, 1);
  assert.equal(kernel.canUndo, true);
});

test('checkpoint history keeps the origin and two newest revisions inside a byte budget', async () => {
  const store = new MemoryCommandJournalStore({
    checkpointByteLimit: 12,
    checkpointCount: 3,
  });
  for (let revision = 1; revision <= 5; revision += 1) {
    await store.save('bounded-draft', {
      checkpointRevision: revision,
      checkpointBytes: new Uint8Array([revision, revision, revision, revision]),
      checkpointBindings: [{ stableId: `object-${revision}` }],
      resources: [],
      entries: [],
    });
  }
  const record = await store.load('bounded-draft');
  assert.deepEqual(record.checkpointRing.map(entry => entry.revision), [1, 4, 5]);
  assert.equal(record.checkpointRingBytes, 12);
  assert.equal(record.checkpointRevision, 5);
  assert.deepEqual([...record.checkpointBytes], [5, 5, 5, 5]);
});

test('default checkpoint retention keeps only the newest durable recovery point', async () => {
  const store = new MemoryCommandJournalStore();
  for (let revision = 1; revision <= 3; revision += 1) {
    await store.save('single-checkpoint-draft', {
      checkpointRevision: revision,
      checkpointBytes: new Uint8Array([revision, revision]),
      checkpointBindings: [{ stableId: `object-${revision}` }],
      resources: [],
      entries: [],
    });
  }
  const record = await store.load('single-checkpoint-draft');
  assert.deepEqual(record.checkpointRing.map(entry => entry.revision), [3]);
  assert.equal(record.checkpointRevision, 3);
  assert.deepEqual([...record.checkpointBytes], [3, 3]);
});

test('recovery storage rejects resources and checkpoints over explicit byte limits', async () => {
  const store = new MemoryCommandJournalStore({
    checkpointByteLimit: 4,
    resourceByteLimit: 4,
  });
  await assert.rejects(
    store.save('too-large-checkpoint', {
      checkpointRevision: 1,
      checkpointBytes: new Uint8Array(5),
      resources: [],
      entries: [],
    }),
    error => error?.name === 'QuotaExceededError',
  );
  await assert.rejects(
    store.save('too-large-resource', {
      checkpointRevision: 0,
      checkpointBytes: null,
      resources: [{ hash: 'a', bytes: new Uint8Array(5) }],
      entries: [],
    }),
    error => error?.name === 'QuotaExceededError',
  );
});

test('checkpoint quota failure degrades recovery without rejecting an acknowledged edit', async () => {
  const store = new MemoryCommandJournalStore({ checkpointByteLimit: 2 });
  const recoveryStates = [];
  const engine = {
    sessionId: 'checkpoint-quota-session',
    revision: 0,
    async applyTransaction(transaction) {
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `digest-${this.revision}`,
        dirtyPages: ['page-1'],
        effects: [],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array(3), bindings: [] };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'checkpoint-quota',
    checkpointEvery: 1,
    onRecoveryState: state => recoveryStates.push(state),
  });
  const command = createPdfCommand({
    commandId: 'quota-command',
    type: CommandType.OBJECT_TRANSFORM,
    targetId: 'object-1',
    payload: { bounds: { left: 0, bottom: 0, right: 10, top: 10 } },
  });
  const result = await kernel.execute({ commands: [command] });
  assert.equal(result.committedRevision, 1);
  assert.equal(kernel.entries[0].status, 'committed');
  // The periodic checkpoint runs after the commit (periodic-checkpoint-holds-its-commit).
  await kernel.idle();
  assert.equal(kernel.recoveryState.durable, false);
  assert.equal(recoveryStates.at(-1).durable, false);
});
