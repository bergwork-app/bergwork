// PDF-A15 step 2e (Rückmeldung 2026-11-12: schon beim Bearbeiten soll das spätere Ergebnis zu sehen sein): a rectangle, ellipse,
// line, arrow, freehand line or area highlight is drawn by PDFium while the pointer draws it, not by the browser.
//
// Each move builds the commands the commit will send for the draft (`commandsFor`, the shell's commitLiveAnnotation
// with prepareOnly) and the worker runs them on a private copy of the document (worker `commands`), so the picture is
// the committed one, pixel for pixel. The overlays are those of the text editor's preview (one canvas per tile under
// the shape). After the pointer is let go the last picture stays (`hold`) until PDFium's picture of the committed page
// replaces it (PdfCommittedPictureLayer) or the tiles of that revision have painted: there is no frame in between that
// shows the browser's shape.

import { createPdfiumTextEditPreview } from '../text/pdfium-text-edit-preview.js';

/**
 * A drawing tool is over the page: the worker copies the document and parses the page now, behind the tiles, so the
 * first gesture does not wait for it (a dense plan: about a second). `request` as for createPdfiumDrawPreview.
 */
export function warmDrawPreview(request, editId) {
  return Promise.resolve(request({ op: 'commands', editId, warm: true, commands: [] })).catch(() => null);
}

/** The drawing tool was put down: the worker frees its copy. */
export function releaseDrawPreview(request) {
  return Promise.resolve(request({ op: 'commands-close' })).catch(() => null);
}

// Pictures held after release, by annotation id: the annotation's object takes its hold when it mounts.
const heldDrawPreviews = new Map();
// A hold that nobody takes or ends (the commit never answered) goes after this.
const DRAW_PREVIEW_HOLD_MAX_MS = 15_000;

export function createPdfiumDrawPreview({
  editId,
  request,
  layer,
  rasters,
  scale,
  zoom,
  anchor = null,
  // async (draft) => commands or null
  commandsFor,
  onFirstPaint = null,
  onUnsupported = null,
  log = null,
}) {
  const state = { accepting: true, closed: false, wanted: 0, chain: Promise.resolve(), ended: false, timer: 0 };
  const preview = createPdfiumTextEditPreview({
    editId,
    request,
    layer,
    rasters,
    scale,
    zoom,
    anchor,
    reach: 240,
    slowKeyMs: Infinity,
    onFirstPaint,
    onUnsupported,
    log: log ? entry => log({ ...entry, draw: true }) : null,
  });
  // The worker copies the document and parses the page now, not at the first move.
  Promise.resolve(request({ op: 'commands', editId, commands: [] })).catch(() => {});
  const drawPreview = {
    get supported() { return preview.supported; },
    get painted() { return preview.painted; },
    /** The draft moved: its commit's commands, drawn by PDFium (the newest draft wins, older ones are skipped). */
    update(draft) {
      if (!state.accepting || state.closed || !preview.supported) return;
      // The same draft again (the pointer let go where it last moved to) is drawn already.
      const key = JSON.stringify(draft);
      if (key === state.lastKey) return;
      state.lastKey = key;
      const wanted = (state.wanted += 1);
      state.chain = state.chain.then(async () => {
        if (wanted !== state.wanted || state.closed) return;
        const commands = await commandsFor(draft);
        if (wanted !== state.wanted || state.closed || !commands?.length) return;
        preview.draw({ commands });
      }).catch(error => log?.({ draw: true, supported: false, reason: String(error?.message || error) }));
    },
    /** The gesture ended without a shape (too small, cancelled): the picture goes at once. */
    cancel() {
      drawPreview.end();
    },
    /**
     * The pointer was let go (the editor closed) and the content becomes annotation `annotationId`: the last picture
     * stays until that annotation's committed picture is up or its tiles have painted (`end`), at most
     * DRAW_PREVIEW_HOLD_MAX_MS. Without an id the owner that holds this preview ends it. `waitForPaint`: the content
     * was placed by the input itself (a stamp's click), so its first picture may still be on its way; it is shown when
     * it comes, unless the owner ended the hold first.
     */
    hold(annotationId = '', { waitForPaint = false } = {}) {
      state.accepting = false;
      if (state.ended) return false;
      if (annotationId) {
        heldDrawPreviews.set(String(annotationId), drawPreview);
        state.heldId = String(annotationId);
      }
      state.timer = setTimeout(() => drawPreview.end(), DRAW_PREVIEW_HOLD_MAX_MS);
      // The last draft (the shape where the pointer was let go) still goes out; the commit frees the worker's copy.
      state.chain.then(() => {
        if (!state.ended && !preview.painted && !waitForPaint) drawPreview.end();
      });
      return true;
    },
    end() {
      if (state.ended) return;
      state.ended = true;
      state.closed = true;
      clearTimeout(state.timer);
      if (state.heldId && heldDrawPreviews.get(state.heldId) === drawPreview) heldDrawPreviews.delete(state.heldId);
      // The worker keeps its copy for the next gesture until the document changes (warmDrawPreview).
      preview.close({ worker: false });
      preview.clear();
      state.undoHide?.();
      state.undoHide = null;
    },
    /** The annotation's own browser picture, hidden while this picture stands (undone by `end`). */
    hideWhileHeld(undo) {
      if (state.ended) undo?.();
      else state.undoHide = undo;
    },
  };
  return drawPreview;
}

/** The held picture of a drawn annotation, once: its object ends it. */
export function takeHeldDrawPreview(annotationId) {
  const held = heldDrawPreviews.get(String(annotationId));
  if (held) heldDrawPreviews.delete(String(annotationId));
  return held || null;
}
