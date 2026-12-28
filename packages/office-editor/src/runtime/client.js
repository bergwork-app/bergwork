/**
 * The Office client: a Promise API over one Office worker (office-worker.js) per open document, with crash recovery.
 *
 *   const client = createOfficeClient({ app: 'word', runtime: { js, wasm }, workerUrl, onRecovered });
 *   await client.open({ name: 'letter.docx', bytes });      // or client.blank({ name, locale })
 *   const { result, caret, info } = await client.run('text.insert', { text: 'Hi' }, { after: ['caret', 'info'] });
 *   const { bitmap, w, h } = await client.render(0, 2, false);   // ImageBitmap, transferred from the worker
 *   const bytes = await client.save('letter.docx');
 *
 * Recovery: a Rust panic aborts WASM (RuntimeError "unreachable") and poisons the worker. The client keeps the bytes
 * the document was last opened from (or "blank") and a journal of every call since that can change the document or the
 * selection (run, runIme, pointer; reads such as document.* and *.state are left out). On a trap it starts a new worker,
 * opens the base again, replays the journal without the failed call and calls `onRecovered`; the failed call itself
 * rejects with an error that has `recovered: true`. A call that traps again while replaying is dropped from the journal.
 * `save` as docx/odt makes the saved bytes the new base and empties the journal; so does a silent checkpoint every
 * `checkpointEvery` entries (the undo history of the engine does not survive a checkpoint or a recovery).
 *
 * Calls run strictly one after the other (the journal order is the execution order). Every call is timed:
 * `client.timings` (last 500) and `onTiming({ op, name, ms, workerMs })`.
 */

/** Calls whose result depends on the document but which change neither it nor the selection: not journaled. */
export const READ_ONLY_COMMAND = /^(document\.|.*\.state$|edit\.(copy|find\w*)$)/;
/** Save formats whose bytes can be opened again as the new recovery base. */
// Formats a save can be reopened from without loss, and the one a silent checkpoint uses, per app.
const REOPENABLE = { word: new Set(['docx', 'odt']), sheets: new Set(['xlsx', 'ods']), slides: new Set(['pptx']) };
const CHECKPOINT_EXT = { word: 'docx', sheets: 'xlsx', slides: 'pptx' };
const TIMINGS_KEPT = 500;

const extOf = (name) => (String(name).match(/\.([^.\\/]+)$/)?.[1] || '').toLowerCase();

export function createOfficeClient({
  app,
  runtime,
  workerUrl,
  createWorker = () => new Worker(workerUrl, { type: 'module', name: `office-${app}` }),
  onRecovered,
  onTiming,
  onEvent,
  checkpointEvery = 1500,
  readOnly = (id) => READ_ONLY_COMMAND.test(id),
  now = () => performance.now(),
} = {}) {
  let worker = null; // { w, pending: Map, seq }
  let loadInfo = null;
  let base = null; // { kind: 'open', name, bytes, password } | { kind: 'blank', name, locale }
  let journal = [];
  let queue = Promise.resolve();
  let disposed = false;
  let dirty = false;
  let recoveries = 0;
  const timings = [];
  const cache = {};
  const fonts = new Map(); // key -> bytes, re-added after a recovery

  const listeners = new Set();
  const trapError = (message) => Object.assign(new Error(message), { trap: true });

  function spawn() {
    const w = createWorker();
    const entry = { w, pending: new Map(), seq: 0 };
    const failAll = (message) => {
      for (const { reject } of entry.pending.values()) reject(trapError(message));
      entry.pending.clear();
    };
    w.onmessage = (event) => {
      const m = event.data;
      // Engine events without a request id ({event: 'ui', requests}): the view's listeners act on them.
      if (m && m.event) { for (const listener of listeners) { try { listener(m); } catch { /* a listener's own fault */ } } onEvent?.(m); return; }
      const p = entry.pending.get(m.id);
      if (!p) return;
      entry.pending.delete(m.id);
      if (m.ok) p.resolve(m);
      else p.reject(Object.assign(new Error(m.error), { trap: !!m.trap, name: m.name || 'Error' }));
    };
    w.onerror = (event) => failAll(`Office worker crashed: ${event?.message || 'error'}`);
    w.onmessageerror = () => failAll('Office worker sent an unreadable message');
    entry.failAll = failAll;
    return entry;
  }

  function post(entry, op, args = {}, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = ++entry.seq;
      entry.pending.set(id, { resolve, reject });
      try { entry.w.postMessage({ id, op, args }, transfer); } catch (error) { entry.pending.delete(id); reject(error); }
    });
  }

  function kill() {
    if (!worker) return;
    worker.failAll?.('Office worker was stopped');
    try { worker.w.terminate(); } catch { /* gone */ }
    worker = null;
  }

  async function loadRuntime(entry) {
    const urls = typeof runtime === 'function' ? await runtime() : runtime;
    if (!urls?.js || !urls?.wasm) throw new Error(`No Office runtime for ${app}`);
    const { r } = await post(entry, 'init', { app, js: urls.js, wasm: urls.wasm });
    loadInfo = r;
    return r;
  }

  async function ensureWorker() {
    if (worker) return worker;
    const entry = spawn();
    worker = entry;
    try { await loadRuntime(entry); } catch (error) {
      if (worker === entry) { try { entry.w.terminate(); } catch { /* gone */ } worker = null; }
      throw error;
    }
    return entry;
  }

  const openArgs = (b) => (b.kind === 'open'
    ? [{ name: b.name, bytes: b.bytes.slice().buffer, password: b.password }, 'open']
    : [{ name: b.name, locale: b.locale }, 'blank']);

  async function openBase(entry, b) {
    const [args, op] = openArgs(b);
    return post(entry, op, args, op === 'open' ? [args.bytes] : []);
  }

  /** New worker, base again, journal again (minus any entry that traps). Throws when the base itself fails. */
  async function recover(error, op, { silent = false } = {}) {
    const started = now();
    kill();
    const entries = [...journal];
    let dropped = 0;
    restart: for (;;) {
      const entry = spawn();
      worker = entry;
      try {
        await loadRuntime(entry);
        for (const bytes of fonts.values()) { const sent = bytes.slice().buffer; await post(entry, 'addFont', { bytes: sent }, [sent]); }
        if (base) await openBase(entry, base);
      } catch (cause) {
        kill();
        throw Object.assign(new Error(`Office recovery failed: ${cause.message}`), { cause, fatal: true });
      }
      for (let i = 0; i < entries.length; i += 1) {
        try { await post(entry, 'call', entries[i]); } catch (cause) {
          if (cause.trap) { entries.splice(i, 1); dropped += 1; kill(); continue restart; }
          // An engine error while replaying (it ran once without one): the state may differ, keep going.
        }
      }
      break;
    }
    journal = entries;
    if (!silent) {
      recoveries += 1;
      onRecovered?.({ op, error: error?.message, replayed: entries.length, dropped, ms: now() - started, count: recoveries });
    }
  }

  function noteDirty(r) {
    if (r && typeof r === 'object' && (r.dirty === true || r.caret?.dirty === true || r.info?.dirty === true)) dirty = true;
  }

  function record(op, name, started, reply) {
    const entry = { op, name, ms: now() - started, workerMs: reply?.ms, parts: reply?.r?.t };
    timings.push(entry);
    if (timings.length > TIMINGS_KEPT) timings.shift();
    onTiming?.(entry);
  }

  /** One serialized call: post, journal on success, recover on a trap. */
  function invoke(op, args, { transfer = [], journalEntry = null, name = op, then } = {}) {
    const task = async () => {
      if (disposed) throw new Error('Office client is disposed');
      const started = now();
      let entry;
      try {
        entry = await ensureWorker();
        const reply = await post(entry, op, args, transfer);
        record(op, name, started, reply);
        if (journalEntry) pushJournal(journalEntry);
        noteDirty(reply.r);
        if (then) await then(reply.r);
        return reply.r;
      } catch (error) {
        if (!error.trap || disposed || error.fatal) throw error;
        await recover(error, name);
        throw Object.assign(new Error(`${error.message} (the document was restored; the last action was dropped)`), { recovered: true, cause: error });
      }
    };
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  function pushJournal(entry) {
    const last = journal[journal.length - 1];
    // Mouse drags only matter at their end point: one entry stands for the whole drag.
    if (entry.method === 'pointer' && entry.args[3] === 'drag' && last?.method === 'pointer' && last.args[3] === 'drag') {
      journal[journal.length - 1] = entry;
    } else {
      journal.push(entry);
    }
  }

  async function checkpoint() {
    if (!base || journal.length < checkpointEvery) return;
    try {
      const ext = CHECKPOINT_EXT[app] ?? 'docx';
      const reply = await post(worker, 'save', { name: `checkpoint.${ext}` });
      base = { kind: 'open', name: `${String(base.name).replace(/\.[^.\\/]+$/, '')}.${ext}`, bytes: new Uint8Array(reply.r.bytes) };
      journal = [];
    } catch (error) {
      if (error.trap) await recover(error, 'checkpoint'); // the journal is intact: replay it
    }
  }

  const callEntry = (method, args) => ({ method, args });

  const client = {
    app,
    /** Starts the worker and loads the runtime ahead of the first document (the app was opened). */
    load() {
      const result = queue.then(async () => { await ensureWorker(); return loadInfo; });
      queue = result.catch(() => {});
      return result;
    },
    get loadInfo() { return loadInfo; },
    /** Open a document from bytes. A file that fails to open leaves the previous document (and base) in place. */
    open({ name, bytes, password }) {
      const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes).slice();
      const next = { kind: 'open', name, bytes: copy, password };
      const sent = copy.slice().buffer;
      return invoke('open', { name, bytes: sent, password }, {
        transfer: [sent], name: 'open',
        then: () => { base = next; journal = []; dirty = false; },
      }).then((r) => r.info);
    },
    blank({ name, locale = 'en-US' }) {
      return invoke('blank', { name, locale }, {
        name: 'blank',
        then: () => { base = { kind: 'blank', name, locale }; journal = []; dirty = false; },
      }).then((r) => r.info);
    },
    /**
     * Starts the worker again with the same document (base + journal) and the fonts added so far, and returns info().
     * (Fonts added later only need `relayout()`; this stays for a full restart.)
     */
    reload() {
      const result = queue.then(async () => {
        if (disposed) throw new Error('Office client is disposed');
        await recover(null, 'reload', { silent: true });
        const reply = await post(worker, 'call', { method: 'info', args: [] });
        return reply.r;
      });
      queue = result.catch(() => {});
      return result;
    },
    info() { return invoke('call', { method: 'info', args: [] }, { name: 'info' }); },
    caret() { return invoke('call', { method: 'caret', args: [] }, { name: 'caret' }); },
    async commands() { return cache.commands ||= await invoke('call', { method: 'commands', args: [] }, { name: 'commands' }); },
    async catalog() { return cache.catalog ||= await invoke('catalog', {}, { name: 'catalog' }); },
    /** Engine command; `opts.after` ["caret","info"] returns { result, caret, info } from the same round trip. */
    run(id, params = {}, { after, band } = {}) {
      const args = [id, JSON.stringify(params ?? {})];
      return invoke('call', { method: 'run', args, after, band, ro: readOnly(id) }, {
        name: id,
        journalEntry: readOnly(id) ? null : callEntry('run', args),
        then: () => checkpoint(),
      });
    },
    runIme(id, params = {}, { after } = {}) {
      const args = [id, JSON.stringify(params ?? {})];
      return invoke('call', { method: 'runIme', args, after }, {
        name: id, journalEntry: callEntry('runIme', args), then: () => checkpoint(),
      });
    },
    /** Word: what is under a point (page pt): { story, object: {x,y,w,h,floating,behind,textBox,pos}, headerFooter }. */
    /** Listen to engine events (`{event: 'ui', requests: [...]}`); returns the unsubscribe function. */
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /** `{id: null | reason}`: whether the commands can run now (engine checks plus history, comments, changes). */
    available(ids) { return invoke('call', { method: 'available', args: [JSON.stringify(ids)] }, { name: 'available' }); },
    hitInfo(page, x, y) { return invoke('call', { method: 'hitInfo', args: [page, x, y] }, { name: 'hitInfo' }); },
    /** The picture/shape the selection holds with its bounds (pt), or null. */
    selectedObject() { return invoke('call', { method: 'selectedObject', args: [] }, { name: 'selectedObject' }); },
    /** Lays the document out again in the running engine (after addFont) and returns info(). */
    relayout() { return invoke('call', { method: 'relayout', args: [] }, { name: 'relayout' }); },
    /** Selection rectangles between two engine positions, without moving the selection (find highlights). */
    selectionRects(from, to) { return invoke('call', { method: 'selectionRects', args: [JSON.stringify(from), JSON.stringify(to)] }, { name: 'selectionRects' }); },
    /**
     * Adds a font file to the engine (the next layout uses it). Kept: a recovered worker gets the same fonts again.
     * `key` names it (a second add of the same key is ignored).
     */
    addFont(key, bytes) {
      if (fonts.has(key)) return Promise.resolve({ count: fonts.size, known: true });
      const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes).slice();
      fonts.set(key, copy);
      const sent = copy.slice().buffer;
      return invoke('addFont', { bytes: sent }, { transfer: [sent], name: 'addFont' });
    },
    /** kind: down | drag | double | triple. Returns the caret state ({caret, selection, rev, dirty}). */
    pointer(page, x, y, kind = 'down', extend = false) {
      const args = [page, x, y, kind, !!extend];
      return invoke('call', { method: 'pointer', args }, { name: `pointer.${kind}`, journalEntry: callEntry('pointer', args) });
    },
    render(page, scale, dark = false) {
      return invoke('render', { page, scale, dark }, { name: 'render' });
    },
    renderArea(page, area, scale, dark = false) {
      return invoke('render', { page, scale, dark, area }, { name: 'renderArea' });
    },
    /** Save in the format of the name's extension. Returns Uint8Array. A docx/odt save becomes the recovery base. */
    save(name) {
      return invoke('save', { name }, {
        name: 'save',
        then: (r) => {
          // Only the document's own formats count as "saved"; PDF, HTML, text … are exports.
          if ((REOPENABLE[app] ?? REOPENABLE.word).has(extOf(name))) { dirty = false; base = { kind: 'open', name, bytes: new Uint8Array(r.bytes).slice() }; journal = []; }
        },
      }).then((r) => new Uint8Array(r.bytes));
    },
    /** True once the engine reported unsaved changes (sticky until the next save or open). */
    get dirty() { return dirty; },
    get journalLength() { return journal.length; },
    get recoveries() { return recoveries; },
    timings,
    dispose() {
      disposed = true;
      kill();
    },
  };
  return client;
}

/**
 * Reads runtime-manifest.json (written by build.mjs) and returns a resolver for createOfficeClient:
 * `runtime: runtimeResolver(manifestUrl, 'word')`. URLs in the manifest are relative to the manifest.
 */
export function runtimeResolver(manifestUrl, app) {
  let cached = null;
  return async () => {
    cached ||= (async () => {
      const response = await fetch(manifestUrl);
      if (!response.ok) throw new Error(`Office runtime manifest not available (${response.status})`);
      const manifest = await response.json();
      const entry = manifest.apps?.[app];
      if (!entry) throw new Error(`The ${app} runtime is not part of this build`);
      return { js: new URL(entry.js, response.url).href, wasm: new URL(entry.wasm, response.url).href };
    })();
    return cached;
  };
}
