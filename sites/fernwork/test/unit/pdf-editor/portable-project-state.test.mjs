import test from 'node:test';
import assert from 'node:assert/strict';

import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import {
  exportPortablePdfNativeState,
  importPortablePdfNativeState,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/portable-project-state.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

const pdfBytes = marker => new Uint8Array(Buffer.from(`%PDF-1.7\n% native-${marker}\n%%EOF\n`));

async function resource(marker) {
  const bytes = pdfBytes(marker);
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  const hash = [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
  return { hash, kind: 'pdf-snapshot', bindings: [{ stableId: 'text-1' }], bytes };
}

function restoreCommand(id, targetId, hash) {
  return createPdfCommand({
    commandId: id,
    type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
    targetId,
    payload: { resourceHash: hash },
  });
}

test('portable native state round-trips a checkpoint, inverse resource, UI transition, and fresh document identity', async () => {
  const sourceStore = new MemoryCommandJournalStore();
  const inverse = await resource('inverse');
  await sourceStore.save('source-document', {
    checkpointRevision: 1,
    checkpointBytes: pdfBytes('edited'),
    checkpointBindings: [{ stableId: 'text-1', pageId: 'page-1', pageIndex: 0 }],
    resources: [inverse],
    entries: [{
      label: 'Delete object',
      transactionId: 'source-transaction',
      baseRevision: 0,
      createdAt: 123,
      commands: [createPdfCommand({
        commandId: 'delete',
        type: CommandType.OBJECT_DELETE,
        targetId: 'text-1',
        payload: { pageIndex: 0 },
      })],
      resourceHashes: [inverse.hash],
      inverseCommands: [restoreCommand('restore', 'source-document', inverse.hash)],
      targetPageIds: { 'text-1': 'page-1' },
      linePieces: { 'text-1': ['text-1', 'text-2'] },
      status: 'committed',
      committedRevision: 1,
      effectDigest: 'effect-1',
      historyMode: 'edit',
      historyLabel: 'Delete object',
      uiTransition: {
        before: { objectEdits: {} },
        after: { objectEdits: { 'text-1': { deleted: true } } },
        baseUiRevision: 0,
      },
    }],
  });

  const packaged = await exportPortablePdfNativeState({
    store: sourceStore,
    documentKey: 'source-document',
    expectedRevision: 1,
  });
  assert.equal(packaged.checkpoint.byteLength, pdfBytes('edited').byteLength);
  assert.equal(packaged.resources[0].bytesBase64.length > inverse.bytes.byteLength, true);

  const targetStore = new MemoryCommandJournalStore();
  const imported = await importPortablePdfNativeState({
    store: targetStore,
    documentKey: 'fresh-document',
    state: packaged,
  });
  assert.equal(imported.entryCount, 1);
  const record = await targetStore.load('fresh-document');
  assert.deepEqual(record.checkpointBytes, pdfBytes('edited'));
  assert.equal(record.entries[0].inverseCommands[0].targetId, 'fresh-document');
  assert.deepEqual(record.entries[0].targetPageIds, packaged.entries[0].targetPageIds);
  assert.deepEqual(record.entries[0].linePieces, packaged.entries[0].linePieces);
  const invalid = structuredClone(packaged);
  invalid.entries[0].linePieces['text-1'] = ['text-2'];
  await assert.rejects(importPortablePdfNativeState({
    store: targetStore, documentKey: 'invalid-target', state: invalid,
  }), /invalid replay targets/);
  assert.equal(await targetStore.load('invalid-target'), null);
  assert.deepEqual(record.entries[0].uiTransition, packaged.entries[0].uiTransition);
  assert.deepEqual(
    (await targetStore.loadResource('fresh-document', inverse.hash)).bytes,
    inverse.bytes,
  );

  const resident = new Set();
  const restoredEngine = {
    sessionId: 'restored-session',
    revision: 1,
    async putResource(item) { resident.add(item.hash); },
    async releaseResource(hash) { resident.delete(hash); },
    async applyTransaction(transaction) {
      assert.equal(transaction.baseRevision, 1);
      this.revision += 1;
      return {
        transactionId: transaction.transactionId,
        committedRevision: this.revision,
        effectDigest: `restored-${this.revision}`,
        dirtyPages: [],
      };
    },
    async checkpoint() {
      return { revision: this.revision, bytes: pdfBytes(`restored-${this.revision}`), bindings: [] };
    },
  };
  const recovered = new PdfSemanticKernel({
    engine: restoredEngine,
    store: targetStore,
    documentKey: 'fresh-document',
    checkpointEvery: 0,
  });
  await recovered.recover({ fromCheckpointRevision: 1 });
  assert.equal(recovered.canUndo, true);
  await recovered.undo();
  assert.equal(restoredEngine.revision, 2);
  assert.equal(resident.size, 0);
  assert.deepEqual(
    (await targetStore.load('fresh-document')).entries.map(entry => entry.committedRevision),
    [1, 2],
  );
});

test('portable import rejects tampered and missing resources before creating a journal', async () => {
  const sourceStore = new MemoryCommandJournalStore();
  const inverse = await resource('strict');
  await sourceStore.save('source', {
    checkpointRevision: 1,
    checkpointBytes: pdfBytes('current'),
    checkpointBindings: [],
    resources: [inverse],
    entries: [{
      label: 'Snapshot edit',
      transactionId: 'transaction',
      baseRevision: 0,
      createdAt: 1,
      commands: [createPdfCommand({
        commandId: 'forward',
        type: CommandType.TEXT_REPLACE,
        targetId: 'text-1',
        payload: { text: 'edited' },
      })],
      resourceHashes: [inverse.hash],
      inverseCommands: [restoreCommand('inverse', 'source', inverse.hash)],
      status: 'committed',
      committedRevision: 1,
      effectDigest: 'effect',
      historyMode: 'edit',
    }],
  });
  const packaged = await exportPortablePdfNativeState({
    store: sourceStore,
    documentKey: 'source',
    expectedRevision: 1,
  });

  const missingStore = new MemoryCommandJournalStore();
  await assert.rejects(
    importPortablePdfNativeState({
      store: missingStore,
      documentKey: 'missing-target',
      state: { ...packaged, resources: [] },
    }),
    /references a missing resource/,
  );
  assert.equal(await missingStore.load('missing-target'), null);

  const tampered = structuredClone(packaged);
  tampered.resources[0].bytesBase64 = Buffer.from(pdfBytes('tampered')).toString('base64');
  tampered.resources[0].byteLength = pdfBytes('tampered').byteLength;
  const tamperedStore = new MemoryCommandJournalStore();
  await assert.rejects(
    importPortablePdfNativeState({
      store: tamperedStore,
      documentKey: 'tampered-target',
      state: tampered,
    }),
    /failed SHA-256 validation/,
  );
  assert.equal(await tamperedStore.load('tampered-target'), null);
});

test('kernel project export waits for prior edits and checkpoints that exact revision', async () => {
  const store = new MemoryCommandJournalStore();
  const events = [];
  let finishEdit;
  const editBarrier = new Promise(resolve => { finishEdit = resolve; });
  const engine = {
    sessionId: 'portable-session',
    revision: 0,
    async applyTransaction() {
      events.push('edit-start');
      await editBarrier;
      this.revision += 1;
      events.push('edit-finish');
      return {
        transactionId: 'edit-transaction',
        committedRevision: this.revision,
        effectDigest: 'effect-1',
        dirtyPages: [],
      };
    },
    async checkpoint() {
      events.push(`checkpoint-${this.revision}`);
      return { revision: this.revision, bytes: pdfBytes(`revision-${this.revision}`), bindings: [] };
    },
  };
  const kernel = new PdfSemanticKernel({
    engine,
    store,
    documentKey: 'queued-document',
    checkpointEvery: 0,
  });
  const editing = kernel.execute({
    commands: [createPdfCommand({
      commandId: 'edit',
      type: CommandType.TEXT_REPLACE,
      targetId: 'text-1',
      payload: { text: 'current' },
    })],
    inverseCommands: [createPdfCommand({
      commandId: 'undo-edit',
      type: CommandType.TEXT_REPLACE,
      targetId: 'text-1',
      payload: { text: 'original' },
    })],
  });
  const exporting = kernel.exportPortableState();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(events, ['edit-start']);
  finishEdit();
  await editing;
  const packaged = await exporting;
  assert.deepEqual(events, ['edit-start', 'edit-finish', 'checkpoint-1']);
  assert.equal(packaged.checkpoint.revision, 1);
  assert.equal(packaged.entries.length, 1);
});

test('portable import refuses a document-key collision', async () => {
  const sourceStore = new MemoryCommandJournalStore();
  await sourceStore.save('source', {
    checkpointRevision: 1,
    checkpointBytes: pdfBytes('source'),
    checkpointBindings: [],
    resources: [],
    entries: [],
  });
  const packaged = await exportPortablePdfNativeState({
    store: sourceStore,
    documentKey: 'source',
    expectedRevision: 1,
  });
  const targetStore = new MemoryCommandJournalStore();
  await targetStore.save('occupied', {
    checkpointRevision: 1,
    checkpointBytes: pdfBytes('occupied'),
    checkpointBindings: [],
    resources: [],
    entries: [],
  });
  await assert.rejects(
    importPortablePdfNativeState({ store: targetStore, documentKey: 'occupied', state: packaged }),
    /already has native recovery data/,
  );
});

// wikimedia-commons/NDL0000000_part1.pdf: a refused stamp left its two
// document snapshots (143 MB each) registered, and the project export carried
// them although no history entry names them.
test('portable export leaves out document snapshots no history entry references, but keeps fonts', async () => {
  const store = new MemoryCommandJournalStore();
  const inverse = await resource('inverse');
  const orphan = await resource('refused-stamp');
  const rollback = await resource('rollback');
  const fontBytes = new Uint8Array([0, 1, 0, 0, 9, 9]);
  const fontHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', fontBytes.slice().buffer))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  const font = { hash: fontHash, kind: 'font', bytes: fontBytes };
  await store.save('pruned-document', {
    checkpointRevision: 2,
    checkpointBytes: pdfBytes('edited'),
    checkpointBindings: [],
    resources: [inverse, orphan, rollback, font],
    entries: [{
      label: 'Delete object', transactionId: 't1', baseRevision: 0, createdAt: 1,
      commands: [createPdfCommand({ commandId: 'delete', type: CommandType.OBJECT_DELETE, targetId: 'text-1', payload: { pageIndex: 0 } })],
      resourceHashes: [inverse.hash],
      inverseCommands: [restoreCommand('restore', 'pruned-document', inverse.hash)],
      status: 'committed', committedRevision: 1, effectDigest: 'effect-1', historyMode: 'edit',
    }, {
      // A payload key the kernel's hash list does not know still counts.
      label: 'Move page', transactionId: 't2', baseRevision: 1, createdAt: 2,
      commands: [createPdfCommand({ commandId: 'move', type: CommandType.PAGE_MOVE, targetId: 'page-1', payload: { pageIndex: 0, destinationIndex: 0, rollbackResourceHash: rollback.hash } })],
      resourceHashes: [],
      inverseCommands: [],
      status: 'committed', committedRevision: 2, effectDigest: 'effect-2', historyMode: 'edit',
    }, {
      label: 'Add watermark', transactionId: 't3', baseRevision: 2, createdAt: 3,
      commands: [restoreCommand('stamp', 'pruned-document', orphan.hash)],
      resourceHashes: [orphan.hash],
      inverseCommands: [],
      status: 'rejected', committedRevision: null, effectDigest: null, historyMode: 'edit',
    }],
  });
  const state = await exportPortablePdfNativeState({ store, documentKey: 'pruned-document', expectedRevision: 2 });
  assert.deepEqual(state.resources.map(item => item.hash).sort(), [inverse.hash, rollback.hash, fontHash].sort());
});
