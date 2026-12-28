// @ts-check
import { hasWorkspaceDocId } from './workspace-version.js';

// What this window's workspace record holds, kept beside it (PDF-A15 step 4, w16-leadin). A queued commit saves the
// document's pre-edit state before its pending journal record (persistLiveUiBaseline): it read the whole record back
// first (to carry the other documents) and wrote it again, 0.15-0.2 s of IndexedDB before the worker could change
// anything (Lageplan-XYZ, Musterdorf-1120). The record last written is the one to carry, and a pre-edit state whose
// serialization equals the stored entry needs no write at all: most commits start from the state the previous one
// made durable (the baseline is that state rebuilt by rolling the draft back).
//
// Every write, move or removal of this window's record goes through the workspace save queue, which keeps this
// (desktop windows have records of their own; a second browser tab on the same record already replaces it whole
// with each general save). A failed write forgets everything, and the record is read again.

// Plain data as IndexedDB stores it; shared references (the React state shares most of a document) end the walk.
function sameStoredValue(left, right) {
  if (Object.is(left, right)) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || !left || !right) return false;
  if (ArrayBuffer.isView(left) || ArrayBuffer.isView(right)) {
    if (!ArrayBuffer.isView(left) || !ArrayBuffer.isView(right) || left.constructor !== right.constructor ||
        left.byteLength !== right.byteLength) return false;
    const a = new Uint8Array(left.buffer, left.byteOffset, left.byteLength);
    const b = new Uint8Array(right.buffer, right.byteOffset, right.byteLength);
    for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
    return true;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftPrototype = Object.getPrototypeOf(left);
  if (leftPrototype !== Object.getPrototypeOf(right) ||
      (leftPrototype !== Object.prototype && leftPrototype !== Array.prototype && leftPrototype !== null)) return false;
  const leftKeys = Object.keys(left).filter(key => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter(key => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !sameStoredValue(left[key], right[key])) return false;
  }
  return true;
}

export function createDurableWorkspaceDocs() {
  /** @type {Map<string, { source: object, stored: object | null }>} */
  const entries = new Map();
  /** @type {object | null} */
  let record = null;
  return {
    // The record as written (or read) last; null when unknown.
    get record() {
      return record;
    },
    // A whole-record write: `docs[i]` stored as `next.docs[i]`.
    wroteRecord(next, docs = []) {
      record = next || null;
      entries.clear();
      const stored = new Map((next?.docs || []).filter(hasWorkspaceDocId).map(doc => [doc.id, doc]));
      for (const doc of docs) if (doc?.id) entries.set(doc.id, { source: doc, stored: stored.get(doc.id) || null });
    },
    // A record rewritten from `written` (entries serialized from those objects) and entries carried byte for byte
    // (`keptIds`); every other document left the record.
    wroteDocuments(next, written = [], keptIds = []) {
      record = next || null;
      const kept = new Set(keptIds);
      for (const id of [...entries.keys()]) if (!kept.has(id)) entries.delete(id);
      const stored = new Map((next?.docs || []).filter(hasWorkspaceDocId).map(doc => [doc.id, doc]));
      for (const doc of written) if (doc?.id) entries.set(doc.id, { source: doc, stored: stored.get(doc.id) || null });
    },
    // A record read from storage: its entries are known, their sources are not.
    readRecord(next) {
      record = next || null;
      entries.clear();
      for (const doc of next?.docs || []) if (hasWorkspaceDocId(doc)) entries.set(doc.id, { source: null, stored: doc });
    },
    forget(id = null) {
      if (id == null) {
        entries.clear();
        record = null;
      } else {
        entries.delete(id);
        if (record?.docs) record = { ...record, docs: record.docs.filter(doc => doc?.id !== id) };
      }
    },
    // The pre-edit save of `doc` at kernel revision `revision` would store what the record holds: the very object it
    // was written from, or (`serialize` given) an equal serialization.
    holds(doc, revision, serialize = null) {
      if (!doc?.id) return false;
      const entry = entries.get(doc.id);
      if (!entry) return false;
      const sameRevision = Math.max(0, Number(doc.kernelUiRevision || 0)) === Math.max(0, Number(revision || 0));
      if (entry.source === doc && sameRevision) return true;
      if (typeof serialize !== 'function' || !entry.stored) return false;
      return sameStoredValue(serialize({ ...doc, kernelUiRevision: Math.max(0, Number(revision || 0)) }), entry.stored);
    },
    // The same, once the writes queued before (`tail`) are done: the save would have waited for them too.
    async holdsAfter(tail, doc, revision, serialize = null) {
      await Promise.resolve(tail).catch(() => {});
      return this.holds(doc, revision, serialize);
    },
  };
}
