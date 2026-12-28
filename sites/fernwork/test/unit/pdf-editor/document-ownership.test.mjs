// Two browser tabs on the same drafts (phone-back-key-rest, F06b): who edits a document, how it goes to another tab, and
// that no tab writes over a newer state.
import assert from 'node:assert/strict';
import test from 'node:test';

import { TabDocuments } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/document-ownership.js';
import { createDurableWorkspaceDocs } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/durable-workspace-docs.js';
import {
  claimSharedDocuments, readSharedWorkspace, writeSharedWorkspace,
} from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/shared-workspace.js';
import { claimOrphanWorkspaces } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/desktop-windows.js';
import { IndexedDbCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';

/** One turn of the event loop, without a timer. */
const turn = () => new Promise(resolve => setImmediate(resolve));
let underWay = 0;
/** Every message between the tabs has arrived, and so have the answers to it. */
async function quietChannel() {
  do await turn(); while (underWay);
}

/**
 * The tabs' clock (docs/testing/STRATEGY.md, "Unit-Tests messen keine Zeit"): it stands still until `play` moves it to
 * the next timer, once every message under way has arrived. How full the machine is changes nothing.
 */
function stagedClock() {
  let now = 0;
  let next = 0;
  const pending = new Map();
  const add = (run, ms, every) => { next += 1; pending.set(next, { run, at: now + ms, every }); return next; };
  const clock = {
    get now() { return now; },
    timers: {
      setTimeout: (run, ms) => add(run, ms, 0),
      setInterval: (run, ms) => add(run, ms, ms),
      clearTimeout: id => { pending.delete(id); },
      clearInterval: id => { pending.delete(id); },
      addEventListener() {}, removeEventListener() {},
    },
    /** Resolves `ms` later on this clock. */
    after: ms => new Promise(resolve => { add(resolve, ms, 0); }),
    async play(promise) {
      let settled = false;
      Promise.resolve(promise).then(() => { settled = true; }, () => { settled = true; });
      for (;;) {
        await quietChannel();
        if (settled) return promise;
        const [id, timer] = [...pending].sort((left, right) => left[1].at - right[1].at)[0];
        now = timer.at;
        if (timer.every) timer.at += timer.every; else pending.delete(id);
        timer.run();
      }
    },
  };
  return clock;
}

/** Web Locks for several tabs of one browser: `ifAvailable` and `steal`. */
function browserLocks() {
  const held = new Map();
  return {
    request(name, options, callback) {
      const current = held.get(name);
      if (current && options.ifAvailable) return Promise.resolve(callback(null));
      if (current && options.steal) { held.delete(name); current.reject(new Error('AbortError')); }
      return new Promise((resolve, reject) => {
        const entry = { reject };
        held.set(name, entry);
        Promise.resolve(callback({ name })).then(value => {
          if (held.get(name) === entry) held.delete(name);
          resolve(value);
        }, reject);
      });
    },
  };
}

/** Messages between the tabs. A frozen tab never reads them, a busy one (its page computes) reads them afterwards. */
function broadcast() {
  const channels = new Set();
  return () => {
    const waiting = [];
    let busy = false;
    const channel = {
      frozen: false,
      onmessage: null,
      get busy() { return busy; },
      set busy(value) {
        busy = value;
        if (!busy) for (const data of waiting.splice(0)) channel.onmessage?.({ data });
      },
      postMessage(data) {
        for (const other of channels) {
          if (other === channel) continue;
          underWay += 1;
          setImmediate(() => { underWay -= 1; other.receive(data); });
        }
      },
      receive(data) {
        if (channel.frozen) return;
        if (busy) waiting.push(data);
        else channel.onmessage?.({ data });
      },
      close() { channels.delete(channel); },
    };
    channels.add(channel);
    return channel;
  };
}

function browser() {
  const locks = browserLocks();
  const open = broadcast();
  const clock = stagedClock();
  const tab = (tabId, options = {}) => {
    const channel = open();
    const documents = new TabDocuments({ tabId, locks, storage: null, timers: clock.timers, channel: () => channel, ...options });
    return Object.assign(documents, { channel });
  };
  return { tab, clock };
}

test('a second tab cannot take a document the first one edits, also not one in its background', async () => {
  const { tab, clock } = browser();
  const first = tab('one');
  const second = tab('two');
  assert.deepEqual(await Promise.all(['a', 'b'].map(id => first.acquire(id))), [true, true]);
  assert.equal(await clock.play(second.acquire('b')), false);
  assert.equal(second.isElsewhere('b'), true);
  assert.throws(() => second.leaseFor('b').assertWritable(), { code: 'writer-lease-unavailable' });
  first.leaseFor('b').assertWritable();
});

test('"Continue here": the first tab finishes and saves before the second one reads and writes', async () => {
  const { tab, clock } = browser();
  const steps = [];
  const first = tab('one');
  const second = tab('two', { silentAfter: 3, claim: async ids => { steps.push(`claim ${ids}`); } });
  await first.acquire('a');
  assert.equal(await clock.play(second.acquire('a')), false);
  first.setHost({ handOver: async () => {
    first.leaseFor('a').assertWritable();
    await clock.after(6_000); // a slow save, three times as long as a silent tab is waited for
    steps.push('saved');
    return true;
  } });
  const result = await clock.play(second.takeOver('a', async () => {
    assert.throws(() => second.leaseFor('a').assertWritable(), undefined, 'no writing before the stored state is here');
    steps.push('adopted');
  }));
  assert.equal(result, 'taken');
  assert.deepEqual(steps, ['saved', 'claim a', 'adopted']);
  assert.equal(first.isElsewhere('a'), true);
  assert.equal(second.isHere('a'), true);
  assert.equal(await clock.play(first.takeOver('a')), 'taken', 'and back again');
  assert.equal(second.isElsewhere('a'), true);
});

test('a tab that cannot finish keeps its document', async () => {
  const { tab, clock } = browser();
  const first = tab('one');
  const second = tab('two');
  await first.acquire('a');
  assert.equal(await clock.play(second.acquire('a')), false);
  first.setHost({ handOver: async () => false });
  assert.equal(await clock.play(second.takeOver('a')), 'busy');
  assert.equal(first.isHere('a'), true);
  assert.equal(second.isElsewhere('a'), true);
});

test('a frozen tab loses the document and settles it when it runs again; a closed one holds nothing', async () => {
  const { tab, clock } = browser();
  const first = tab('one');
  const second = tab('two', { silentAfter: 3 });
  await first.acquire('a');
  assert.equal(await clock.play(second.acquire('a')), false);
  const lost = [];
  first.setHost({ lost: async id => { lost.push(id); first.leaseFor(id).assertWritable(); }, handOver: async () => true });
  first.channel.frozen = true;
  assert.equal(await clock.play(second.takeOver('a')), 'taken');
  await quietChannel();
  assert.deepEqual(lost, ['a']);
  assert.equal(first.isElsewhere('a'), true);
  await second.close();
  assert.equal(await clock.play(first.takeOver('a')), 'taken');
});

test('a tab that computes for seconds and then saves is waited for, not taken for dead', async () => {
  const { tab, clock } = browser();
  const steps = [];
  const first = tab('one');
  const second = tab('two');
  await first.acquire('a');
  await clock.play(second.acquire('a'));
  first.setHost({ lost: async () => { steps.push('lost'); }, handOver: async () => { steps.push('saved'); return true; } });
  first.channel.busy = true;
  const taken = second.takeOver('a', async () => { steps.push('adopted'); });
  await clock.play(clock.after(8_000));
  assert.deepEqual(steps, []);
  first.channel.busy = false;
  assert.equal(await clock.play(taken), 'taken');
  assert.deepEqual(steps, ['saved', 'adopted']);
});

/** An IndexedDB whose readwrite transactions run one after the other. */
function database(rows = {}) {
  const stores = new Map(Object.entries(rows).map(([name, entries]) => [name, new Map(entries)]));
  const reads = [];
  let tail = Promise.resolve();
  return {
    stores,
    reads,
    objectStoreNames: { contains: () => true },
    transaction(names) {
      const transaction = { oncomplete: null, onerror: null, onabort: null, error: null };
      const queue = [];
      const writes = [];
      let aborted = false;
      transaction.abort = () => { aborted = true; };
      transaction.objectStore = name => {
        const store = stores.get(name);
        const request = run => { const pending = {}; queue.push([pending, run]); return pending; };
        const key = value => value.id ?? value.key ?? value.documentKey;
        return {
          get: id => request(() => { reads.push(id); return store.get(id); }),
          getAll: () => request(() => [...store.values()]),
          put: value => request(() => { writes.push(() => store.set(key(value), structuredClone(value))); }),
          delete: id => request(() => { writes.push(() => store.delete(id)); }),
        };
      };
      assert.ok(names);
      tail = tail.then(async () => {
        for (let idle = 0; idle < 3 && !aborted; idle += 1) {
          while (queue.length && !aborted) {
            const [pending, run] = queue.shift();
            pending.result = run();
            pending.onsuccess?.();
            idle = 0;
            await Promise.resolve();
          }
          await turn();
        }
        if (aborted) { transaction.onabort?.(); return; }
        for (const write of writes) write();
        transaction.oncomplete?.();
      });
      return transaction;
    },
  };
}

const doc = (id, text) => ({ id, text });
const save = (db, tabId, docs, options = {}) => writeSharedWorkspace(db, 'workspaces', {
  workspaceId: 'default', tabId, docs, shown: docs.map(item => item.id), owns: () => true, ...options,
});
const stored = db => db.stores.get('workspaces').get('default').docs.map(item => `${item.id}:${item.text}`);

test('a tab that only reads a draft writes nothing: not its older copy, not its page', async () => {
  const db = database({ workspaces: [['default', { id: 'default', docs: [doc('a', 'old')], activeDocId: 'a', activePage: 3, savedAt: 1 }]] });
  const second = await readSharedWorkspace(db, 'workspaces', 'default');
  let first = await save(db, 'one', [doc('a', 'new')], { view: { activeDocId: 'a', activePage: 5 } });
  const before = structuredClone(db.stores.get('workspaces'));
  const looked = await save(db, 'two', [doc('a', 'old')], { owns: () => false, known: second, view: { activeDocId: 'a', activePage: 0 } });
  assert.deepEqual(db.stores.get('workspaces'), before);
  assert.deepEqual(looked.refused, [], 'not a loss: it never had the document');
  const other = await save(db, 'two', [doc('a', 'old'), doc('b', 'mine')], { owns: id => id === 'b', known: looked, view: { activeDocId: 'a', activePage: 0 } });
  assert.deepEqual(stored(db), ['a:new', 'b:mine']);
  assert.equal(other.record.activePage, 5);
  first = await save(db, 'one', [doc('a', 'newer')], { owns: id => id === 'a', known: first });
  assert.deepEqual(stored(db), ['a:newer', 'b:mine'], 'a document opened in the other tab stays');
  await save(db, 'one', [], { owns: id => id === 'a', known: first });
  assert.deepEqual(stored(db), ['b:mine'], 'closed where it was edited');
});

test('a tab that was frozen while another continued its document is refused', async () => {
  const db = database({ workspaces: [] });
  const known = await save(db, 'one', [doc('a', 'first')]);
  const second = await readSharedWorkspace(db, 'workspaces', 'default');
  await claimSharedDocuments(db, 'workspaces', 'default', 'two', ['a']);
  await save(db, 'two', [doc('a', 'second')], { known: second });
  const late = await save(db, 'one', [doc('a', 'stale')], { known });
  assert.deepEqual(late.refused, ['a']);
  assert.deepEqual(stored(db), ['a:second']);
  await save(db, 'one', [], { known: late });
  assert.deepEqual(stored(db), ['a:second'], 'nor can it remove the document');
});

test('an older state never replaces a newer one, even from a tab that believes it may write', async () => {
  const db = database({ workspaces: [] });
  await save(db, 'one', [doc('a', '1')]);
  const second = await readSharedWorkspace(db, 'workspaces', 'default');
  const first = await readSharedWorkspace(db, 'workspaces', 'default');
  await save(db, 'one', [doc('a', '2')], { known: first });
  const late = await save(db, 'two', [doc('a', 'from 1')], { known: second });
  assert.deepEqual(late.refused, ['a']);
  assert.deepEqual(stored(db), ['a:2']);
  const current = await readSharedWorkspace(db, 'workspaces', 'default');
  await save(db, 'two', [doc('a', '3')], { known: current });
  assert.deepEqual(stored(db), ['a:3'], 'on top of the state it has read it may');
});

test('a tab is never kept out by a state it wrote itself', async () => {
  const db = database({ workspaces: [] });
  const known = await save(db, 'one', [doc('a', '1')]);
  const workspaces = structuredClone(db.stores.get('workspaces'));
  const lost = await save(db, 'one', [doc('a', '2')], { known });
  db.stores.set('workspaces', workspaces); // the second save did not reach the disk after all
  const next = await save(db, 'one', [doc('a', '3')], { known: lost });
  assert.deepEqual(next.refused, []);
  assert.deepEqual(stored(db), ['a:3']);
  assert.deepEqual((await save(db, 'one', [doc('a', '4')])).refused, [], 'nor after it forgot what it knew');
});

test('one tab alone does not read the record back; another tab’s save is read', async () => {
  const db = database({ workspaces: [] });
  let known = await save(db, 'one', [doc('a', '1')]);
  db.reads.length = 0;
  known = await save(db, 'one', [doc('a', '2')], { known });
  assert.deepEqual(db.reads, ['#shared:default']);
  await save(db, 'two', [doc('b', '1')], { owns: id => id === 'b' });
  const next = await save(db, 'one', [doc('a', '3')], { owns: id => id === 'a', known });
  assert.equal(next.reread, true);
  assert.deepEqual(stored(db), ['a:3', 'b:1']);
  assert.ok(next.record.docSavedAt.a >= next.record.docSavedAt.b);
});

test('the row beside the record is no window of the desktop app', async () => {
  const db = database({ workspaces: [] });
  await save(db, 'one', [doc('a', '1')]);
  assert.deepEqual(await claimOrphanWorkspaces(db, 'workspaces', 'default'), []);
  assert.ok(db.stores.get('workspaces').has('#shared:default'));
});

test('the journal refuses a tab after another one claimed the document', async () => {
  const db = database({ documents: [], resources: [] });
  // The store opens the database itself; its store names are its own.
  const names = [];
  const transaction = db.transaction;
  db.transaction = (name, mode) => {
    for (const item of [name].flat()) if (!db.stores.has(item)) { db.stores.set(item, new Map()); names.push(item); }
    return transaction(name, mode);
  };
  const indexedDb = { open() {
    const request = {};
    queueMicrotask(() => { request.result = db; request.onsuccess(); });
    return request;
  } };
  const journal = writerId => new IndexedDbCommandJournalStore({ indexedDb, storageManager: null, writerId });
  const first = journal('one');
  const second = journal('two');
  await first.save('a', { entries: ['first'], resources: [] });
  await second.claim(['a']);
  await second.save('a', { entries: ['first', 'second'], resources: [] });
  await assert.rejects(first.save('a', { entries: ['stale'], resources: [] }), { code: 'writer-lease-unavailable' });
  assert.deepEqual((await second.load('a')).entries, ['first', 'second']);
});

test('unknown entries survive two saves, a cache update and a close without blocking valid drafts', async () => {
  const unknown = [null, {}, { id: '', payload: 'keep' }, { id: 8, workspaceVersion: 1 }];
  const db = database({ workspaces: [['default', { id: 'default', docs: [...unknown, doc('a', 'old')] }]] });
  const cache = createDurableWorkspaceDocs();
  let known = await readSharedWorkspace(db, 'workspaces', 'default');
  cache.readRecord(known.record);
  for (const value of ['one', 'two']) {
    const next = doc('a', value);
    known = await save(db, 'tab', [next], { known, compact: () => assert.fail('unknown entry compacted') });
    cache.wroteDocuments(known.record, [next]);
    assert.ok(cache.holds(next, 0));
    assert.deepEqual(known.record.docs, [...unknown, next]);
    assert.deepEqual(Object.keys(known.record.docSavedAt), ['a']);
    assert.equal(known.record.activeDocId, 'a');
  }
  cache.forget('a');
  assert.deepEqual(cache.record.docs, unknown);
  await save(db, 'tab', [], { known });
  assert.deepEqual((await readSharedWorkspace(db, 'workspaces', 'default')).record.docs, unknown);
});

test('an aborted close cannot remove a draft from an active or queued transaction', async () => {
  const db = database({ workspaces: [['default', { id: 'default', docs: [doc('a', 'keep')] }]] });
  const controller = new AbortController();
  const discard = () => save(db, 'tab', [], { signal: controller.signal });
  const first = discard();
  await turn();
  await turn();
  controller.abort();
  await assert.rejects(first);
  await assert.rejects(discard());
  assert.deepEqual(stored(db), ['a:keep']);
});
