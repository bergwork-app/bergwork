// "Continue here": a document edited in one browser tab goes on in another (phone-back-key-rest, F06b). The tab that has
// it ends what is being typed, lets running edits and saves finish, stores the document and only then lets go; the other
// one replaces its older copy by the stored state and opens a new session on it. A tab that was taken by surprise (the
// browser had frozen it) keeps changes that did not reach the storage and opens them as a copy when it is used again.
import { t as tr } from '../i18n.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { finishHeldEditor } from '../interaction/bar-selection-hold.js';
import { nextFrame } from '../interaction/next-frame.js';
import { flushFormDrafts } from '../model/form-native-values.js';
import { EDITED_ELSEWHERE } from './document-ownership.js';

const LOST_SETTLE_MS = 20_000;

const pendingSets = runtime => [
  ...[...(runtime?.pendingObjectEdits?.values?.() || [])].map(entry => entry.promise),
  ...[...(runtime?.gestureCommits?.values?.() || [])].map(entry => entry.promise),
  ...(runtime?.pendingCommits || []),
  ...(runtime?.pendingUiPersistence || []),
];

/**
 * `deps` is read at call time (the current render). `documents` is the tab's TabDocuments.
 * Returns `{ moves, generations, isElsewhere, continueHere }`: `moves[id]` is what the notice of a document says
 * (`phase`: waiting | busy, `unsaved`: this tab has changes the other does not).
 */
export function useDocumentHandover(documents, deps) {
  const latest = useRef(deps);
  latest.current = deps;
  const [moves, setMoves] = useState({});
  const movesRef = useRef(moves);
  movesRef.current = moves;
  const [generations, setGenerations] = useState({});
  const [, refresh] = useState(0);

  const setMove = useCallback((id, change) => setMoves(current => {
    if (change) return { ...current, [id]: { ...current[id], ...change } };
    const { [id]: _gone, ...rest } = current;
    return rest;
  }), []);

  useEffect(() => {
    const current = () => latest.current;
    const findDoc = id => current().workspaceSnapshotRef.current.docs.find(doc => doc.id === id) || null;
    const runtimeOf = id => {
      const runtime = current().livePdfRuntimeRef.current;
      return runtime?.documentId === id ? runtime : null;
    };

    /** Ends typing and lets edits, saves and a closing session of the document finish. */
    const settle = async id => {
      const { documentSaveCoordinator, pageStructureTailRef, retiringPdfRuntimeClosures, workspaceSnapshotRef,
        settleQueuedFormValues, waitForLiveRuntimeCommits, waitForLiveRuntimeReady } = current();
      if (workspaceSnapshotRef.current.activeDocId === id) {
        document.activeElement?.blur?.();
        finishHeldEditor();
        flushFormDrafts();
      }
      await nextFrame();
      await documentSaveCoordinator.waitForDocument(id);
      await pageStructureTailRef.current;
      await retiringPdfRuntimeClosures.get(id)?.catch(() => {});
      const runtime = runtimeOf(id);
      if (runtime && !runtime.failed && await waitForLiveRuntimeReady(runtime, id)) {
        // An edit that is refused reports itself and rolls back; the rest goes on.
        do await waitForLiveRuntimeCommits(runtime).then(() => Promise.allSettled(pendingSets(runtime)), () => {});
        while (pendingSets(runtime).length && !runtime.readOnly);
      }
      // Values typed while a session was opening are stored as they wait.
      await settleQueuedFormValues(workspaceSnapshotRef, id).catch(() => {});
      await nextFrame();
      await nextFrame();
    };

    const handOver = async id => {
      const { workspaceSnapshotRef, savePdfWorkspace, isDocumentStored } = current();
      if (!findDoc(id)) return true;
      await settle(id);
      const runtime = runtimeOf(id);
      if (pendingSets(runtime).length) return false;
      const wasReadOnly = runtime?.readOnly;
      if (runtime) runtime.readOnly = true; // nothing new between this save and letting go
      const saved = await savePdfWorkspace(workspaceSnapshotRef.current);
      const doc = findDoc(id);
      if (saved && (!doc || isDocumentStored(doc))) return true;
      if (runtime) runtime.readOnly = wasReadOnly;
      return false;
    };

    const lost = async id => {
      await Promise.race([settle(id), new Promise(resolve => setTimeout(resolve, LOST_SETTLE_MS))]);
      const doc = findDoc(id);
      if (doc && (pendingSets(runtimeOf(id)).length || !current().isDocumentStored(doc))) setMove(id, { unsaved: true });
    };

    const removeHost = documents.setHost({ handOver, lost });
    const unsubscribe = documents.subscribe(id => {
      const runtime = runtimeOf(id);
      if (runtime && documents.isElsewhere(id)) {
        runtime.readOnly = true;
        runtime.mutationBlockedReason = EDITED_ELSEWHERE;
      }
      refresh(count => count + 1);
    });
    return () => { removeHost(); unsubscribe(); };
  }, [documents, setMove]);

  const continueHere = useCallback(async id => {
    if (movesRef.current[id]?.phase === 'waiting') return;
    const { workspaceSnapshotRef, adoptStoredDocument, openCopyOf, setDocs, setActiveDocId, setSelected, setEditingText,
      showToast } = latest.current;
    const findDoc = () => workspaceSnapshotRef.current.docs.find(doc => doc.id === id);
    const unsaved = Boolean(movesRef.current[id]?.unsaved);
    setMove(id, { phase: 'waiting' });
    try {
      const copy = unsaved ? await openCopyOf(findDoc()) : null;
      let closed = false;
      const result = await documents.takeOver(id, async () => {
        const stored = await adoptStoredDocument(id);
        if (!stored) { closed = true; return; }
        // The snapshot first: from here on this tab saves the document, and never its older copy.
        const replace = docs => docs.map(doc => (doc.id === id ? stored : doc));
        workspaceSnapshotRef.current = { ...workspaceSnapshotRef.current, docs: replace(workspaceSnapshotRef.current.docs) };
        setDocs(replace);
        setSelected(null);
        setEditingText(null);
        await nextFrame();
      });
      if (result === 'busy') {
        setMove(id, { phase: 'busy' });
        return;
      }
      if (closed) {
        // Closed in the other tab, so its draft is gone: this tab goes on from what it shows, as a new document.
        const own = copy || await openCopyOf(findDoc());
        setDocs(docs => docs.map(doc => (doc.id === id ? { ...own, name: findDoc()?.name || own.name } : doc)));
        setActiveDocId(own.id);
        await documents.release(id);
      } else {
        setGenerations(current => ({ ...current, [id]: (current[id] || 0) + 1 }));
        if (copy) {
          setDocs(docs => [...docs, copy]);
          showToast(tr("This tab had changes the other one does not have. They are in “{v1}”.", { v1: copy.name }), 'info', 0);
        }
      }
      setMove(id, null);
    } catch (error) {
      console.error('[pdf] continuing the document here failed', error);
      setMove(id, { phase: 'busy' });
    }
  }, [documents, setMove]);

  return { moves, generations, isElsewhere: id => documents.isElsewhere(id), continueHere };
}
