// periodic-checkpoint-holds-its-commit: the kernel's checkpoint every `checkpointEvery` commits ran inside the commit,
// before `onCommit`, and held the commit that reached it ~0.75 s on the dense map. It only shortens replay (the
// commit's entries and marker are durable before `onCommit`), so it now runs after `onCommit` and before the next
// queued execution, and the worker hands its binding records over pre-encoded (one buffer, no objects or JSON on the
// main thread).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

const RECORDS = Object.freeze(Array.from({ length: 80 }, (_value, index) => Object.freeze({ stableId: `object-${index}` })));
let sequence = 0;
const replace = text => createPdfCommand({
  commandId: `cmd-${sequence += 1}`, type: CommandType.TEXT_REPLACE, targetId: 'a', payload: { text },
});

function createEngine(events) {
  return {
    sessionId: 'periodic-checkpoint-session',
    revision: 0,
    checkpointOptions: [],
    async applyTransaction() {
      this.revision += 1;
      events.push(`apply ${this.revision}`);
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
    async checkpoint(options = {}) {
      this.checkpointOptions.push(options);
      events.push(`checkpoint ${this.revision}`);
      const bytes = new Uint8Array([37, 80, 68, 70, this.revision]);
      return options.encodeBindings === true
        ? { revision: this.revision, bytes, bindingsSidecar: new TextEncoder().encode(JSON.stringify(RECORDS)),
          bindingsCount: RECORDS.length }
        : { revision: this.revision, bytes, bindings: RECORDS };
    },
  };
}

test('the periodic checkpoint runs after onCommit and before the next queued commit', async () => {
  const events = [];
  const engine = createEngine(events);
  const store = new MemoryCommandJournalStore();
  const kernel = new PdfSemanticKernel({
    engine, store, documentKey: 'periodic-checkpoint', checkpointEvery: 2,
    onCommit: result => events.push(`onCommit ${result.committedRevision}`),
  });
  // Queued back to back, as a fast second edit is.
  await Promise.all([1, 2, 3].map(index => kernel.execute({
    commands: [replace(`t${index}`)], inverseCommands: [replace(`t${index - 1}`)], label: `Edit ${index}`,
  })));
  assert.deepEqual(events, ['apply 1', 'onCommit 1', 'apply 2', 'onCommit 2', 'checkpoint 2', 'apply 3', 'onCommit 3']);
  // Undo and Redo reach it too (revision 4).
  await kernel.undo();
  await kernel.redo();
  assert.deepEqual(events.slice(7), ['apply 4', 'onCommit 4', 'checkpoint 4', 'apply 5', 'onCommit 5']);
  assert.equal(kernel.recoveryState?.error ?? null, null);
});

test('the periodic checkpoint asks for its records pre-encoded and stores them unchanged', async () => {
  const events = [];
  const engine = createEngine(events);
  const store = new MemoryCommandJournalStore();
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'periodic-checkpoint-records', checkpointEvery: 1 });
  await kernel.execute({ commands: [replace('t1')], inverseCommands: [replace('t0')], label: 'Edit 1' });
  await kernel.execute({ commands: [replace('t2')], inverseCommands: [replace('t1')], label: 'Edit 2' });
  assert.ok(engine.checkpointOptions.length >= 1);
  assert.ok(engine.checkpointOptions.every(options => options.encodeBindings === true));
  // Reload: the stored checkpoint has its records back as objects.
  const record = await store.load('periodic-checkpoint-records');
  assert.ok(record.checkpointRevision >= 1);
  assert.deepEqual(record.checkpointBindings, RECORDS);
});
