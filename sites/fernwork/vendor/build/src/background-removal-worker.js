/**
 * Background removal worker: downloads/caches the model, runs ONNX Runtime
 * Web on the CPU (threads where the page is cross-origin isolated) and
 * returns the alpha matte in the model's input size. Compositing stays on the
 * main thread (background-removal.js), so this worker never sees the
 * full-size image.
 *
 * CPU only, like the image editor: BiRefNet_lite fails on WebGPU (buffers
 * beyond what the driver grants) and U²-Netp is not faster there.
 *
 * Bundled to tools/vendor/image-tools/oo-background-removal-worker.js.
 * ONNX Runtime itself is vendored unmodified in tools/vendor/onnxruntime-web/
 * and imported at runtime, so only the larger model comes from another server.
 *
 * Messages in:  { type: 'run', id, model, rgba: Uint8Array }
 * Messages out: { type: 'progress', id, phase, fraction, detail }
 *               { type: 'result', id, alpha: Uint8Array }
 *               { type: 'error', id, message }
 */

import { browserModels } from '../../../../../packages/image-editor/src/platform/browserHost';
import { modelThreadCount } from '../../../../../packages/image-editor/src/workers/modelThreads';
import { modelAlpha, modelInput } from './background-removal-models.js';

const ORT_BASE = new URL('../onnxruntime-web/', import.meta.url).href;

let current = null; // { sha256, session }

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type !== 'run') return;
  const { id } = message;
  const progress = (phase, fraction = 0, detail = {}) => {
    self.postMessage({ type: 'progress', id, phase, fraction, detail });
  };
  run(message, progress).then((alpha) => {
    self.postMessage({ type: 'result', id, alpha }, [alpha.buffer]);
    forgetOldModel();
  }).catch((error) => {
    console.error('[background-removal-worker]', error);
    self.postMessage({ type: 'error', id, message: error?.message || String(error) });
  });
};

async function run({ model, rgba }, progress) {
  progress('engine');
  const ort = await loadOrt();
  const session = await ensureSession(ort, model, progress);
  progress('inference');
  const input = new ort.Tensor('float32', modelInput(model, rgba), [1, 3, model.inputSize, model.inputSize]);
  const results = await session.run({ [session.inputNames[0]]: input });
  return modelAlpha(model, results[session.outputNames[0]].data);
}

async function loadOrt() {
  const ort = await import(/* webpackIgnore: true */ `${ORT_BASE}ort.wasm.min.mjs`);
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.logLevel = 'error';
  // Threads need cross-origin isolation (COOP/COEP); without it one thread runs.
  // '' skips the image editor's exception for the Windows app, which does not concern browsers.
  ort.env.wasm.numThreads = modelThreadCount(self.crossOriginIsolated, self.navigator.hardwareConcurrency, '');
  return ort;
}

async function ensureSession(ort, model, progress) {
  if (current?.sha256 === model.sha256) return current.session;
  const previous = current;
  current = null;
  await previous?.session.release();
  const bytes = await loadModelBytes(model, progress);
  progress('session');
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  current = { sha256: model.sha256, session };
  return session;
}

/** Downloads, verifies and caches through the image editor's model store (shared with Image Pro). */
async function loadModelBytes(model, progress) {
  const { bytes, cacheHit } = await browserModels().resolveModel({
    id: model.id,
    sha256: model.sha256,
    byteLength: model.byteLength,
    urls: model.urls.map((url) => new URL(url, import.meta.url).href),
    userInitiated: true,
  }, (loaded, total) => progress('model', total ? loaded / total : 0, { total }));
  if (cacheHit) progress('model-cached');
  return bytes;
}

/** Until December 2026 this page kept an 88 MB IS-Net model here. Free that space. */
function forgetOldModel() {
  const request = self.indexedDB?.open('fernwork-asset-cache');
  if (!request) return;
  request.onupgradeneeded = () => request.transaction.abort(); // no such database: do not create one
  request.onerror = (event) => event.preventDefault();
  request.onsuccess = () => {
    const db = request.result;
    if (db.objectStoreNames.contains('assets')) {
      db.transaction('assets', 'readwrite').objectStore('assets').delete(
        'background-model:isnet-general-use-fp16:0857167263ad816d67c26852b99c2861e46a86c9a889527061a5eb2a6f90d32c');
    }
    db.close();
  };
}
