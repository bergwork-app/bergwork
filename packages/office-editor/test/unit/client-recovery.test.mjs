import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOfficeClient } from '../../src/runtime/client.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A worker double with the protocol of office-worker.js: the "document" is a string, `poison` traps like a Rust panic. */
function makeFactory({ trapOn = () => false } = {}) {
  const made = [];
  const factory = () => {
    const state = { text: null, ops: [], dead: false, terminated: false };
    const worker = {
      state,
      terminate() { state.terminated = true; },
      postMessage({ id, op, args }) {
        queueMicrotask(() => {
          const reply = (r) => worker.onmessage({ data: { id, ok: true, r, ms: 1 } });
          const fail = (error, trap = false) => worker.onmessage({ data: { id, ok: false, error, trap } });
          if (state.dead) return fail('unreachable', true);
          state.ops.push(op === 'call' ? `${args.method}:${args.args[0]}` : op);
          if (op === 'init') return reply({ loadMs: 5 });
          if (op === 'open') {
            const text = dec.decode(args.bytes);
            if (text === 'CORRUPT') return fail('not a docx');
            if (text === 'PANIC-ON-OPEN') { state.dead = true; return fail('unreachable', true); }
            state.text = text;
            return reply({ info: { pages: [], dirty: false } });
          }
          if (op === 'blank') { state.text = ''; return reply({ info: { pages: [], dirty: false } }); }
          if (op === 'save') { state.saved = args.name; return reply({ bytes: enc.encode(state.text).buffer }); }
          if (op === 'call') {
            const [id0, json] = args.args;
            if (args.method === 'run') {
              const p = JSON.parse(json);
              if (trapOn(id0, p, state)) { state.dead = true; return fail('unreachable', true); }
              if (id0 === 'text.insert') state.text += p.text;
              return reply({ ok: true, dirty: true });
            }
            if (args.method === 'pointer') { state.text += `<${args.args[3]}>`; return reply({ caret: null, dirty: false }); }
            if (args.method === 'info') return reply({ text: state.text, dirty: true });
          }
          return fail(`unexpected ${op}`);
        });
      },
    };
    made.push(worker);
    return worker;
  };
  return { factory, made };
}

const runtime = { js: 'x.js', wasm: 'x.wasm' };
const textOf = async (client) => (await client.info()).text;

test('open, edit, read: document.* reads are not journaled', async () => {
  const { factory } = makeFactory();
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.open({ name: 'a.docx', bytes: enc.encode('Hello') });
  await client.run('text.insert', { text: ' world' });
  await client.run('document.text');
  await client.run('format.state');
  assert.equal(client.journalLength, 1);
  assert.equal(await textOf(client), 'Hello world');
  assert.equal(client.dirty, true);
});

test('a trap starts a new worker, replays the journal without the failed call and reports onRecovered', async () => {
  const { factory, made } = makeFactory({ trapOn: (id, p) => p.text === 'BOOM' });
  const events = [];
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory, onRecovered: (e) => events.push(e) });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await client.run('text.insert', { text: 'B' });
  await client.run('text.insert', { text: 'C' });
  await assert.rejects(client.run('text.insert', { text: 'BOOM' }), (e) => e.recovered === true);
  assert.equal(made.length, 2);
  assert.equal(made[0].state.terminated, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].replayed, 2);
  assert.equal(events[0].dropped, 0);
  assert.equal(await textOf(client), 'ABC');
  // The client keeps working on the new worker.
  await client.run('text.insert', { text: 'D' });
  assert.equal(await textOf(client), 'ABCD');
  assert.equal(client.recoveries, 1);
});

test('save as docx makes the saved bytes the base and empties the journal', async () => {
  const { factory, made } = makeFactory({ trapOn: (id, p) => p.text === 'BOOM' });
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await client.run('text.insert', { text: 'B' });
  const saved = await client.save('a.docx');
  assert.equal(dec.decode(saved), 'AB');
  assert.equal(client.journalLength, 0);
  assert.equal(client.dirty, false);
  await client.run('text.insert', { text: 'C' });
  await assert.rejects(client.run('text.insert', { text: 'BOOM' }), (e) => e.recovered);
  assert.equal(made.length, 2);
  assert.equal(await textOf(client), 'ABC');
});

test('save as pdf leaves base and journal alone', async () => {
  const { factory } = makeFactory();
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await client.run('text.insert', { text: 'B' });
  await client.save('a.pdf');
  assert.equal(client.journalLength, 1);
});

test('an entry that traps again while replaying is dropped from the journal', async () => {
  let armed = false;
  const { factory } = makeFactory({ trapOn: (id, p) => p.text === 'POISON' && armed || p.text === 'BOOM' });
  const events = [];
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory, onRecovered: (e) => events.push(e) });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await client.run('text.insert', { text: 'x' });
  await client.run('text.insert', { text: 'POISON' }); // fine the first time
  await client.run('text.insert', { text: 'y' });
  armed = true;
  await assert.rejects(client.run('text.insert', { text: 'BOOM' }), (e) => e.recovered);
  assert.equal(events[0].dropped, 1);
  assert.equal(await textOf(client), 'Axy');
  assert.equal(client.journalLength, 2);
});

test('consecutive drags are journaled as one', async () => {
  const { factory } = makeFactory();
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.open({ name: 'a.docx', bytes: enc.encode('') });
  await client.pointer(0, 1, 1, 'down');
  for (let i = 0; i < 20; i += 1) await client.pointer(0, i, 1, 'drag');
  assert.equal(client.journalLength, 2);
});

test('a file that fails to open (engine error) keeps the previous document as the base', async () => {
  const { factory } = makeFactory({ trapOn: (id, p) => p.text === 'BOOM' });
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await assert.rejects(client.open({ name: 'b.docx', bytes: enc.encode('CORRUPT') }), /not a docx/);
  await assert.rejects(client.run('text.insert', { text: 'BOOM' }), (e) => e.recovered);
  assert.equal(await textOf(client), 'A');
});

test('a panic while opening restores the previous document', async () => {
  const { factory } = makeFactory();
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await client.run('text.insert', { text: 'B' });
  await assert.rejects(client.open({ name: 'bad.docx', bytes: enc.encode('PANIC-ON-OPEN') }), (e) => e.recovered);
  assert.equal(await textOf(client), 'AB');
});

test('blank documents are recovered as blank', async () => {
  const { factory } = makeFactory({ trapOn: (id, p) => p.text === 'BOOM' });
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.blank({ name: 'new.docx', locale: 'de-DE' });
  await client.run('text.insert', { text: 'Hi' });
  await assert.rejects(client.run('text.insert', { text: 'BOOM' }), (e) => e.recovered);
  assert.equal(await textOf(client), 'Hi');
});

test('an uncaught worker error counts as a trap', async () => {
  const { factory, made } = makeFactory();
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await client.run('text.insert', { text: 'B' });
  const pending = client.run('text.insert', { text: 'C' });
  // Crash the worker before it answers the next call.
  made[0].postMessage = () => made[0].onerror({ message: 'oops' });
  await assert.rejects(pending, (e) => e.recovered);
  assert.equal(await textOf(client), 'AB');
});

test('a silent checkpoint folds a long journal into a new base', async () => {
  const { factory } = makeFactory();
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory, checkpointEvery: 3 });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  for (const t of ['1', '2', '3', '4']) await client.run('text.insert', { text: t });
  assert.equal(client.journalLength, 1);
  assert.equal(client.dirty, true);
});

test('a checkpoint saves in the format of the app (xlsx for Sheets, pptx for Slides)', async () => {
  for (const [app, name, ext] of [['sheets', 'a.xlsx', 'xlsx'], ['slides', 'a.pptx', 'pptx'], ['word', 'a.docx', 'docx']]) {
    const { factory, made } = makeFactory();
    const client = createOfficeClient({ app, runtime, createWorker: factory, checkpointEvery: 2 });
    await client.open({ name, bytes: enc.encode('A') });
    for (const t of ['1', '2']) await client.run('text.insert', { text: t });
    assert.equal(made.at(-1).state.saved, `checkpoint.${ext}`, app);
  }
});

test('every call is timed', async () => {
  const { factory } = makeFactory();
  const seen = [];
  const client = createOfficeClient({ app: 'word', runtime, createWorker: factory, onTiming: (t) => seen.push(t.name) });
  await client.open({ name: 'a.docx', bytes: enc.encode('A') });
  await client.run('text.insert', { text: 'x' });
  assert.deepEqual(seen, ['open', 'text.insert']);
  assert.equal(client.timings.length, 2);
});
