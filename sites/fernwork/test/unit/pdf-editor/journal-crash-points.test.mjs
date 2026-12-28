// Crash at every point between a native commit and each journal save (interne Notiz journal-saves-hold-every-commit).
//
// The kernel journal carries recovery after a crash: a pending record is durable before the engine may change the
// document, the committed marker before the view is told (`onCommit`), and an Undo or Redo the same way. A "crash" here
// is the moment the process stops: what survives is the journal as the last completed save left it. The scenario runs
// once with a store and an engine that log every completed save and every native commit; then, for each point of that
// time line, a fresh kernel recovers from the record durable at that point and must give
//   - a document at least as new as everything the view was told is committed, and no newer than the live one,
//   - exactly the document, UI state (the confirmed one where its marker is durable) and Undo/Redo history the live
//     session had at the recovered revision,
//   - for an edit the engine committed whose marker is not durable yet, its pending record with the optimistic UI
//     transition, so the view can unwind a UI projection it may already have saved.
// The same checks run with a store that drops one save (it reports success and writes nothing): each kind of dropped
// save must be caught, which is the proof that the test sees a missing save.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import {
  IndexedDbCommandJournalStore,
  MemoryCommandJournalStore,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

const DOCUMENT_KEY = 'crash-points';
const INITIAL = Object.freeze({ a: 'a0', b: 'b0', c: 'c0' });

let commandSequence = 0;
function replace(targetId, text) {
  commandSequence += 1;
  return createPdfCommand({ commandId: `cmd-${commandSequence}`, type: CommandType.TEXT_REPLACE, targetId, payload: { text } });
}

// A deterministic engine: the document is a map of texts, a checkpoint is its JSON. `holdsForDurable`: like the
// worker with `supportsDurableIntent`, it takes the transaction at once and commits only after the pending record is
// durable.
// `encodesBindings`: like the worker, it hands a checkpoint's records over as the journal's sidecar bytes when the
// kernel asks for them (`encodeBindings`).
function createEngine({ timeline = null, holdsForDurable = false, from = INITIAL, revision = 0, encodesBindings = false } = {}) {
  const engine = {
    sessionId: `engine-${Math.random().toString(36).slice(2)}`,
    revision,
    doc: { ...from },
    ...(holdsForDurable ? { supportsDurableIntent: true } : {}),
    async applyTransaction(transaction, options = {}) {
      if (options.durable) await options.durable;
      for (const command of transaction.commands) {
        if (command.type !== CommandType.TEXT_REPLACE) throw new Error(`unexpected command ${command.type}`);
        engine.doc[command.targetId] = command.payload.text;
      }
      engine.revision += 1;
      timeline?.push({ type: 'native', revision: engine.revision, doc: { ...engine.doc } });
      return {
        transactionId: transaction.transactionId,
        committedRevision: engine.revision,
        effectDigest: `effect-${engine.revision}-${JSON.stringify(engine.doc)}`,
        dirtyPages: [],
      };
    },
    // Enough binding records for the store to keep them beside the checkpoint (as on a dense page).
    async checkpoint(options = {}) {
      const bytes = new TextEncoder().encode(JSON.stringify(engine.doc));
      if (encodesBindings && options.encodeBindings === true) {
        return { revision: engine.revision, bytes, bindingsSidecar: new TextEncoder().encode(JSON.stringify(CHECKPOINT_BINDINGS)),
          bindingsCount: CHECKPOINT_BINDINGS.length };
      }
      return { revision: engine.revision, bytes, bindings: CHECKPOINT_BINDINGS };
    },
  };
  return engine;
}

// The memory store, logging a copy of the stored record after every completed save. `drop(state, index)` decides
// whether save number `index` is lost (reported as written, nothing stored).
// `browser`: the IndexedDB store over in-memory IndexedDB and OPFS; the logged record is what a fresh store reads from
// a copy of that storage, as after a crash right after the save.
function createLoggingStore(timeline, drop = () => false, { browser = false } = {}) {
  const storage = browser ? fakeBrowserStorage() : null;
  const inner = browser
    ? new IndexedDbCommandJournalStore({ indexedDb: storage.indexedDb, storageManager: storage.storageManager })
    : new MemoryCommandJournalStore();
  const durableRecord = async key => {
    if (!browser) return inner.load(key);
    const crashed = storage.copy();
    return new IndexedDbCommandJournalStore({ indexedDb: crashed.indexedDb, storageManager: crashed.storageManager }).load(key);
  };
  let saves = 0;
  let lastResult = null;
  return {
    load: key => inner.load(key),
    loadResource: (key, hash) => inner.loadResource(key, hash),
    async save(key, state) {
      const index = saves;
      saves += 1;
      if (!drop(state, index)) lastResult = await inner.save(key, state);
      timeline.push({ type: 'save', index, record: await durableRecord(key) });
      return lastResult;
    },
  };
}

const CHECKPOINT_BINDINGS = Object.freeze(Array.from({ length: 80 }, (_value, index) => Object.freeze({ stableId: `object-${index}` })));

// IndexedDB and OPFS in memory, as far as the journal store uses them; `copy()` is the storage a crash leaves.
function fakeBrowserStorage(rows = new Map(), files = new Map()) {
  const request = operation => {
    const handle = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        handle.result = operation();
        handle.onsuccess?.();
      } catch (error) {
        handle.error = error;
        handle.onerror?.();
      }
    });
    return handle;
  };
  const stores = { sessions: rows, resources: new Map() };
  const keyOf = (name, value) => (name === 'sessions' ? value.documentKey : value.key);
  const objectStore = name => ({
    get: key => request(() => structuredClone(stores[name].get(key))),
    getAll: () => request(() => structuredClone([...stores[name].values()])),
    put: value => request(() => { stores[name].set(keyOf(name, value), structuredClone(value)); return keyOf(name, value); }),
    delete: key => request(() => { stores[name].delete(key); }),
  });
  const database = {
    objectStoreNames: { contains: () => true },
    transaction: name => ({ objectStore: () => objectStore(name) }),
  };
  const directory = {
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name) && !create) throw new DOMException(`Missing ${name}`, 'NotFoundError');
      if (!files.has(name)) files.set(name, new Uint8Array());
      return {
        kind: 'file',
        async createWritable() {
          let pending = files.get(name);
          return { async write(bytes) { pending = new Uint8Array(bytes); }, async close() { files.set(name, pending); } };
        },
        async getFile() { return new Blob([files.get(name)]); },
      };
    },
    async removeEntry(name) {
      if (!files.delete(name)) throw new DOMException(`Missing ${name}`, 'NotFoundError');
    },
    async *entries() { for (const name of files.keys()) yield [name, { kind: 'file' }]; },
  };
  return {
    indexedDb: { open: () => request(() => database) },
    storageManager: { async getDirectory() { return { getDirectoryHandle: async () => directory }; } },
    copy: () => fakeBrowserStorage(structuredClone(rows), new Map([...files].map(([name, bytes]) => [name, bytes.slice()]))),
  };
}

const uiOf = doc => ({ texts: { ...doc } });
const confirmed = ui => ({ ...ui, confirmed: true });

// The scenario: edits, Undo, Redo, an edit that clears the Redo stack, and a reference model of every revision
// (document, UI state the view holds, documents reachable by Undo and by Redo).
const STEPS = [
  { kind: 'edit', target: 'a', text: 'a1' },
  { kind: 'edit', target: 'b', text: 'b1' },
  { kind: 'undo' },
  { kind: 'redo' },
  { kind: 'edit', target: 'c', text: 'c1' },
  { kind: 'undo' },
  { kind: 'undo' },
  { kind: 'edit', target: 'a', text: 'a2' },
  { kind: 'undo' },
  { kind: 'redo' },
];

function referenceModel() {
  let doc = { ...INITIAL };
  let ui = uiOf(doc);
  const undo = [];
  const redo = [];
  const states = [{ doc: { ...doc }, ui, undo: [], redo: [] }];
  for (const step of STEPS) {
    if (step.kind === 'edit') {
      undo.push({ before: { doc: { ...doc }, ui }, after: null });
      doc = { ...doc, [step.target]: step.text };
      ui = confirmed(uiOf(doc));
      undo.at(-1).after = { doc: { ...doc }, ui };
      redo.length = 0;
    } else if (step.kind === 'undo') {
      const item = undo.pop();
      redo.push(item);
      doc = { ...item.before.doc };
      ui = item.before.ui;
    } else {
      const item = redo.pop();
      undo.push(item);
      doc = { ...item.after.doc };
      ui = item.after.ui;
    }
    states.push({
      doc: { ...doc }, ui,
      undo: undo.map(item => item.before.doc).reverse(),
      redo: redo.map(item => item.after.doc).reverse(),
    });
  }
  return states;
}

async function runScenario({ checkpointEvery, holdsForDurable, drop, browser = false }) {
  const timeline = [];
  const engine = createEngine({ timeline, holdsForDurable, encodesBindings: browser });
  const store = createLoggingStore(timeline, drop, { browser });
  const kernel = new PdfSemanticKernel({
    engine, store, documentKey: DOCUMENT_KEY, checkpointEvery,
    // The view publishes the step (and may save its UI state) from here on.
    onCommit: result => timeline.push({ type: 'ack', revision: result.committedRevision }),
  });
  for (const step of STEPS) {
    if (step.kind === 'edit') {
      const before = { ...engine.doc };
      const after = { ...before, [step.target]: step.text };
      await kernel.execute({
        commands: [replace(step.target, step.text)],
        inverseCommands: [replace(step.target, before[step.target])],
        label: `Edit ${step.target}`,
        uiTransition: { before: kernelUi(before), after: uiOf(after), baseUiRevision: engine.revision },
        // The confirmed UI state differs from the optimistic one (as after a text commit's re-measured geometry).
        finalizeUiTransition: (_result, transition) => ({ ...transition, after: confirmed(transition.after) }),
      });
    } else if (step.kind === 'undo') {
      await kernel.undo();
    } else {
      await kernel.redo();
    }
  }
  return timeline;
}

// The UI state before an edit is the confirmed state of the step that produced it (the initial state has none).
function kernelUi(doc) {
  const same = Object.keys(INITIAL).every(key => doc[key] === INITIAL[key]);
  return same ? uiOf(doc) : confirmed(uiOf(doc));
}

function sameDoc(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function recoverAt(record, { fromCheckpoint }) {
  const checkpointRevision = fromCheckpoint ? Number(record?.checkpointRevision || 0) : 0;
  const checkpointDoc = checkpointRevision > 0 && record?.checkpointBytes
    ? JSON.parse(new TextDecoder().decode(record.checkpointBytes))
    : null;
  const engine = createEngine(checkpointDoc ? { from: checkpointDoc, revision: checkpointRevision } : {});
  const kernel = new PdfSemanticKernel({
    engine, store: new MemoryCommandJournalStore(), documentKey: DOCUMENT_KEY, checkpointEvery: 0,
  });
  const recovery = await kernel.recover({
    fromCheckpointRevision: checkpointDoc ? checkpointRevision : 0,
    record: record ? structuredClone(record) : null,
  });
  return { engine, kernel, recovery };
}

async function historyChain(record, options, direction) {
  const { engine, kernel } = await recoverAt(record, options);
  const docs = [];
  for (let guard = 0; guard < STEPS.length + 2; guard += 1) {
    if (direction === 'undo' ? !kernel.canUndo : !kernel.canRedo) break;
    await (direction === 'undo' ? kernel.undo() : kernel.redo());
    docs.push({ ...engine.doc });
  }
  return docs;
}

function canonical(value) {
  return JSON.stringify(value, (_key, item) => (
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item
  ));
}

// Every violation at every crash point of the time line (empty: the journal is safe there).
async function crashPointViolations(timeline) {
  const model = referenceModel();
  const violations = [];
  let durable = null;
  let live = 0;
  let acknowledged = 0;
  for (const [index, event] of timeline.entries()) {
    if (event.type === 'save') durable = event.record;
    if (event.type === 'native') live = event.revision;
    if (event.type === 'ack') acknowledged = event.revision;
    const at = `point ${index} (after ${event.type}${event.type === 'save' ? ` ${event.index}` : ''}, live r${live}, told r${acknowledged})`;
    for (const fromCheckpoint of [false, true]) {
      if (fromCheckpoint && !(Number(durable?.checkpointRevision || 0) > 0)) continue;
      const options = { fromCheckpoint };
      const where = `${at}${fromCheckpoint ? ' from checkpoint' : ''}`;
      let recovered;
      try {
        recovered = await recoverAt(durable, options);
      } catch (error) {
        violations.push(`${where}: recovery failed: ${error.message}`);
        continue;
      }
      const { engine, recovery } = recovered;
      const revision = engine.revision;
      if (fromCheckpoint && durable?.checkpointBytes &&
          canonical(durable.checkpointBindings) !== canonical(CHECKPOINT_BINDINGS)) {
        violations.push(`${where}: the checkpoint's binding records are not those it was taken with`);
      }
      if (revision < acknowledged) violations.push(`${where}: lost r${acknowledged} the view was told (recovered r${revision})`);
      if (revision > live) violations.push(`${where}: recovered r${revision}, newer than the live r${live}`);
      const expected = model[revision];
      if (!expected) continue;
      if (!sameDoc(engine.doc, expected.doc)) {
        violations.push(`${where}: document ${JSON.stringify(engine.doc)} is not r${revision} ${JSON.stringify(expected.doc)}`);
      }
      const committedUi = (recovery.uiTransitions || []).filter(item => item.status === 'committed').at(-1);
      const recoveredUi = committedUi ? committedUi.uiTransition.after : uiOf(INITIAL);
      if (canonical(recoveredUi) !== canonical(expected.ui)) {
        violations.push(`${where}: UI state ${canonical(recoveredUi)} is not r${revision} ${canonical(expected.ui)}`);
      }
      if (revision < live) {
        // The engine committed r(revision+1) but its marker is not durable: its pending record must be, with the
        // optimistic transition from the state recovered here.
        const inFlight = model[revision + 1];
        const pending = (recovery.uiTransitions || []).filter(item => item.status === 'pending').at(-1);
        if (!pending) {
          violations.push(`${where}: r${revision + 1} was committed natively but has no durable record`);
        } else if (inFlight && canonical(pending.uiTransition.before) !== canonical(expected.ui)) {
          violations.push(`${where}: the pending record of r${revision + 1} does not start from r${revision}'s UI state`);
        }
      }
      const undoDocs = await historyChain(durable, options, 'undo');
      if (canonical(undoDocs) !== canonical(expected.undo)) {
        violations.push(`${where}: Undo history ${canonical(undoDocs)} is not r${revision}'s ${canonical(expected.undo)}`);
      }
      const redoDocs = await historyChain(durable, options, 'redo');
      if (canonical(redoDocs) !== canonical(expected.redo)) {
        violations.push(`${where}: Redo history ${canonical(redoDocs)} is not r${revision}'s ${canonical(expected.redo)}`);
      }
    }
  }
  return violations;
}

const VARIANTS = [
  { name: 'no checkpoints', checkpointEvery: 0, holdsForDurable: false },
  { name: 'checkpoint every 3 commits', checkpointEvery: 3, holdsForDurable: false },
  { name: 'engine holds for the pending record', checkpointEvery: 0, holdsForDurable: true },
  { name: 'engine holds, checkpoint every 2 commits', checkpointEvery: 2, holdsForDurable: true },
  { name: 'IndexedDB and OPFS store, checkpoint every 3 commits', checkpointEvery: 3, holdsForDurable: true, browser: true },
];

for (const variant of VARIANTS) {
  test(`a crash at any point between a native commit and a journal save recovers the same state (${variant.name})`, async () => {
    const timeline = await runScenario({ ...variant, drop: () => false });
    assert.ok(timeline.filter(event => event.type === 'native').length === STEPS.length);
    assert.ok(timeline.filter(event => event.type === 'save').length >= STEPS.length * 2);
    assert.deepEqual(await crashPointViolations(timeline), []);
  });
}

// The last entry of a save's state, and whether it is the save that first records that entry's status.
function lastEntryStatus(state) {
  return state.entries?.at(-1)?.status || null;
}

// Which save to lose: the first one that writes a given kind of record, after a few edits (so recovery has history).
const DROPS = [
  {
    name: 'the pending record of an edit (before the engine may commit)',
    pick: state => lastEntryStatus(state) === 'pending' && state.entries.at(-1).historyMode === 'edit',
  },
  {
    name: 'the committed marker of an edit (before the view is told)',
    pick: state => lastEntryStatus(state) === 'committed' && state.entries.at(-1).historyMode === 'edit',
  },
  {
    name: 'the pending record of an Undo',
    pick: state => lastEntryStatus(state) === 'pending' && state.entries.at(-1).historyMode === 'undo',
  },
  {
    name: 'the committed marker of an Undo',
    pick: state => lastEntryStatus(state) === 'committed' && state.entries.at(-1).historyMode === 'undo',
  },
  {
    name: 'the committed marker of a Redo',
    pick: state => lastEntryStatus(state) === 'committed' && state.entries.at(-1).historyMode === 'redo',
  },
];

for (const dropped of DROPS) {
  test(`the crash-point check catches a lost save: ${dropped.name}`, async () => {
    // Every variant: the periodic checkpoint's save comes after the view is told (until 2026-11-28 it came before and
    // repaired a lost marker of the Redo steps r4 and r10 in time, so the variant with a checkpoint every 2 commits
    // was left out here).
    for (const variant of VARIANTS) {
      // Lose every save that would be the first to write that kind of record for an entry: the kernel's later saves
      // repair the journal, so the window between is what the check must see.
      const seen = new Set();
      const timeline = await runScenario({
        ...variant,
        drop: state => {
          if (!dropped.pick(state)) return false;
          const id = `${state.entries.length}:${lastEntryStatus(state)}`;
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        },
      });
      const violations = await crashPointViolations(timeline);
      assert.ok(violations.length > 0, `${variant.name}: a lost save of ${dropped.name} went unnoticed`);
    }
  });
}

// journal-saves-hold-every-commit (1): an Undo or Redo writes the journal as an edit does, twice (its pending record,
// then its committed marker before the view is told); before, undo()/redo() saved a third time after the step.
test('an edit, an Undo and a Redo each write the journal twice', async () => {
  const timeline = [];
  const engine = createEngine({ timeline });
  const store = createLoggingStore(timeline);
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: DOCUMENT_KEY, checkpointEvery: 0 });
  const saves = () => timeline.filter(event => event.type === 'save').length;
  await kernel.execute({
    commands: [replace('a', 'a1')], inverseCommands: [replace('a', 'a0')], label: 'Edit a',
    uiTransition: { before: uiOf(INITIAL), after: uiOf({ ...INITIAL, a: 'a1' }), baseUiRevision: 0 },
  });
  assert.equal(saves(), 2);
  await kernel.undo();
  assert.equal(saves(), 4);
  await kernel.redo();
  assert.equal(saves(), 6);
  const stored = await store.load(DOCUMENT_KEY);
  assert.deepEqual(stored.entries.map(entry => [entry.historyMode, entry.status]),
    [['edit', 'committed'], ['undo', 'committed'], ['redo', 'committed']]);
});

// rapid-arrow-keys-recovery-bytes-unavailable: a quick next edit. A move registers the document as it stands as its
// Undo snapshot (engine-resident, durable with the edit's pending record) right after the edit before it was
// published, while the periodic checkpoint of that edit still runs on the execution tail (since 2026-11-28 after
// `onCommit`). On main 052c05091b the checkpoint's save took the snapshot's bytes out of the kernel although it had not
// written them (`#persist` cleared every snapshot), so the next save threw "PDF recovery resource bytes are
// unavailable" and every later save and queued edit failed; registered while the checkpoint was still taken, the
// snapshot was pruned ("PDF transaction resource is unavailable"). Every edit must commit and its snapshot be durable.
const snapshotHash = index => index.toString(16).padStart(64, '0');
const SNAPSHOT_MOMENTS = [
  { name: 'while the engine takes the checkpoint', at: 'engine' },
  { name: 'while the checkpoint is saved', at: 'save' },
];
for (const browser of [false, true]) {
  for (const moment of SNAPSHOT_MOMENTS) {
    test(`a quick next edit registered ${moment.name} keeps every edit and its snapshot (${browser ? 'IndexedDB and OPFS' : 'memory'} store)`, async () => {
      const timeline = [];
      const engine = createEngine({ timeline, encodesBindings: browser });
      const store = createLoggingStore(timeline, () => false, { browser });
      // The checkpoint the kernel takes after an edit waits at `moment.at` until the next edit has its snapshot.
      let gate = null;
      const hold = async at => {
        if (gate?.at !== at) return;
        const current = gate;
        gate = null;
        current.reached();
        await current.released;
      };
      const takeCheckpoint = engine.checkpoint;
      engine.checkpoint = async options => { await hold('engine'); return takeCheckpoint(options); };
      const save = store.save;
      store.save = async (key, state) => {
        if (state.checkpointRevision > 0 && state.checkpointBytes && !timeline.some(event =>
          event.type === 'save' && event.record?.checkpointRevision === state.checkpointRevision)) await hold('save');
        return save(key, state);
      };
      const kernel = new PdfSemanticKernel({ engine, store, documentKey: DOCUMENT_KEY, checkpointEvery: 1 });
      const errors = [];
      let snapshot = null;
      const EDITS = 5;
      for (let index = 1; index <= EDITS; index += 1) {
        const before = engine.doc.a;
        let reached;
        let release;
        gate = { at: moment.at, released: new Promise(resolve => { release = resolve; }) };
        const checkpointHeld = new Promise(resolve => { gate.reached = resolve; });
        try {
          await kernel.execute({
            commands: [replace('a', `a${index}`)],
            inverseCommands: snapshot
              ? [createPdfCommand({ commandId: `restore-${index}`, type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
                targetId: 'document', payload: { resourceHash: snapshot.hash } })]
              : [replace('a', before)],
            label: `Move ${index}`,
          });
        } catch (error) {
          errors.push(`edit ${index}: ${error.message}`);
        }
        // The edit is published; the next key press takes the document as its Undo snapshot while the checkpoint runs.
        await Promise.race([checkpointHeld, kernel.idle()]);
        reached = gate === null;
        snapshot = {
          hash: snapshotHash(index), kind: 'pdf-snapshot', bindings: [],
          bytes: new TextEncoder().encode(JSON.stringify(engine.doc)), engineResidentSessionId: engine.sessionId,
        };
        await kernel.registerResource(snapshot);
        release();
        assert.ok(reached, `edit ${index}: the checkpoint after it was held (${errors.join("; ") || "no error"})`);
      }
      await kernel.execute({ commands: [replace('b', 'b1')], inverseCommands: [replace('b', 'b0')], label: 'Last edit' })
        .catch(error => errors.push(`last edit: ${error.message}`));
      await kernel.idle();
      assert.deepEqual(errors, []);
      assert.equal(kernel.recoveryState.error ?? null, null);
      assert.equal(engine.doc.a, `a${EDITS}`);
      const record = await store.load(DOCUMENT_KEY);
      assert.deepEqual(record.entries.map(entry => entry.status), record.entries.map(() => 'committed'));
      // Every snapshot an Undo needs (all but the first edit's inverse) is in the record with its bytes.
      for (let index = 1; index < EDITS; index += 1) {
        const stored = await store.loadResource(DOCUMENT_KEY, snapshotHash(index));
        assert.ok(stored?.bytes?.byteLength > 0, `snapshot ${index} is durable`);
      }
    });
  }
}

// rapid-arrow-keys-recovery-bytes-unavailable (b): a committed marker that cannot be saved. The engine has committed
// the edit; on main 052c05091b the kernel then reported it refused (the view rolled the object back while PDFium kept
// the move, the canvas stayed behind it) and wrote the entry as rejected. The edit stands, the view is told, recovery
// reports itself limited until the next save writes the marker, and that save makes it durable again.
for (const browser of [false, true]) {
  test(`a committed marker that cannot be saved keeps the edit and the next save writes it (${browser ? 'IndexedDB and OPFS' : 'memory'} store)`, async () => {
    const timeline = [];
    const engine = createEngine({ timeline, encodesBindings: browser });
    let failMarker = false;
    const store = createLoggingStore(timeline, () => false, { browser });
    const save = store.save;
    store.save = async (key, state) => {
      if (failMarker && state.entries?.at(-1)?.status === 'committed') {
        failMarker = false;
        throw new Error('Injected journal write failure.');
      }
      return save(key, state);
    };
    const told = [];
    const recovery = [];
    const kernel = new PdfSemanticKernel({
      engine, store, documentKey: DOCUMENT_KEY, checkpointEvery: 0,
      onCommit: result => told.push(result.committedRevision),
      onRecoveryState: state => recovery.push(state.durable),
    });
    const edit = (target, text) => kernel.execute({
      commands: [replace(target, text)], inverseCommands: [replace(target, engine.doc[target])], label: `Edit ${target}`,
    });
    await edit('a', 'a1');
    failMarker = true;
    const result = await edit('b', 'b1');
    assert.equal(result.committedRevision, 2);
    assert.deepEqual(told, [1, 2]);
    assert.equal(kernel.recoveryState.durable, false);
    assert.deepEqual(engine.doc, { a: 'a1', b: 'b1', c: 'c0' });
    await edit('c', 'c1');
    assert.equal(kernel.recoveryState.durable, true);
    assert.deepEqual(recovery, [false, true]);
    const record = await store.load(DOCUMENT_KEY);
    assert.deepEqual(record.entries.map(entry => entry.status), ['committed', 'committed', 'committed']);
    // Recovery from that record gives the live document.
    const recovered = createEngine();
    const fresh = new PdfSemanticKernel({ engine: recovered, store: new MemoryCommandJournalStore(), documentKey: DOCUMENT_KEY });
    await fresh.recover({ record });
    assert.deepEqual(recovered.doc, engine.doc);
  });
}

// Other rapid sequences (rapid-arrow-keys-recovery-bytes-unavailable): Undo and Redo held right after quick edits. Each
// edit takes the document as its Undo snapshot right after the edit before it was published (while that edit's periodic
// checkpoint runs); then every Undo and afterwards every Redo is asked for at once, as a held Ctrl+Z / Ctrl+Y does, each
// with a checkpoint after it. No step may lose a snapshot ("recovery resource bytes are unavailable") or have it pruned
// ("transaction resource is unavailable"), the document ends where the steps put it, and the journal holds it.
for (const browser of [false, true]) {
  test(`Undo and Redo held after quick edits keep every step (${browser ? 'IndexedDB and OPFS' : 'memory'} store)`, async () => {
    const timeline = [];
    const engine = createEngine({ timeline, encodesBindings: browser });
    // The engine holds snapshots (as the worker's retained checkpoints) and restores one for an Undo.
    const held = new Map();
    engine.putResource = async resource => { held.set(resource.hash, resource.bytes.slice()); };
    engine.releaseResource = async hash => { held.delete(hash); };
    const apply = engine.applyTransaction;
    engine.applyTransaction = async (transaction, options = {}) => {
      const restore = transaction.commands.find(command => command.type === CommandType.DOCUMENT_RESTORE_SNAPSHOT);
      if (!restore) return apply(transaction, options);
      if (options.durable) await options.durable;
      const bytes = held.get(restore.payload.resourceHash);
      if (!bytes) throw new Error(`the engine does not hold snapshot ${restore.payload.resourceHash}`);
      engine.doc = JSON.parse(new TextDecoder().decode(bytes));
      engine.revision += 1;
      timeline.push({ type: 'native', revision: engine.revision, doc: { ...engine.doc } });
      return { transactionId: transaction.transactionId, committedRevision: engine.revision,
        effectDigest: `effect-${engine.revision}-${JSON.stringify(engine.doc)}`, dirtyPages: [] };
    };
    const store = createLoggingStore(timeline, () => false, { browser });
    const kernel = new PdfSemanticKernel({ engine, store, documentKey: DOCUMENT_KEY, checkpointEvery: 1 });
    const errors = [];
    const EDITS = 8;
    for (let index = 1; index <= EDITS; index += 1) {
      const bytes = new TextEncoder().encode(JSON.stringify(engine.doc));
      const hash = (0x100 + index).toString(16).padStart(64, '0');
      held.set(hash, bytes.slice());
      await kernel.registerResource({ hash, kind: 'pdf-snapshot', bindings: [], bytes, engineResidentSessionId: engine.sessionId });
      await kernel.execute({
        commands: [replace('a', `a${index}`)],
        inverseCommands: [createPdfCommand({ commandId: `held-restore-${index}`, type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
          targetId: 'document', payload: { resourceHash: hash } })],
        label: `Move ${index}`,
      }).catch(error => errors.push(`edit ${index}: ${error.message}`));
    }
    const hold = direction => Promise.all(Array.from({ length: EDITS }, (_value, index) => kernel[direction]()
      .catch(error => errors.push(`${direction} ${index + 1}: ${error.message}`))));
    await hold('undo');
    const undone = engine.doc.a;
    await hold('redo');
    const redone = engine.doc.a;
    await hold('undo');
    await hold('redo');
    await kernel.idle?.();
    assert.deepEqual(errors, []);
    assert.equal(kernel.recoveryState.error ?? null, null);
    assert.deepEqual({ undone, redone, end: engine.doc.a }, { undone: 'a0', redone: `a${EDITS}`, end: `a${EDITS}` });
    const record = await store.load(DOCUMENT_KEY);
    assert.deepEqual(record.entries.map(entry => entry.status), record.entries.map(() => 'committed'));
    assert.equal(record.entries.length, EDITS * 5);
    // The last checkpoint is the document as it ends; every snapshot the Undo history needs is durable with its bytes.
    assert.equal(record.checkpointRevision, engine.revision);
    assert.equal(JSON.parse(new TextDecoder().decode(record.checkpointBytes)).a, `a${EDITS}`);
    for (let index = 1; index <= EDITS; index += 1) {
      const stored = await store.loadResource(DOCUMENT_KEY, (0x100 + index).toString(16).padStart(64, '0'));
      assert.ok(stored?.bytes?.byteLength > 0, `snapshot ${index} is durable`);
    }
  });
}
