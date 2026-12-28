// @ts-check
import { PdfDraftWriterLease } from './writer-lease.js';

// Which documents this browser tab edits (phone-back-key-rest, F06b). One writer lease per document, held from the
// moment the document is opened here until it is closed or continued in another tab. Before, only the document in view
// was held, so a second tab could edit one that waited in the background of the first.
//
// "Continue here" (`takeOver`) asks the tab that has the document: it finishes what it is doing, saves, lets go and
// answers. A tab that does not answer (frozen by the browser, hung) loses the lease; what it writes after that is
// refused by the stores (`claim`: shared-workspace.js, journal-store.js), and its unsaved state stays in its memory.
// A closed or crashed tab holds nothing.

const CHANNEL = 'fernwork:pdf-documents';
// How long the other tab may stay silent before it counts as not running (about 10 s: a page that lays out a large PDF on
// a slow machine answers late) and how long it may take to finish (about 45 s). Counted in questions, not on the clock: a
// tab that stalls itself, or a machine that is full, must not take a tab for dead whose answer is only waiting.
const ASK_EVERY_MS = 600;
const SILENT_AFTER = 17;
const GIVE_UP_AFTER = 75;

const delay = (timers, ms) => new Promise(resolve => timers.setTimeout(resolve, ms));

function randomTabId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function openChannel() {
  return typeof globalThis.BroadcastChannel === 'function' ? new globalThis.BroadcastChannel(CHANNEL) : null;
}

export class TabDocuments {
  /** @type {Map<string, { lease: PdfDraftWriterLease | null, state: 'here' | 'taking' | 'leaving' | 'elsewhere' }>} */
  #documents = new Map();
  /** @type {Map<string, Promise<boolean>>} */
  #acquiring = new Map();
  /** @type {Map<string, Promise<void>>} */
  #handovers = new Map();
  /** @type {Set<(message: any) => void>} */
  #answers = new Set();
  /** @type {Set<(id: string) => void>} */
  #listeners = new Set();
  /** @type {null | { handOver?: (id: string) => Promise<boolean>, lost?: (id: string) => Promise<void> | void }} */
  #host = null;
  #claim;
  #leaseOptions;
  #timers;
  #channel;
  #silentAfter;
  #giveUpAfter;

  constructor({ tabId = randomTabId(), claim = async (_ids, _tabId) => {}, channel = openChannel, timers = globalThis,
    silentAfter = SILENT_AFTER, giveUpAfter = GIVE_UP_AFTER, ...leaseOptions } = {}) {
    this.tabId = tabId;
    this.#claim = claim;
    this.#timers = timers;
    this.#leaseOptions = { ...leaseOptions, timers, ownerId: tabId };
    this.#silentAfter = silentAfter;
    this.#giveUpAfter = giveUpAfter;
    this.#channel = channel();
    if (this.#channel) this.#channel.onmessage = event => this.#receive(event.data);
  }

  /** The editor of this tab: `handOver(id)` finishes and saves a document, `lost(id)` deals with one taken away. */
  setHost(host) {
    this.#host = host;
    return () => { if (this.#host === host) this.#host = null; };
  }

  /** Called with a document's ID whenever its state changes. */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  isHere(id) {
    return this.#documents.get(id)?.state === 'here';
  }

  /** Also while it is being taken over: until this tab has the stored state, it may not write. */
  isElsewhere(id) {
    return ['elsewhere', 'taking'].includes(this.#documents.get(id)?.state || '');
  }

  /** The writer lease as the kernel and the session see it; it outlives a session (closing one lets nothing go). */
  leaseFor(id) {
    const state = () => this.#documents.get(id)?.state;
    const ownership = this;
    return {
      ownerId: this.tabId,
      get state() { return state() === 'here' ? 'held' : state() === 'leaving' ? 'leaving' : 'contended'; },
      get writable() { return state() === 'here' || state() === 'leaving'; },
      acquire: () => ownership.acquire(id),
      assertWritable() {
        if (state() === 'here' || state() === 'leaving') return;
        const error = new Error(EDITED_ELSEWHERE);
        // @ts-ignore application error metadata
        error.code = 'writer-lease-unavailable';
        throw error;
      },
    };
  }

  /** Takes a document nobody edits. One known to be edited elsewhere is only continued with `takeOver`. */
  acquire(id, { attempts = 8 } = {}) {
    const known = this.#documents.get(id);
    if (known?.state === 'here') return Promise.resolve(true);
    if (known) return Promise.resolve(false);
    const running = this.#acquiring.get(id);
    if (running) return running;
    const run = (async () => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (await this.#take(id)) return true;
        // Another tab that answers has it for good; without an answer it may be the page before a reload.
        if (attempt === 0 && attempts > 1 && await this.#hasAnswer(id)) break;
        if (attempt < attempts - 1) await delay(this.#timers, 150);
      }
      this.#set(id, { lease: null, state: 'elsewhere' });
      return false;
    })().finally(() => this.#acquiring.delete(id));
    this.#acquiring.set(id, run);
    return run;
  }

  /** The stores accept these documents from this tab only. */
  claim(ids) {
    return ids.length ? this.#claim(ids, this.tabId) : Promise.resolve();
  }

  /**
   * "Continue here". `adopt` replaces this tab's older copy by the stored one; only after it may this tab write the
   * document. Resolves to `taken`, or `busy` when the other tab could not finish.
   * @param {string} id
   * @param {() => Promise<void>} [adopt]
   * @returns {Promise<'taken' | 'busy'>}
   */
  async takeOver(id, adopt = async () => {}) {
    if (this.isHere(id)) return 'taken';
    let held = await this.#take(id, { taking: true });
    if (!held) {
      const answer = await this.#ask(id);
      if (answer === 'busy') return 'busy';
      for (let attempt = 0; answer === 'done' && attempt < 20 && !held; attempt += 1) {
        held = await this.#take(id, { taking: true });
        if (!held) await delay(this.#timers, 100);
      }
      if (!held && answer === 'done') return 'busy'; // a third tab was faster
      if (!held) held = await this.#take(id, { steal: true, taking: true });
      if (!held) return 'busy';
    }
    try {
      await this.claim([id]);
      await adopt();
    } catch (error) {
      await this.release(id, 'elsewhere');
      throw error;
    }
    const entry = this.#documents.get(id);
    if (entry?.state !== 'taking' || !entry.lease?.writable) {
      await this.release(id, 'elsewhere'); // taken away again meanwhile
      return 'busy';
    }
    this.#set(id, { ...entry, state: 'here' });
    return 'taken';
  }

  /** Lets a document go: closed here (forgotten), or edited in another tab from now on. */
  async release(id, state = null) {
    const entry = this.#documents.get(id);
    if (state) this.#set(id, { lease: null, state });
    else if (entry) {
      this.#documents.delete(id);
      this.#notify(id);
    }
    await entry?.lease?.release();
  }

  releaseExcept(ids) {
    const shown = new Set(ids);
    return Promise.all([...this.#documents.keys()].filter(id => !shown.has(id)).map(id => this.release(id)));
  }

  /** A store refused a write: another tab has claimed the document. */
  reportLost(id) {
    const entry = this.#documents.get(id);
    if (entry?.state !== 'here') return;
    void this.#lost(id, entry.lease);
  }

  close() {
    this.#channel?.close?.();
    return this.releaseExcept([]);
  }

  async #take(id, { steal = false, taking = false } = {}) {
    /** @type {PdfDraftWriterLease} */
    const lease = new PdfDraftWriterLease({ documentKey: id, ...this.#leaseOptions, onLost: () => this.#lost(id, lease) });
    if (!await lease.acquire({ steal })) return false;
    if (taking) this.#documents.set(id, { lease, state: 'taking' });
    else this.#set(id, { lease, state: 'here' });
    return true;
  }

  async #lost(id, lease) {
    const entry = this.#documents.get(id);
    if (!entry || entry.lease !== lease || entry.state !== 'here') return;
    // The edits under way may end in this tab's memory (the stores refuse them); then it is read-only.
    this.#set(id, { lease, state: 'leaving' });
    try {
      await this.#host?.lost?.(id);
    } finally {
      if (this.#documents.get(id)?.lease === lease) await this.release(id, 'elsewhere');
    }
  }

  #set(id, entry) {
    this.#documents.set(id, entry);
    this.#notify(id);
  }

  #notify(id) {
    for (const listener of [...this.#listeners]) listener(id);
  }

  #post(message) {
    this.#channel?.postMessage({ ...message, from: this.tabId });
  }

  #receive(message) {
    if (!message || message.from === this.tabId) return;
    if (message.type === 'who' || message.type === 'ask') {
      const state = this.#documents.get(message.id)?.state;
      if (state !== 'here' && state !== 'taking' && !this.#handovers.has(message.id)) return;
      this.#post({ type: 'hold', id: message.id, to: message.from });
      if (message.type === 'ask' && state === 'here') this.#handOver(message.id);
      return;
    }
    if (message.to && message.to !== this.tabId) return;
    for (const listener of [...this.#answers]) listener(message);
  }

  #handOver(id) {
    if (this.#handovers.has(id)) return;
    const run = (async () => {
      let finished = true;
      try {
        if (this.#host?.handOver) finished = await this.#host.handOver(id);
      } catch (error) {
        console.warn('[pdf] handing the document over failed', error);
        finished = false;
      }
      if (finished) await this.release(id, 'elsewhere');
      this.#post({ type: finished ? 'done' : 'busy', id });
    })().finally(() => this.#handovers.delete(id));
    this.#handovers.set(id, run);
  }

  #hasAnswer(id) {
    if (!this.#channel) return Promise.resolve(false);
    return new Promise(resolve => {
      const listener = message => { if (message.id === id && message.type === 'hold') end(true); };
      const timer = this.#timers.setTimeout(() => end(false), 300);
      const end = answered => {
        this.#timers.clearTimeout(timer);
        this.#answers.delete(listener);
        resolve(answered);
      };
      this.#answers.add(listener);
      this.#post({ type: 'who', id });
    });
  }

  // Asked again and again: a tab in the background answers messages at once, while its own timers may run only once a
  // minute.
  #ask(id) {
    if (!this.#channel) return Promise.resolve('silent');
    return new Promise(resolve => {
      let asked = 0;
      let unanswered = 0;
      const listener = message => {
        if (message.id !== id) return;
        if (message.type === 'hold') unanswered = 0;
        else if (message.type === 'done' || message.type === 'busy') end(message.type);
      };
      const timer = this.#timers.setInterval(() => {
        if (unanswered >= this.#silentAfter) end('silent');
        else if (asked >= this.#giveUpAfter) end('busy');
        else ask();
      }, ASK_EVERY_MS);
      const end = answer => {
        this.#timers.clearInterval(timer);
        this.#answers.delete(listener);
        resolve(answer);
      };
      const ask = () => {
        asked += 1;
        unanswered += 1;
        this.#post({ type: 'ask', id });
      };
      this.#answers.add(listener);
      ask();
    });
  }
}

export const EDITED_ELSEWHERE = 'This PDF is being edited in another tab.';
