// @ts-check

import { log, summarizePayload } from '../../../../web-kit/src/debug-log.js';

let transportCount = 0;
const EXPECTED_RENDER_ERRORS = new Set(['revision-conflict', 'render-cancelled', 'cancelled']);

/**
 * Dedicated transport for the revisioned PDF engine protocol. Unlike the
 * legacy helper it deliberately has no idle timeout: a live PDFium document
 * must remain owned by the same worker until its session is closed.
 */
export class PdfEngineWorkerTransport {
  #worker;
  #pending = new Map();
  #closed = false;
  #timeoutMs;
  // Which worker answered, in the debug log (the edit worker and each render worker have their own transport).
  #id = ++transportCount;

  /**
   * @param {object} [options]
   * @param {string | URL} [options.workerUrl]
   * @param {number} [options.timeoutMs]
   * @param {Worker} [options.worker]
   * @param {boolean} [options.shareCompiledModule]  hand the page's one compiled PDFium module to the worker
   */
  constructor({
    workerUrl = '/tools/vendor/pdf-tools/pdfium-worker.js?v=20260927a',
    timeoutMs = 45_000,
    worker = undefined,
    shareCompiledModule = !worker,
  } = {}) {
    if (!worker && typeof Worker === 'undefined') {
      throw new Error('PDFium Worker is unavailable in this environment.');
    }
    this.#worker = worker || new Worker(workerUrl, { type: 'module' });
    this.#timeoutMs = timeoutMs;
    this.#worker.addEventListener('message', this.#onMessage);
    this.#worker.addEventListener('error', this.#onError);
    this.#worker.addEventListener('messageerror', this.#onMessageError);
    if (shareCompiledModule) shareCompiledPdfiumModule(this.#worker, workerUrl, () => this.#closed);
  }

  get closed() {
    return this.#closed;
  }

  /**
   * Loads and compiles the PDFium WASM now, before the first request needs it (PDF-P3: a spare worker that is warm
   * when a PDF opens saves 0.3-0.9 s of the opening, more when several workers compile at once).
   * @param {string} [wasmUrl]  the worker's own `pdfium.wasm` when omitted
   */
  warm(wasmUrl = undefined) {
    if (this.#closed) return;
    try {
      this.#worker.postMessage({ type: 'warm', wasmUrl });
    } catch {
      // A worker that cannot take the message compiles on its first request, as before.
    }
  }

  /**
   * @param {import('./protocol.js').EngineRequest} request
   * @param {Transferable[]} [transfer]
   */
  request(request, transfer = []) {
    if (this.#closed) return Promise.reject(new Error('PDFium Worker transport is closed.'));
    if (this.#pending.has(request.requestId)) {
      return Promise.reject(new Error(`Duplicate PDF engine request ID: ${request.requestId}`));
    }
    return new Promise((resolve, reject) => {
      const onTimeout = () => {
        const timedOut = this.#pending.get(request.requestId);
        this.#pending.delete(request.requestId);
        log.error('engine.timeout', { type: request.type, requestId: request.requestId, timeoutMs: this.#timeoutMs,
          heartbeats: timedOut?.heartbeats || 0, ms: timedOut ? Date.now() - timedOut.startedAt : undefined });
        reject(new Error(`PDFium Worker timed out during ${request.type}.`));
      };
      const timer = setTimeout(onTimeout, this.#timeoutMs);
      this.#pending.set(request.requestId, {
        resolve,
        reject,
        timer,
        onTimeout,
        heartbeats: 0,
        type: request.type,
        revision: request.revision,
        commands: Array.isArray(request.payload?.commands)
          ? request.payload.commands.slice(0, 10).map(command => ({
            type: command?.type,
            targetId: command?.targetId,
            payload: summarizePayload(command?.payload),
          }))
          : undefined,
        startedAt: Date.now(),
      });
      try {
        this.#worker.postMessage(request, transfer);
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(request.requestId);
        reject(error);
      }
    });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#worker.removeEventListener('message', this.#onMessage);
    this.#worker.removeEventListener('error', this.#onError);
    this.#worker.removeEventListener('messageerror', this.#onMessageError);
    try {
      this.#worker.terminate();
    } catch {
      // Browser implementations may already have terminated a failed worker.
    }
    this.#rejectAll(new Error('PDFium Worker transport closed.'));
  }

  // The worker announces in-flight request ids while it is busy (see
  // engineHeartbeat in pdfium-worker.js). A heartbeat restarts the timeout of
  // each named request, so the timeout bounds silence, not total duration: a
  // 60 s inspection of a dense map or a request queued behind it completes,
  // while a worker stuck in one native call still times out.
  #onHeartbeat(requestIds) {
    for (const requestId of requestIds) {
      const pending = this.#pending.get(String(requestId));
      if (!pending) continue;
      clearTimeout(pending.timer);
      pending.timer = setTimeout(pending.onTimeout, this.#timeoutMs);
      pending.heartbeats = (pending.heartbeats || 0) + 1;
    }
  }

  #onMessage = (event) => {
    if (event.data?.type === 'engine-heartbeat' && Array.isArray(event.data.requestIds)) {
      this.#onHeartbeat(event.data.requestIds);
      return;
    }
    const requestId = event.data?.requestId;
    if (typeof requestId !== 'string') return;
    const pending = this.#pending.get(requestId);
    if (!pending) return;
    this.#pending.delete(requestId);
    clearTimeout(pending.timer);
    const data = event.data;
    const ok = data?.ok !== false;
    const entry = {
      type: pending.type,
      ok,
      ...(ok ? {} : { error: data?.error }),
      requestId,
      revision: pending.revision,
      resultRevision: data?.revision,
      ms: Date.now() - pending.startedAt,
      worker: this.#id,
      commands: pending.commands,
      ...(data?.result?.diagnostics?.timing?.totalWorkerMs != null ? { workerTiming: Object.fromEntries(
        Object.entries(data.result.diagnostics.timing)
          .filter(([, value]) => typeof value === 'number' && value >= 1)
          .map(([key, value]) => [key, Math.round(value)])),
        workerProbes: JSON.stringify(data.result.diagnostics.timing.fidelityProbes || []).slice(0, 600) } : {}),
      // Page inspections: cached and described objects, and how many travelled in full (PDF-P6 deltas).
      ...(data?.result?.inspectionStats ? { inspectionStats: { ...data.result.inspectionStats,
        objects: data.result.objects?.length, delta: data.result.deltaOf != null,
        resent: data.result.deltaOf != null
          ? data.result.objects.length - Number(data.result.reusedObjectCount || 0) : undefined } } : {}),
    };
    // Stale or superseded renders are retried by the viewer; not a failure.
    const expected = !ok && EXPECTED_RENDER_ERRORS.has(data?.error?.code) && /render/i.test(pending.type || '');
    (ok || expected ? log.debug : log.warn)('engine.response', entry);
    pending.resolve(data);
  };

  #onError = (event) => {
    log.error('engine.worker-error', { message: event?.message || '' });
    this.#rejectAll(new Error(event?.message || 'PDFium Worker failed.'));
  };

  #onMessageError = () => {
    log.error('engine.worker-messageerror');
    this.#rejectAll(new Error('PDFium Worker returned an unreadable message.'));
  };

  #rejectAll(error) {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}

let compiledPdfiumModule = null;

/**
 * PDF-P3: PDFium (5 MB of WASM) is compiled once per page and the module goes to every PDFium worker, which only
 * instantiates it. Four workers compiling it at once took the cores for a second on every load of the editor. The
 * worker waits for the module (or for null: then it fetches and compiles the WASM itself, as before).
 * @param {Worker} worker
 * @param {string | URL} workerUrl
 * @param {() => boolean} [closed]
 */
export function shareCompiledPdfiumModule(worker, workerUrl, closed = () => false) {
  const wasmUrl = pdfiumWasmUrlBeside(workerUrl);
  if (!wasmUrl || typeof WebAssembly === 'undefined') return;
  try {
    worker.postMessage({ type: 'pdfium-module-pending' });
  } catch {
    return;
  }
  void compilePdfiumModule(wasmUrl).then(module => {
    if (closed()) return;
    try {
      worker.postMessage({ type: 'pdfium-module', module });
    } catch {
      // A browser that cannot send a compiled module to a worker: the worker compiles its own.
      try { worker.postMessage({ type: 'pdfium-module', module: null }); } catch { /* closed */ }
    }
  });
}

function pdfiumWasmUrlBeside(workerUrl) {
  try {
    const base = typeof location === 'undefined' ? undefined : location.href;
    return new URL('./pdfium.wasm', new URL(String(workerUrl), base)).href;
  } catch {
    return '';
  }
}

/**
 * The page's one compiled PDFium module (streaming compile off the main thread), or null when this browser cannot
 * compile or fetch it here; workers then compile their own.
 * @param {string} wasmUrl
 * @returns {Promise<WebAssembly.Module | null>}
 */
export function compilePdfiumModule(wasmUrl) {
  if (compiledPdfiumModule) return compiledPdfiumModule;
  compiledPdfiumModule = (async () => {
    try {
      if (typeof WebAssembly.compileStreaming === 'function') {
        try {
          return await WebAssembly.compileStreaming(fetch(wasmUrl));
        } catch {
          // A server without application/wasm: compile from the bytes below.
        }
      }
      const response = await fetch(wasmUrl);
      if (!response.ok) return null;
      return await WebAssembly.compile(await response.arrayBuffer());
    } catch {
      return null;
    }
  })();
  return compiledPdfiumModule;
}

// PDF-P3: spare engine workers whose WASM is already compiled, made while the editor waits for a file. A session or a
// render worker takes one instead of starting a cold worker; without spares it starts one as before.
const spareTransports = [];
let spareTimer = 0;
const SPARE_IDLE_CLOSE_MS = 10 * 60_000;

/**
 * @param {number} count  spares to hold (an edit worker plus the render workers a small document gets)
 * @param {{ createTransport?: () => PdfEngineWorkerTransport, wasmUrl?: string }} [options]
 */
export function prewarmPdfEngineTransports(count, { createTransport = () => new PdfEngineWorkerTransport(), wasmUrl } = {}) {
  if (typeof Worker === 'undefined') return 0;
  while (spareTransports.length < count) {
    let transport;
    try {
      transport = createTransport();
    } catch {
      break;
    }
    transport.warm(wasmUrl);
    spareTransports.push(transport);
  }
  // Spares nobody took give their memory back.
  if (spareTimer) clearTimeout(spareTimer);
  spareTimer = spareTransports.length ? setTimeout(() => {
    spareTimer = 0;
    for (const transport of spareTransports.splice(0)) transport.close();
  }, SPARE_IDLE_CLOSE_MS) : 0;
  // Never keeps a process alive by itself (unit tests).
  /** @type {any} */ (spareTimer)?.unref?.();
  return spareTransports.length;
}

/** A warm spare engine worker if there is one, else a new one. */
export function takePdfEngineTransport() {
  let taken = null;
  while (!taken && spareTransports.length) {
    const transport = spareTransports.shift();
    if (transport && !transport.closed) taken = transport;
  }
  if (!spareTransports.length && spareTimer) {
    clearTimeout(spareTimer);
    spareTimer = 0;
  }
  return taken || new PdfEngineWorkerTransport();
}

/** Spare engine workers waiting (diagnostics and tests). */
export function spareEngineTransportCount() {
  return spareTransports.length;
}
