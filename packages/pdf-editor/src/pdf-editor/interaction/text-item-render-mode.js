// Umbau U5b1: which picture draws a text line (TextItem in pdf-tools-shell.jsx): the sampled snapshot, the drag's own
// picture, the PDFium-drawn editor or the positioned editor, PDFium's held picture after a commit, the style draft, the
// DOM draft, the cover over the source and the committed picture. The switches were computed in TextItem between its
// hooks; they are pure functions of what the hooks hold (state, ref values, the hand-off), so each stage is called where
// TextItem has its facts, in the same order as before. `textItemRenderMode(facts)` runs all stages in that order for
// the truth table (text-item-render-mode.test.mjs).
import { normalizedDelta } from '../model/live-commit-runtime.js';
import { textDisplayAngleRadians } from '../model/source-edit-commands.js';

export function hasTextAppearanceOverride(edit = {}, patch = {}) {
  return Boolean(
    edit.fontSizeOverride ||
    edit.colorOverride ||
    edit.fontOverride ||
    patch.fontSizeOverride ||
    patch.colorOverride ||
    patch.fontOverride
  );
}

export function textRenderNeedsSampledAppearance(edit, editing, previewBacked, current, currentText, sourceText, needsSharperPreview) {
  // Native page paint owns unedited, live-committed, and preview-backed glyphs.
  // Sampling their page canvas during React render cannot affect visible ink;
  // the actual pointerdown path still samples explicitly when a DOM draft needs it.
  const paintsDomText = editing || (Boolean(edit) && !current.liveCommitted && !previewBacked);
  return paintsDomText && (
    !current.sourceBackground || !current.color ||
    (!current.dataUrl && currentText === sourceText) || needsSharperPreview
  );
}

// Stage 1, before the line samples the page: a snapshot preview, and whether the page must be sampled for it.
export function textItemPreviewMode({ edit, editing, previewBacked, current, currentText, sourceText, zoom }) {
  const previewIsSnapshot = !!edit
    && !!current.dataUrl
    && current.preserveSourceAppearance === 'snapshot'
    && currentText === sourceText
    && !hasTextAppearanceOverride(current);
  const previewRenderScale = Number(current.sampleRenderScale || 0) ||
    ((Number(current.sampleZoom || 0) > 0 && Number(current.captureScale || 0) > 0)
      ? Number(current.sampleZoom || 0) * Number(current.captureScale || 0)
      : 0);
  const needsSharperPreview = previewIsSnapshot &&
    ((!previewRenderScale && zoom > 1.15) || (previewRenderScale > 0 && previewRenderScale < zoom * 0.92));
  const needsSampledAppearance = textRenderNeedsSampledAppearance(
    edit, editing, previewBacked, current, currentText, sourceText, needsSharperPreview,
  );
  return { previewIsSnapshot, needsSharperPreview, needsSampledAppearance };
}

// Stage 2, with the sampled appearance: the drag's own picture (PDFium's, raster or not) and the sampled snapshot.
export function textItemAppearanceMode({ dragAppearance, needsSharperPreview, sampledAppearance, previewIsSnapshot }) {
  const nativeDragPreview = dragAppearance?.nativeTextFrameDragPreview === true;
  const nativeRasterDragPreview = nativeDragPreview && dragAppearance?.previewKind === 'raster';
  const useSampledPreview = needsSharperPreview && !!sampledAppearance.glyphDataUrl;
  const preservePreview = previewIsSnapshot || !!dragAppearance?.glyphDataUrl;
  return { nativeDragPreview, nativeRasterDragPreview, useSampledPreview, preservePreview };
}

// Stage 3, while the line is edited: PDFium draws it (PDF-F1), or the positioned editor does.
export function textItemEditorMode({
  editing, onTextEditPreview, pdfiumFallback, onReadTextRunLayout, richTextFrameDocument, current, page,
}) {
  // PDF-A15 step 2b: frames, rich text and lines of several are drawn from the commit's frame writer; pages with
  // /Rotate through the page's display matrix (step 2b').
  const pdfiumEligible = typeof onTextEditPreview === 'function';
  const pdfiumEditing = editing && pdfiumEligible && !pdfiumFallback;
  const positionedEditorEligible = editing && typeof onReadTextRunLayout === 'function' &&
    !pdfiumEditing && !richTextFrameDocument && current.textBlock !== true && current.textFrame !== true &&
    !current.richTextDocument && Math.abs(textDisplayAngleRadians(current)) < 0.01 &&
    normalizedDelta(page.rotation || 0) === 0;
  return { pdfiumEligible, pdfiumEditing, positionedEditorEligible };
}

// Stage 4, after the editor closed: PDFium's last picture stays until the page painted the commit.
export function textItemHoldMode({ pdfiumEditing, pdfiumHoldText, currentText, commitHandoff, edit, current }) {
  const pdfiumHold = !pdfiumEditing && pdfiumHoldText != null && pdfiumHoldText === currentText &&
    (commitHandoff.held || (!!edit && !current.liveCommitted));
  return { pdfiumHold };
}

// Stage 5, a style change of a committed line: a draft whose look PDFium draws once the commit answered.
export function textItemStyleDraftMode({
  editing, edit, current, dragAppearance, onTextEditPreview, restyled, lastLook, lookFields,
}) {
  const committedLook = !editing && (!edit || !!current.liveCommitted);
  const styleDraftCandidate = !!edit && !current.liveCommitted && !editing && !dragAppearance &&
    !Number(current.pendingRotationDegrees) && typeof onTextEditPreview === 'function' && restyled(lastLook, lookFields);
  return { committedLook, styleDraftCandidate };
}

// Stage 6: the style draft itself (PDFium draws it once the commit answered; the font list's hovered face is PDFium's
// too since font-hover-preview-jumps-on-choose, so a chosen face is no exception any more).
export function textItemStyleDraft({ styleDraftCandidate, pageSurfaceRuntime, page }) {
  const styleDraft = styleDraftCandidate && !!pageSurfaceRuntime(page.id)?.releaseHandoff;
  return { styleDraft };
}

// Stage 7, the DOM draft. TextItem has reset pictureCoveredRef for an open editor or a landed commit before.
export function textItemDraftMode({
  commitHandoff, editing, pdfiumHold, pictureCoveredRef, edit, styleDraft, nativeDragPreview, current, previewBacked,
}) {
  // The DOM draft (fallback editor, or a style change without a live page) is the optimistic picture while a commit
  // runs; it stays, with the cover over the source, until the page has painted the commit.
  const domCommitHandoff = commitHandoff.held && !editing && !pdfiumHold;
  const committedPictureShown = !editing && pictureCoveredRef.current;
  const domDraftVisible = !!edit && !editing && !styleDraft && !committedPictureShown && !(nativeDragPreview ||
    (current.liveCommitted && !domCommitHandoff) || (previewBacked && edit) || pdfiumHold);
  return { domCommitHandoff, committedPictureShown, domDraftVisible };
}

// Stage 8, the cover over the source and what the line shows when it is not edited.
export function textItemCoverMode({
  dragAppearance, editing, edit, current, previewBacked, orientedEditing, nativeDragPreview, nativeRasterDragPreview,
  pdfiumEditing, pdfiumHold, styleDraft, domCommitHandoff, committedPictureShown, handoffLiveCommittedRef,
}) {
  // The DOM hand-off keeps the picture as it was last drawn: the cover from the editor or the draft (after the commit
  // the item no longer samples the background under the source, so a live cover would let the old glyphs through), and
  // the draft from before the commit landed (the committed item draws no draft of its own).
  const coverDrawn = (dragAppearance || editing || (edit && !current.liveCommitted)) && !previewBacked && !orientedEditing &&
    !(nativeDragPreview && !nativeRasterDragPreview) && !pdfiumEditing && !pdfiumHold;
  const landedSinceHandoff = !!current.liveCommitted && current.liveCommitted !== handoffLiveCommittedRef.current;
  // The cover is on the page (the DOM draft's or the editor's), unless a picture of PDFium or the page shows the line.
  const coverShown = (dragAppearance || editing || (edit && !current.liveCommitted) || domCommitHandoff) && !previewBacked && !orientedEditing &&
    !(nativeDragPreview && !nativeRasterDragPreview) && !pdfiumEditing && !pdfiumHold && !styleDraft &&
    !committedPictureShown;
  // Not edited, the line shows no DOM draft while another picture draws it.
  const domDraftHidden = nativeDragPreview || (current.liveCommitted && !domCommitHandoff) || (previewBacked && edit) || pdfiumHold ||
    styleDraft || committedPictureShown;
  return { coverDrawn, landedSinceHandoff, coverShown, domDraftHidden };
}

// A line moved onto another page (TextEditObject) draws its text in the DOM only while no other picture shows it: not
// edited, not on a preview-backed page, and not once PDFium painted its committed object with the text shown (as
// TextItem's `domDraftHidden` for a live-committed line). DOM text over PDFium's own ink drew the line twice, 1–2 px
// apart (note moved-line-double-ink). A text not yet committed (the editor just closed) keeps its DOM draft.
export function textEditObjectDomText({ editing, previewBacked, edit, currentText }) {
  if (editing || previewBacked) return false;
  const committed = edit?.liveCommitted;
  if (!committed) return true;
  const paintedText = committed.uiText ?? committed.text;
  return paintedText != null && paintedText !== currentText;
}

// All stages in TextItem's order, for the truth table. `sampledAppearance` is what TextItem sampled (or the drag's
// appearance); `pictureCoveredRef` is the ref after TextItem's reset; `orientedEditing`, `restyled`/`lastLook`/
// `lookFields`, `pageSurfaceRuntime` and `handoffLiveCommittedRef` are TextItem's own.
export function textItemRenderMode(facts) {
  const preview = textItemPreviewMode(facts);
  const appearance = textItemAppearanceMode({ ...facts, ...preview });
  const editor = textItemEditorMode(facts);
  const hold = textItemHoldMode({ ...facts, ...editor });
  const look = textItemStyleDraftMode(facts);
  const style = textItemStyleDraft({ ...facts, ...look });
  const draft = textItemDraftMode({ ...facts, ...appearance, ...hold, ...style });
  const cover = textItemCoverMode({ ...facts, ...appearance, ...editor, ...hold, ...style, ...draft });
  return { ...preview, ...appearance, ...editor, ...hold, ...look, ...style, ...draft, ...cover };
}
