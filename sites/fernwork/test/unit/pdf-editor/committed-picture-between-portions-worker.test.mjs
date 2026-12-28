// The committed page's picture (op `committed`: after a commit, and the page without the shapes a gesture holds) is
// answered between two portions of a page's inspection. On a dense plan the worker reads the page for seconds after every
// commit, and a shape drawn and dragged at once stood at its old place too for 2.4 s (2026-12-23). An edit that waits
// still sends the inspection behind it, and the other previews keep their place.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { createEngineRequest, EngineRequestType } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);

/** The worker itself, spoken to in messages; `answered` lists the request ids in the order of their answers. */
async function worker(t) {
  const filename = fileURLToPath(workerUrl);
  const bundle = await build({
    stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { handleEngineProtocolMessage, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} }, waiting = new Map(), answered = [];
  const self = { addEventListener() {}, postMessage(message) {
    const entry = waiting.get(message?.requestId);
    if (!entry || message.ok === undefined) return;
    waiting.delete(message.requestId);
    answered.push(message.requestId);
    entry(message);
  } };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    self, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  // The worker loads PDFium by its address, as in the browser; Node's fetch reads no files.
  const network = globalThis.fetch;
  globalThis.fetch = async address => {
    const file = String(address?.url || address).split('/').at(-1).split('?')[0];
    return new Response(await readFile(new URL(`../../../../../packages/pdf-editor/pdfium/runtime/${file}`, import.meta.url)), { headers: { 'content-type': 'application/wasm' } });
  };
  const ask = (requestId, type, sessionId, revision, payload, transactionId = null) => new Promise(resolve => {
    const request = createEngineRequest({ requestId, type, sessionId, revision, payload, transactionId });
    waiting.set(requestId, resolve);
    void api.handleEngineProtocolMessage(request);
  });
  t.after(async () => {
    await ask('close', EngineRequestType.CLOSE_SESSION, 'dense', null, {});
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
    globalThis.fetch = network;
  });
  return { ask, answered };
}

async function densePage() {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 600]);
  for (let index = 0; index < 1500; index += 1) {
    page.drawRectangle({ x: 5 + (index % 50) * 11, y: 5 + Math.floor(index / 50) * 11, width: 7, height: 7, borderWidth: 1, borderColor: rgb(0.1, 0.2, 0.3) });
  }
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('a committed picture is answered while the page is being read; an edit still does not wait for the reading', async t => {
  // A pause between two portions, so the inspection of this page runs as long as a dense plan's.
  globalThis.__fernworkPdfTestPortionDelayMs = 60;
  t.after(() => { delete globalThis.__fernworkPdfTestPortionDelayMs; });
  const { ask, answered } = await worker(t);
  const opened = await ask('open', EngineRequestType.OPEN_SESSION, null, null, { bytes: await densePage(), requestedSessionId: 'dense', pageIds: ['page'], warmFidelityBaseline: false });
  assert.equal(opened.ok, true, JSON.stringify(opened.error));
  const picture = revision => ({ op: 'committed', editId: 'committed:test', seq: 1, scale: 1, revision, pageId: 'page', pageIndex: 0, rects: [{ x: 50, y: 50, w: 80, h: 80 }] });
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  const reading = ask('read-1', EngineRequestType.INSPECT_PAGE, 'dense', 0, { pageId: 'page', pageIndex: 0 });
  await pause(20);
  const early = await ask('picture-1', EngineRequestType.TEXT_EDIT_PREVIEW, 'dense', 0, picture(0));
  assert.equal(early.result.supported, true, early.result.reason);
  const inspection = await reading;
  assert.equal(inspection.result.objects.length, 1500, 'the inspection is whole');
  assert.deepEqual(answered.splice(0), ['open', 'picture-1', 'read-1']);

  // With an edit waiting too, neither waits for the inspection, which starts again behind the edit.
  const again = ask('read-2', EngineRequestType.INSPECT_PAGE, 'dense', 0, { pageId: 'page', pageIndex: 0 });
  await pause(20);
  const edit = ask('edit', EngineRequestType.APPLY_TRANSACTION, 'dense', 0, { commands: [{ commandId: 'c1', type: 'annotation.set', targetId: 'shape',
    payload: { pageIndex: 0, subtypeName: 'square', bounds: { left: 60, bottom: 460, right: 120, top: 520 }, strokeColor: '#cc0000', strokeEnabled: true, borderWidth: 2, opacity: 1 } }] }, 'edit-1');
  const late = ask('picture-2', EngineRequestType.TEXT_EDIT_PREVIEW, 'dense', 0, picture(0));
  const [, changed] = await Promise.all([again, edit, late]);
  assert.equal(changed.ok, true, JSON.stringify(changed.error));
  assert.deepEqual(answered.splice(0), ['picture-2', 'edit', 'read-2']);

  // Another preview keeps its place behind the whole inspection.
  const third = ask('read-3', EngineRequestType.INSPECT_PAGE, 'dense', 1, { pageId: 'page', pageIndex: 0 });
  await pause(20);
  const other = ask('drawing', EngineRequestType.TEXT_EDIT_PREVIEW, 'dense', 1, { op: 'commands', editId: 'draw', commands: [], pageId: 'page', pageIndex: 0 });
  await Promise.all([third, other]);
  assert.deepEqual(answered.splice(0), ['read-3', 'drawing']);
});
