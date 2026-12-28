// The kernel journal keeps equal parts once (interne Notiz journal-layer-order-copies-per-step): before the fix,
// every edit+Undo pair kept three more copies of the page's layer order and about five of the edited line's text edit,
// in memory and in the stored journal, without bound.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { JournalValuePool } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-value-pool.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

test('the pool hands out one deeply frozen instance per equal value, exactly as given', () => {
  const pool = new JournalValuePool();
  const first = pool.intern({ page: { order: ['text:a', 'text:b'], size: 1 }, flag: true });
  const second = pool.intern({ page: { order: ['text:a', 'text:b'], size: 1 }, flag: true });
  assert.equal(first, second);
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.page) && Object.isFrozen(first.page.order));
  assert.ok(pool.owns(first) && pool.owns(first.page.order) && !pool.owns({}));
  assert.equal(pool.intern(first), first);
  // A part shared with another value is the same instance.
  assert.equal(pool.intern({ other: ['text:a', 'text:b'] }).other, first.page.order);
  // Key order, undefined, -0 and the kind of container are part of the value.
  assert.notEqual(pool.intern({ a: 1, b: 2 }), pool.intern({ b: 2, a: 1 }));
  assert.notEqual(pool.intern({ a: undefined }), pool.intern({}));
  assert.ok(Object.prototype.hasOwnProperty.call(pool.intern({ a: undefined }), 'a'));
  assert.ok(Object.is(pool.intern([-0])[0], -0));
  assert.notEqual(pool.intern([-0]), pool.intern([0]));
  assert.notEqual(pool.intern([]), pool.intern({}));
  assert.notEqual(pool.intern(['1']), pool.intern([1]));
  assert.notEqual(pool.intern([null]), pool.intern([undefined]));
  const proto = pool.intern(JSON.parse('{"__proto__": {"x": 1}}'));
  assert.deepEqual(Object.keys(proto), ['__proto__']);
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  assert.throws(() => pool.intern({ at: new Date(0) }), /plain data/);
  assert.throws(() => pool.intern({ n: Number.NaN }), /plain data/);
});

test('the pool stays bounded and still answers equal values after its generations turn over', () => {
  const pool = new JournalValuePool({ generationSize: 4 });
  const kept = pool.intern({ kept: ['x'] });
  for (let index = 0; index < 50; index += 1) {
    pool.intern({ value: index });
    // Used again within each generation, so it moves along.
    assert.equal(pool.intern({ kept: ['x'] }), kept);
  }
  const gone = pool.intern({ value: 0 });
  assert.deepEqual(gone, { value: 0 });
  assert.ok(Object.isFrozen(gone));
});

function pageKeys(count) {
  return Array.from({ length: count }, (_value, index) => `text:p1:txt:native:${index}`);
}

// Fresh copies on every call, as the view's editable snapshots are (editableDocSnapshot clones).
function editableState(bold, size = 3000) {
  return {
    pages: [{ id: 'p1', width: 595, height: 842 }],
    layerOrder: { p1: pageKeys(size) },
    textEdits: {
      'p1:txt:native:40': {
        objectId: 'obj-40', stableId: 'stable-40', pageId: 'p1', currentText: 'Label 40',
        primitives: { fontSize: 9, bold }, geometry: { x: 10, y: 20, w: 50, h: 9 },
      },
    },
  };
}

function command(id, bold) {
  return createPdfCommand({ commandId: id, type: CommandType.TEXT_REPLACE, targetId: 'stable-40',
    payload: { text: bold ? 'Label 40 bold' : 'Label 40' } });
}

// Distinct objects reachable from `root`, and how many of them are page-sized arrays of strings.
function reachable(root) {
  const seen = new Set();
  const stack = [root];
  let pageSizedLists = 0;
  while (stack.length) {
    const value = stack.pop();
    if (value === null || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value) && value.length >= 2500 && typeof value[0] === 'string') pageSizedLists += 1;
    for (const item of Object.values(value)) stack.push(item);
  }
  return { objects: seen.size, pageSizedLists };
}

test('edit+Undo pairs add no copies of unchanged UI state or payloads to the journal (growth per step)', async () => {
  const store = new MemoryCommandJournalStore();
  const engine = {
    sessionId: 'journal-sharing',
    revision: 0,
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [],
        targetPageIds: { 'stable-40': 'p1' }, linePieces: { 'stable-40': ['stable-40', 'stable-41'] } };
    },
    async checkpoint() { return { revision: this.revision, bytes: new Uint8Array([1]) }; },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'journal-sharing', checkpointEvery: 0 });
  const durable = [];
  const live = [];
  for (let pair = 1; pair <= 8; pair += 1) {
    await kernel.execute({
      commands: [command(`bold-${pair}`, true)],
      inverseCommands: [command(`plain-${pair}`, false)],
      label: 'Bold',
      uiTransition: { before: editableState(false), after: editableState(true), baseUiRevision: engine.revision },
      // The confirmed state differs from the optimistic one in the line's geometry only.
      finalizeUiTransition: (_result, transition) => {
        const after = editableState(true);
        after.textEdits['p1:txt:native:40'].geometry.w = 52;
        return { ...transition, after };
      },
    });
    const confirmed = editableState(true);
    confirmed.textEdits['p1:txt:native:40'].geometry.w = 52;
    await kernel.undo({
      uiTransition: { before: confirmed, after: editableState(false), baseUiRevision: engine.revision },
    });
    durable.push(reachable((await store.load('journal-sharing')).entries));
    live.push(reachable(kernel.entries));
  }
  const entries = kernel.entries;
  assert.equal(entries.length, 16);
  const order = entries[0].uiTransition.before.layerOrder.p1;
  for (const entry of entries) {
    assert.equal(entry.targetPageIds, entries[0].targetPageIds);
    assert.equal(entry.linePieces, entries[0].linePieces);
    assert.ok(Object.isFrozen(entry.linePieces['stable-40']));
    assert.equal(entry.uiTransition.before.layerOrder.p1, order);
    assert.equal(entry.uiTransition.after.layerOrder.p1, order);
  }
  // The optimistic state stays beside the confirmed one (they differ) and shares everything else.
  assert.ok(entries[0].uiTransition.optimisticAfter);
  assert.equal(entries[0].uiTransition.optimisticAfter.layerOrder, entries[0].uiTransition.after.layerOrder);
  assert.equal(entries[0].uiTransition.optimisticAfter.pages, entries[0].uiTransition.before.pages);
  // Undo replays the edit's inverse payload; the Undo entry holds the same instance.
  assert.equal(entries[1].transaction.commands[0].payload, entries[0].inverseCommands[0].payload);
  assert.equal(entries[1].inverseCommands[0].payload, entries[0].transaction.commands[0].payload);
  assert.equal(entries[2].transaction.commands[0].payload, entries[0].transaction.commands[0].payload);
  // Hard check of the growth per step: one page-sized list in all, in memory and in the stored journal, and the same
  // small number of objects per pair (entry records, command shells, the transitions' own nodes), never a snapshot.
  for (const counts of [...durable, ...live]) assert.equal(counts.pageSizedLists, 1);
  for (const series of [durable, live]) {
    const perPair = series.slice(1).map((counts, index) => counts.objects - series[index].objects);
    assert.ok(perPair.every(growth => growth === perPair[0]), `objects per pair ${perPair}`);
    assert.ok(perPair[0] <= 16, `objects per pair ${perPair[0]}`);
  }
});

test('a confirmed state equal to the optimistic one is stored once (no optimisticAfter)', async () => {
  const store = new MemoryCommandJournalStore();
  const engine = {
    sessionId: 'journal-same-confirmed',
    revision: 0,
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: 'same', dirtyPages: [] };
    },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'journal-same-confirmed', checkpointEvery: 0 });
  await kernel.execute({
    commands: [command('bold', true)],
    inverseCommands: [command('plain', false)],
    uiTransition: { before: editableState(false, 10), after: editableState(true, 10), baseUiRevision: 0 },
    finalizeUiTransition: (_result, transition) => ({ ...transition, after: editableState(true, 10) }),
  });
  const [entry] = kernel.entries;
  assert.equal(Object.prototype.hasOwnProperty.call(entry.uiTransition, 'optimisticAfter'), false);
  const stored = (await store.load('journal-same-confirmed')).entries[0].uiTransition;
  assert.deepEqual(stored, { before: editableState(false, 10), after: editableState(true, 10), baseUiRevision: 0 });
});

test('a journal stored before the fix (independent copies) recovers and is shared from then on', async () => {
  const store = new MemoryCommandJournalStore();
  const transition = (bold, revision) => ({
    before: editableState(!bold), after: editableState(bold), optimisticAfter: editableState(bold),
    baseUiRevision: revision,
  });
  const entry = (index, bold, historyMode) => ({
    label: historyMode === 'undo' ? 'Undo Bold' : 'Bold',
    transactionId: `old-${index}`,
    baseRevision: index,
    createdAt: 1,
    commands: [command(`old-${index}`, bold)],
    resourceHashes: [],
    inverseCommands: [command(`old-${index}-inverse`, !bold)],
    status: 'committed',
    committedRevision: index + 1,
    effectDigest: `old-effect-${index}`,
    rejection: null,
    historyMode,
    historyLabel: 'Bold',
    uiTransition: transition(bold, index),
    uiTransitionFinalizationError: null,
  });
  await store.save('journal-old', {
    entries: [entry(0, true, 'edit'), entry(1, false, 'undo')],
    checkpointRevision: 0,
    checkpointBytes: null,
    checkpointBindings: [],
    resources: [],
  });
  const engine = {
    sessionId: 'journal-old-session',
    revision: 0,
    async applyTransaction() {
      this.revision += 1;
      return { committedRevision: this.revision, effectDigest: `effect-${this.revision}`, dirtyPages: [] };
    },
  };
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'journal-old', checkpointEvery: 0 });
  const recovered = await kernel.recover();
  assert.equal(recovered.recoveredTransactions, 2);
  assert.equal(kernel.canRedo, true);
  const [edit, undo] = kernel.entries;
  assert.equal(edit.uiTransition.after.layerOrder, undo.uiTransition.before.layerOrder);
  assert.equal(edit.uiTransition.optimisticAfter, undefined);
  assert.deepEqual(recovered.uiTransitions[0].uiTransition.after, editableState(true));
});
