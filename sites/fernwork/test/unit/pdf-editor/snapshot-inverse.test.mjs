import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CommandType,
  createPdfCommand,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { PDF_ENGINE_PROTOCOL_VERSION } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';

const SNAPSHOT_HASH = 'a'.repeat(64);

function command(type, id, payload) {
  return createPdfCommand({ commandId: id, type, targetId: 'stable-text-1', payload });
}

test('document snapshot inverse requires a content-addressed resource', () => {
  assert.throws(() => command(
    CommandType.DOCUMENT_RESTORE_SNAPSHOT,
    'bad-restore',
    { resourceHash: 'not-a-sha256' },
  ), /SHA-256 snapshot resource hash/);
  assert.equal(command(
    CommandType.DOCUMENT_RESTORE_SNAPSHOT,
    'valid-restore',
    { resourceHash: SNAPSHOT_HASH },
  ).payload.resourceHash, SNAPSHOT_HASH);
});

test('kernel persists an inverse-only PDF snapshot and replays it on undo', async () => {
  const store = new MemoryCommandJournalStore();
  const applied = [];
  const resources = [];
  const engine = {
    sessionId: 'snapshot-session',
    revision: 0,
    async putResource(resource) {
      resources.push(resource);
    },
    async applyTransaction(transaction) {
      applied.push(transaction);
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `effect-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'snapshot-doc',
    checkpointEvery: 0,
  });
  await kernel.registerResource({
    hash: SNAPSHOT_HASH,
    kind: 'pdf-snapshot',
    bindings: [{ stableId: 'stable-text-1', pageIndex: 0 }],
    bytes: new Uint8Array([37, 80, 68, 70]),
  });
  await kernel.execute({
    commands: [command(CommandType.TEXT_REPLACE, 'font-forward', {
      text: 'Courier text',
      fontOverride: true,
      fontKey: 'mono',
    })],
    inverseCommands: [command(
      CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      'font-inverse',
      { resourceHash: SNAPSHOT_HASH },
    )],
  });

  const saved = await store.load('snapshot-doc');
  assert.deepEqual(saved.entries[0].resourceHashes, [SNAPSHOT_HASH]);
  assert.equal(saved.resources[0].kind, 'pdf-snapshot');
  assert.deepEqual(resources[0].bindings, [{ stableId: 'stable-text-1', pageIndex: 0 }]);

  await kernel.undo();
  assert.equal(applied[1].commands[0].type, CommandType.DOCUMENT_RESTORE_SNAPSHOT);
  assert.deepEqual(applied[1].resourceHashes, [SNAPSHOT_HASH]);
});

test('session transport preserves snapshot bindings and transfers owned bytes', async () => {
  const calls = [];
  const transport = {
    async request(request, transfer = []) {
      calls.push({ request, transfer });
      return {
        protocolVersion: PDF_ENGINE_PROTOCOL_VERSION,
        requestId: request.requestId,
        type: request.type,
        ok: true,
        sessionId: request.sessionId || 'snapshot-session',
        revision: request.revision ?? 0,
        transactionId: request.transactionId,
        result: request.type === 'openSession'
          ? { sessionId: 'snapshot-session', revision: 0, pageIds: ['page-1'] }
          : { hash: request.payload.hash },
        error: null,
      };
    },
    close() {},
  };
  const engine = new PdfEngineSessionOrchestrator({ transport });
  await engine.open(new Uint8Array([37, 80, 68, 70]));
  const bindings = [{ stableId: 'stable-text-1', pageId: 'page-1', pageIndex: 0 }];
  await engine.putResource({
    hash: SNAPSHOT_HASH,
    kind: 'pdf-snapshot',
    bindings,
    bytes: new Uint8Array([37, 80, 68, 70]),
  });
  const put = calls.find(call => call.request.type === 'putResource');
  assert.deepEqual(put.request.payload.bindings, bindings);
  assert.equal(put.transfer.length, 1);
  assert.equal(put.request.payload.bytes.byteLength, 4);
  await engine.releaseResource(SNAPSHOT_HASH);
  const release = calls.find(call => call.request.type === 'releaseResource');
  assert.equal(release.request.payload.hash, SNAPSHOT_HASH);
  assert.equal(release.transfer.length, 0);
  await engine.close();
});

test('snapshot inverses hydrate on demand and leave no historical bytes in the worker', async () => {
  const backing = new MemoryCommandJournalStore();
  let loads = 0;
  const store = {
    load: key => backing.load(key),
    save: (key, state) => backing.save(key, state),
    async loadResource(key, hash) {
      loads += 1;
      return backing.loadResource(key, hash);
    },
  };
  const resident = new Map();
  let peakBytes = 0;
  let puts = 0;
  const applied = [];
  const engine = {
    sessionId: 'lazy-snapshot-session',
    revision: 0,
    async putResource(resource) {
      puts += 1;
      resident.set(resource.hash, resource.bytes.byteLength);
      peakBytes = Math.max(peakBytes, [...resident.values()].reduce((sum, size) => sum + size, 0));
    },
    async releaseResource(hash) {
      resident.delete(hash);
      return { hash, released: true };
    },
    async applyTransaction(transaction) {
      applied.push(transaction);
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `lazy-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'lazy-snapshot-document',
    checkpointEvery: 0,
  });
  const bytes = new Uint8Array(10 * 1024 * 1024);
  bytes.set([37, 80, 68, 70]);
  await kernel.registerResource({
    hash: SNAPSHOT_HASH,
    kind: 'pdf-snapshot',
    bindings: [],
    bytes,
  });
  await kernel.execute({
    commands: [command(CommandType.TEXT_REPLACE, 'lazy-forward', { text: 'Changed' })],
    inverseCommands: [command(
      CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      'lazy-inverse',
      { resourceHash: SNAPSHOT_HASH },
    )],
  });
  // The snapshot the last transaction's Undo needs stays in the worker (PDF-F15: sending 1.6 MB back took 0.5 s of an
  // Undo); the next step releases it, so no historical bytes outlive the step after.
  assert.equal(resident.size, 1, 'the committed transaction keeps the snapshot its Undo needs');
  await kernel.execute({
    commands: [command(CommandType.TEXT_REPLACE, 'lazy-later', { text: 'Later' })],
    inverseCommands: [command(CommandType.TEXT_REPLACE, 'lazy-later-inverse', { text: 'Changed' })],
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(resident.size, 0, 'the next step releases the snapshot kept for the step before');

  await kernel.undo();
  // The later step has no snapshot of its own. The Undo before it is the likely next step: its snapshot is sent ahead
  // (three Undo after Bold, Italic, Underline on a dense plan spent 0.33-0.40 s of each later step sending it).
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(resident.size, 1, 'the snapshot of the next Undo is sent ahead');
  const putsBefore = puts;
  await kernel.undo();
  assert.equal(puts, putsBefore, 'that Undo does not send it again');
  assert.equal(loads, 1, 'Undo hydrates the evicted snapshot exactly once');
  assert.equal(applied.at(-1).commands[0].type, CommandType.DOCUMENT_RESTORE_SNAPSHOT);
  assert.equal(resident.size, 0, 'the restored snapshot is released after PDFium opens its document copy');
  assert.equal(peakBytes, bytes.byteLength, 'only one snapshot is resident in the worker at a time');
});

test('a snapshot sent ahead for the next Undo is released when an edit comes first, also if its put answers later', async () => {
  const backing = new MemoryCommandJournalStore();
  const store = {
    load: key => backing.load(key),
    save: (key, state) => backing.save(key, state),
    loadResource: (key, hash) => backing.loadResource(key, hash),
  };
  const resident = new Set();
  const released = [];
  let holdPut = null;
  const engine = {
    sessionId: 'prefetch-release-session',
    revision: 0,
    async putResource(resource) {
      if (holdPut) await holdPut;
      resident.add(resource.hash);
    },
    async releaseResource(hash) {
      released.push(hash);
      resident.delete(hash);
      return { hash, released: true };
    },
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `prefetch-${this.revision}`, dirtyPages: ['page-1'] };
    },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'prefetch-release-document', checkpointEvery: 0 });
  const bytes = new Uint8Array(1024);
  bytes.set([37, 80, 68, 70]);
  await kernel.registerResource({ hash: SNAPSHOT_HASH, kind: 'pdf-snapshot', bindings: [], bytes });
  const edit = (id, inverse) => kernel.execute({
    commands: [command(CommandType.TEXT_REPLACE, `${id}-forward`, { text: id })],
    inverseCommands: [inverse || command(CommandType.TEXT_REPLACE, `${id}-inverse`, { text: 'before' })],
  });
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  for (const holds of [false, true]) {
    await edit(`snapshot-${holds}`, command(CommandType.DOCUMENT_RESTORE_SNAPSHOT, `snapshot-${holds}-inverse`,
      { resourceHash: SNAPSHOT_HASH }));
    await edit(`later-${holds}`);
    await tick();
    assert.equal(resident.size, 0, 'the step after releases the snapshot');
    let answer = null;
    if (holds) holdPut = new Promise(resolve => { answer = resolve; });
    await kernel.undo();
    await tick();
    // An edit instead of the next Undo: the snapshot sent ahead is not kept for it.
    await edit(`instead-${holds}`);
    if (holds) {
      assert.equal(resident.size, 0, 'the put has not answered yet');
      holdPut = null;
      answer();
    }
    await tick();
    await tick();
    assert.equal(resident.size, 0, `nothing stays resident (put ${holds ? 'answered after the edit' : 'answered first'})`);
    assert.ok(released.includes(SNAPSHOT_HASH));
    released.length = 0;
  }
  // The Undo of everything still works: the snapshot is sent again when its step needs it.
  while (kernel.canUndo) await kernel.undo();
});

test('a periodic checkpoint during Undo and Redo keeps the moving item\'s snapshot', async () => {
  // Every text retype of a native run owns a snapshot inverse. The kernel
  // checkpoints after the transaction that reaches checkpointEvery (on the
  // execution tail, after `onCommit`); until 2026-11-28 it did so inside it,
  // before Undo/Redo had moved its item to the opposite stack. Either way
  // pruning must still see that item, or the next Redo fails with "resource
  // is unavailable".
  const store = new MemoryCommandJournalStore();
  const applied = [];
  const engine = {
    sessionId: 'checkpoint-history-session',
    revision: 0,
    async putResource() {},
    async releaseResource(hash) {
      return { hash, released: true };
    },
    async applyTransaction(transaction) {
      applied.push(transaction);
      this.revision += 1;
      return {
        committedRevision: this.revision,
        effectDigest: `checkpoint-history-${this.revision}`,
        dirtyPages: ['page-1'],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: new Uint8Array([37, 80, 68, 70]), bindings: [] };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'checkpoint-history-document',
    checkpointEvery: 2,
  });
  await kernel.registerResource({
    hash: SNAPSHOT_HASH,
    kind: 'pdf-snapshot',
    bindings: [],
    bytes: new Uint8Array([37, 80, 68, 70]),
  });
  await kernel.execute({
    commands: [command(CommandType.TEXT_REPLACE, 'retype-forward', { text: 'Changed' })],
    inverseCommands: [command(
      CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      'retype-inverse',
      { resourceHash: SNAPSHOT_HASH },
    )],
  });

  await kernel.undo(); // revision 2: checkpoints while the item is in flight
  assert.equal(kernel.recoveryState?.error ?? null, null);
  await kernel.redo(); // needs the snapshot as its inverse
  assert.equal(applied.at(-1).commands[0].type, CommandType.TEXT_REPLACE);
  assert.deepEqual(applied.at(-1).resourceHashes, [SNAPSHOT_HASH]);
  await kernel.undo(); // revision 4: checkpoints again during Undo
  await kernel.redo();
  await kernel.undo();
  assert.equal(applied.at(-1).commands[0].type, CommandType.DOCUMENT_RESTORE_SNAPSHOT);
  assert.equal((await store.load('checkpoint-history-document')).resources
    .some(resource => resource.hash === SNAPSHOT_HASH), true);
});
