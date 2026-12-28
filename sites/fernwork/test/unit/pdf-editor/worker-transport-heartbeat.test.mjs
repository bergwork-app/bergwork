import assert from 'node:assert/strict';
import test from 'node:test';
import { PdfEngineWorkerTransport } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/worker-transport.js';

// F10 (corpus suite): the request timeout bounds worker silence, not the total
// duration. A worker that keeps announcing an in-flight request (a long page
// inspection, or a request queued behind it) is not timed out; a silent one is.
class FakeWorker {
  listeners = new Map();
  posted = [];
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  removeEventListener(type) { this.listeners.delete(type); }
  postMessage(message) { this.posted.push(message); }
  terminate() {}
  emit(data) { this.listeners.get('message')?.({ data }); }
}

const request = (requestId, type = 'inspectPage') => ({
  protocolVersion: 1, requestId, type, sessionId: 's', revision: 0, transactionId: null, payload: {},
});

test('heartbeats keep a long request alive until its response arrives', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new FakeWorker();
  const transport = new PdfEngineWorkerTransport({ worker, timeoutMs: 120 });
  try {
    const long = transport.request(request('long'));
    const queued = transport.request(request('queued'));
    for (let beat = 0; beat < 5; beat += 1) {
      t.mock.timers.tick(60);
      worker.emit({ protocolVersion: 1, type: 'engine-heartbeat', requestIds: ['long', 'queued'] });
    }
    worker.emit({ requestId: 'long', ok: true, result: { done: 1 } });
    assert.deepEqual((await long).result, { done: 1 });
    worker.emit({ requestId: 'queued', ok: true, result: { done: 2 } });
    assert.deepEqual((await queued).result, { done: 2 });
  } finally {
    transport.close();
  }
});

test('a silent worker still times out, and a heartbeat never resolves a request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new FakeWorker();
  const transport = new PdfEngineWorkerTransport({ worker, timeoutMs: 80 });
  try {
    const silent = transport.request(request('silent', 'applyTransaction'));
    worker.emit({ protocolVersion: 1, type: 'engine-heartbeat', requestIds: ['other'] });
    let answer = 'still waiting';
    silent.then(() => { answer = 'resolved'; }, error => { answer = error.message; });
    t.mock.timers.tick(79);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(answer, 'still waiting');
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.match(answer, /timed out during applyTransaction/u);
  } finally {
    transport.close();
  }
});
