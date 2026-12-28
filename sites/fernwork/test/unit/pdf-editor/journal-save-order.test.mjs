import test from 'node:test';
import assert from 'node:assert/strict';

import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

// Underline, then at once a double-click, Ctrl+B and typing (interne Notiz underline-lost-after-quick-bold-and-typing):
// two snapshots are registered while the journal is still writing. A resource's own save ran beside the commit's save;
// the one that finished last wrote the older state, and the kernel had already dropped the newer snapshot's bytes
// ("PDF recovery resource bytes are unavailable", the queued edits refused, Underline and the typed text lost).

const hash = character => character.repeat(64);
const snapshot = character => ({ hash: hash(character), kind: 'pdf-snapshot', bindings: [], bytes: new Uint8Array([37, 80, 68, 70]) });

/** A journal store whose writes finish when the test says so (IndexedDB/OPFS writes take 10-90 ms). */
class GatedStore extends MemoryCommandJournalStore {
  gates = [];
  async save(documentKey, state) {
    let open;
    const gate = new Promise(resolve => { open = resolve; });
    this.gates.push(open);
    await gate;
    return super.save(documentKey, state);
  }
}

function kernelWith(store) {
  const engine = {
    sessionId: 'save-order-session',
    revision: 0,
    async putResource() {},
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: ['page-1'] };
    },
  };
  return new PdfSemanticKernel({ engine, store, documentKey: 'save-order-doc', checkpointEvery: 0 });
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('a save that finishes late does not write back an older state; later edits keep every snapshot', async () => {
  const store = new GatedStore();
  const kernel = kernelWith(store);
  // Writes finish in the opposite order they were started in whenever two are waiting, as many as there are.
  let running = true;
  const opener = (async () => {
    let alone = 0;
    while (running) {
      await tick();
      // A write waiting alone is held a few ticks, so a second one can start beside it (as on the real journal).
      if (store.gates.length === 1 && (alone += 1) < 5) continue;
      alone = 0;
      const open = store.gates.length > 1 ? store.gates.splice(1, 1)[0] : store.gates.shift();
      open?.();
    }
  })();
  try {
    const first = kernel.registerResource(snapshot('a'));
    await tick();
    const second = kernel.registerResource(snapshot('b'));
    await Promise.all([first, second]);
    await kernel.execute({
      commands: [createPdfCommand({ commandId: 'bold', type: CommandType.TEXT_REPLACE, targetId: 'stable-text-1',
        payload: { text: 'Bold text' } })],
      inverseCommands: [createPdfCommand({ commandId: 'bold-inverse', type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
        targetId: 'stable-text-1', payload: { resourceHash: hash('b') } })],
    });
  } finally {
    running = false;
    await opener;
  }
  const saved = await store.load('save-order-doc');
  // The edit's inverse snapshot is durable with its bytes (the unreferenced first one is pruned as usual).
  const inverse = saved.resources.find(resource => resource.hash === hash('b'));
  assert.equal(inverse?.bytes?.byteLength, 4, 'the snapshot the edit undoes to keeps its bytes');
  assert.equal(saved.entries.at(-1)?.status, 'committed');
});
