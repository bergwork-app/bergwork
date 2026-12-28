// Typing into a text box or a shape asks for a picture per letter. While the worker draws one, the next letters' requests
// wait as messages it has not read. It took them one by one and drew every picture, and the change itself waited behind them
// all: 28 pictures and 10 s on a topographic map (usgs-topo/MA_Hull, overtaken-previews). It looks at what has come first.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const filename = fileURLToPath(url);
const bundle = await build({ stdin: { contents: `${await readFile(url, 'utf8')}\nexport { enqueueSessionOperation, fidelityBaselineYieldChannel };`,
  resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent',
define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
const { enqueueSessionOperation, fidelityBaselineYieldChannel } = instance.exports;
test.after(() => { fidelityBaselineYieldChannel?.port1.close(); fidelityBaselineYieldChannel?.port2.close(); });

/** A native call: the worker reads no message meanwhile. */
const busy = ms => { const end = performance.now() + ms; while (performance.now() < end); };

async function typed({ letters, editIds = () => 'box' }) {
  const session = { id: 's', pending: 0, limits: { maxQueueDepth: 100 } };
  const drawn = [], answers = [], done = [];
  const { port1, port2 } = new MessageChannel();
  const all = new Promise(resolve => {
    port1.on('message', ({ letter, write }) => {
      done.push(write ? enqueueSessionOperation(session, async () => { drawn.push('write'); }, { mutation: true })
        : enqueueSessionOperation(session, async () => { busy(40); drawn.push(letter); return 'drawn'; }, {
          priority: true, supersedeKey: `text-edit-preview:${editIds(letter)}`, superseded: () => 'superseded' })
          .then(answer => { answers[letter] = answer; }));
      if (write) resolve();
    });
  });
  // All of it is sent while the first picture is drawn.
  const first = enqueueSessionOperation(session, async () => {
    for (let letter = 0; letter < letters; letter += 1) port2.postMessage({ letter });
    port2.postMessage({ write: true });
    busy(60);
  }, { priority: true });
  await first;
  await all;
  await Promise.all(done);
  port1.close();
  return { drawn, answers };
}

test('a full queue replaces the waiting picture and still accepts a write and Close', async () => {
  const session = { id: 's', pending: 0, limits: { maxQueueDepth: 3 } };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const seen = [];
  const enqueue = (name, options) => enqueueSessionOperation(session, () => { seen.push(name); }, options);
  const picture = { priority: true, supersedeKey: 'text-edit-preview:box', superseded: () => 'superseded' };
  const blocker = enqueueSessionOperation(session, () => gate);
  const read = enqueue('read');
  const older = enqueue('old', picture);
  const last = enqueue('last', picture);
  assert.equal(session.pending, 3);
  const write = enqueue('write', { mutation: true });
  const close = enqueue('close', { closing: true });
  await assert.rejects(enqueue('overflow'), error => error.code === 'resource-limit');
  await assert.rejects(enqueue('extra', { mutation: true }), error => error.code === 'resource-limit');
  assert.equal(await older, 'superseded');
  assert.equal(session.pending, 5);
  release();
  await Promise.all([blocker, read, last, write, close]);
  assert.deepEqual(seen, ['last', 'read', 'write', 'close']);
  assert.equal(session.pending, 0);
});

test('letters typed while a picture is drawn: only the newest is drawn, then the change is written', async () => {
  const { drawn, answers } = await typed({ letters: 12 });
  assert.deepEqual(drawn, [11, 'write']);
  assert.deepEqual(answers, [...Array(11).fill('superseded'), 'drawn'], 'every request has its answer');
});

test('pictures of different edits do not replace each other', async () => {
  const { drawn } = await typed({ letters: 6, editIds: letter => `box-${letter % 2}` });
  assert.deepEqual(drawn, [4, 5, 'write']);
});

// `letters` typed one after the other, a picture takes several letters' time. Returns what was drawn when.
async function typing({ letters, every, picture }) {
  const session = { id: 's', pending: 0, limits: { maxQueueDepth: 100 } };
  const sent = [], drawn = [], pending = [];
  const { port1, port2 } = new MessageChannel();
  port1.on('message', letter => {
    pending.push(enqueueSessionOperation(session, async () => { busy(picture); drawn.push({ letter, at: performance.now() }); }, {
      priority: true, supersedeKey: 'text-edit-preview:box', superseded: () => null }));
  });
  const from = performance.now();
  for (let letter = 0; letter < letters; letter += 1) {
    const wait = from + letter * every - performance.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    sent.push(performance.now());
    port2.postMessage(letter);
  }
  // Stopped in the middle, nothing more is sent.
  while (pending.length < letters) await new Promise(resolve => setTimeout(resolve, 5));
  await Promise.all(pending);
  port1.close();
  return { sent, drawn };
}

test('the picture of the last letter always comes, however the typing stops', async () => {
  for (const letters of [1, 2, 3, 7, 20]) {
    const { drawn } = await typing({ letters, every: 12, picture: 45 });
    assert.equal(drawn.at(-1).letter, letters - 1, `${letters} letters`);
    assert.deepEqual(drawn.map(item => item.letter), [...drawn.map(item => item.letter)].sort((a, b) => a - b), 'never an older one after a newer one');
  }
});

test('while somebody types fast the pictures keep coming, they do not wait for a pause', async () => {
  const picture = 45, { sent, drawn } = await typing({ letters: 60, every: 15, picture });
  const during = drawn.filter(item => item.at < sent.at(-1));
  // 900 ms of typing, 45 ms a picture, on a busy machine fewer. Taken one by one the last letter's came after 2.7 s.
  assert.ok(during.length >= 5, `${during.length} pictures while typing`);
  const gaps = during.map((item, at) => item.at - (at ? during[at - 1].at : sent[0]));
  assert.ok(Math.max(...gaps) < 8 * picture, `longest gap ${Math.round(Math.max(...gaps))} ms`);
  // Each shows what had been typed when it began.
  for (const { letter, at } of during) assert.ok(at - sent[letter] < 8 * picture, `letter ${letter} came ${Math.round(at - sent[letter])} ms after it was typed`);
});
