import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../../web/src/android-files.ts', import.meta.url), 'utf8');
const moduleBody = stripTypeScriptTypes(source.slice(source.indexOf('interface Incoming')).replaceAll('export ', ''));

// blocks.js stands in: the contents arrive as `request.data` (Base64) and the request from the header, as Kotlin sees them.
const sent = [];
async function withSentFile(invoke, contents, use) {
  const bytes = new Uint8Array(await contents.arrayBuffer());
  return use((command, headers) => {
    sent.push(headers['x-bergwork-android']);
    return invoke(command, { request: { ...JSON.parse(headers['x-bergwork-android']), data: btoa(String.fromCharCode(...bytes)) } });
  });
}

function android(invoke) {
  return Function('invoke', 'navigator', 'withSentFile', moduleBody + '\nreturn { documentHandle, androidShare, androidPrint };')(
    invoke, { language: 'de' }, withSentFile);
}

test('the Android destination and stamp move together only after a successful save', async () => {
  const calls = [];
  const { documentHandle } = android(async (command, { request }) => {
    calls.push([command, request.uri, request.stamp]);
    switch (calls.length) {
      case 1: return { verified: true, uri: 'original', stamp: 'one' };
      case 2: throw new Error('write-restored');
      case 3: throw new Error('write-recovery');
      case 4: throw new Error('cancelled');
      default: return { verified: true, uri: 'copy', stamp: 'two' };
    }
  });
  const handle = documentHandle('sample.pdf');
  const save = async () => {
    const out = await handle.createWritable();
    await out.write('new');
    await out.close();
  };
  await save();
  await assert.rejects(save, /wiederhergestellt/);
  await assert.rejects(save, /Original sichern/);
  await assert.rejects(save, { name: 'AbortError' });
  assert.equal(handle.uri, 'original');
  await save();
  await save();
  assert.deepEqual(calls, [
    ['android_save', undefined, undefined],
    ...Array(4).fill(['android_save', 'original', 'one']),
    ['android_save', 'copy', 'two'],
  ]);
});

test('a delayed Android share cannot take a later save or become a write', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const { documentHandle, androidShare } = android(async (command, { request }) => {
    calls.push([command, atob(request.data)]);
    return { verified: true, uri: 'saved', stamp: 'one' };
  });
  const share = androidShare();
  const gate = Promise.withResolvers();
  const disconnect = share.connect(async () => {
    await gate.promise;
    await share.send('a.pdf', new Blob(['shared']));
  });
  const sharing = share.request();
  const out = await documentHandle('a.pdf').createWritable();
  await out.write('saved');
  await out.close();
  t.mock.timers.tick(60_000);
  gate.resolve();
  await sharing;
  disconnect();
  assert.equal(share.request(), undefined);
  assert.deepEqual(calls, [['android_save', 'saved'], ['android_share', 'shared']]);
});

test('incoming files wait for individual acknowledgement and a stuck first item cannot block later deliveries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queued = new Map(['one', 'two', 'broken'].map(id => [id, {
    id, name: id + '.pdf', mime: 'application/pdf', data: id === 'broken' ? undefined : btoa(id),
  }]));
  const opened = [], notices = [], acknowledgements = [];
  let poll;
  const invoke = async (command, { acknowledged, pending }) => {
    assert.equal(command, 'android_take_incoming');
    for (const id of acknowledged) { acknowledgements.push(id); queued.delete(id); }
    return { files: [...queued.values()].filter(item => !pending.includes(item.id)).slice(0, 1) };
  };
  const page = { visibilityState: 'visible', addEventListener() {} };
  const start = Function('invoke', 'navigator', 'showToast', 'document', 'window', 'setInterval',
    moduleBody + '\nreturn startIncoming;')(invoke, { language: 'de' }, message => notices.push(message),
    page, page, run => { poll = run; });
  const first = Promise.withResolvers();
  start(async file => { opened.push(file.name); if (file.name === 'one.pdf') await first.promise; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, ['one.pdf']);
  assert.equal(queued.size, 3);
  t.mock.timers.tick(15_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, ['one.pdf', 'two.pdf']);
  assert.deepEqual(acknowledgements, ['two', 'broken']);
  assert.ok(notices.some(message => message.includes('broken.pdf')));
  assert.ok(queued.has('one'));
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  poll();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(acknowledgements, ['two', 'broken', 'one']);
  assert.equal(queued.size, 0);
  assert.equal(opened.length, 2);
});

test('an answer from Android that never comes does not end the asking, and a late one opens nothing twice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const item = { id: 'one', name: 'one.pdf', mime: 'application/pdf', data: btoa('one') };
  const lost = Promise.withResolvers();
  const opened = [], asked = [];
  let poll, taken = false;
  const invoke = async (_command, { acknowledged, pending }) => {
    asked.push([...acknowledged]);
    if (asked.length === 1) return lost.promise;
    if (acknowledged.includes('one')) taken = true;
    return { files: taken || pending.includes('one') ? [] : [item] };
  };
  const page = { visibilityState: 'visible', addEventListener() {} };
  const start = Function('invoke', 'navigator', 'showToast', 'document', 'window', 'setInterval', 'console',
    moduleBody + '\nreturn startIncoming;')(invoke, { language: 'de' }, () => {}, page, page, run => { poll = run; }, { warn() {}, error() {} });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  start(async file => { opened.push(file.name); });
  await settle();
  poll();
  await settle();
  assert.equal(asked.length, 1, 'one question at a time');
  t.mock.timers.tick(20_000);
  await settle();
  poll();
  await settle();
  assert.deepEqual(opened, ['one.pdf'], 'asked again after the limit');
  assert.equal(taken, true);
  lost.resolve({ files: [item] });
  await settle();
  assert.deepEqual(opened, ['one.pdf'], 'the late answer brings the same file');
});

test('a late answer with a file nobody has opened yet still opens it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = Promise.withResolvers();
  const opened = [];
  let asked = 0;
  const invoke = async () => { asked += 1; return asked === 1 ? slow.promise : { files: [] }; };
  const page = { visibilityState: 'visible', addEventListener() {} };
  const start = Function('invoke', 'navigator', 'showToast', 'document', 'window', 'setInterval', 'console',
    moduleBody + '\nreturn startIncoming;')(invoke, { language: 'de' }, () => {}, page, page, () => {}, { warn() {}, error() {} });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  start(async file => { opened.push(file.name); });
  await settle();
  t.mock.timers.tick(20_000);
  await settle();
  slow.resolve({ files: [{ id: 'big', name: 'big.pdf', mime: 'application/pdf', data: btoa('big') }] });
  await settle();
  assert.deepEqual(opened, ['big.pdf']);
});

test('printing hands the finished PDF to Android under its name and never fails silently', async () => {
  const calls = [];
  let fail = null;
  const { androidPrint } = android(async (command, { request }) => {
    calls.push([command, request.name, request.mime, request.data]);
    if (fail) throw new Error(fail);
    return {};
  });
  const printer = androidPrint();
  await printer.send('Bericht.pdf', new Uint8Array([37, 80, 68, 70]));
  assert.deepEqual(calls[0], ['android_print', 'Bericht.pdf', 'application/pdf', 'JVBERg==']);
  fail = 'no-print-service';
  await assert.rejects(printer.send('Bericht.pdf', new Uint8Array([1])), /kein Android-Druckdienst/);
  fail = 'print-failed: disk full';
  await assert.rejects(printer.send('Bericht.pdf', new Uint8Array([1])), /^Error: Drucken ging nicht: disk full\./);
});

test('the request travels as ASCII in a header, the contents in blocks', async () => {
  sent.length = 0;
  const { androidShare } = android(async () => ({}));
  await androidShare().send('Prüfbericht März.pdf', new Blob(['%PDF']));
  assert.match(sent[0], /^[\x20-\x7e]+$/);
  assert.equal(JSON.parse(sent[0]).name, 'Prüfbericht März.pdf');
});

test('an incoming document is fetched in blocks when Kotlin offers it as a transfer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const opened = [];
  let handed = false;
  const invoke = async (_command, { acknowledged }) => {
    if (acknowledged.includes('big')) handed = true;
    return { files: handed ? [] : [{ id: 'big', name: 'gross.pdf', mime: 'application/pdf', transfer: 7, size: 8 }] };
  };
  const page = { visibilityState: 'visible', addEventListener() {} };
  const fetched = [];
  const receiveFile = async (_invoke, transfer) => { fetched.push(transfer); return [new Blob(['%PDF-']), new Blob(['1.7'])]; };
  const start = Function('invoke', 'navigator', 'showToast', 'document', 'window', 'setInterval', 'receiveFile',
    moduleBody + '\nreturn startIncoming;')(invoke, { language: 'de' }, () => {}, page, page, () => {}, receiveFile);
  start(async file => { opened.push([file.name, await file.text()]); });
  for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fetched, [7]);
  assert.deepEqual(opened, [['gross.pdf', '%PDF-1.7']]);
});

test('a block that comes back as a list of numbers is read as bytes, and a short document is refused', async () => {
  const body = moduleBody + '\nreturn { asBytes, received };';
  const blocks = [[37, 80], new Uint8Array([68, 70]), new ArrayBuffer(0)];
  const invoke = async command => (command === 'receive_block' ? blocks.shift() : undefined);
  const { asBytes, received } = Function('invoke', 'navigator', 'receiveFile', body)(invoke, { language: 'de' },
    async (read, transfer) => {
      const parts = [];
      for (;;) { const block = await read('receive_block', { transfer }); if (!block.byteLength) return parts; parts.push(new Blob([block])); }
    });
  assert.deepEqual([...asBytes([1, 2, 255])], [1, 2, 255]);
  assert.throws(() => asBytes({}), /did not arrive/);
  const parts = await received({ id: 'x', name: 'x.pdf', mime: 'application/pdf', transfer: 1, size: 4 });
  assert.equal(await new Blob(parts).text(), '%PDF');
  blocks.push([1], new ArrayBuffer(0));
  await assert.rejects(received({ id: 'y', name: 'y.pdf', mime: 'application/pdf', transfer: 2, size: 5 }), /1 of 5 bytes/);
});


test('Android blob exports distinguish verified writes, cancellation and an unverified write', async () => {
  const calls = [], notices = [];
  const invoke = async (command, { request }) => {
    calls.push([command, request.name, request.mime, atob(request.data)]);
    if (calls.length === 2) throw new Error('cancelled');
    return { verified: calls.length === 1 };
  };
  const download = Function('invoke', 'navigator', 'withSentFile', 'showToast', moduleBody + '\nreturn androidDownload;')(
    invoke, { language: 'en' }, withSentFile, (text, type) => notices.push(type));
  const run = () => download(new Blob(['test'], { type: 'application/zip' }), 'pages.zip');
  assert.equal(await run(), true);
  assert.equal(await run(), false);
  assert.deepEqual(notices, []);
  assert.equal(await run(), false);
  assert.deepEqual(notices, ['error']);
  assert.deepEqual(calls, Array(3).fill(['android_save', 'pages.zip', 'application/zip', 'test']));
});
