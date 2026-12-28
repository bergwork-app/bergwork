// @ts-check
import { hasWorkspaceDocId } from './workspace-version.js';

// The workspace record several browser tabs share (phone-back-key-rest, F06b).
//
// Every tab of Fernwork's PDF editor restores the same record. A general save used to put the tab's own list over it,
// 350 ms after the tab had opened: a second tab that only looked at a draft wrote its older copy over the first tab's
// newer one, and a document opened in one tab left the record with the next save of the other. A save now takes the
// record as it is stored, in one transaction, and replaces only the documents this tab owns (document-ownership.js):
//   - a document of another tab stays byte for byte;
//   - a document this tab owns and no longer shows was closed here and leaves the record;
//   - a document another tab has claimed since (`owners`) is refused, even when this tab still believes it owns it
//     (it was frozen while the other took over). IndexedDB runs readwrite transactions one after the other, so this
//     holds without any message between the tabs;
//   - a document whose stored version is not the one this tab last read or wrote is refused as well: an older state
//     never replaces a newer one, whatever the locks say. A version this tab wrote itself is never in its way (a save
//     that failed halfway must not make the only tab read-only).
// A tab with nothing of its own to store writes nothing at all, not even its page and zoom.
//
// Reading the record back costs 0.1-0.2 s with large PDFs, so a small row beside it says who wrote last; the record is
// read again only when that was not the state this tab knows.

const STAMP_PREFIX = '#shared:';
const OWNER_LIMIT = 200;

export const sharedStampId = workspaceId => `${STAMP_PREFIX}${workspaceId}`;
export const isSharedStamp = record => typeof record?.id === 'string' && record.id.startsWith(STAMP_PREFIX);

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(undefined);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Workspace save aborted.'));
  });
}

/** Keep the transaction tied to the close request. A queued write may start
 * after the caller has timed out, so check the signal before creating it too. */
export function abortWorkspaceWrite(transaction, done, signal) {
  if (!signal) return;
  const abort = () => {
    try { transaction.abort(); } catch { /* already committed */ }
  };
  signal.addEventListener('abort', abort, { once: true });
  const clean = () => signal.removeEventListener('abort', abort);
  // A request interrupted by abort may already have rejected the containing write.
  done.then(clean, clean);
}

const markOf = stamp => (stamp ? `${stamp.writer || ''}#${Number(stamp.seq) || 0}` : '');

function ownersWith(owners, ids, tabId, now) {
  const next = { ...(owners || {}) };
  for (const id of ids) next[id] = { tab: tabId, at: now };
  const keys = Object.keys(next);
  if (keys.length <= OWNER_LIMIT) return next;
  keys.sort((a, b) => Number(next[b].at || 0) - Number(next[a].at || 0));
  return Object.fromEntries(keys.slice(0, OWNER_LIMIT).map(key => [key, next[key]]));
}

/** The record, the mark of the state read (a later write with it needs no second read) and each document's version. */
export async function readSharedWorkspace(db, storeName, workspaceId) {
  const transaction = db.transaction(storeName, 'readonly');
  const store = transaction.objectStore(storeName);
  const [stamp, record] = await Promise.all([
    requestResult(store.get(sharedStampId(workspaceId))),
    requestResult(store.get(workspaceId)),
  ]);
  return { record: record || null, mark: markOf(stamp), versions: { ...stamp?.versions } };
}

/** From here on only `tabId` may write these documents; writes of other tabs that began before are complete. */
export async function claimSharedDocuments(db, storeName, workspaceId, tabId, documentIds, now = Date.now()) {
  if (!documentIds.length) return;
  const transaction = db.transaction(storeName, 'readwrite');
  const done = transactionDone(transaction);
  const store = transaction.objectStore(storeName);
  const stamp = await requestResult(store.get(sharedStampId(workspaceId)));
  store.put({
    id: sharedStampId(workspaceId),
    writer: stamp?.writer || '',
    seq: Number(stamp?.seq) || 0,
    owners: ownersWith(stamp?.owners, documentIds, tabId, now),
    versions: stamp?.versions || {},
  });
  await done;
}

/**
 * One save of this tab.
 *
 * `docs`     the tab's documents to store (serialized);
 * `additions` serialized only stored when the record does not have them yet (a commit saves its own document and
 *            leaves the others as they are durable);
 * `owns(id)` this tab holds the document's writer lease;
 * `shown`    IDs the tab shows, or null when this save says nothing about closed documents;
 * `drop`     IDs to remove (refused entries);
 * `known`    `{ record, mark, versions }` of the last read or write of this tab;
 * `compact`  applied to entries carried over;
 * `view`     `activeDocId`, `activePage`, `zoom`;
 * `answered` called with the entries that are written once the storage has answered (storage-watch.js).
 *
 * Returns `{ record, mark, versions, refused, written, kept, reread }`; `refused` are documents another tab has claimed or
 * stored since.
 */
export async function writeSharedWorkspace(db, storeName, {
  workspaceId, tabId, docs = [], additions = [], owns = () => true, shown = null, drop = [], known = null,
  compact = entry => entry, view = {}, now = Date.now(), signal = undefined, answered = _entries => {},
}) {
  signal?.throwIfAborted();
  const transaction = db.transaction(storeName, 'readwrite');
  const done = transactionDone(transaction);
  abortWorkspaceWrite(transaction, done, signal);
  const store = transaction.objectStore(storeName);
  const stamp = await requestResult(store.get(sharedStampId(workspaceId)));
  const mark = markOf(stamp);
  answered(docs);
  const current = Boolean(known?.record && mark && known.mark === mark);
  const base = current ? known.record : await requestResult(store.get(workspaceId)) || null;
  const mayWrite = id => owns(id) && (!stamp?.owners?.[id] || stamp.owners[id].tab === tabId) &&
    (stamp?.versions?.[id] === undefined || stamp.versions[id] === known?.versions?.[id] ||
      stamp.versions[id].startsWith(`${tabId}#`));

  const refused = [];
  const written = [];
  const kept = [];
  const mine = new Map();
  for (const doc of docs) {
    if (mayWrite(doc.id)) mine.set(doc.id, doc);
    else if (owns(doc.id)) refused.push(doc.id);
  }
  const shownIds = shown ? new Set(shown) : null;
  const dropped = new Set(drop);
  const next = [];
  const stored = new Set();
  let removed = false;
  for (const entry of base?.docs || []) {
    if (!hasWorkspaceDocId(entry)) {
      next.push(entry);
      continue;
    }
    stored.add(entry.id);
    const own = mine.get(entry.id);
    if (own) {
      next.push(own);
      written.push(entry.id);
    } else if (dropped.has(entry.id)) {
      removed = true;
    } else if (shownIds && !shownIds.has(entry.id) && mayWrite(entry.id)) {
      removed = true; // closed in this tab
    } else {
      next.push(compact(entry));
      kept.push(entry.id);
    }
  }
  for (const doc of [...mine.values(), ...additions.filter(item => !mine.has(item.id) && mayWrite(item.id))]) {
    if (stored.has(doc.id)) continue;
    next.push(doc);
    written.push(doc.id);
    stored.add(doc.id);
  }
  if (!written.length && !removed) {
    await done;
    return { record: base, mark, versions: { ...known?.versions }, refused, written, kept, reread: !current };
  }
  // The page and zoom of a document another tab has are that tab's.
  const ownView = written.includes(view.activeDocId) || !base || shownIds?.size === 0;
  const { activeDocId: wantedActive, activePage, zoom } = ownView ? view : base;
  const identified = next.filter(hasWorkspaceDocId);
  const activeDocId = identified.some(doc => doc.id === wantedActive) ? wantedActive : identified[0]?.id || null;
  const record = {
    id: workspaceId,
    docs: next,
    activeDocId,
    activePage: activePage || 0,
    zoom: zoom || 1,
    savedAt: now,
    // Per document, since another tab's save is none of this one's (form-value-tail.js).
    docSavedAt: Object.fromEntries(identified.map(doc => [doc.id,
      kept.includes(doc.id) ? base?.docSavedAt?.[doc.id] ?? base?.savedAt ?? now : now])),
  };
  const seq = (Number(stamp?.seq) || 0) + 1;
  const newVersions = Object.fromEntries(written.map(id => [id, `${tabId}#${seq}`]));
  const shownVersions = Object.entries(stamp?.versions || {}).filter(([id]) => stored.has(id));
  const nextStamp = {
    id: sharedStampId(workspaceId), writer: tabId, seq, owners: stamp?.owners || {},
    versions: { ...Object.fromEntries(shownVersions), ...newVersions },
  };
  answered(next);
  store.put(record);
  store.put(nextStamp);
  await done;
  return { record, mark: markOf(nextStamp), versions: { ...known?.versions, ...newVersions }, refused, written, kept, reread: !current };
}
