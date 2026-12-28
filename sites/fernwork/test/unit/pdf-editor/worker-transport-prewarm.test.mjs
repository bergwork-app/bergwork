import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PdfEngineWorkerTransport,
  prewarmPdfEngineTransports,
  spareEngineTransportCount,
  takePdfEngineTransport,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/worker-transport.js';
import { until } from '../../support/turns.mjs';

// PDF-P3: spare engine workers compile PDFium while the editor waits for a file; a session takes a warm one and only
// starts a cold worker when there is none.
class FakeWorker {
  posted = [];
  terminated = false;
  addEventListener() {}
  removeEventListener() {}
  postMessage(message) { this.posted.push(message); }
  terminate() { this.terminated = true; }
}

test('spares are warmed once, taken in order, and a cold worker follows when none is left', () => {
  const hadWorker = 'Worker' in globalThis;
  const previousWorker = globalThis.Worker;
  globalThis.Worker = FakeWorker;
  const workers = [];
  const createTransport = () => {
    const worker = new FakeWorker();
    workers.push(worker);
    return new PdfEngineWorkerTransport({ worker });
  };
  try {
    assert.equal(prewarmPdfEngineTransports(2, { createTransport }), 2);
    // A second call tops up to the count; it does not start more workers.
    assert.equal(prewarmPdfEngineTransports(2, { createTransport }), 2);
    assert.equal(workers.length, 2);
    for (const worker of workers) assert.deepEqual(worker.posted, [{ type: 'warm', wasmUrl: undefined }]);
    const first = takePdfEngineTransport();
    const second = takePdfEngineTransport();
    assert.equal(spareEngineTransportCount(), 0);
    first.request({ protocolVersion: 1, requestId: 'r1', type: 'inspectPage', sessionId: 's', revision: 0, payload: {} })
      .catch(() => {});
    assert.equal(workers[0].posted.at(-1).requestId, 'r1', 'the first spare serves the first session');
    second.close();
    first.close();
    // No spare left: a new worker of its own (here the fake Worker global).
    const cold = takePdfEngineTransport();
    assert.ok(cold instanceof PdfEngineWorkerTransport);
    assert.equal(workers.length, 2);
    cold.close();
  } finally {
    if (hadWorker) globalThis.Worker = previousWorker;
    else delete globalThis.Worker;
  }
});

test('a closed spare is skipped', () => {
  const previousWorker = globalThis.Worker;
  globalThis.Worker = FakeWorker;
  try {
    const spares = [];
    prewarmPdfEngineTransports(2, { createTransport: () => {
      const transport = new PdfEngineWorkerTransport({ worker: new FakeWorker() });
      spares.push(transport);
      return transport;
    } });
    spares[0].close();
    assert.equal(takePdfEngineTransport(), spares[1]);
    spares[1].close();
  } finally {
    if (previousWorker) globalThis.Worker = previousWorker;
    else delete globalThis.Worker;
  }
});

test('a worker is told a compiled module is coming and gets null when the page cannot compile one', async () => {
  const { shareCompiledPdfiumModule } = await import('../../../../../packages/pdf-editor/src/pdf-editor/engine/worker-transport.js');
  const previousLocation = globalThis.location;
  const previousFetch = globalThis.fetch;
  globalThis.location = { href: 'http://editor.test/tools/pdf-tools' };
  const fetched = [];
  globalThis.fetch = async url => { fetched.push(String(url)); return new Response(new Uint8Array([0, 1, 2]), { status: 200 }); };
  try {
    const worker = new FakeWorker();
    shareCompiledPdfiumModule(worker, '/tools/vendor/pdf-tools/pdfium-worker.js?v=1');
    assert.deepEqual(worker.posted[0], { type: 'pdfium-module-pending' });
    await until(() => worker.posted.length === 2, 'the answer about the module');
    assert.deepEqual(worker.posted[1], { type: 'pdfium-module', module: null }, 'the worker compiles its own');
    assert.ok(fetched.every(url => url === 'http://editor.test/tools/vendor/pdf-tools/pdfium.wasm'));
  } finally {
    if (previousLocation === undefined) delete globalThis.location; else globalThis.location = previousLocation;
    globalThis.fetch = previousFetch;
  }
});
