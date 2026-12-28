// Umbau U2c1: one store per document that holds the state of each text object, outside React. Keyed exactly like
// `doc.textEdits` (`<page>:txt:native:<stableId>` by default, `<page>:txt:<index>` with the PDF.js text source).
//
// Stage U2c1 is a mirror: `doc.textEdits` stays the snapshot that history, the journal and saving use, and every
// writer still writes there. After each change of `doc.textEdits` (a commit, Undo/Redo, loading, a page rebuild, a
// recovery) the store takes over, per key, what the document holds (`replaceFromDoc`); a key whose value changed loses
// its open steps. From U2c2 on the page reads `edit` from here, with one subscription per key, so a change renders the
// line it changed and not every line of the page. Writers (U2c4) and drafts (U2d) come later.
//
// U2c4: the store also keeps, per key, what PDFium last confirmed and the steps not yet confirmed. A step is opened
// when its commit takes a generation (`openStep`), and closed by its confirmation (`confirm`) or its rejection
// (`rejectStep`, which drops the steps after it too: they were built on it). A writer remembers how many confirmations
// its base had seen (`confirmations`); when its commit runs after a newer confirmation, the step is rebased onto the
// confirmed state (`rebaseOpenStep`): only the fields the step changed against its own base are carried over. So a
// second typing or a style that started while "Applying change" showed takes the confirmed frame, its rich-text
// document and its place, not the prediction it was opened on.
//
// U2d: the store also holds the drafts of a key, the values that are not in `doc.textEdits` yet: the frame of a drag the
// pointer still holds, the move the coalescer has not sent, the text being typed. A draft has an owner (the drag, the
// coalesced gesture, the editor); several owners can hold one key at once (a drag that starts while the coalescer
// still holds the last move), the newest one is the key's draft. A draft never changes `visible` and notifies nobody:
// the compositor draws a drag and the editor draws typing, and a draft must not render the page or the line per frame
// (vorarbeit §5, rule 3). Readers that need what the screen shows read `latest(key)`. An owner that lets go settles its
// draft (`settleDraft`): it stays until the document's value of the key changes next, so a reader in between (a
// pointer down before React rendered the drop) still finds it.
//
// Rules (vorarbeit-u2c §5):
// - `subscribe(key)` notifies only the listeners of that key.
// - `get(key)` returns the identical entry object as long as the key's `version` is the same (useSyncExternalStore
//   would otherwise loop or re-render). A new value that is plain-equal to the old one keeps the old entry: a step
//   that rebuilds `doc.textEdits` with copies of unchanged objects (Undo clones the snapshot) re-renders nothing.
// - The store never invents a value: an entry holds what `doc.textEdits` holds, nothing else.

const EMPTY_STEPS = Object.freeze([]);

/**
 * Umbau U2c4: a step built on `base` and sent as `next`, moved onto `confirmed` (the state PDFium confirmed since the
 * step was built). The fields `next` changed against `base` win; every other field is the confirmed one. A field
 * `next` dropped stays dropped only when the confirmed state does not have it either.
 */
export function rebaseOpenStep(base, next, confirmed) {
  if (!confirmed || typeof confirmed !== 'object' || !next || typeof next !== 'object') return next;
  const from = base && typeof base === 'object' ? base : {};
  const changed = {};
  for (const key of Object.keys(next)) {
    if (!Object.hasOwn(from, key) || !plainValuesEqual(next[key], from[key], { nodes: TEXT_OBJECT_EQUALITY_NODES })) {
      changed[key] = next[key];
    }
  }
  return { ...confirmed, ...changed };
}

/** Plain-data equality (objects with a plain prototype, arrays, primitives); false once `budget.nodes` runs out. */
export function plainValuesEqual(left, right, budget = { nodes: Infinity }) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if ((budget.nodes -= 1) < 0) return false;
  const leftArray = Array.isArray(left);
  if (leftArray !== Array.isArray(right)) return false;
  if (leftArray) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!plainValuesEqual(left[index], right[index], budget)) return false;
    }
    return true;
  }
  const plainPrototype = value => {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  };
  if (!plainPrototype(left) || !plainPrototype(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !plainValuesEqual(left[key], right[key], budget)) return false;
  }
  return true;
}

/** The node budget of the render-equality check, as `plainRenderValuesEqual` in the shell uses it. */
export const TEXT_OBJECT_EQUALITY_NODES = 20_000;
/** A20: how many confirmed predictions a key keeps for Undo and Redo (`confirmedForPrediction`). */
const PREDICTIONS_KEPT = 4;

function textEditsOf(doc) {
  const textEdits = doc?.textEdits;
  return textEdits && typeof textEdits === 'object' ? textEdits : null;
}

/**
 * A store for the text objects of one document.
 * Entry: `{ key, confirmed, pending, visible, version }`, frozen. `visible` is the value of `doc.textEdits[key]`.
 * U2c4: `confirmed` is what PDFium last confirmed for the key (`doc.textEdits[key]` until a confirmation came) and
 * `pending` the generations of the steps not yet confirmed. While a step is open, a new `doc.textEdits` value is
 * the step's prediction: it changes `visible` only.
 */
export function createTextObjectStore() {
  const entries = new Map();
  const listeners = new Map(); // key -> Set of { fn, key }
  const dirty = new Set();
  const lines = new Map(); // key -> the page's line (text item) last rendered under it
  let lastTextEdits;
  let versions = 0;

  const confirmations = new Map(); // key -> number of confirmations seen
  const takenBack = new Map(); // key -> the state an Undo or Redo left the file with, until the next confirmation
  // A20 (27.11.): key -> [{ prediction, confirmed }], newest last, at most PREDICTIONS_KEPT. A history snapshot taken
  // while a step was open holds the step's prediction (review U2c-b2 F3); Undo and Redo put back the confirmed state.
  const predictions = new Map();
  const drafts = new Map(); // key -> [{ owner, value, kind, origin, settled, docValue }], newest last
  const dropDraft = (key, slot) => {
    const slots = drafts.get(key);
    const index = slots ? slots.indexOf(slot) : -1;
    if (index < 0) return false;
    slots.splice(index, 1);
    if (!slots.length) drafts.delete(key);
    return true;
  };
  const draftSlot = (key, owner) => drafts.get(key)?.find(slot => slot.owner === owner);
  // A settled draft goes when the document's value of its key changed since it was settled.
  const dropSettledDrafts = (source) => {
    for (const [key, slots] of [...drafts]) {
      for (const slot of [...slots]) {
        if (slot.settled && source[key] !== slot.docValue) dropDraft(key, slot);
      }
    }
  };
  const entryFor = (key, value, previous) => Object.freeze({
    key,
    confirmed: previous?.pending.length ? previous.confirmed : value,
    pending: previous?.pending.length ? previous.pending : EMPTY_STEPS,
    visible: value,
    version: (versions += 1),
  });
  const withSteps = (key, change) => {
    const entry = entries.get(key);
    const next = Object.freeze({ ...(entry || { key, visible: undefined, confirmed: undefined }), ...change,
      version: (versions += 1) });
    entries.set(key, next);
    return next;
  };

  const notify = (keys) => {
    for (const key of keys) {
      const set = listeners.get(key);
      if (!set) continue;
      for (const record of [...set]) {
        if (set.has(record)) record.fn();
      }
    }
  };
  const changed = (key, defer) => {
    if (defer) dirty.add(key);
    else notify([key]);
  };

  return {
    /** The entry of `key`, or undefined. Identical object while its version is unchanged. */
    get: key => entries.get(key),
    /** The value shown for `key` (`doc.textEdits[key]` in U2c1), or undefined. */
    getVisible: key => entries.get(key)?.visible,
    has: key => entries.has(key),
    keys: () => [...entries.keys()],
    get size() { return entries.size; },
    /** Calls `fn` whenever the entry of `key` changes. Returns the unsubscribe function. */
    subscribe(key, fn) {
      const record = { fn, key };
      let set = listeners.get(key);
      if (!set) listeners.set(key, set = new Set());
      set.add(record);
      return () => {
        const current = listeners.get(record.key);
        if (!current) return;
        current.delete(record);
        if (!current.size) listeners.delete(record.key);
      };
    },
    listenerCount: key => listeners.get(key)?.size || 0,
    /**
     * Umbau U2c3: the page's line list. A page puts its lines here after each render (`rememberLines`), and a text
     * selection, which carries keys and its rectangle only, finds its line by key (`line`). A key keeps its last line
     * when the page's list no longer has it (a PDF.js row after the page's PDFium line list came), as the selection
     * kept the row it was made on.
     */
    rememberLines(entries) {
      for (const [key, item] of entries) {
        if (item) lines.set(key, item);
      }
    },
    line: key => lines.get(key),
    /**
     * Takes over, per key, what `doc.textEdits` holds: new keys get an entry, removed keys lose theirs, a key with a
     * different value gets a new entry (new version, no open steps). A plain-equal value keeps the entry.
     * With `{ notify: false }` the listeners hear of it only at `flush()`. Returns the keys whose entry changed.
     */
    replaceFromDoc(doc, { notify: notifyNow = true, equalityNodes = TEXT_OBJECT_EQUALITY_NODES } = {}) {
      const textEdits = textEditsOf(doc);
      if (textEdits === lastTextEdits) return [];
      lastTextEdits = textEdits;
      const changedKeys = [];
      const source = textEdits || {};
      if (drafts.size) dropSettledDrafts(source);
      for (const key of Object.keys(source)) {
        const value = source[key];
        if (value === undefined) continue;
        const entry = entries.get(key);
        if (entry && (entry.visible === value
          || (entry.pending.length === 0 && plainValuesEqual(entry.visible, value, { nodes: equalityNodes })))) continue;
        entries.set(key, entryFor(key, value, entry));
        changedKeys.push(key);
      }
      for (const key of [...entries.keys()]) {
        if (source[key] !== undefined || entries.get(key).visible === undefined) continue;
        entries.delete(key);
        changedKeys.push(key);
      }
      for (const key of changedKeys) changed(key, !notifyNow);
      return changedKeys;
    },
    /** Notifies the listeners of every key changed since the last flush (see `replaceFromDoc({ notify: false })`). */
    flush() {
      if (!dirty.size) return;
      const keys = [...dirty];
      dirty.clear();
      notify(keys);
    },
    /** Umbau U2c4: opens the step of commit `generation` on `key` (its prediction is in `doc.textEdits`). */
    openStep(key, generation) {
      const entry = entries.get(key);
      if (entry?.pending.includes(generation)) return;
      withSteps(key, { pending: Object.freeze([...(entry?.pending || []), generation]) });
    },
    /** How many confirmations `key` has seen; a writer keeps the number its base was read at. */
    confirmations: key => confirmations.get(key) || 0,
    /**
     * An Undo or Redo has left `key` in the file as `value`. Counts like a confirmation: a change asked for before the step
     * landed (it waits behind it) was built on the text the step took away and is moved onto this one. Notifies nobody.
     * Without a value it is only known that what the step before left is gone (textLinesTakenBack).
     */
    tookBack(key, value) {
      if (value === undefined) { takenBack.delete(key); return; }
      confirmations.set(key, (confirmations.get(key) || 0) + 1);
      takenBack.set(key, value);
    },
    /** What the file has for `key`: what the last history step left, else what PDFium last confirmed. */
    inFile: key => (takenBack.has(key) ? takenBack.get(key) : entries.get(key)?.confirmed),
    /** The state PDFium last confirmed for `key` (undefined when nothing was confirmed and no edit exists). */
    confirmed: key => entries.get(key)?.confirmed,
    hasOpenSteps: key => Boolean(entries.get(key)?.pending.length),
    /**
     * PDFium confirmed `value` for `key`, by the commit of `generation`: closes that step and every older one. Without a
     * generation (the state when no commit was in flight, a recovery) the open steps stay open. Does not notify: `visible` stays the
     * newest prediction until `doc.textEdits` changes.
     */
    confirm(key, value, generation) {
      confirmations.set(key, (confirmations.get(key) || 0) + 1);
      // Without a value the document only has no edit of the line: what a history step left in the file still holds.
      if (value !== undefined) takenBack.delete(key);
      const entry = entries.get(key);
      const open = entry?.pending || EMPTY_STEPS;
      const pending = Number.isFinite(generation) ? open.filter(step => step > generation) : open;
      withSteps(key, { confirmed: value, pending: pending.length ? Object.freeze(pending) : EMPTY_STEPS });
    },
    /**
     * A20 (27.11.): PDFium confirmed `confirmed` for the step that predicted `prediction` on `key`. Kept (the newest few
     * per key) so a history snapshot that holds the prediction is restored as what PDFium has (`confirmedForPrediction`).
     */
    rememberConfirmedPrediction(key, prediction, confirmed) {
      if (!prediction || typeof prediction !== 'object' || !confirmed || typeof confirmed !== 'object') return false;
      if (plainValuesEqual(prediction, confirmed, { nodes: TEXT_OBJECT_EQUALITY_NODES })) return false;
      const kept = (predictions.get(key) || []).filter(item =>
        !plainValuesEqual(item.prediction, prediction, { nodes: TEXT_OBJECT_EQUALITY_NODES }));
      kept.push({ prediction, confirmed });
      predictions.set(key, kept.slice(-PREDICTIONS_KEPT));
      return true;
    },
    /** A20: what PDFium confirmed for a step whose prediction on `key` is plain-equal to `value`, else undefined. */
    confirmedForPrediction(key, value) {
      if (!value || typeof value !== 'object') return undefined;
      const kept = predictions.get(key);
      for (let index = (kept?.length || 0) - 1; index >= 0; index -= 1) {
        if (plainValuesEqual(kept[index].prediction, value, { nodes: TEXT_OBJECT_EQUALITY_NODES })) return kept[index].confirmed;
      }
      return undefined;
    },
    /** The commit of `generation` was refused: its step and the steps built on it (later generations) close. */
    rejectStep(key, generation) {
      const entry = entries.get(key);
      if (!entry?.pending.length) return [];
      const dropped = entry.pending.filter(step => step >= generation);
      const kept = entry.pending.filter(step => step < generation);
      withSteps(key, { pending: kept.length ? Object.freeze(kept) : EMPTY_STEPS });
      return dropped;
    },
    /**
     * Umbau U2d: `owner` holds `value` as a draft of `key` (newest draft of the key from now on). `kind` tells
     * geometry (`'geometry'`, a drag or a move) from typed text (`'text'`); `latest` reads geometry drafts only.
     * Notifies nobody and leaves `visible` as it is.
     */
    setDraft(key, value, owner, { kind = 'geometry' } = {}) {
      if (owner == null) throw new Error('A text draft needs an owner.');
      let slots = drafts.get(key);
      if (!slots) drafts.set(key, slots = []);
      const index = slots.findIndex(slot => slot.owner === owner);
      const slot = index >= 0 ? slots.splice(index, 1)[0] : { owner, origin: 'open' };
      slot.value = value;
      slot.kind = kind;
      slot.settled = false;
      slot.docValue = undefined;
      slots.push(slot);
      return value;
    },
    /** The draft `owner` holds for `key`, or (without an owner) the key's newest draft of any kind; else undefined. */
    draft(key, owner) {
      if (owner !== undefined) return draftSlot(key, owner)?.value;
      const slots = drafts.get(key);
      return slots?.[slots.length - 1]?.value;
    },
    hasDraft: (key, owner) => (owner !== undefined ? Boolean(draftSlot(key, owner)) : drafts.has(key)),
    /** The newest geometry draft of `key` (a drag, a move not yet in the document), else undefined. */
    latestDraft(key) {
      const slots = drafts.get(key);
      if (!slots) return undefined;
      for (let index = slots.length - 1; index >= 0; index -= 1) {
        if (slots[index].kind === 'geometry') return slots[index].value;
      }
      return undefined;
    },
    /** What the screen shows for `key`: its newest geometry draft, else `visible`. */
    latest(key) {
      const draft = this.latestDraft(key);
      return draft !== undefined ? draft : entries.get(key)?.visible;
    },
    /** `owner` drops its draft of `key` (a cancelled drag: the screen shows `visible` again). */
    clearDraft(key, owner) {
      const slot = draftSlot(key, owner);
      return slot ? dropDraft(key, slot) : false;
    },
    /** `owner` drops its drafts of every key (a drag cancelled where its key is not known: Escape, an unmount). */
    clearOwner(owner) {
      let cleared = 0;
      for (const [key, slots] of [...drafts]) {
        for (const slot of [...slots]) {
          if (slot.owner === owner && dropDraft(key, slot)) cleared += 1;
        }
      }
      return cleared;
    },
    /**
     * `owner` let go of its draft of `key` after handing it to the document (a drop, a sent move): the draft stays
     * until the document's value of the key changes, then goes.
     */
    settleDraft(key, owner) {
      const slot = draftSlot(key, owner);
      if (!slot) return false;
      slot.settled = true;
      slot.docValue = lastTextEdits?.[key];
      return true;
    },
    draftCount: () => [...drafts.values()].reduce((sum, slots) => sum + slots.length, 0),
    /** Every draft as `{ key, kind, settled }` (debug). */
    draftSummary: () => [...drafts].flatMap(([key, slots]) =>
      slots.map(slot => ({ key, kind: slot.kind, settled: slot.settled }))),
    /**
     * Moves the entry of `oldKey` (with its open steps) and its subscriptions to `newKey`. Does nothing and returns
     * false when `oldKey` has no entry or `newKey` already has one.
     */
    rename(oldKey, newKey) {
      if (oldKey === newKey || !entries.has(oldKey) || entries.has(newKey)) return false;
      const entry = entries.get(oldKey);
      entries.delete(oldKey);
      entries.set(newKey, Object.freeze({ ...entry, key: newKey, version: (versions += 1) }));
      if (confirmations.has(oldKey)) {
        confirmations.set(newKey, confirmations.get(oldKey));
        confirmations.delete(oldKey);
      }
      if (takenBack.has(oldKey)) {
        takenBack.set(newKey, takenBack.get(oldKey));
        takenBack.delete(oldKey);
      }
      if (drafts.has(oldKey) && !drafts.has(newKey)) {
        drafts.set(newKey, drafts.get(oldKey));
        drafts.delete(oldKey);
      }
      const moving = listeners.get(oldKey);
      if (moving) {
        listeners.delete(oldKey);
        let target = listeners.get(newKey);
        if (!target) listeners.set(newKey, target = new Set());
        for (const record of moving) {
          record.key = newKey;
          target.add(record);
        }
      }
      notify([newKey]);
      return true;
    },
  };
}

/** Where the store and `doc.textEdits` differ: keys missing in the store, extra keys, keys with another value. */
export function textObjectStoreParity(store, doc) {
  const source = textEditsOf(doc) || {};
  const mismatches = [];
  let keys = 0;
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (value === undefined) continue;
    keys += 1;
    const entry = store.get(key);
    if (!entry) mismatches.push({ key, reason: 'missing' });
    else if (!plainValuesEqual(entry.visible, value)) mismatches.push({ key, reason: 'value' });
  }
  for (const key of store.keys()) {
    if (source[key] === undefined && store.getVisible(key) !== undefined) mismatches.push({ key, reason: 'extra' });
  }
  return { ok: mismatches.length === 0, keys, mismatches };
}

/** One store per document id. `syncDocs` is the one place where the stores take over the documents' text edits. */
export function createTextObjectStoreRegistry() {
  const stores = new Map();
  let lastDocs;
  const forDoc = (docId) => {
    const id = String(docId ?? '');
    let store = stores.get(id);
    if (!store) stores.set(id, store = createTextObjectStore());
    return store;
  };
  return {
    forDoc,
    has: docId => stores.has(String(docId ?? '')),
    /** Takes over every document's `textEdits`; drops the stores of documents no longer open. */
    syncDocs(docs, options = {}) {
      if (docs === lastDocs) return;
      lastDocs = docs;
      const open = new Set();
      for (const doc of docs || []) {
        if (!doc || doc.id == null) continue;
        open.add(String(doc.id));
        forDoc(doc.id).replaceFromDoc(doc, options);
      }
      for (const id of [...stores.keys()]) {
        if (!open.has(id)) stores.delete(id);
      }
    },
    /** Umbau U2d: `owner` drops its drafts in every document's store. */
    clearOwner(owner) {
      let cleared = 0;
      for (const store of stores.values()) cleared += store.clearOwner(owner);
      return cleared;
    },
    flush() {
      for (const store of stores.values()) store.flush();
    },
    /** Umbau U2d: the drafts of every document's store (debug check: none may stay behind a finished gesture). */
    drafts() {
      return [...stores].flatMap(([docId, store]) => store.draftSummary().map(draft => ({ docId, ...draft })));
    },
    /** Store = `doc.textEdits` for every document (debug check). */
    parity(docs) {
      const documents = [];
      let keys = 0;
      for (const doc of docs || []) {
        if (!doc || doc.id == null) continue;
        const result = textObjectStoreParity(forDoc(doc.id), doc);
        keys += result.keys;
        if (!result.ok) documents.push({ docId: String(doc.id), mismatches: result.mismatches.slice(0, 20) });
      }
      const open = new Set((docs || []).filter(doc => doc?.id != null).map(doc => String(doc.id)));
      const strayStores = [...stores.keys()].filter(id => !open.has(id) && stores.get(id).size > 0);
      return { ok: documents.length === 0 && strayStores.length === 0, documents: open.size, keys,
        mismatches: documents, strayStores };
    },
  };
}
