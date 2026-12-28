import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StorageWatch, storageSilentNotice, storedDocumentBytes } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/storage-watch.js';

function clock() {
  let tick = null;
  return {
    timers: { setInterval: run => { tick = run; return 1; }, clearInterval: () => { tick = null; } },
    pass: seconds => { for (let index = 0; index < seconds; index += 1) tick?.(); },
    get running() { return Boolean(tick); },
  };
}
const held = () => { let end; const promise = new Promise(resolve => { end = resolve; }); return { promise, end }; };

test('a backup without an answer for ten seconds makes the storage silent, until it ends', async () => {
  const time = clock(), watch = new StorageWatch({ timers: time.timers }), write = held();
  let told = 0;
  watch.subscribe(() => { told += 1; });
  const run = watch.run(() => write.promise);
  time.pass(9);
  assert.equal(watch.silent, false);
  time.pass(1);
  assert.equal(watch.silent, true);
  assert.equal(told, 10);
  write.end('stored');
  assert.equal(await run, 'stored');
  assert.equal(watch.silent, false);
  assert.equal(told, 11);
  assert.equal(time.running, false);
});

test('a storage that has answered gets time for a large PDF, and is silent when it stops there', async () => {
  const time = clock(), watch = new StorageWatch({ timers: time.timers }), write = held();
  let answered;
  const run = watch.run(tell => { answered = tell; return write.promise; });
  time.pass(8);
  answered(100 * 1024 * 1024);
  time.pass(59);
  assert.equal(watch.silent, false);
  time.pass(1);
  assert.equal(watch.silent, true);
  write.end();
  await run;
});

test('a failed backup ends the wait and stays an error', async () => {
  const time = clock(), watch = new StorageWatch({ timers: time.timers });
  await assert.rejects(watch.run(async () => { throw new Error('full'); }), /full/u);
  assert.equal(watch.silent, false);
  assert.equal(time.running, false);
});

test('the watch hands back the backup itself, so nothing that waits for it runs later than without it', async () => {
  const time = clock(), watch = new StorageWatch({ timers: time.timers }), saving = Promise.resolve('stored');
  assert.equal(watch.run(() => saving), saving);
  await saving;
});

test('the size of a save is that of its PDFs', () => {
  assert.equal(storedDocumentBytes([{ sources: [{ bytes: new Uint8Array(5), sessionBaseBytes: new Uint8Array(2) }, {}] }, {}, null]), 7);
});

test('the notice speaks of the last visit only when its PDFs were not read', () => {
  assert.doesNotMatch(storageSilentNotice(), /last visit/u);
  assert.match(storageSilentNotice({ desktop: true, lastVisitKept: true }), /restart the app\. Changes made since the last backup are lost then\. PDFs from your last visit are kept/u);
});
