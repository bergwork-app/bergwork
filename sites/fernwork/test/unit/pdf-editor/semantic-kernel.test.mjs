import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel, withoutCommandsOnDeleted } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { turns, until } from '../../support/turns.mjs';

function textCommand(id, text) {
  return createPdfCommand({
    commandId: id,
    type: CommandType.TEXT_REPLACE,
    targetId: 'stable-text-1',
    payload: { text },
  });
}

test('missing uploaded font dependencies reject before any forward PDF transaction', async () => {
  for (const [index, payload] of [
    { fontResourceHash: 'a'.repeat(64) },
    { fontResourceHashes: ['b'.repeat(64)] },
  ].entries()) {
    for (const inverse of [false, true]) {
      let writes = 0;
      const engine = { sessionId: `missing-upload-${index}-${inverse}`, revision: 0,
        async applyTransaction() { writes++; throw new Error('must not write'); } };
      const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(),
        documentKey: engine.sessionId, checkpointEvery: 0 });
      const withUpload = createPdfCommand({ commandId: 'upload', type: CommandType.TEXT_REPLACE,
        targetId: 'stable-text-1', payload: { text: 'after', ...payload } });
      await assert.rejects(kernel.execute({
        commands: [inverse ? textCommand('forward', 'after') : withUpload],
        inverseCommands: [inverse ? withUpload : textCommand('inverse', 'before')],
      }), /PDF transaction resource is unavailable/);
      assert.equal(writes, 0);
      assert.equal(engine.revision, 0);
    }
  }
});

test('clipboard resources own their bytes and do not mutate or detach the journal resource', async () => {
  const store = new MemoryCommandJournalStore();
  const received = [];
  const engine = { sessionId: 'clipboard-source', revision: 0,
    async putResource(resource) { received.push(resource); } };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'clipboard-source', checkpointEvery: 0 });
  const resource = { hash: 'a'.repeat(64), kind: 'font', family: 'Test', format: 'ttf', bytes: new Uint8Array([1, 2, 3]) };
  await kernel.registerResource(resource);
  const copy = await kernel.copyResource(resource.hash);
  copy.bytes[0] = 99;
  assert.deepEqual((await kernel.copyResource(resource.hash)).bytes, new Uint8Array([1, 2, 3]));
  assert.equal(received[0].bytes[0], 1);
  assert.equal(engine.revision, 0);
  await assert.rejects(kernel.copyResource('missing'), /clipboard resource is unavailable/);
});

test('semantic kernel persists pending intent before mutation and records effect digest', async () => {
  const store = new MemoryCommandJournalStore();
  const observed = [];
  const engine = {
    sessionId: 'session-1',
    revision: 0,
    async applyTransaction(transaction) {
      observed.push(await store.load('doc-1'));
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `effect-${transaction.transactionId}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([1, 2, 3]) };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-1',
    checkpointEvery: 0,
  });

  const result = await kernel.execute({
    transactionId: 'tx-1',
    commands: [textCommand('command-1', 'after')],
    inverseCommands: [textCommand('inverse-1', 'before')],
  });

  assert.equal(observed[0].entries[0].status, 'pending');
  assert.equal(result.committedRevision, 1);
  const saved = await store.load('doc-1');
  assert.equal(saved.entries[0].status, 'committed');
  assert.equal(saved.entries[0].effectDigest, 'effect-tx-1');
});

test('confirmed UI finalization preserves the durable optimistic crash phase', async () => {
  const store = new MemoryCommandJournalStore();
  const observed = [];
  const optimistic = {
    before: { textEdits: { a: { x: 10 } } },
    after: { textEdits: { a: { x: 20, pendingRotationDegrees: 30 } } },
    baseUiRevision: 0,
  };
  const confirmed = {
    before: optimistic.before,
    after: { textEdits: { a: { x: 18, orientationDegrees: 30 } } },
    baseUiRevision: 0,
  };
  const engine = {
    sessionId: 'session-confirmed-ui',
    revision: 0,
    async applyTransaction() {
      observed.push(await store.load('doc-confirmed-ui'));
      this.revision += 1;
      return { committedRevision: 1, effectDigest: 'confirmed-effect', dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc-confirmed-ui', checkpointEvery: 0 });
  await kernel.execute({
    commands: [textCommand('confirmed-command', 'after')],
    inverseCommands: [textCommand('confirmed-inverse', 'before')],
    uiTransition: optimistic,
    finalizeUiTransition: (_result, pendingTransition) => {
      assert.deepEqual(pendingTransition, optimistic);
      return confirmed;
    },
  });
  assert.equal(observed[0].entries[0].status, 'pending');
  assert.deepEqual(observed[0].entries[0].uiTransition, optimistic);
  const durable = await store.load('doc-confirmed-ui');
  assert.equal(durable.entries[0].status, 'committed');
  assert.deepEqual(durable.entries[0].uiTransition, {
    ...confirmed,
    optimisticAfter: optimistic.after,
  });
});

test('a finalizer cannot mutate the durable pending transition in place', async () => {
  const store = new MemoryCommandJournalStore();
  const engine = {
    sessionId: 'session-detached-finalizer',
    revision: 0,
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: 'detached-effect', dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const optimistic = {
    before: { textEdits: { a: { x: 10 } } },
    after: { textEdits: { a: { x: 20 } } },
    baseUiRevision: 0,
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-detached-finalizer',
    checkpointEvery: 0,
  });
  const result = await kernel.execute({
    commands: [textCommand('detached-command', 'after')],
    inverseCommands: [textCommand('detached-inverse', 'before')],
    uiTransition: optimistic,
    finalizeUiTransition: (_result, detached) => {
      detached.before.textEdits.a.x = 999;
      return detached;
    },
  });
  assert.equal(result.uiTransitionFinalizationError.code, 'ui-transition-finalization-failed');
  const durable = await store.load('doc-detached-finalizer');
  assert.deepEqual(durable.entries[0].uiTransition, optimistic);
});

test('a UI finalizer failure commits native state, never rejects the edit, and keeps editing, Undo and Redo (XC-1)', async () => {
  const store = new MemoryCommandJournalStore();
  const recoveryStates = [];
  let applied = 0;
  const engine = {
    sessionId: 'session-finalizer-failure',
    revision: 0,
    async applyTransaction() {
      applied += 1;
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([this.revision]) }; },
  };
  const transition = {
    before: { textEdits: {} },
    after: { textEdits: { a: { text: 'optimistic' } } },
    baseUiRevision: 0,
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-finalizer-failure',
    checkpointEvery: 0,
    onRecoveryState: state => recoveryStates.push(state),
  });
  const result = await kernel.execute({
    commands: [textCommand('failure-command', 'after')],
    inverseCommands: [textCommand('failure-inverse', 'before')],
    uiTransition: transition,
    finalizeUiTransition: () => { throw new Error('injected finalizer failure'); },
  });
  assert.equal(result.committedRevision, 1);
  assert.equal(result.uiTransitionFinalizationError.code, 'ui-transition-finalization-failed');
  assert.equal(applied, 1);
  const durable = await store.load('doc-finalizer-failure');
  assert.equal(durable.entries[0].status, 'committed');
  assert.deepEqual(durable.entries[0].uiTransition, transition);
  assert.equal(
    durable.entries[0].uiTransitionFinalizationError.code,
    'ui-transition-finalization-failed',
  );
  assert.equal(recoveryStates.some(state => state.editingBlocked), false);
  assert.equal(kernel.recoveryState.editingBlocked, false);
  assert.equal(kernel.canUndo, true);
  const undone = await kernel.undo();
  assert.equal(undone.committedRevision, 2);
  assert.equal(kernel.canRedo, true);
  const redone = await kernel.redo();
  assert.equal(redone.committedRevision, 3);
  const next = await kernel.execute({ commands: [textCommand('next-command', 'next')] });
  assert.equal(next.committedRevision, 4);
  assert.equal(applied, 4);

  const recoveredStates = [];
  const recoveredEngine = {
    sessionId: 'session-finalizer-failure-recovered',
    revision: 0,
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: 'recovered-effect', dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([this.revision]) }; },
  };
  const recoveredKernel = new PdfSemanticKernel({
    engine: recoveredEngine,
    store,
    documentKey: 'doc-finalizer-failure',
    checkpointEvery: 0,
    onRecoveryState: state => recoveredStates.push(state),
  });
  const recovery = await recoveredKernel.recover();
  // The edit, its Undo and Redo, and the next edit; the three history steps carry the optimistic transition.
  assert.equal(recovery.recoveredTransactions, 4);
  assert.equal(recovery.uiTransitions.length, 3);
  assert.deepEqual(recovery.uiTransitions[0].uiTransition, transition);
  assert.equal(recoveredStates.some(state => state.editingBlocked), false);
  assert.equal(recoveredKernel.recoveryState.editingBlocked, false);
  const recoveredNext = await recoveredKernel.execute({ commands: [textCommand('recovered-command', 'next')] });
  assert.ok(recoveredNext.committedRevision > 0);
});

test('a finalizer failure cannot become a rejected retry when committed persistence also fails', async () => {
  const backing = new MemoryCommandJournalStore();
  let saveCount = 0;
  const store = {
    load: key => backing.load(key),
    loadResource: (key, hash) => backing.loadResource(key, hash),
    async save(key, value) {
      saveCount += 1;
      if (saveCount === 2) throw new Error('injected committed-record failure');
      return backing.save(key, value);
    },
  };
  let applied = 0;
  const engine = {
    sessionId: 'session-finalizer-persist-failure',
    revision: 0,
    async applyTransaction() {
      applied += 1;
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: 'persist-failure-effect', dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-finalizer-persist-failure',
    checkpointEvery: 0,
  });
  const result = await kernel.execute({
    commands: [textCommand('persist-failure-command', 'after')],
    inverseCommands: [textCommand('persist-failure-inverse', 'before')],
    uiTransition: {
      before: { textEdits: {} },
      after: { textEdits: { a: { text: 'optimistic' } } },
      baseUiRevision: 0,
    },
    finalizeUiTransition: () => { throw new Error('injected finalizer failure'); },
  });
  assert.equal(result.committedRevision, 1);
  assert.equal(result.uiTransitionFinalizationError.code, 'ui-transition-finalization-failed');
  assert.equal(applied, 1);
  assert.equal((await backing.load('doc-finalizer-persist-failure')).entries[0].status, 'pending');
  await assert.rejects(
    kernel.execute({ commands: [textCommand('never-retried-command', 'again')] }),
    error => error?.code === 'ui-transition-finalization-failed',
  );
  assert.equal(applied, 1);
});

test('a queued successor still commits when the in-flight edit fails UI finalization (XC-1)', async () => {
  const store = new MemoryCommandJournalStore();
  const applied = [];
  let signalStarted;
  let releaseNative;
  const started = new Promise(resolve => { signalStarted = resolve; });
  const nativeGate = new Promise(resolve => { releaseNative = resolve; });
  const engine = {
    sessionId: 'session-queued-finalizer-failure',
    revision: 0,
    async applyTransaction(transaction) {
      applied.push(transaction.transactionId);
      if (applied.length === 1) {
        signalStarted();
        await nativeGate;
      }
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `queued-effect-${this.revision}`,
        dirtyPages: [],
      };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-queued-finalizer-failure',
    checkpointEvery: 0,
  });
  const first = kernel.execute({
    transactionId: 'queued-first',
    commands: [textCommand('queued-first-command', 'first')],
    uiTransition: {
      before: { textEdits: {} },
      after: { textEdits: { a: { text: 'first' } } },
      baseUiRevision: 0,
    },
    finalizeUiTransition: () => { throw new Error('injected finalizer failure'); },
  });
  await started;
  const second = kernel.execute({
    transactionId: 'queued-second',
    commands: [textCommand('queued-second-command', 'second')],
  });
  releaseNative();
  const firstResult = await first;
  const secondResult = await second;

  assert.equal(firstResult.committedRevision, 1);
  assert.equal(firstResult.uiTransitionFinalizationError.code, 'ui-transition-finalization-failed');
  assert.equal(secondResult.committedRevision, 2);
  assert.deepEqual(applied, ['queued-first', 'queued-second']);
  const durable = await store.load('doc-queued-finalizer-failure');
  assert.equal(durable.entries.length, 2);
  assert.deepEqual(durable.entries.map(entry => entry.status), ['committed', 'committed']);
});

test('snapshot release failure cannot reject a native commit with a failed UI finalizer', async () => {
  const store = new MemoryCommandJournalStore();
  const snapshotHash = 'f'.repeat(64);
  let releaseCalls = 0;
  const engine = {
    sessionId: 'session-finalizer-release-failure',
    revision: 0,
    async putResource() { return { hash: snapshotHash }; },
    async releaseResource() {
      releaseCalls += 1;
      throw new Error('injected release failure');
    },
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: 'release-effect', dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-finalizer-release-failure',
    checkpointEvery: 0,
  });
  await kernel.registerResource({
    hash: snapshotHash,
    kind: 'pdf-snapshot',
    bytes: new Uint8Array([1]),
  });
  // The snapshot is the forward command's (a snapshot the inverse needs stays for the Undo): released after the commit.
  const result = await kernel.execute({
    commands: [createPdfCommand({
      commandId: 'release-failure-snapshot-command',
      type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      targetId: 'document',
      payload: { resourceHash: snapshotHash },
    })],
    inverseCommands: [textCommand('release-failure-inverse', 'before')],
    uiTransition: {
      before: { textEdits: {} },
      after: { textEdits: { a: { text: 'after' } } },
      baseUiRevision: 0,
    },
    finalizeUiTransition: () => { throw new Error('injected finalizer failure'); },
  });

  assert.equal(result.committedRevision, 1);
  assert.equal(result.uiTransitionFinalizationError.code, 'ui-transition-finalization-failed');
  assert.equal(releaseCalls, 1);
  assert.equal((await store.load('doc-finalizer-release-failure')).entries[0].status, 'committed');
});

test('checkpointing retains a finalization failure marker across reload', async () => {
  const store = new MemoryCommandJournalStore();
  const engine = {
    sessionId: 'session-checkpoint-finalizer-failure',
    revision: 0,
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: 'checkpoint-effect', dirtyPages: [] };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([this.revision]) };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-checkpoint-finalizer-failure',
    checkpointEvery: 0,
  });
  await kernel.execute({
    commands: [textCommand('checkpoint-failure-command', 'after')],
    uiTransition: {
      before: { textEdits: {} },
      after: { textEdits: { a: { text: 'after' } } },
      baseUiRevision: 0,
    },
    finalizeUiTransition: () => { throw new Error('injected finalizer failure'); },
  });
  await kernel.checkpoint();
  const durable = await store.load('doc-checkpoint-finalizer-failure');
  assert.equal(durable.checkpointRevision, 1);
  assert.equal(
    durable.entries[0].uiTransitionFinalizationError.code,
    'ui-transition-finalization-failed',
  );

  const recoveredEngine = {
    sessionId: 'session-checkpoint-finalizer-failure-recovered',
    revision: durable.checkpointRevision,
    async applyTransaction() { throw new Error('checkpointed history must not replay'); },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([this.revision]) }; },
  };
  const recoveredKernel = new PdfSemanticKernel({
    engine: recoveredEngine,
    store,
    documentKey: 'doc-checkpoint-finalizer-failure',
    checkpointEvery: 0,
  });
  const recovery = await recoveredKernel.recover({
    fromCheckpointRevision: durable.checkpointRevision,
  });
  assert.equal(recovery.checkpointedTransactions, 1);
  assert.equal(recoveredKernel.recoveryState.editingBlocked, false);
});

test('undo and redo are compensating transactions instead of snapshots', async () => {
  const applied = [];
  const engine = {
    sessionId: 'session-undo',
    revision: 0,
    async applyTransaction(transaction) {
      applied.push(transaction.commands.map(command => command.payload.text));
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `effect-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([this.revision]) };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store: new MemoryCommandJournalStore(),
    documentKey: 'doc-undo',
    checkpointEvery: 0,
  });
  await kernel.execute({
    commands: [textCommand('command-forward', 'after')],
    inverseCommands: [textCommand('command-inverse', 'before')],
  });
  await kernel.undo();
  await kernel.redo();

  assert.deepEqual(applied, [['after'], ['before'], ['after']]);
  assert.equal(engine.revision, 3);
  assert.equal(kernel.canUndo, true);
  assert.equal(kernel.canRedo, false);
});

test('durable UI transitions follow edit, Undo, Redo, and recovery revisions', async () => {
  const store = new MemoryCommandJournalStore();
  const makeEngine = sessionId => ({
    sessionId,
    revision: 0,
    async applyTransaction(transaction) {
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `${sessionId}-${this.revision}`,
        dirtyPages: [],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([this.revision]) };
    },
  });
  const original = { textEdits: {} };
  const edited = { textEdits: { a: { text: 'edited' } } };
  const moved = { textEdits: { a: { text: 'edited', x: 72 } } };
  const kernel = new PdfSemanticKernel({
    engine: makeEngine('ui-before'),
    store,
    documentKey: 'doc-ui-transitions',
    checkpointEvery: 0,
  });
  await kernel.execute({
    commands: [textCommand('ui-forward-1', 'edited')],
    inverseCommands: [textCommand('ui-inverse-1', 'original')],
    uiTransition: { before: original, after: edited, baseUiRevision: 0 },
  });
  await kernel.execute({
    commands: [textCommand('ui-forward-2', 'moved')],
    inverseCommands: [textCommand('ui-inverse-2', 'edited')],
    uiTransition: { before: edited, after: moved, baseUiRevision: 1 },
  });
  const explicitUndo = { before: moved, after: edited, baseUiRevision: 2 };
  await kernel.undo({ uiTransition: explicitUndo });
  const explicitRedo = { before: edited, after: moved, baseUiRevision: 3 };
  await kernel.redo({ uiTransition: explicitRedo });

  const durable = await store.load('doc-ui-transitions');
  assert.deepEqual(durable.entries.map(entry => entry.uiTransition), [
    { before: original, after: edited, baseUiRevision: 0 },
    { before: edited, after: moved, baseUiRevision: 1 },
    explicitUndo,
    explicitRedo,
  ]);

  const recovered = new PdfSemanticKernel({
    engine: makeEngine('ui-after'),
    store,
    documentKey: 'doc-ui-transitions',
    checkpointEvery: 0,
  });
  const recovery = await recovered.recover();
  assert.deepEqual(recovery.uiTransitions.map(item => ({
    committedRevision: item.committedRevision,
    historyMode: item.historyMode,
    uiTransition: item.uiTransition,
  })), [
    { committedRevision: 1, historyMode: 'edit', uiTransition: { before: original, after: edited, baseUiRevision: 0 } },
    { committedRevision: 2, historyMode: 'edit', uiTransition: { before: edited, after: moved, baseUiRevision: 1 } },
    { committedRevision: 3, historyMode: 'undo', uiTransition: explicitUndo },
    { committedRevision: 4, historyMode: 'redo', uiTransition: explicitRedo },
  ]);
  assert.equal(recovered.canUndo, true);
  assert.equal(recovered.canRedo, false);
});

test('recovery returns pending and rejected UI transitions even without committed edits', async () => {
  const store = new MemoryCommandJournalStore();
  const transition = status => ({
    before: { textEdits: { a: { text: 'before' } } },
    after: { textEdits: { a: { text: `${status}-after` } } },
    baseUiRevision: 0,
  });
  await store.save('doc-discarded-ui', {
    entries: ['pending', 'rejected'].map((status, index) => ({
      label: `${status} edit`,
      transactionId: `${status}-transaction`,
      baseRevision: 0,
      createdAt: index + 1,
      commands: [textCommand(`${status}-command`, `${status}-after`)],
      inverseCommands: [textCommand(`${status}-inverse`, 'before')],
      resourceHashes: [],
      status,
      committedRevision: null,
      effectDigest: null,
      rejection: status === 'rejected'
        ? { code: 'unsupported-operation', message: 'Rejected for test.' }
        : null,
      historyMode: 'edit',
      historyLabel: `${status} edit`,
      uiTransition: transition(status),
    })),
    checkpointRevision: 0,
    checkpointBytes: null,
    checkpointBindings: [],
    resources: [],
  });
  const engine = {
    sessionId: 'discarded-ui-recovery',
    revision: 0,
    async applyTransaction() {
      throw new Error('A discarded transaction must not be replayed.');
    },
    async checkpoint() { return { revision: 0, bytes: new Uint8Array([0]) }; },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'doc-discarded-ui',
    checkpointEvery: 0,
  });

  const recovery = await kernel.recover();
  assert.equal(recovery.recoveredTransactions, 0);
  assert.equal(recovery.revision, 0);
  assert.deepEqual(recovery.uiTransitions, [
    {
      status: 'pending',
      journalIndex: 0,
      historyMode: 'edit',
      uiTransition: transition('pending'),
    },
    {
      status: 'rejected',
      journalIndex: 1,
      historyMode: 'edit',
      uiTransition: transition('rejected'),
    },
  ]);
});

test('only the committed retry owns the optimistic text edit, including in an old checkpointed journal', async () => {
  const before = { textEdits: {} };
  const after = { textEdits: { line: { text: 'Mühlenstraße 27' } } };
  const confirmed = { textEdits: { line: { ...after.textEdits.line, fontSize: 12 } } };
  const rejected = {
    status: 'rejected', baseRevision: 0, uiTransition: { before, after },
    commands: [textCommand('try', after.textEdits.line.text)],
  };
  const entries = [
    { ...rejected, uiTransition: { before, after: { textEdits: { line: { text: 'Other' } } } } },
    rejected,
    { ...rejected, status: 'committed', committedRevision: 1, commands: [textCommand('retry', after.textEdits.line.text)],
      uiTransition: { before, optimisticAfter: after, after: confirmed } },
    { ...rejected, baseRevision: 1 },
  ];
  for (const revision of [0, 1]) {
    const engine = { sessionId: 'retry', revision, async applyTransaction() { return { committedRevision: ++this.revision }; } };
    const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'invoice' });
    const record = structuredClone({ entries });
    const result = await kernel.recover({ record, fromCheckpointRevision: revision });
    assert.deepEqual(result.uiTransitions.map(item => item.journalIndex), [0, 2, 3]);
    assert.deepEqual(result.uiTransitions[1].uiTransition.after, confirmed);
    assert.deepEqual(record.entries, entries);
    assert.equal(kernel.canUndo, true);
  }
});

test('recovery replays committed typed commands into a fresh session', async () => {
  const store = new MemoryCommandJournalStore();
  const createEngine = sessionId => ({
    sessionId,
    revision: 0,
    applied: [],
    inspected: [],
    async applyTransaction(transaction) {
      this.applied.push(transaction.commands.map(command => command.payload.text));
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `${sessionId}-effect-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([this.revision]) };
    },
    async inspectPage({ pageId }) {
      this.inspected.push(pageId);
      return { pageId };
    },
  });
  const firstEngine = createEngine('session-before-crash');
  const beforeCrash = new PdfSemanticKernel({
    engine: firstEngine,
    store,
    documentKey: 'doc-recovery',
    checkpointEvery: 0,
  });
  await beforeCrash.execute({
    commands: [textCommand('before-command', 'durable')],
    inverseCommands: [textCommand('before-inverse', 'original')],
  });

  const recoveredEngine = createEngine('session-after-crash');
  const afterCrash = new PdfSemanticKernel({
    engine: recoveredEngine,
    store,
    documentKey: 'doc-recovery',
    checkpointEvery: 0,
  });
  const result = await afterCrash.recover();

  assert.equal(result.recoveredTransactions, 1);
  assert.equal(recoveredEngine.revision, 1);
  assert.deepEqual(recoveredEngine.applied, [['durable']]);
  assert.equal(afterCrash.canUndo, true);
});

test('recovery reconstructs Undo and Redo stacks from compensating transactions', async () => {
  const store = new MemoryCommandJournalStore();
  const createEngine = sessionId => ({
    sessionId,
    revision: 0,
    applied: [],
    inspected: [],
    async applyTransaction(transaction) {
      this.applied.push(transaction.commands.map(command => command.payload.text));
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `${sessionId}-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([this.revision]) };
    },
    async inspectPage({ pageId }) {
      this.inspected.push(pageId);
      return { pageId };
    },
  });
  const before = new PdfSemanticKernel({
    engine: createEngine('history-before'),
    store,
    documentKey: 'doc-history-recovery',
    checkpointEvery: 0,
  });
  await before.execute({
    label: 'First edit',
    commands: [textCommand('first-forward', 'first')],
    inverseCommands: [textCommand('first-inverse', 'original')],
  });
  await before.execute({
    label: 'Second edit',
    commands: [textCommand('second-forward', 'second')],
    inverseCommands: [textCommand('second-inverse', 'first')],
  });
  await before.undo();
  const durable = await store.load('doc-history-recovery');
  assert.deepEqual(durable.entries.map(entry => entry.historyMode), ['edit', 'edit', 'undo']);

  const recoveredEngine = createEngine('history-after');
  const after = new PdfSemanticKernel({
    engine: recoveredEngine,
    store,
    documentKey: 'doc-history-recovery',
    checkpointEvery: 0,
  });
  await after.recover();
  assert.deepEqual(recoveredEngine.applied, [['first'], ['second'], ['first']]);
  assert.deepEqual(recoveredEngine.inspected, ['page-1', 'page-1', 'page-1']);
  assert.equal(after.canUndo, true);
  assert.equal(after.canRedo, true);

  await after.redo();
  await after.undo();
  await after.undo();
  assert.deepEqual(recoveredEngine.applied.slice(3), [['second'], ['first'], ['original']]);
  assert.equal(after.canUndo, false);
  assert.equal(after.canRedo, true);
});

test('checkpoint recovery rebuilds history before replaying a post-checkpoint Undo', async () => {
  const store = new MemoryCommandJournalStore();
  const createEngine = sessionId => ({
    sessionId,
    revision: 0,
    applied: [],
    async applyTransaction(transaction) {
      this.applied.push(transaction.commands.map(command => command.payload.text));
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `${sessionId}-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return {
        revision: this.revision,
        bytes: new Uint8Array([this.revision]),
        bindings: [{ stableId: 'stable-text-1' }],
      };
    },
  });
  const before = new PdfSemanticKernel({
    engine: createEngine('checkpoint-history-before'),
    store,
    documentKey: 'doc-checkpoint-history',
    checkpointEvery: 2,
  });
  await before.execute({
    label: 'First edit',
    commands: [textCommand('checkpoint-first-forward', 'first')],
    inverseCommands: [textCommand('checkpoint-first-inverse', 'original')],
  });
  await before.execute({
    label: 'Second edit',
    commands: [textCommand('checkpoint-second-forward', 'second')],
    inverseCommands: [textCommand('checkpoint-second-inverse', 'first')],
  });
  await before.undo();
  const record = await store.load('doc-checkpoint-history');
  assert.equal(record.checkpointRevision, 2);

  // The new engine is treated as having opened checkpointBytes. Recovery
  // applies only the Undo tail, while the skipped records still reconstruct
  // the semantic stacks used by the next Redo.
  const recoveredEngine = createEngine('checkpoint-history-after');
  const after = new PdfSemanticKernel({
    engine: recoveredEngine,
    store,
    documentKey: 'doc-checkpoint-history',
    checkpointEvery: 2,
  });
  await after.recover({ fromCheckpointRevision: record.checkpointRevision });
  assert.deepEqual(recoveredEngine.applied, [['first']]);
  assert.equal(after.canUndo, true);
  assert.equal(after.canRedo, true);

  await after.redo();
  assert.deepEqual(recoveredEngine.applied, [['first'], ['second']]);
});

test('failed recovery replay never truncates the complete durable journal', async () => {
  const durableStore = new MemoryCommandJournalStore();
  const seedEngine = {
    sessionId: 'replay-seed',
    revision: 0,
    async applyTransaction(transaction) {
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `seed-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([0]) }; },
  };
  const seed = new PdfSemanticKernel({
    engine: seedEngine,
    store: durableStore,
    documentKey: 'doc-interrupted-recovery',
    checkpointEvery: 0,
  });
  for (const [index, value] of ['one', 'two', 'three'].entries()) {
    await seed.execute({
      commands: [textCommand(`forward-${index}`, value)],
      inverseCommands: [textCommand(`inverse-${index}`, index ? ['one', 'two'][index - 1] : 'original')],
    });
  }
  const durableRecord = await durableStore.load('doc-interrupted-recovery');
  let saveCalls = 0;
  const recoveryStore = {
    async load() { return durableRecord; },
    async save() {
      saveCalls += 1;
      throw new Error('Recovery must not write a replay prefix.');
    },
  };
  const replayEngine = {
    sessionId: 'replay-after',
    revision: 0,
    calls: 0,
    async applyTransaction() {
      this.calls += 1;
      if (this.calls === 2) throw new Error('Injected mid-recovery interruption.');
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `replay-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([0]) }; },
  };
  const recovered = new PdfSemanticKernel({
    engine: replayEngine,
    store: recoveryStore,
    documentKey: 'doc-interrupted-recovery',
    checkpointEvery: 0,
  });
  await assert.rejects(recovered.recover(), /mid-recovery interruption/);
  await assert.rejects(recovered.checkpointIfStale(), /awaiting recovery/);
  assert.equal(replayEngine.calls, 2);
  assert.equal(saveCalls, 0);
  assert.equal(durableRecord.entries.length, 3);
  assert.deepEqual(durableRecord.entries.map(entry => entry.status), ['committed', 'committed', 'committed']);

  const fresh = new PdfSemanticKernel({
    engine: { ...seedEngine, sessionId: 'rescue', revision: 0 },
    store: durableStore, documentKey: 'doc-interrupted-recovery', checkpointEvery: 0,
  });
  const preview = await fresh.recover({ stopBefore: recovered.interruptedReplay });
  assert.equal(preview.recoveredTransactions, 1);
  assert.equal(preview.missing.count, 2);
  assert.equal(preview.missing.firstRevision, 2);
  assert.equal(fresh.revision, 1);
  await assert.rejects(fresh.checkpointIfStale(), /awaiting recovery/);
  await assert.rejects(fresh.execute({ commands: [textCommand('premature', 'new')] }), /awaiting recovery/);
  assert.deepEqual(await durableStore.load('doc-interrupted-recovery'), durableRecord);
  await preview.acceptRecoveredVersion();
  assert.equal((await durableStore.load('doc-interrupted-recovery')).entries.length, 1);
  await fresh.execute({ commands: [textCommand('next', 'new')] });
  assert.deepEqual((await durableStore.load('doc-interrupted-recovery')).entries.map(row => row.commands[0].payload.text),
    ['one', 'new']);
});

test('a stale first binding cannot empty the journal, including after a checkpoint or a preview', async () => {
  const store = new MemoryCommandJournalStore();
  const make = revision => new PdfSemanticKernel({
    engine: {
      revision, sessionId: 'stale-first',
      async applyTransaction() {
        throw Object.assign(new Error('Command has no current Stable Binding or valid page locator.'),
          { code: 'transaction-rejected' });
      },
    },
    store, documentKey: 'stale-first',
  });
  await store.save('stale-first', { entries: [1, 2].map(n => ({
    status: 'committed', transactionId: `tx${n}`, commands: [textCommand(`cmd${n}`, String(n))],
    inverseCommands: [], committedRevision: n, baseRevision: n - 1, label: `Change ${n}`,
  })), resources: [] });
  const original = await store.load('stale-first');
  for (const fromCheckpointRevision of [0, 1]) {
    const kernel = make(fromCheckpointRevision);
    await assert.rejects(kernel.recover({ fromCheckpointRevision }), /no current Stable Binding/);
    const fresh = make(fromCheckpointRevision);
    const preview = await fresh.recover({ fromCheckpointRevision, stopBefore: kernel.interruptedReplay });
    assert.equal(preview.missing.count, 2 - fromCheckpointRevision);
    assert.equal(preview.missing.label, `Change ${fromCheckpointRevision + 1}`);
    await assert.rejects(fresh.checkpoint(), /awaiting recovery/);
    assert.deepEqual(await store.load('stale-first'), original);
  }
});

test('read-only recovery hydrates private resources and replay without journal writes', async () => {
  const hash = 'c'.repeat(64);
  const resource = {
    hash,
    kind: 'rgba8',
    width: 1,
    height: 1,
    bytes: new Uint8Array([255, 0, 0, 255]),
  };
  const store = new MemoryCommandJournalStore();
  const writableEngine = {
    sessionId: 'readonly-seed',
    revision: 0,
    async putResource() { return { hash }; },
    async applyTransaction(transaction) {
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: 'readonly-seed-effect',
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([0]) }; },
  };
  const before = new PdfSemanticKernel({
    engine: writableEngine,
    store,
    documentKey: 'doc-readonly-recovery',
    checkpointEvery: 0,
  });
  await before.registerResource(resource);
  await before.execute({
    commands: [createPdfCommand({
      commandId: 'readonly-resource-edit',
      type: CommandType.IMAGE_REPLACE,
      targetId: 'stable-image-1',
      payload: { resourceHash: hash },
    })],
  });

  let saves = 0;
  const readonlyStore = {
    async load() { return store.load('doc-readonly-recovery'); },
    async save() { saves += 1; },
  };
  const hydrated = [];
  const readonlyEngine = {
    sessionId: 'readonly-after',
    revision: 0,
    async putResource(value) { hydrated.push(value.hash); return { hash: value.hash }; },
    async applyTransaction(transaction) {
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: 'readonly-after-effect',
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([0]) }; },
  };
  const writerLease = {
    assertWritable() { throw new Error('Read-only writer lease.'); },
  };
  const after = new PdfSemanticKernel({
    engine: readonlyEngine,
    store: readonlyStore,
    documentKey: 'doc-readonly-recovery',
    checkpointEvery: 0,
    writerLease,
  });
  await after.recover();
  assert.deepEqual(hydrated, [hash]);
  assert.equal(readonlyEngine.revision, 1);
  assert.equal(saves, 0);
  await assert.rejects(after.execute({ commands: [textCommand('blocked', 'blocked')] }), /Read-only/);
});

test('an exact transaction retry coalesces after single-writer serialization', async () => {
  let calls = 0;
  const engine = {
    sessionId: 'session-dedupe',
    revision: 0,
    async applyTransaction(transaction) {
      calls += 1;
      await Promise.resolve();
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `dedupe-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([0]) };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store: new MemoryCommandJournalStore(),
    documentKey: 'doc-dedupe',
    checkpointEvery: 0,
  });
  const commands = [textCommand('dedupe-command', 'once')];
  const [first, second] = await Promise.all([
    kernel.execute({ commands, transactionId: 'same-transaction' }),
    kernel.execute({ commands, transactionId: 'same-transaction' }),
  ]);

  assert.equal(calls, 1);
  assert.equal(first.committedRevision, 1);
  assert.equal(second.committedRevision, 1);
  assert.equal(kernel.entries.length, 1);
});

test('intentional transactions with identical commands are both committed', async () => {
  let calls = 0;
  const engine = {
    sessionId: 'session-repeat',
    revision: 0,
    async applyTransaction(transaction) {
      calls += 1;
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `repeat-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([0]) };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store: new MemoryCommandJournalStore(),
    documentKey: 'doc-repeat',
    checkpointEvery: 0,
  });
  const commands = [textCommand('repeat-command', 'twice')];

  await kernel.execute({ commands, transactionId: 'repeat-1' });
  await kernel.execute({ commands, transactionId: 'repeat-2' });

  assert.equal(calls, 2);
  assert.equal(kernel.entries.length, 2);
  assert.equal(kernel.revision, 2);
});

test('a failed undo remains visible and retries the same history entry', async () => {
  let undoAttempts = 0;
  const appliedTexts = [];
  const engine = {
    sessionId: 'session-failed-undo',
    revision: 0,
    async applyTransaction(transaction) {
      const isUndo = transaction.commands.some(command => command.commandId.includes('undo'));
      if (isUndo && ++undoAttempts === 1) throw new Error('inverse rejected');
      this.revision += 1;
      appliedTexts.push(transaction.commands[0].payload.text);
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `undo-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([0]) };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store: new MemoryCommandJournalStore(),
    documentKey: 'doc-failed-undo',
    checkpointEvery: 0,
  });

  await kernel.execute({
    commands: [textCommand('forward', 'after')],
    inverseCommands: [textCommand('inverse', 'before')],
  });
  await assert.rejects(() => kernel.undo(), /inverse rejected/);

  assert.equal(kernel.canUndo, true);
  assert.equal(kernel.blockedEntry?.error?.message, 'inverse rejected');

  const retry = await kernel.undo();
  assert.equal(retry.committedRevision, 2);
  assert.equal(undoAttempts, 2);
  assert.deepEqual(appliedTexts, ['after', 'before']);
  assert.equal(kernel.canUndo, false);
  assert.equal(kernel.canRedo, true);
  assert.equal(kernel.blockedEntry, null);
});

test('binary resources are persisted by hash and restored before recovery replay', async () => {
  const store = new MemoryCommandJournalStore();
  const uploads = [];
  const createEngine = sessionId => ({
    sessionId,
    revision: 0,
    async putResource(resource) {
      uploads.push(`${sessionId}:${resource.hash}`);
      return { hash: resource.hash };
    },
    async applyTransaction(transaction) {
      assert.deepEqual(transaction.resourceHashes, ['b'.repeat(64)]);
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `resource-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([0]) };
    },
  });
  const resource = {
    hash: 'b'.repeat(64),
    kind: 'rgba8',
    width: 1,
    height: 1,
    bytes: new Uint8Array([0, 255, 0, 255]),
  };
  const first = new PdfSemanticKernel({
    engine: createEngine('resource-before'),
    store,
    documentKey: 'doc-resource',
    checkpointEvery: 0,
  });
  await first.registerResource(resource);
  await first.execute({
    commands: [createPdfCommand({
      commandId: 'replace-image',
      type: CommandType.IMAGE_REPLACE,
      targetId: 'stable-image-1',
      payload: { resourceHash: resource.hash },
    })],
  });

  const second = new PdfSemanticKernel({
    engine: createEngine('resource-after'),
    store,
    documentKey: 'doc-resource',
    checkpointEvery: 0,
  });
  await second.recover();
  assert.deepEqual(uploads, [
    `resource-before:${resource.hash}`,
    `resource-after:${resource.hash}`,
  ]);
});

test('an engine-retained checkpoint snapshot is registered without sending its bytes back', async () => {
  const store = new MemoryCommandJournalStore();
  const puts = [];
  const engine = { sessionId: 'session-retained-snapshot', revision: 0,
    async putResource(resource) { puts.push(resource.hash); return { hash: resource.hash }; } };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc-retained-snapshot', checkpointEvery: 0 });
  const retainedHash = 'c'.repeat(64);
  await kernel.registerResource({
    hash: retainedHash,
    kind: 'pdf-snapshot',
    bindings: [{ stableId: 'stable-text-1' }],
    bytes: new Uint8Array([1, 2, 3]),
    engineResidentSessionId: engine.sessionId,
  });
  assert.deepEqual(puts, []);
  // It becomes durable with the next journal write (the pending record of the edit that references it).
  assert.equal(!!(await store.load('doc-retained-snapshot'))?.resources?.some(resource => resource.hash === retainedHash),
    false);

  // A marker from another engine session is never trusted.
  const foreignHash = 'd'.repeat(64);
  await kernel.registerResource({
    hash: foreignHash,
    kind: 'pdf-snapshot',
    bytes: new Uint8Array([4]),
    engineResidentSessionId: 'an-earlier-session',
  });
  assert.deepEqual(puts, [foreignHash]);
  const saved = (await store.load('doc-retained-snapshot')).resources.find(resource => resource.hash === retainedHash);
  assert.ok(saved);
  assert.equal(Object.hasOwn(saved, 'engineResidentSessionId'), false);
  assert.deepEqual((await store.loadResource('doc-retained-snapshot', retainedHash)).bytes, new Uint8Array([1, 2, 3]));
});

test('a commit keeps the snapshot its Undo needs, and the step after releases it without waiting (PDF-F15)', async () => {
  const store = new MemoryCommandJournalStore();
  const snapshotHash = 'e'.repeat(64);
  const calls = [];
  const engine = {
    sessionId: 'session-background-release',
    revision: 0,
    async putResource(resource) { calls.push(`put:${resource.hash.slice(0, 4)}`); return { hash: resource.hash }; },
    // A release stuck behind queued renders must not hold the commit back.
    releaseResource(hash) {
      calls.push(`release:${hash.slice(0, 4)}`);
      return new Promise(() => {});
    },
    async applyTransaction(transaction) {
      calls.push(`apply:${transaction.commands[0].type}`);
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc-background-release', checkpointEvery: 0 });
  await kernel.registerResource({
    hash: snapshotHash,
    kind: 'pdf-snapshot',
    bytes: new Uint8Array([7, 7]),
    engineResidentSessionId: engine.sessionId,
  });
  let result = null;
  void kernel.execute({
    commands: [textCommand('background-release-command', 'after')],
    inverseCommands: [createPdfCommand({
      commandId: 'background-release-inverse',
      type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      targetId: 'document',
      payload: { resourceHash: snapshotHash },
    })],
  }).then(done => { result = done; });
  await until(() => result, 'a commit that does not wait for the release');
  assert.equal(result.committedRevision, 1);
  let undone = null;
  void kernel.undo().then(done => { undone = done; });
  await until(() => undone, 'an Undo that does not wait for the release');
  assert.equal(undone.committedRevision, 2);
  // The Undo finds its snapshot resident (sending a 1.6 MB snapshot back took 0.5 s of an Undo); the Undo's own
  // inverse (the Redo) needs no snapshot, so the step releases it, without waiting for the engine.
  assert.deepEqual(calls, [
    'apply:text.replace',
    'apply:document.restore-snapshot',
    `release:${snapshotHash.slice(0, 4)}`,
  ]);
});

test('pre-encoded snapshot binding records reach the engine as objects when the snapshot is re-sent', async () => {
  const store = new MemoryCommandJournalStore();
  const snapshotHash = '9'.repeat(64);
  const bindings = [{ stableId: 'stable-text-1', pageIndex: 0, locator: { objectIndex: 3 } }];
  const puts = [];
  const engine = {
    sessionId: 'session-encoded-bindings',
    revision: 0,
    async putResource(resource) { puts.push(resource); return { hash: resource.hash }; },
    async releaseResource() { return { released: true }; },
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc-encoded-bindings', checkpointEvery: 0 });
  await kernel.registerResource({
    hash: snapshotHash,
    kind: 'pdf-snapshot',
    bindingsSidecar: new TextEncoder().encode(JSON.stringify(bindings)),
    bindingsCount: bindings.length,
    bytes: new Uint8Array([5, 5]),
    engineResidentSessionId: engine.sessionId,
  });
  assert.deepEqual(puts, []);
  await kernel.execute({
    commands: [textCommand('encoded-command', 'after')],
    inverseCommands: [createPdfCommand({
      commandId: 'encoded-inverse',
      type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      targetId: 'document',
      payload: { resourceHash: snapshotHash },
    })],
  });
  // The next edit releases the snapshot (kept only for the Undo of the step before), so the second Undo re-sends it.
  await kernel.execute({ commands: [textCommand('later-command', 'later')], inverseCommands: [textCommand('later-inverse', 'after')] });
  await kernel.undo();
  await kernel.undo();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].hash, snapshotHash);
  assert.deepEqual(puts[0].bindings, bindings);
  assert.equal(Object.hasOwn(puts[0], 'bindingsSidecar'), false);
  const copy = await kernel.copyResource(snapshotHash);
  assert.deepEqual(copy.bindings, bindings);
});

// wikimedia-commons/NDL0000000_part1.pdf: two 143 MB document snapshots do not
// fit the engine session's 256 MB resource budget. A stamp (before and after
// snapshot in one transaction) is refused, but its before snapshot stayed
// resident, so the Undo of the previous edit could not send its own snapshot
// back ("Session resource byte limit exceeded").
test('snapshots a transaction does not need make room when the engine resource budget is full', async () => {
  const store = new MemoryCommandJournalStore();
  const budget = 10;
  const resident = new Map();
  const used = () => [...resident.values()].reduce((sum, bytes) => sum + bytes, 0);
  const engine = {
    sessionId: 'session-resource-budget',
    revision: 0,
    async putResource(resource) {
      if (resident.has(resource.hash)) return { hash: resource.hash, duplicate: true };
      if (used() + resource.bytes.byteLength > budget) {
        throw Object.assign(new Error('Session resource byte limit exceeded.'), {
          code: 'resource-limit', details: { reason: 'session-resource-bytes' },
        });
      }
      resident.set(resource.hash, resource.bytes.byteLength);
      return { hash: resource.hash };
    },
    async releaseResource(hash) { return { released: resident.delete(hash) }; },
    async applyTransaction(transaction) {
      for (const hash of transaction.resourceHashes) {
        if (!resident.has(hash)) throw new Error(`snapshot ${hash.slice(0, 4)} is not resident`);
      }
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc-resource-budget', checkpointEvery: 0 });
  const snapshot = (digit, fill) => ({ hash: digit.repeat(64), kind: 'pdf-snapshot', bytes: new Uint8Array(6).fill(fill) });
  const restore = (id, resource) => createPdfCommand({
    commandId: id, type: CommandType.DOCUMENT_RESTORE_SNAPSHOT, targetId: 'document',
    payload: { resourceHash: resource.hash },
  });
  // An edit with a snapshot inverse; its snapshot stays resident for the Undo.
  const beforeDelete = snapshot('1', 1);
  await kernel.registerResource(beforeDelete);
  await kernel.execute({ commands: [textCommand('delete', 'after')], inverseCommands: [restore('undelete', beforeDelete)] });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(resident.has(beforeDelete.hash), true);
  // A stamp whose two snapshots cannot both be resident is refused.
  const beforeStamp = snapshot('2', 2);
  const afterStamp = snapshot('3', 3);
  await kernel.registerResource(beforeStamp);
  await kernel.registerResource(afterStamp);
  await assert.rejects(kernel.execute({
    commands: [restore('stamp', afterStamp)], inverseCommands: [restore('unstamp', beforeStamp)],
  }), /Session resource byte limit exceeded/u);
  // The Undo of the edit still gets its snapshot back.
  const undone = await kernel.undo();
  assert.equal(undone.committedRevision, 2);
  assert.ok(used() <= budget);
});

// PDF-P3: opening reads the journal record once; recovery takes that record (null: the document has none) instead of
// reading IndexedDB a second time before the editor is usable.
test('recovery uses the record the caller already read', async () => {
  const store = new MemoryCommandJournalStore();
  let loads = 0;
  const countingStore = Object.assign(Object.create(store), { load: async key => { loads += 1; return store.load(key); } });
  const engine = { sessionId: 'fresh', revision: 0 };
  const fresh = new PdfSemanticKernel({ engine, store: countingStore, documentKey: 'fresh-doc', checkpointEvery: 0 });
  const nothing = await fresh.recover({ record: null });
  assert.equal(loads, 0);
  assert.equal(nothing.recoveredTransactions, 0);
  assert.equal(engine.revision, 0);
  const reading = new PdfSemanticKernel({ engine, store: countingStore, documentKey: 'fresh-doc', checkpointEvery: 0 });
  await reading.recover();
  assert.equal(loads, 1, 'without a record recovery reads the journal itself');
});

test('a rich-text edit owns every embedded face of its document, also when recovery starts after a checkpoint', async () => {
  // Inbox 2026-11-12 (w12-recovery): Bold, then Italic on a label, reload. The shell checkpoints before the Italic, so
  // recovery replays only the Italic, whose command requests the bold-italic face while its rich document still lists
  // the bold one (a frame keeps its face catalog). The worker requires both; a face the kernel does not hold (the
  // worker's own fallbacks) is not a transaction resource.
  const store = new MemoryCommandJournalStore();
  const [bold, boldItalic, fallback] = ['b', 'c', 'f'].map(letter => letter.repeat(64));
  const font = hash => ({ hash, kind: 'font', family: 'Liberation Sans', format: 'ttf', bytes: new Uint8Array([hash.charCodeAt(0)]) });
  const face = (resourceId, style) => ({ resourceId, kind: 'embedded', family: 'Liberation Sans', weight: '700', style });
  const italicCommand = createPdfCommand({
    commandId: 'italic', type: CommandType.TEXT_REPLACE, targetId: 'stable-text-1',
    payload: { text: 'label', fontResourceHash: boldItalic, fontResourceHashes: [boldItalic], richTextDocument: {
      version: 1, text: 'label',
      fontResources: [face(bold, 'normal'), face(boldItalic, 'italic'), { ...face(fallback, 'normal'), family: 'Noto Sans', weight: '400' }],
      defaultCharacterStyle: { ...face(boldItalic, 'italic'), fontSize: 12, color: '#000000ff' },
      runs: [{ start: 0, end: 5, style: { ...face(boldItalic, 'italic'), fontSize: 12, color: '#000000ff' } }],
    } },
  });
  const createEngine = sessionId => ({
    sessionId, revision: 0, resident: new Set(), transactions: [],
    async putResource(resource) { this.resident.add(resource.hash); return { hash: resource.hash }; },
    async releaseResource(hash) { this.resident.delete(hash); return { hash, released: true }; },
    async applyTransaction(transaction) {
      this.transactions.push(transaction.resourceHashes);
      this.revision += 1;
      return { transactionId: transaction.transactionId, committedRevision: this.revision, effectDigest: `${sessionId}-${this.revision}`, dirtyPages: ['page-1'] };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([this.revision]), bindings: [] }; },
  });
  const before = new PdfSemanticKernel({ engine: createEngine('rich-before'), store, documentKey: 'doc-rich-faces', checkpointEvery: 1 });
  await before.registerResource(font(bold));
  await before.registerResource(font(boldItalic));
  await before.execute({ label: 'Bold', commands: [textCommand('bold', 'label')], inverseCommands: [textCommand('bold-inverse', 'label')] });
  await before.execute({ label: 'Italic', commands: [italicCommand], inverseCommands: [textCommand('italic-inverse', 'label')] });
  const record = await store.load('doc-rich-faces');
  const italicEntry = record.entries.find(entry => entry.label === 'Italic');
  assert.deepEqual(italicEntry.resourceHashes, [bold, boldItalic].sort(), 'the bold face is a resource of the Italic');

  const recoveredEngine = createEngine('rich-after');
  const after = new PdfSemanticKernel({ engine: recoveredEngine, store, documentKey: 'doc-rich-faces', checkpointEvery: 1 });
  await after.recover({ fromCheckpointRevision: 1 });
  assert.deepEqual(recoveredEngine.transactions, [[bold, boldItalic].sort()]);
  assert.ok(recoveredEngine.resident.has(bold), 'the bold face reached the recovered session before the Italic');
});

test('the pending journal record waits for the view\'s pre-edit state; a failed save stops the edit before the engine', async () => {
  // PDF-A15 step 4: the view saves its pre-edit UI state beside the checkpoint; the order "UI baseline durable,
  // then pending record, then the engine" stays.
  const store = new MemoryCommandJournalStore();
  const order = [];
  const save = store.save.bind(store);
  store.save = async (key, state) => {
    order.push(`journal:${state.entries.map(entry => entry.status).join(',')}`);
    return save(key, state);
  };
  const retainedHash = 'f'.repeat(64);
  const engine = {
    sessionId: 'session-journal-gate',
    revision: 0,
    async putResource(resource) { return { hash: resource.hash }; },
    async releaseResource() {},
    async applyTransaction() {
      order.push('engine');
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
  };
  let gate = null;
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc-journal-gate', checkpointEvery: 0,
    beforeJournalEntry: () => gate });
  await kernel.registerResource({ hash: retainedHash, kind: 'pdf-snapshot', bytes: new Uint8Array([5]),
    engineResidentSessionId: engine.sessionId });
  assert.deepEqual(order, [], 'a retained checkpoint waits for the edit\'s journal record');
  let releaseBaseline;
  gate = new Promise(resolve => { releaseBaseline = () => { order.push('baseline'); resolve(); }; });
  const committed = kernel.execute({
    commands: [textCommand('gate-command', 'after')],
    inverseCommands: [createPdfCommand({ commandId: 'gate-inverse', type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      targetId: 'document', payload: { resourceHash: retainedHash } })],
  });
  await turns();
  assert.deepEqual(order, []);
  releaseBaseline();
  assert.equal((await committed).committedRevision, 1);
  assert.deepEqual(order.slice(0, 3), ['baseline', 'journal:pending', 'engine']);
  const record = await store.load('doc-journal-gate');
  assert.ok(record.resources.some(resource => resource.hash === retainedHash));

  order.length = 0;
  gate = Promise.reject(Object.assign(new Error('baseline not saved'), { code: 'recovery-storage-failed' }));
  gate.catch(() => {});
  await assert.rejects(kernel.execute({ commands: [textCommand('gate-command-2', 'again')] }), /baseline not saved/);
  assert.deepEqual(order, []);
  assert.equal((await store.load('doc-journal-gate')).entries.length, 1);
});

test('an engine that holds its transaction gets it at once and changes nothing before the pending record is durable', async () => {
  // w16-leadin: the worker preflights (read-only) while the view's pre-edit state and the pending record are saved;
  // the order "UI baseline durable, then pending record, then the change" stays, and a failed save changes nothing.
  const store = new MemoryCommandJournalStore();
  const order = [];
  const save = store.save.bind(store);
  store.save = async (key, state) => {
    order.push(`journal:${state.entries.map(entry => entry.status).join(',')}`);
    return save(key, state);
  };
  const engine = {
    sessionId: 'session-durable-intent',
    revision: 0,
    supportsDurableIntent: true,
    async applyTransaction(transaction, { durable } = {}) {
      order.push('engine:received');
      // The worker's gate after its preflight.
      try {
        await durable;
      } catch {
        order.push('engine:rejected');
        throw Object.assign(new Error('not applied'), { code: 'transaction-rejected' });
      }
      order.push('engine:changed');
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
  };
  let gate = null;
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc-durable-intent', checkpointEvery: 0,
    beforeJournalEntry: () => gate });
  let releaseBaseline;
  gate = new Promise(resolve => { releaseBaseline = () => { order.push('baseline'); resolve(); }; });
  const committed = kernel.execute({ commands: [textCommand('durable-command', 'after')] });
  await until(() => order.length, 'the engine to get the transaction');
  await turns();
  assert.deepEqual(order, ['engine:received'], 'the engine has the transaction while the baseline is saved');
  releaseBaseline();
  assert.equal((await committed).committedRevision, 1);
  assert.deepEqual(order, ['engine:received', 'baseline', 'journal:pending', 'engine:changed', 'journal:committed']);

  order.length = 0;
  gate = Promise.reject(Object.assign(new Error('baseline not saved'), { code: 'recovery-storage-failed' }));
  gate.catch(() => {});
  await assert.rejects(kernel.execute({ commands: [textCommand('durable-command-2', 'again')] }),
    error => error.code === 'recovery-storage-failed');
  assert.deepEqual(order, ['engine:received', 'engine:rejected']);
  assert.equal(engine.revision, 1);
  const record = await store.load('doc-durable-intent');
  assert.deepEqual(record.entries.map(entry => entry.status), ['committed']);

  // A pending record the store refuses: the engine changes nothing and the edit is not reported as applied.
  order.length = 0;
  gate = null;
  store.save = async () => {
    order.push('journal:refused');
    throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
  };
  await assert.rejects(kernel.execute({ commands: [textCommand('durable-command-3', 'third')] }), /quota/);
  assert.deepEqual([...order].sort(), ['engine:received', 'engine:rejected', 'journal:refused']);
  assert.equal(order.at(-1), 'engine:rejected');
  assert.equal(engine.revision, 1);
});

test('a command on an object the same transaction deleted before is left out, one written anew after that is not', () => {
  const on = (commandId, type, targetId, payload = {}) => ({ commandId, type, targetId, payload });
  const ids = commands => withoutCommandsOnDeleted(commands).map(command => command.commandId);
  assert.deepEqual(ids([on('text', CommandType.OBJECT_DELETE, 'text'), on('line', CommandType.OBJECT_DELETE, 'path'), on('again', CommandType.OBJECT_DELETE, 'path')]),
    ['text', 'line']);
  assert.deepEqual(ids([on('gone', CommandType.OBJECT_DELETE, 'path'), on('moved', CommandType.OBJECT_TRANSFORM, 'path'), on('other', CommandType.OBJECT_TRANSFORM, 'text')]),
    ['gone', 'other']);
  assert.deepEqual(ids([on('mark', CommandType.ANNOTATION_SET, 'mark', { deleted: true }), on('again', CommandType.ANNOTATION_SET, 'mark', { deleted: true })]), ['mark']);
  assert.deepEqual(ids([on('off', CommandType.OBJECT_DELETE, 'text'), on('on', CommandType.OBJECT_INSERT, 'text'), on('moved', CommandType.OBJECT_TRANSFORM, 'text')]),
    ['off', 'on', 'moved']);
  // To another page: taken off the one, put on the other with everything that belongs to it, or written there anew.
  const off = on('off', CommandType.ANNOTATION_SET, 'note', { pageIndex: 0, annotationObjectNumber: 7, deleted: true });
  assert.deepEqual(ids([off, on('there', CommandType.ANNOTATION_SET, 'note', { pageIndex: 1, annotationObjectNumber: 7, reattach: [{ objectNumber: 7 }] }),
    on('moved', CommandType.ANNOTATION_SET, 'note', { pageIndex: 1, annotationObjectNumber: 7, translate: { dx: 1, dy: 0 } })]), ['off', 'there', 'moved']);
  assert.deepEqual(ids([off, on('anew', CommandType.ANNOTATION_SET, 'note', { pageIndex: 1, subtypeName: 'text' })]), ['off', 'anew']);
  assert.deepEqual(ids([off, on('late', CommandType.ANNOTATION_SET, 'note', { pageIndex: 0, annotationObjectNumber: 7, translate: { dx: 1, dy: 0 } })]), ['off']);
  const plain = [on('a', CommandType.OBJECT_TRANSFORM, 'x'), on('b', CommandType.OBJECT_TRANSFORM, 'x')];
  assert.equal(withoutCommandsOnDeleted(plain), plain);
});
