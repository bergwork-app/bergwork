// @ts-check

import {
  EngineErrorCode,
  EngineRequestType,
  createEngineRequest,
  parseEngineResponse,
} from './protocol.js';

/**
 * Render workers (K8, interne Notiz parity-shortcuts): edit and render no longer share one PDFium
 * queue. The edit worker owns the session (commits, Undo, inspection, previews); each render worker is a second
 * PDFium in its own worker that holds a read-only copy of the last *confirmed* revision and renders its tiles and page
 * rasters. A commit that runs for seconds therefore never delays zooming or scrolling: tiles of the confirmed revision
 * keep coming from the render workers while the edit worker writes.
 *
 * Every commit's response carries the bytes of the new revision (the edit worker saves them for its own recovery
 * anyway, `publishCommittedSnapshot`); the pool opens them in every worker next to the previous revision and closes the
 * previous one once the new one is open. A render job names its revision and only ever runs on a session of exactly
 * that revision. When no worker holds the revision (no bytes, a failed load, documents above the snapshot limit),
 * `render` answers null and the edit worker renders, as before the split.
 *
 * No SharedArrayBuffer (a WebKitGTK host has none): bytes travel by postMessage, transferred where possible.
 * The WASM heap of a worker never shrinks, so an idle pool ends its workers and reopens them from the edit worker's
 * snapshot when tiles are wanted again.
 */
/** Render workers parse a page in the background this long after the edit worker started drawing it. */
const RENDER_WORKER_REWARM_DELAY_MS = 400;
/** Pages a render worker parses again after a commit: the ones drawn for the screen last. */
const REWARM_PAGES = 3;
/** A render worker closes the previous revision's document this long after it opened the new one. */
const RENDER_WORKER_CLOSE_DELAY_MS = 1_000;

export class RenderWorkerPool {
  #createTransport;
  #size;
  #idleCloseMs;
  #rewarmDelayMs;
  #closeDelayMs;
  /**
   * `warm`: pages whose content the worker has parsed for its current revision (a render keeps the page loaded).
   * `pendingClose`: the previous revision's session, closed a moment after the new one opened (#closeLater).
   * `shown`: the pages it drew for the screen last, newest at the end.
   * @type {{ transport: any, sessions: Map<number, string>, warm: Set<number>, shown?: number[], inflight: number, chain: Promise<void>,
   *   pendingClose?: { sessionId: string, timer: any } | null }[]}
   */
  #workers = [];
  /** Highest revision the pool was asked to follow, and whether bytes exist for it. */
  #target = -1;
  #targetHasBytes = false;
  /** @type {Map<number, Promise<boolean>>} revision -> the first worker opened it (false: none did) */
  #loads = new Map();
  /** Workers that are opening the target revision right now: a raster rather waits for one than queues behind another. */
  #opening = new Set();
  #jobs = new Map();
  /** `${sessionId}:${pageIndex}` being parsed by #warmPage. */
  #warming = new Set();
  #sequence = 0;
  #idleTimer = 0;
  #closed = false;
  #capacityListeners = new Set();
  /** @type {null | (() => Promise<{ bytes: Uint8Array | null, revision: number }>)} */
  #snapshotSource = null;
  #reopening = null;
  /** Diagnostics (`window.__fernworkPdfRenderWorkers` with `__fernworkPdfDebug`). */
  rendered = 0;
  fallbacks = 0;
  loads = 0;
  lastLoadMs = 0;

  /**
   * @param {object} options
   * @param {() => any} options.createTransport
   * @param {number} options.size render workers besides the edit worker (at least 1)
   * @param {number} [options.idleCloseMs]
   * @param {number} [options.rewarmDelayMs]
   */
  constructor({ createTransport, size, idleCloseMs = 60_000, rewarmDelayMs = RENDER_WORKER_REWARM_DELAY_MS,
    closeDelayMs = RENDER_WORKER_CLOSE_DELAY_MS }) {
    this.#rewarmDelayMs = rewarmDelayMs;
    this.#closeDelayMs = closeDelayMs;
    this.#createTransport = createTransport;
    this.#size = Math.max(1, Math.trunc(size) || 1);
    this.#idleCloseMs = idleCloseMs;
  }

  /** The orchestrator asks the edit worker for each committed revision's bytes. */
  get followsRevisions() {
    return true;
  }

  get size() {
    return this.#size;
  }

  /** Workers currently running (0 while idle-closed). */
  get running() {
    return this.#workers.length;
  }

  get revision() {
    return this.#target;
  }

  /**
   * Render jobs the scheduler may run at once: one per render worker, plus one the orchestrator gives the edit worker
   * while it is idle and holds the page parsed (otherwise that job queues in a render worker).
   */
  capacity() {
    return this.#size + 1;
  }

  /** @param {(capacity: number) => void} listener */
  onCapacityChanged(listener) {
    this.#capacityListeners.add(listener);
    queueMicrotask(() => { if (this.#capacityListeners.has(listener)) listener(this.capacity()); });
    return () => this.#capacityListeners.delete(listener);
  }

  /**
   * Where the pool reopens its workers from after an idle close (the edit worker's committed snapshot).
   * @param {() => Promise<{ bytes: Uint8Array | null, revision: number }>} source
   */
  setSnapshotSource(source) {
    this.#snapshotSource = source;
  }

  readyFor(revision) {
    return this.#target === revision && this.#targetHasBytes &&
      this.#workers.some(worker => worker.sessions.has(revision));
  }

  /**
   * Follow a confirmed revision. `bytes` may be null (no verified snapshot of it): then the edit worker renders that
   * revision and the pool frees its workers' memory.
   * @param {number} revision
   * @param {Uint8Array | null} bytes  ownership passes to the pool (it is transferred to a worker)
   */
  adopt(revision, bytes) {
    if (this.#closed || !Number.isSafeInteger(revision) || revision < this.#target) return Promise.resolve(false);
    this.#target = revision;
    const usable = bytes instanceof Uint8Array && bytes.byteLength > 0;
    this.#targetHasBytes = usable;
    if (!usable) {
      void this.#endWorkers();
      return Promise.resolve(false);
    }
    if (!this.#workers.length) {
      for (let index = 0; index < this.#size; index += 1) {
        this.#workers.push({ transport: this.#createTransport(), sessions: new Map(), warm: new Set(), inflight: 0,
          chain: Promise.resolve() });
      }
    }
    const startedAt = typeof performance === 'undefined' ? Date.now() : performance.now();
    const workers = [...this.#workers];
    const opening = workers.map((worker, index) => {
      // The last worker takes the caller's buffer; the others get their own copy.
      const own = index === workers.length - 1 ? bytes : bytes.slice();
      const next = worker.chain.then(() => this.#openRevision(worker, revision, own));
      worker.chain = next.then(() => undefined, () => undefined);
      const opened = next.catch(() => false).then(() => { this.#opening.delete(opened); });
      this.#opening.add(opened);
      return next;
    });
    const load = Promise.all(opening).then(results => {
      const opened = results.some(Boolean);
      if (opened) {
        this.loads += 1;
        this.lastLoadMs = Math.round((typeof performance === 'undefined' ? Date.now() : performance.now()) - startedAt);
      }
      return opened;
    }).catch(() => false).finally(() => {
      if (this.#loads.get(revision) === first) setTimeout(() => this.#loads.delete(revision), 0);
    });
    // A raster waits for the first worker that has the revision, not for the slowest one.
    const first = Promise.any(opening.map(next => next.then(opened => { if (!opened) throw new Error('not opened'); return true; })))
      .catch(() => false);
    this.#loads.set(revision, first);
    this.#armIdleClose();
    return load;
  }

  /**
   * @param {{ transport: any, sessions: Map<number, string>, inflight: number }} worker
   * @param {number} revision
   * @param {Uint8Array} bytes
   */
  async #openRevision(worker, revision, bytes) {
    // A newer revision arrived while this one waited: skip straight to it.
    if (this.#closed || revision !== this.#target || !this.#workers.includes(worker)) return false;
    const request = createEngineRequest({
      requestId: `render-worker-open-${this.#sequence += 1}`,
      type: EngineRequestType.OPEN_SESSION,
      payload: { bytes, warmFidelityBaseline: false, renderOnly: true },
    });
    let response;
    try {
      response = parseEngineResponse(await worker.transport.request(request, [bytes.buffer]));
    } catch {
      return false;
    }
    const sessionId = response.sessionId || response.result?.sessionId;
    if (!response.ok || !sessionId) return false;
    if (this.#closed || this.#target !== revision || !this.#workers.includes(worker)) {
      void this.#closeSession(worker, String(sessionId));
      return false;
    }
    worker.sessions.set(revision, String(sessionId));
    // Older revisions are no longer asked for; renders already sent to them finish first (same session queue). The
    // close itself waits a moment: closing a dense document takes the worker ~0.1 s, and sent at once it sat in front
    // of the first tiles of the new revision (PDF-A1). At most one closed session waits: a further revision closes the
    // waiting one at once, so rapid commits never hold more than one extra document per worker.
    for (const [older, olderSession] of [...worker.sessions]) {
      if (older === revision) continue;
      worker.sessions.delete(older);
      this.#closeLater(worker, olderSession);
    }
    // Parse the pages on screen before the next tile asks for them. Not every page the worker ever parsed: after the
    // thumbnails of a 100-page document that was forty pages, and the next step's picture waited behind them.
    const pages = (worker.shown || []).filter(pageIndex => worker.warm.has(pageIndex));
    worker.warm = new Set();
    // Not at once: the tiles right after a commit go to the edit worker, which still has the page parsed; parsing it
    // here at the same time only takes CPU from them.
    if (pages.length) {
      setTimeout(() => {
        for (const pageIndex of pages) void this.#warmPage(worker, revision, String(sessionId), pageIndex);
      }, this.#rewarmDelayMs);
    }
    return true;
  }

  /**
   * The edit worker draws a page the render workers have not parsed at this revision: they parse it a little later
   * (not at once, which would only take CPU from the edit worker's tiles), then take its tiles.
   * @param {number} revision
   * @param {number} pageIndex
   */
  warm(revision, pageIndex) {
    if (this.#closed || revision !== this.#target || !Number.isSafeInteger(pageIndex)) return;
    for (const worker of this.#workers) {
      const sessionId = worker.sessions.get(revision);
      if (!sessionId || worker.warm.has(pageIndex) || this.#warming.has(`${sessionId}:${pageIndex}`)) continue;
      setTimeout(() => void this.#warmPage(worker, revision, sessionId, pageIndex), this.#rewarmDelayMs);
    }
  }

  /** A tiny whole-page render loads and keeps the page in the worker's render page cache. */
  async #warmPage(worker, revision, sessionId, pageIndex) {
    const key = `${sessionId}:${pageIndex}`;
    if (this.#warming.has(key) || worker.warm.has(pageIndex) || worker.sessions.get(revision) !== sessionId) return;
    this.#warming.add(key);
    try {
      const response = parseEngineResponse(await worker.transport.request(createEngineRequest({
        requestId: `render-worker-warm-${this.#sequence += 1}`,
        type: EngineRequestType.RENDER,
        sessionId,
        revision: 0,
        payload: { pageIndex, scale: 0.02, tile: null, rotation: 0, byteOrder: 'RGBA', annotationMode: 'document',
          hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [], jobId: `render-worker-warm-${this.#sequence}` },
      })));
      if (response.ok && worker.sessions.get(revision) === sessionId) worker.warm.add(pageIndex);
    } catch { /* the next tile parses it */ } finally {
      this.#warming.delete(key);
    }
  }

  /** Tiles are wanted at this revision: reopen idle-closed workers (meanwhile the edit worker renders). */
  prepare(revision) {
    if (!this.#closed && revision === this.#target && this.#targetHasBytes && !this.#workers.length) this.#reopen(revision);
  }

  /**
   * True when a render worker already parsed this page at this revision: its tiles cost only drawing there. Until
   * then an idle edit worker, which usually still holds the parsed page (annotation-only commits keep it), may be
   * quicker.
   * @param {number} revision
   * @param {number} pageIndex
   */
  warmFor(revision, pageIndex) {
    return this.#target === revision && this.#workers.some(worker =>
      worker.sessions.has(revision) && worker.warm.has(Number(pageIndex)));
  }

  /**
   * Closes `sessionId` once the worker had time for the new revision's first tiles (`#closeDelayMs`); a session
   * already waiting on this worker closes now.
   * @param {{ transport: any, pendingClose?: { sessionId: string, timer: any } | null }} worker
   * @param {string} sessionId
   */
  #closeLater(worker, sessionId) {
    const waiting = worker.pendingClose;
    if (waiting) {
      clearTimeout(waiting.timer);
      void this.#closeSession(worker, waiting.sessionId);
    }
    if (!(this.#closeDelayMs > 0)) {
      worker.pendingClose = null;
      void this.#closeSession(worker, sessionId);
      return;
    }
    const pending = { sessionId, timer: 0 };
    pending.timer = setTimeout(() => {
      if (worker.pendingClose !== pending) return;
      worker.pendingClose = null;
      void this.#closeSession(worker, sessionId);
    }, this.#closeDelayMs);
    /** @type {any} */ (pending.timer)?.unref?.();
    worker.pendingClose = pending;
  }

  async #closeSession(worker, sessionId) {
    try {
      await worker.transport.request(createEngineRequest({
        requestId: `render-worker-close-${this.#sequence += 1}`,
        type: EngineRequestType.CLOSE_SESSION,
        sessionId,
        revision: 0,
      }));
    } catch { /* the worker may already be gone */ }
  }

  /**
   * @param {object} input
   * @param {Record<string, unknown>} input.payload the edit worker's render payload
   * @param {string} input.jobId
   * @param {number} input.revision
   * @param {AbortSignal} [input.signal]
   * @param {boolean} [input.onScreen] the raster is for the visible part of the view
   * @returns {Promise<any> | null} null when the edit worker has to render this revision
   */
  render({ payload, jobId, revision, signal, onScreen = true }) {
    if (this.#closed || revision !== this.#target) return null;
    if (!this.#targetHasBytes) return null;
    if (!this.#workers.length) {
      this.#reopen(revision);
      return null;
    }
    const pending = this.#loads.get(revision);
    const holding = this.#workers.some(worker => worker.sessions.has(revision));
    if (!holding && !pending) return null;
    clearTimeout(this.#idleTimer);
    const job = (async () => {
      if (!holding && pending && !(await pending)) {
        throw Object.assign(new Error('Render workers could not open this revision.'), { renderWorkerUnavailable: true });
      }
      if (signal?.aborted) throw new DOMException('Render cancelled.', 'AbortError');
      const pageIndex = Number(payload.pageIndex);
      let worker = null;
      for (;;) {
        const candidates = this.#workers.filter(candidate => candidate.sessions.has(revision));
        if (!candidates.length) {
          throw Object.assign(new Error('No render worker holds this revision.'), { renderWorkerUnavailable: true });
        }
        // Prefer a worker that parsed the page already, then the least busy one.
        worker = candidates.reduce((best, candidate) => {
          const score = item => item.inflight * 2 + (item.warm.has(pageIndex) ? 0 : 1);
          return score(candidate) < score(best) ? candidate : best;
        });
        // The first worker with a new revision got all tiles of a page while the others opened it a few ms later.
        if (!worker.inflight || !this.#opening.size) break;
        await Promise.race(this.#opening);
        if (signal?.aborted) throw new DOMException('Render cancelled.', 'AbortError');
      }
      const sessionId = /** @type {string} */ (worker.sessions.get(revision));
      worker.inflight += 1;
      this.#jobs.set(jobId, { worker, sessionId });
      try {
        const response = parseEngineResponse(await worker.transport.request(createEngineRequest({
          requestId: `render-worker-${this.#sequence += 1}`,
          type: EngineRequestType.RENDER,
          sessionId,
          revision: 0,
          // Page epochs and ids are the edit session's; a render worker renders by index at its own revision.
          payload: { ...payload, pageEpoch: undefined, pageId: undefined },
        })));
        if (!response.ok) {
          throw Object.assign(new Error(response.error?.message || 'Render worker failed.'), {
            code: response.error?.code || EngineErrorCode.INTERNAL,
          });
        }
        this.rendered += 1;
        if (worker.sessions.get(revision) === sessionId && Number.isSafeInteger(pageIndex)) worker.warm.add(pageIndex);
        if (onScreen && Number.isSafeInteger(pageIndex)) {
          worker.shown = [...(worker.shown || []).filter(shown => shown !== pageIndex), pageIndex].slice(-REWARM_PAGES);
        }
        return response.result;
      } finally {
        worker.inflight -= 1;
        this.#jobs.delete(jobId);
        this.#armIdleClose();
      }
    })();
    return job;
  }

  /** @param {string} jobId */
  hasJob(jobId) {
    return this.#jobs.has(jobId);
  }

  /** @param {string} jobId */
  async cancel(jobId) {
    const job = this.#jobs.get(jobId);
    if (!job) return false;
    try {
      const response = parseEngineResponse(await job.worker.transport.request(createEngineRequest({
        requestId: `render-worker-cancel-${this.#sequence += 1}`,
        type: EngineRequestType.CANCEL_RENDER,
        sessionId: job.sessionId,
        revision: 0,
        payload: { jobId },
      })));
      return response.result?.cancelled === true;
    } catch {
      return false;
    }
  }

  /** Reopen idle-closed workers from the edit worker's snapshot; tiles render in the edit worker meanwhile. */
  #reopen(revision) {
    if (this.#reopening || !this.#snapshotSource) return;
    this.#reopening = (async () => {
      const { bytes, revision: snapshotRevision } = await this.#snapshotSource();
      if (this.#closed || snapshotRevision !== this.#target || revision !== this.#target || this.#workers.length) return;
      if (bytes instanceof Uint8Array && bytes.byteLength) {
        // Same revision again: adopt() accepts it (not older than the target).
        await this.adopt(snapshotRevision, bytes);
      }
    })().catch(() => {}).finally(() => { this.#reopening = null; });
  }

  /** Revisions are followed through adopt(); nothing to drop here (the interface of the former helper pool). */
  invalidate() {}

  #armIdleClose() {
    clearTimeout(this.#idleTimer);
    if (!this.#workers.length || !(this.#idleCloseMs > 0)) return;
    this.#idleTimer = setTimeout(() => {
      if (this.#workers.every(worker => worker.inflight === 0)) void this.#endWorkers();
      else this.#armIdleClose();
    }, this.#idleCloseMs);
    /** @type {any} */ (this.#idleTimer)?.unref?.();
  }

  /** Ends the workers and with them their WASM heaps; the target revision stays so that they can reopen. */
  async #endWorkers() {
    clearTimeout(this.#idleTimer);
    const workers = this.#workers;
    this.#workers = [];
    this.#loads.clear();
    for (const worker of workers) {
      try { await worker.transport.close?.(); } catch { /* already gone */ }
    }
  }

  /** The document did not open: forget it and end the workers (a later open starts over). */
  reset() {
    this.#target = -1;
    this.#targetHasBytes = false;
    void this.#endWorkers();
  }

  async close() {
    this.#closed = true;
    await this.#endWorkers();
  }
}

/**
 * Render workers a machine can afford besides the edit worker and the page itself (K8). Each costs its own WASM heap:
 * the document once more plus the parsed page (63 MB on a dense plan). 0 keeps the edit worker rendering everything.
 * @param {{ hardwareConcurrency?: number, deviceMemory?: number } | undefined} environment
 * @param {number} [documentBytes]
 */
export function renderWorkerCount(environment, documentBytes = 0) {
  const cores = Number(environment?.hardwareConcurrency || 0);
  const memory = environment?.deviceMemory === undefined ? undefined : Number(environment.deviceMemory);
  if (memory !== undefined && memory < 2) return 0;
  if (cores && cores < 2) return 0;
  // Large documents: one copy more is already a lot (and above 64 MB the edit worker keeps no snapshot to share).
  if (documentBytes > 32 * 1024 * 1024) return 1;
  // Phones and small laptops (navigator.deviceMemory is 4 or less; Safari and Firefox do not report it).
  if (!cores || cores < 4 || (memory !== undefined && memory <= 4)) return 1;
  if (cores >= 8 && (memory === undefined || memory >= 8)) return 3;
  return 2;
}

/**
 * `?renderWorkers=split|helpers|off` (or localStorage `oo-pdf-render-workers`). `split` (default): K8 render workers
 * that follow every confirmed revision. `helpers`: the former helpers that open after slow tiles and close at every
 * revision. `off`: the edit worker renders everything.
 */
export function renderWorkerMode() {
  try {
    const value = (typeof window !== 'undefined' && (
      new URLSearchParams(window.location.search).get('renderWorkers') ||
      window.localStorage?.getItem('oo-pdf-render-workers'))) || '';
    if (value === 'helpers' || value === 'off' || value === 'split') return value;
  } catch { /* storage blocked */ }
  return 'split';
}
