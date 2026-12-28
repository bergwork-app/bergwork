// Umbau U5b3: the handoff from the browser's picture of an object to PDFium's after a commit (hold until the page
// painted the commit, then show the committed picture). Moved verbatim out of pdf-tools-shell.jsx.
import { uid } from '../../../../web-kit/src/utils.js';
import { useCallback, useEffect, useRef, useState } from 'react';

// PDF-F6: the commit hand-off for optimistic pictures that are not a drag release (the text editor's last PDFium
// picture, its DOM draft, a line end's draft). The picture stays until the page has painted the commit's revision
// (`ReleaseHandoff.untilPainted`, the barrier the drag release uses), not only until the model has the commit: in
// between the page still shows the tiles of the old revision, and the edit jumped back. A rejected or failed commit
// ends it at once (the old state is right again). `done(reason)` is called once.
export const COMMIT_PAINT_HANDOFF_MAX_MS = 30_000;

export function pageSurfaceRuntime(pageId) {
  if (typeof document === 'undefined' || !pageId) return null;
  for (const sheet of document.querySelectorAll('.oo-pdf-sheet[data-page-id]')) {
    if (sheet.dataset.pageId === String(pageId)) return sheet.querySelector('.oo-pdf-page-surface')?.pdfReleaseRuntime || null;
  }
  return null;
}

export function holdUntilCommitPainted(pageId, pending, done) {
  let finished = false;
  let hold = null;
  let timer = 0;
  const finish = reason => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timer);
    done(reason);
  };
  const start = result => {
    if (finished) return;
    const runtime = pageSurfaceRuntime(pageId);
    const revision = Number(runtime?.engine?.revision);
    if (result === false) { finish('rejected'); return; }
    if (!runtime?.releaseHandoff || !Number.isSafeInteger(revision) || revision < 0) { finish('no-tiles'); return; }
    timer = window.setTimeout(() => hold?.end('timeout'), COMMIT_PAINT_HANDOFF_MAX_MS);
    hold = runtime.releaseHandoff.untilPainted(`commit-paint:${pageId}:${uid()}`, [pageId], revision, finish);
  };
  if (pending && typeof pending.then === 'function') Promise.resolve(pending).then(start, () => finish('rejected'));
  else start(pending);
  return { cancel: (reason = 'cancelled') => { if (hold) hold.end(reason); else finish(reason); } };
}

// A line that is emptied is gone from the model with its commit, and the editor with its last picture (the line without
// letters) with it: the page showed the old text again until it was painted, on a dense map for three seconds. A copy of the
// picture stays in `layer`'s place until then.
export function leavePictureUntilPainted(layer, pageId, pending) {
  const drawn = [...(layer?.querySelectorAll('canvas[data-text-edit-overlay]') || [])].filter(canvas => canvas.width && canvas.height);
  if (!drawn.length || !layer.parentElement || typeof pending?.then !== 'function') return;
  const copy = layer.cloneNode(false);
  copy.dataset.textEditRenderer = 'pdfium-left';
  for (const canvas of drawn) {
    const picture = canvas.cloneNode(false);
    picture.getContext('2d').drawImage(canvas, 0, 0);
    copy.append(picture);
  }
  layer.parentElement.append(copy);
  holdUntilCommitPainted(pageId, pending, () => copy.remove());
}

// The same hand-off as React state: `held` stays true from `track(pending)` until the page painted the commit.
export function useCommitPaintHandoff(pageId) {
  const [held, setHeld] = useState(false);
  const handleRef = useRef(null);
  const track = useCallback(pending => {
    handleRef.current?.cancel('successor');
    // Without a native commit (a document that is not live) the model alone draws the result.
    if (!pending || typeof pending.then !== 'function') return false;
    let handle = null;
    let ended = false;
    handle = holdUntilCommitPainted(pageId, pending, () => {
      ended = true;
      if (handleRef.current === handle) {
        handleRef.current = null;
        setHeld(false);
      }
    });
    if (!ended) {
      handleRef.current = handle;
      setHeld(true);
    }
    return !ended;
  }, [pageId]);
  useEffect(() => () => { handleRef.current?.cancel('unmounted'); handleRef.current = null; }, []);
  return { held, track };
}

// The commit `start()` queues, as soon as the worker has answered (`fernwork:pdf-committed`, before the journal, the
// model and the inspection have it): `{ revision, stableIds }` (the objects it wrote). Only when nothing was queued
// ahead of it on the runtime (else the first answer may be another edit's); otherwise when its promise settles.
// `answer` resolves to null for a rejected commit.
export function ownCommitAnswer(pageId, start) {
  const runtime = pageSurfaceRuntime(pageId);
  const queuedAhead = !runtime || runtime.pendingCommits?.size || runtime.pendingObjectEdits?.size ||
    runtime.gestureCommits?.size;
  let onCommitted = null;
  const early = queuedAhead ? null : new Promise(resolve => {
    onCommitted = event => {
      if (event.detail?.runtime === runtime && event.detail.pageIds?.includes(pageId)) {
        resolve({ revision: Number(event.detail.revision), stableIds: event.detail.stableIds || [] });
      }
    };
    window.addEventListener('fernwork:pdf-committed', onCommitted);
  });
  const pending = start();
  const settled = Promise.resolve(pending).then(result => (result === false || result == null ? null
    : { revision: Number(pageSurfaceRuntime(pageId)?.engine?.revision), stableIds: [] }), () => null);
  const answer = early ? Promise.race([early, settled]) : settled;
  if (onCommitted) answer.finally(() => window.removeEventListener('fernwork:pdf-committed', onCommitted));
  return { pending, answer };
}

// Page boxes (points, top left of the page) of what `node` and its children draw.
export function pageBoxesOfNode(node, zoom) {
  const surface = node?.closest('.oo-pdf-sheet')?.querySelector('.oo-pdf-page-surface');
  if (!surface || !(zoom > 0)) return [];
  const origin = surface.getBoundingClientRect();
  return [node, ...node.querySelectorAll('*')].map(child => child.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0)
    .map(rect => ({ x: (rect.left - origin.left) / zoom, y: (rect.top - origin.top) / zoom, w: rect.width / zoom, h: rect.height / zoom }));
}

// The DOM editor's picture of a source line on its page: the text box (draft) and the cover over the source.
export function textDraftNodes(pageId, itemId) {
  const sheet = [...document.querySelectorAll('.oo-pdf-sheet[data-page-id]')].find(node => node.dataset.pageId === String(pageId));
  return sheet ? [...sheet.querySelectorAll(`:is(.oo-pdf-textbox, .oo-pdf-text-cover)[data-source-id="${CSS.escape(String(itemId))}"]`)] : [];
}

// Hides what the browser drew in `nodes` (their content; handles stay) until the returned undo runs.
export function hideCommittedBrowserPicture(nodes) {
  for (const node of nodes) node.classList.add('is-committed-picture-shown');
  return () => { for (const node of nodes) node.classList.remove('is-committed-picture-shown'); };
}

// Shows the committed picture of `pageId` over an owner's browser picture (see PdfCommittedPictureLayer); false when the
// page has none (not mounted, `?textEditRenderer=dom`).
export function showCommittedPicture(pageId, answer, boxes, owner) {
  const sheet = [...document.querySelectorAll('.oo-pdf-sheet[data-page-id]')].find(node => node.dataset.pageId === String(pageId));
  const show = sheet?.querySelector('.oo-pdf-page-surface')?.pdfCommittedPicture;
  return typeof show === 'function' ? show(answer, boxes, owner) : false;
}
