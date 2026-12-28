// The windows of a desktop app, from the editor's side.
//
// Each window has its own workspace record in IndexedDB (the record `default` is the main window's, so a workspace of
// an older version simply stays in it); journals and writer leases were keyed by document already, so they follow a
// document from window to window. Moving a document to a new window is therefore the same as a restart of that one
// document: its record goes to the new window's workspace in one transaction with its removal from this one, and
// the new window restores it as it would after a crash.
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CLOSED_JOURNAL } from '../brand.js';
import { nextFrame } from '../interaction/next-frame.js';
import { PdfDraftWriterLease } from './writer-lease.js';
import { abortWorkspaceWrite, isSharedStamp, sharedStampId } from './shared-workspace.js';

const SESSION_START_MS = 15_000;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Workspace transaction aborted.'));
  });
}

// These markers contain only document IDs. Set one after the workspace removal commits,
// before the window can disappear while closing its session or clearing its journal.
export function noteClosedJournal(storage, id) {
  const key = CLOSED_JOURNAL + id;
  try { storage?.setItem(key, '1'); } catch { /* local storage unavailable */ }
  return () => { try { storage?.removeItem(key); } catch { /* retry on next launch */ } };
}

// An unreadable record is not proof that its journals are unused.
export async function workspaceDocumentIds(db, storeName) {
  const store = db.transaction(storeName, 'readonly').objectStore(storeName);
  const records = await requestResult(store.getAll());
  const live = new Set();
  for (const record of records) {
    if (isSharedStamp(record)) continue;
    if (!Array.isArray(record?.docs)) return null;
    for (const doc of record.docs) {
      if (!doc?.id) return null;
      live.add(doc.id);
    }
  }
  return live;
}

export async function retryClosedJournals(db, storeName, storage, createJournal,
  leaseFor = id => new PdfDraftWriterLease({ documentKey: id })) {
  const keys = [];
  for (let n = 0; n < (storage?.length || 0); n++) {
    const key = storage.key(n);
    if (key?.startsWith(CLOSED_JOURNAL)) keys.push(key);
  }
  if (!keys.length) return;
  const leases = [];
  try {
    for (const key of keys) {
      const id = key.slice(CLOSED_JOURNAL.length);
      if (!id) continue;
      const lease = leaseFor(id);
      if (await lease.acquire()) leases.push({ key, id, lease });
    }
    if (!leases.length) return;
    const live = await workspaceDocumentIds(db, storeName);
    if (!live) return;
    for (const { key, id, lease } of leases) {
      if (live.has(id) || !lease.writable || storage.getItem(key) !== '1') continue;
      const result = await createJournal().deleteDocument(id);
      if (!result.errors.length) storage.removeItem(key);
    }
  } finally {
    await Promise.allSettled(leases.map(({ lease }) => lease.release()));
  }
}

/**
 * Takes a document out of `sourceId` and writes `target` in one transaction: after a crash the document is in exactly
 * one workspace. The other documents of the source stay byte for byte as they are durable now.
 */
export async function moveWorkspaceDocument(db, storeName, { sourceId, documentId, nextActiveDocId, target }) {
  const transaction = db.transaction(storeName, 'readwrite');
  const done = transactionDone(transaction);
  const store = transaction.objectStore(storeName);
  const source = await requestResult(store.get(sourceId));
  if (source) {
    store.put({
      ...source,
      docs: (source.docs || []).filter(doc => doc?.id !== documentId),
      activeDocId: nextActiveDocId,
      savedAt: Date.now(),
    });
  }
  store.put(target);
  await done;
}

const emptyWorkspace = record => Array.isArray(record?.docs) && record.docs.length === 0;

/** Closing removed the known documents through the shared writer. A failed restore can leave
 * others behind. Only remove a proven-empty record, in the same transaction as the check. */
export async function deleteEmptyWorkspace(db, storeName, id, signal) {
  signal?.throwIfAborted();
  const transaction = db.transaction(storeName, 'readwrite');
  const done = transactionDone(transaction);
  abortWorkspaceWrite(transaction, done, signal);
  const store = transaction.objectStore(storeName);
  const record = await requestResult(store.get(id));
  if (emptyWorkspace(record)) {
    store.delete(id);
    store.delete(sharedStampId(id));
  }
  await done;
}

/**
 * After a start: the workspaces other than `mainId` that no window owns. The main window takes the first one if its own
 * is empty (an empty window next to the restored ones helps nobody); the rest are returned, to be opened in windows.
 * Records without documents are removed.
 */
export async function claimOrphanWorkspaces(db, storeName, mainId, signal) {
  if (signal?.aborted) return [];
  const transaction = db.transaction(storeName, 'readwrite');
  const done = transactionDone(transaction);
  const store = transaction.objectStore(storeName);
  const abort = () => {
    try { transaction.abort(); } catch { /* already committed */ }
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const [ids] = await Promise.all([claimWindows(store, mainId, signal), done]);
    return ids;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

async function claimWindows(store, mainId, signal) {
  const records = await requestResult(store.getAll());
  if (signal?.aborted) return [];
  const orphans = [];
  for (const record of records) {
    if (record.id === mainId || isSharedStamp(record)) continue;
    if (emptyWorkspace(record)) {
      store.delete(record.id);
      store.delete(sharedStampId(record.id));
    } else if (Array.isArray(record.docs)) orphans.push(record);
  }
  orphans.sort((a, b) => Number(a.savedAt || 0) - Number(b.savedAt || 0));
  const main = records.find(record => record.id === mainId);
  if ((!main || emptyWorkspace(main)) && orphans.length) {
    const first = orphans.shift();
    store.put({ ...first, id: mainId });
    store.delete(first.id);
  }
  return orphans.map(record => record.id);
}

/**
 * Connects the editor to the desktop host (`shell.desktop`, see the PDF host contract in docs/). `deps` is read at
 * call time, so the host's calls always see the current render.
 */
export function useDesktopWindow(desktop, deps) {
  const latest = useRef(deps);
  latest.current = deps;
  const [recent, setRecent] = useState([]);

  useEffect(() => {
    if (!desktop) return undefined;
    const current = () => latest.current;
    const snapshot = () => current().workspaceSnapshotRef.current;
    const findDoc = id => snapshot().docs.find(doc => doc.id === id) || null;

    /** Lets running edits, saves and a closing session finish, then ends the document's session here. */
    const settleDocument = async id => {
      const { documentSaveCoordinator, pageStructureTailRef, retiringPdfRuntimeClosures, livePdfRuntimeRef,
        workspaceSnapshotRef, settleQueuedFormValues, waitForLiveRuntimeCommits } = current();
      document.activeElement?.blur?.();
      await nextFrame();
      await documentSaveCoordinator.waitForDocument(id);
      await pageStructureTailRef.current;
      await settleQueuedFormValues(workspaceSnapshotRef, id);
      const retiring = retiringPdfRuntimeClosures.get(id);
      if (retiring) await retiring.catch(() => {});
      const runtime = livePdfRuntimeRef.current;
      if (runtime?.documentId === id) {
        await waitForLiveRuntimeCommits(runtime);
        await runtime.close?.();
      }
      await nextFrame();
      await nextFrame();
    };

    /** Runs a save of the document, which must first become the active one: the editor saves what it shows. */
    const saveDocument = async (id, signal) => {
      const { setActiveDocId, exportRef, livePdfRuntimeRef } = current();
      setActiveDocId(id);
      for (let frames = 0; !signal.aborted && frames < 600 && exportRef.current.documentId !== id; frames += 1) await nextFrame();
      if (signal.aborted) return 'cancelled';
      if (exportRef.current.documentId !== id) throw new Error('Could not activate the document.');
      // The save waits for a session that is opening, but the session must exist. A background tab has none yet.
      const started = Date.now();
      while (!signal.aborted && livePdfRuntimeRef.current?.documentId !== id && Date.now() - started < SESSION_START_MS) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (signal.aborted) return 'cancelled';
      if (exportRef.current.documentId !== id) return 'changed';
      const result = await exportRef.current.exportPdf();
      if (result?.cancelled) return 'cancelled';
      if (!result?.saved || result.documentId !== id) throw new Error('Could not save the document.');
      // A save already in flight can be shared. Its success covers only the version actually written.
      await nextFrame();
      const doc = findDoc(id);
      return doc && (Number(doc.editVersion || 0) !== result.editVersion ||
        current().hasUnsavedPdfChanges(doc) || pending(id)) ? 'changed' : 'saved';
    };

    const detach = async id => {
      const { liveRuntimeSafetyState, livePdfRuntimeRef, moveDocumentToWorkspace, setDocs, setActiveDocId, setActivePage,
        setSelected, showToast, documentViewOf } = current();
      const doc = findDoc(id);
      if (!doc) return;
      const safety = liveRuntimeSafetyState(livePdfRuntimeRef.current, id);
      if (safety.exportBlocked) {
        showToast(safety.reason, 'warning');
        return;
      }
      await settleDocument(id);
      const settled = snapshot();
      const moving = settled.docs.find(item => item.id === id);
      if (!moving) return;
      const isActive = settled.activeDocId === id;
      // PDF-A14 (BW-DESK-15): a document in a background tab goes with its own page and zoom, not page 1 at this
      // window's zoom. The new window also finds the part of the page in view (document-view-memory).
      const hiddenView = isActive ? null : documentViewOf?.(id);
      const docs = settled.docs.filter(item => item.id !== id);
      const activeDocId = isActive ? docs[0]?.id || null : settled.activeDocId;
      const windowId = desktop.newWindowId();
      // The snapshot first: a workspace save queued from here on must not write the document back.
      current().workspaceSnapshotRef.current = { ...settled, docs, activeDocId };
      setDocs(docs);
      setActiveDocId(activeDocId);
      if (isActive) {
        setActivePage(0);
        setSelected(null);
      }
      try {
        await moveDocumentToWorkspace({
          document: moving, targetId: windowId, activeDocId,
          page: isActive ? settled.activePage : (Number.isInteger(hiddenView?.activePage) ? hiddenView.activePage : 0),
          zoom: isActive || !Number.isFinite(hiddenView?.zoom) ? settled.zoom : hiddenView.zoom,
        });
        await desktop.openWindow(windowId);
      } catch (error) {
        console.error('[pdf-editor] moving the document failed', error);
        setDocs(items => [...items, moving]);
        setActiveDocId(id);
        showToast('The document could not be moved to a new window.', 'error');
      }
    };

    const prepareClose = async () => {
      const { flushInputs, pageStructureTailRef, documentSaveCoordinator, livePdfRuntimeRef,
        waitForLiveRuntimeCommits, retiringPdfRuntimeClosures } = current();
      await flushInputs();
      await pageStructureTailRef.current;
      await Promise.all(snapshot().docs.map(doc => documentSaveCoordinator.waitForDocument(doc.id)));
      await Promise.all(retiringPdfRuntimeClosures.values());
      const runtime = livePdfRuntimeRef.current;
      if (runtime) {
        await waitForLiveRuntimeCommits(runtime);
        await Promise.all(runtime.pendingUiPersistence || []);
      }
      await nextFrame();
    };

    // Queued form values and held text have not reached editVersion. Capture their
    // immutable entries at the question, without handing their contents to the host.
    const watchWork = ({ id, editVersion = 0, pendingFormValues }) => {
      const held = current().heldText(id);
      return () => {
        const doc = findDoc(id);
        if (!doc || Number(doc.editVersion || 0) !== Number(editVersion) || doc.pendingFormValues !== pendingFormValues) return false;
        const now = current().heldText(id);
        return held.length === now.length && held.every((entry, index) => entry === now[index]);
      };
    };

    const closeWindow = async ({ keepSession, discard, saveRecovery }) => {
      // The host drained pending work immediately before freezing the surface.
      // Check the snapshot synchronously so no new write can sneak past the guard.
      const { savePdfWorkspace, forgetWorkspace, hasUnsavedPdfChanges, setDocs, setActiveDocId,
        livePdfRuntimeRef, clearClosedJournal } = current();
      const before = snapshot();
      const approved = doc => discard.some(item => item.id === doc.id && item.workUnchanged());
      if (before.docs.some(doc => pending(doc.id))) throw new Error('Unfinished input.');
      if (before.docs.some(doc => hasUnsavedPdfChanges(doc) && !approved(doc))) return false;
      // During restoration, a lease can already be ours even though its document is
      // not visible yet. An empty save would delete it. With no open database, the
      // host's Save to file / Discard / Cancel decision is the only safe boundary.
      if (!current().workspaceReady || !current().workspaceStorageAvailable()) return true;
      const docs = keepSession ? before.docs.filter(doc => !approved(doc)) : [];
      const removed = before.docs.filter(doc => !docs.includes(doc));
      const activeDocId = docs.some(doc => doc.id === before.activeDocId) ? before.activeDocId : docs[0]?.id || null;
      const next = { ...before, docs, activeDocId };
      // Keep every tab live until the storage operations succeed. Any late work invalidates this close.
      const unchanged = () => snapshot().docs.length === before.docs.length && before.docs.every(old => {
        const doc = findDoc(old.id);
        return doc && doc.editVersion === old.editVersion && !pending(doc.id) &&
          (!current().hasUnsavedPdfChanges(doc) || approved(doc));
      });
      const stored = await saveRecovery(async signal => {
        if ((keepSession || removed.length) && !await savePdfWorkspace(next, signal)) throw new Error('Could not save the workspace.');
        signal.throwIfAborted();
        if (!keepSession && unchanged()) await forgetWorkspace(signal);
        signal.throwIfAborted();
        if (!unchanged()) await savePdfWorkspace(snapshot(), signal);
      });
      if (!unchanged()) return false;
      // The user explicitly accepted reopening older drafts. No durable removal, no journal cleanup.
      if (!stored) return true;
      if (removed.length) {
        const runtime = livePdfRuntimeRef.current;
        flushSync(() => { setDocs(docs); setActiveDocId(activeDocId); });
        const completed = removed.map(doc => current().noteClosedJournal(doc.id));
        const cleanup = async () => {
          if (removed.some(doc => doc.id === runtime?.documentId)) await runtime.close?.();
          for (const [index, doc] of removed.entries()) {
            if (await clearClosedJournal(doc.id)) completed[index]?.();
          }
        };
        // Persistence succeeded. Do not block a close on optional garbage collection.
        // Leave the lease with the running operation until it finishes or the page dies.
        let grace;
        try {
          await Promise.race([
            cleanup().catch(error => console.warn('[pdf-editor] deferred journal cleanup', error)),
            new Promise(resolve => { grace = setTimeout(resolve, 1_000); }),
          ]);
        } finally {
          clearTimeout(grace);
        }
      }
      return true;
    };

    const pending = id => {
      const { livePdfRuntimeRef, retiringPdfRuntimeClosures, documentSaveCoordinator, hasPendingInput } = current();
      const runtime = livePdfRuntimeRef.current;
      return Boolean(documentSaveCoordinator.isPending(id) || retiringPdfRuntimeClosures.has(id) ||
        (runtime?.documentId === id && (runtime.pendingObjectEdits?.size || runtime.pendingCommits?.size ||
          runtime.gestureCommits?.size || runtime.pendingUiPersistence?.size || runtime.uiDraftTargets?.size ||
          runtime.pageStructureBusy || runtime.retiring)) || hasPendingInput(id));
    };

    const reload = async (id, file, { expected, discard, stillCurrent }) => {
      const binding = desktop.nativeFileOf(file);
      if (!binding || binding.path !== expected.nativeFile?.path) return 'stale';
      const loaded = await current().loadPdfFile(file);
      let replaced = false;
      try {
        if (loaded.damageRecovery || loaded.protectionRemoved) throw new Error('Cannot reload a modified source.');
        loaded.nativeFile = binding;
        await nextFrame();
        if (!await stillCurrent()) return 'stale';
        const before = snapshot();
        const doc = findDoc(id);
        if (!doc || doc.nativeFile !== expected.nativeFile) return 'stale';
        if (pending(id) || !expected.workUnchanged() ||
            (!discard && current().hasUnsavedPdfChanges(doc))) return 'changed';

        // No await from the last check through removal. The normal close path waits for the runtime
        // while the old document is still editable. Here it retires only after the new one is on screen.
        const { setDocs, setActiveDocId, setActivePage, setSelected, setTool, setEditingText,
          livePdfRuntimeRef, retireClosedDocument } = current();
        const runtime = livePdfRuntimeRef.current;
        flushSync(() => {
          setDocs(before.docs.map(item => item.id === id ? loaded : item));
          if (before.activeDocId === id) {
            setActiveDocId(loaded.id);
            setSelected(null);
            setTool('pan');
            setEditingText(null);
            setActivePage(Math.min(before.activePage, Math.max(0, loaded.pages.length - 1)));
          }
        });
        replaced = true;
        await retireClosedDocument(id, snapshot(), runtime?.documentId === id ? runtime.close?.() : null);
        return 'reloaded';
      } finally {
        if (!replaced) await loaded.pdf?.destroy?.().catch?.(() => {});
      }
    };

    return desktop.connect({
      documents: () => snapshot().docs.map(doc => ({
        id: doc.id, name: doc.name, nativeFile: doc.nativeFile || null, unsaved: current().hasUnsavedPdfChanges(doc) || pending(doc.id),
        saving: current().documentSaveCoordinator.isPending(doc.id), workUnchanged: watchWork(doc),
      })),
      detach,
      prepareClose,
      setWorkspaceClosing: value => current().setWorkspaceClosing(value),
      saveUnsaved: async signal => {
        for (const doc of snapshot().docs.filter(item => current().hasUnsavedPdfChanges(item))) {
          if (signal.aborted) return 'cancelled';
          const result = await saveDocument(doc.id, signal);
          if (result !== 'saved') return result;
        }
        return 'saved';
      },
      closeWindow,
      reload,
      show: (id, page) => {
        current().setActiveDocId(id);
        if (Number.isInteger(page) && page > 0) current().requestPage(page);
      },
      toggleFullscreen: () => current().toggleFullscreen(),
      closeActive: () => {
        const id = snapshot().activeDocId;
        if (id) void current().closeDoc(id);
        return Boolean(id);
      },
      cycle: delta => {
        const { docs, activeDocId } = snapshot();
        if (docs.length < 2) return;
        const index = docs.findIndex(doc => doc.id === activeDocId);
        current().setActiveDocId(docs[(index + delta + docs.length) % docs.length].id);
      },
    });
  }, [desktop]);

  const { docs, activeDocId } = deps;
  useEffect(() => {
    // Also the path an old session kept (restoredDocumentOfFile): a request for that file comes to the window that has the document.
    desktop?.documentsChanged?.([...new Set(docs.map(doc => (doc.nativeFile || doc.unconfirmedFile)?.path).filter(Boolean))]);
  }, [desktop, docs]);
  const shownPath = docs.find(doc => doc.id === activeDocId)?.nativeFile?.path || null;
  useEffect(() => {
    desktop?.documentShown?.(shownPath);
  }, [desktop, shownPath]);

  return {
    recent,
    refreshRecent: () => { void desktop?.recentFiles?.().then(setRecent); },
  };
}
