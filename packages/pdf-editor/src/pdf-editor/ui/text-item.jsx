// Umbau U5b3: a text line on the page (TextItem, MemoTextItem) and a created or reshaped text object (TextEditObject),
// with their store hooks, moved verbatim out of pdf-tools-shell.jsx. What draws a line is decided in
// interaction/text-item-render-mode.js, its move and resize in interaction/text-item-drag.js; TextEditObject moves and
// resizes with the same handlers (U5f).
import { t as tr } from '../i18n.js';
import { cloneElement, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { armPdfDrag, bindPdfDragReprojection, cancelActivePdfDrag, commitDeferredSelectionCycle, currentPdfDragMotion, preparePdfDrag, refreshPdfDragAtRelease, releasePreparedPdfDrag, selectionWasRedirected, shouldCancelPdfDrag, useActivePdfRectDraft, useCancelDependentPdfDrag, useCancelPdfDragOnUnmount, usePdfInteractionCancel } from '../interaction/pdf-drag-session.js';
import { cancelNativeDragComposition, finishPdfInteractionDraft, holdDroppedComposition, shouldPublishPdfDragDismissal, startNativeDragComposition, updateNativeDragComposition } from '../interaction/native-drag-composition.js';
import { coversMostOfPage, glyphBoxFollowingFrame, objectAspectRatioForItem, textFrameNeighbourRoom, tintGroundIsDark, pdfPointForDisplayPoint, pdfiumFrameDraft, predictedTextEditFromStore, svgQuadPoints, textEditResizePatch, textFrameOverflowHitQuad, textLineLeavesPage, textLineOverflowWarning, textOutlineRect, textTargetSourceBaselineForPatch, textTargetSourceRectForPatch, textWidthPatchForEdit, withLineSpacing } from '../model/text-frame-geometry.js';

// Room to the neighbour text (pt) under which a selected line is tinted instead of framed (see tintFrame): a full frame
// needs 4 px offset, 1.5 px stroke and ~3 px air to the neighbour to not read as its underline, ~9 px at 100 %.
const TIGHT_LINE_ROOM_PT = 9;
import { FIELD_SIZING_SUPPORTED, caretPointFromDoubleClick, collapseMarkBeforePress, focusInlineEditorOnce, growingSingleLineEditorStyle, horizontallyScaledEditStyle, preserveSourceTextPreview, preventTextDrag, textFrameHorizontalScale, useCaretAtDoubleClickPoint } from '../interaction/inline-text-editor.js';
import { showLockedObjectHint } from '../interaction/locked-object-hint.js';
import { snapPageItemToBestPage, trackDropPage } from '../interaction/page-drop-target.js';
import { ObjectRotationHandle, rotationRestPreview, textRestPreviewHideSelector } from './object-rotation-handle.jsx';
import { fontFamilyForKey, fontFamilyForText, previewGlyphMeasurer, previewLetterSpacing, textLookOf, textLooksDiffer, uniformRichTextStyle, uploadedFontPreviewStatus } from '../text/font-preview.js';
import { richTextDocumentForVerifiedFrame } from '../model/rich-text-frame-projection.js';
import { hasTextAppearanceOverride, textEditObjectDomText, textItemAppearanceMode, textItemCoverMode, textItemDraftMode, textItemEditorMode, textItemHoldMode, textItemPreviewMode, textItemStyleDraft, textItemStyleDraftMode } from '../interaction/text-item-render-mode.js';
import { clonePlain, firstFinite, selectionItemKey, showToast } from '../model/live-commit-runtime.js';
import { positionedEditorGlyphs, runNeedsPositionedEditor, wordRangeAt } from '../interaction/positioned-text-editor.js';
import { drawnTextPointer } from '../interaction/drawn-text-pointer.js';
import { hideCommittedBrowserPicture, leavePictureUntilPainted, ownCommitAnswer, pageBoxesOfNode, pageSurfaceRuntime, showCommittedPicture, textDraftNodes, useCommitPaintHandoff } from '../rendering/commit-paint-handoff.js';
import { GestureKind, pageDimensions, textDisplayAngleRadians } from '../model/source-edit-commands.js';
import { isCoarsePdfPointer, pageCanvasRenderScale, pageTileRenderScale } from '../rendering/page-render-scale.js';
import { createPdfiumTextEditPreview } from '../text/pdfium-text-edit-preview.js';
import { uid } from '../../../../web-kit/src/utils.js';
import { persistedTextEdit } from '../model/ui-transition-recovery.js';
import { orientedTextContentStyle, pageRoomStyle, textResizeHandleStyle, textRotateHandleStyle, textRotateZoneStyles } from '../interaction/object-handle-styles.js';
import { useTwoFingerTarget } from '../interaction/two-finger-transform.js';
import { createTextItemDrag } from '../interaction/text-item-drag.js';
import { holdEditorForBars } from '../interaction/bar-selection-hold.js';
import { TextOverflowWarning } from './text-overflow-warning.jsx';

function pdfiumOffscreenDisabled() {
  try {
    return window.localStorage?.getItem('oo-pdf-text-edit-offscreen') === 'off';
  } catch {
    return false;
  }
}

// u4a1-leftovers-suspected-and-session (session U4a1: typing hid the underline until Escape): the underline or strike
// a frame carries on all its text, as CSS for text the DOM draws (the DOM editor's field, the DOM draft), so the line
// keeps it while it is typed in; null when the runs differ or carry none.
function uniformRichTextDecorationStyle(document) {
  const runs = Array.isArray(document?.runs) && document.runs.length ? document.runs : null;
  if (!runs) return null;
  const lineOf = run => [run.style?.decoration?.underline ? 'underline' : '', run.style?.decoration?.strike ? 'line-through' : '']
    .filter(Boolean).join(' ');
  const lines = lineOf(runs[0]);
  if (!lines || runs.some(run => lineOf(run) !== lines || run.style?.color !== runs[0].style?.color)) return null;
  return { textDecorationLine: lines, textDecorationColor: runs[0].style?.color, textDecorationThickness: '0.05em',
    textUnderlineOffset: '0.1em' };
}

function richTextDecorationPreview(document, text) {
  if (document && document.text !== text) {
    const uniform = uniformRichTextDecorationStyle(document);
    return uniform ? <span style={uniform}>{text}</span> : text;
  }
  if (!document || !Array.isArray(document.runs)) return text;
  return document.runs.map((run, index) => {
    const decoration = run.style?.decoration || {};
    const lines = [decoration.underline ? 'underline' : '', decoration.strike ? 'line-through' : '']
      .filter(Boolean).join(' ');
    return <span key={`${run.start}:${run.end}:${index}`} style={lines ? {
      color: run.style.color,
      textDecorationLine: lines,
      textDecorationColor: run.style.color,
      textDecorationThickness: '0.05em',
      textUnderlineOffset: '0.1em',
    } : { color: run.style.color }}>{text.slice(run.start, run.end)}</span>;
  });
}

// Umbau U2c2: the value of one key of a text-object store, re-rendering only when that key's entry changes.
function useTextObjectValue(store, key) {
  const subscribe = useCallback(listener => (store ? store.subscribe(key, listener) : () => {}), [store, key]);
  const read = useCallback(() => (store ? store.getVisible(key) : undefined), [store, key]);
  return useSyncExternalStore(subscribe, read, read);
}

// Umbau U2c2: under `__fernworkPdfDebug` each render of a text line is counted (`__fernworkTextItemRenders`: total and
// per key), so a test can tell how many lines one change re-renders.
function countTextItemRender(key) {
  if (typeof window === 'undefined' || window.__fernworkPdfDebug !== true) return;
  const counter = (window.__fernworkTextItemRenders ||= { total: 0, keys: {} });
  counter.total += 1;
  counter.keys[key] = (counter.keys[key] || 0) + 1;
}

// Umbau U2d: the drafts a text component (TextItem, TextEditObject) keeps in the text-object store under its key: the
// frame of a drag (owner: the drag; `drag.latest` stays the drag's handle for the compositor helpers every object kind
// shares), what is typed (kind 'text', owner: the editing session) and a turn of the rotation handle (kind
// 'rotation', owner: the turn). A drop or turn handed to the document settles its draft; a cancel, the editor closing
// or an unmount clears it. Drafts notify nobody and render nothing.
function useTextObjectDrafts(textStore, key, dragRef) {
  // Umbau U2d review K1: `drag` is the gesture whose draft is live. A drag that never ended (its release was lost, e.g.
  // the window lost focus mid-drag) must not leave its draft behind as the next drag's start (U2d2 starts from the store).
  const ownersRef = useRef({ typing: null, rotation: null, drag: null });
  useEffect(() => () => {
    const drag = dragRef.current;
    const { typing, rotation } = ownersRef.current;
    if (drag) textStore?.clearDraft(key, drag);
    if (typing) textStore?.clearDraft(key, typing);
    if (rotation) textStore?.clearDraft(key, rotation);
  }, [textStore, key]);
  const owners = ownersRef.current;
  return {
    drag(drag, value) {
      if (owners.drag && owners.drag !== drag) textStore?.clearDraft(key, owners.drag);
      owners.drag = drag;
      drag.latest = value;
      textStore?.setDraft(key, value, drag);
    },
    dragEnded(drag, handedOver) {
      if (owners.drag === drag) owners.drag = null;
      if (handedOver) textStore?.settleDraft(key, drag);
      else textStore?.clearDraft(key, drag);
    },
    typing(text) {
      owners.typing ||= { editing: key };
      textStore?.setDraft(key, text, owners.typing, { kind: 'text' });
    },
    typingEnded() {
      if (owners.typing) textStore?.clearDraft(key, owners.typing);
      owners.typing = null;
    },
    rotation(value, phase) {
      if (phase === 'turn') {
        owners.rotation ||= { rotating: key };
        textStore?.setDraft(key, value, owners.rotation, { kind: 'rotation' });
        return;
      }
      const owner = owners.rotation;
      owners.rotation = null;
      if (!owner) return;
      if (phase === 'settle') textStore?.settleDraft(key, owner);
      else textStore?.clearDraft(key, owner);
    },
  };
}

// Anchor the notice under the field, sliding it sideways if the field is near a window edge.
function TextNotices({ children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    const frame = node.parentElement;
    const viewport = frame.closest('.oo-pdf-viewport');
    const place = () => {
      const left = frame.getBoundingClientRect().left + frame.clientLeft;
      const rightLimit = window.innerWidth - node.offsetWidth - 8;
      node.style.left = `${Math.max(8, Math.min(left, rightLimit)) - left}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    viewport?.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, []);
  return <div ref={ref} className="oo-pdf-text-notices">{children}</div>;
}

// Keep the phone's 16 px input without changing the line's hit area. A rotated line's
// parent is the page-aligned bounding box, not the width and height in the line's axes.
function phoneTextInputStyle(style, scale, oriented) {
  return {
    fontSize: 16,
    transform: tr("{v1} scale({scale})", { v1: style?.transform || '', scale }).trim(),
    transformOrigin: 'top left',
    width: oriented ? style.width / scale : `${100 / scale}%`,
    height: oriented ? style.height / scale : `${100 / scale}%`,
  };
}

// Umbau U5b2/U5f: the drag steps TextItem's and TextEditObject's move and resize call (interaction/text-item-drag.js):
// the pointer session, PDFium's drag composition, page drop and the text frame's geometry.
const TEXT_DRAG_STEPS = {
  armPdfDrag, bindPdfDragReprojection, cancelNativeDragComposition, commitDeferredSelectionCycle, coversMostOfPage,
  currentPdfDragMotion, finishPdfInteractionDraft, holdDroppedComposition, pdfPointForDisplayPoint, predictedTextEditFromStore,
  preparePdfDrag, preserveSourceTextPreview, refreshPdfDragAtRelease, releasePreparedPdfDrag, selectionWasRedirected,
  shouldCancelPdfDrag, shouldPublishPdfDragDismissal, showLockedObjectHint, snapPageItemToBestPage, startNativeDragComposition,
  glyphBoxFollowingFrame, textEditResizePatch, textOutlineRect, textRestPreviewHideSelector, textTargetSourceBaselineForPatch,
  textTargetSourceRectForPatch, trackDropPage, updateNativeDragComposition,
};

// A second Save or a blur can arrive before the first reply. Use the submitted text as
// the tentative base, but never offer refused glyphs as the PDF's current native text.
function keepEditOpen(baseline, saved, change, submit) {
  const previous = baseline.current;
  baseline.current = saved.current = change;
  const restore = () => {
    if (baseline.current === change) baseline.current = saved.current = previous;
  };
  const pending = submit();
  if (pending === false) restore();
  else pending?.then?.(accepted => { if (accepted === false) restore(); }, restore);
  return pending;
}

function offerDraft(node, finishEdit) {
  node.saveTextDraft = () => finishEdit(node.value, true);
  node.openTextDraft = () => finishEdit(node.value, true, true);
}

// What leaving the field now would send, as it is stored while the field is open (persistence/open-text.js).
function openLineText(sourceId, change, { baseConfirmations: _seen, previousForCommit, ...options }, edited) {
  return { key: sourceId, pageId: change.pageId || previousForCommit.pageId, draftText: change.text, edited,
    before: String(previousForCommit.currentText ?? previousForCommit.text ?? previousForCommit.str ?? ''),
    retry: { sourceId, edit: persistedTextEdit(change), options: { ...options, previousForCommit: persistedTextEdit(previousForCommit) } } };
}

function TextItem({ page, pages = [page], item, itemId, textStore = null, objectAspectRatios = null, zoom, zIndex, selected, editing: editingRequested, editingDraftText, editingRebased, editingRebasedText, waitingForFont = false, locked = false, previewBacked = false, onSelect, onStartEdit, onCommit, onMove, onCapture, onSampleTextAppearance, onLoadTextFrameDragPreview, onLoadTextFrameReflowPreview, onOpenInspector, onReadNeighbourObjects = null, onReadTextRunLayout = null, onTextEditPreview = null, uploadedPreviewFamilies = null, uploadedPreviewStatuses = null }) {
  countTextItemRender(itemId);
  // Umbau U2c2: this line's edit from the document's text-object store (= `doc.textEdits[itemId]`), subscribed by
  // key; with its aspect-ratio preference as the page passed it before.
  const storedEdit = useTextObjectValue(textStore, itemId);
  const editKeepAspectRatio = storedEdit ? objectAspectRatioForItem({ objectAspectRatios }, itemId, storedEdit, false) : false;
  const edit = useMemo(() => (storedEdit ? { ...storedEdit, keepAspectRatio: editKeepAspectRatio } : storedEdit),
    [storedEdit, editKeepAspectRatio]);
  const dragRef = useRef(null);
  useCancelPdfDragOnUnmount(dragRef);
  useActivePdfRectDraft(dragRef, zoom);
  // A line moved onto another page is drawn there by TextEditObject under this same key (and gets its editor there); a
  // deleted one is drawn nowhere. This item renders nothing then and must not edit either: its PDFium edit preview had
  // no layer to draw into, and a double click on the moved line crashed the editor (moved-line-crash-on-double-click).
  const shownHere = !(edit?.deleted || (edit && edit.pageId !== page.id));
  const editing = editingRequested && shownHere;
  // Umbau U2d: this line's drags, typing and turns are its drafts in the text-object store.
  const drafts = useTextObjectDrafts(textStore, itemId, dragRef);
  const setDragDraft = drafts.drag;
  const setTypingDraft = (text) => {
    setDraft(text);
    drafts.typing(text);
  };
  const rotationDraft = (degrees, phase) => drafts.rotation({ ...current, pendingRotationDegrees: degrees }, phase);
  const touchTapRef = useRef(null);
  const textareaRef = useRef(null);
  // u4a1-review-leftovers: the frame's look (room gap, tint) at the press of a grip, kept while the grip is held.
  const restFrameLookRef = useRef(null);
  const nativeRasterPreviewRef = useRef(null);
  const textCommitRef = useRef({ value: null, at: 0 });
  const editBaselineRef = useRef(null);
  const savedBaselineRef = useRef(null);
  // An Undo asked for before the field opened has changed the line (editingAfterHistoryStep): the field builds on the new state.
  const rebasedRef = useRef(undefined);
  const rebasedOnTextRef = useRef(undefined);
  const restoredTextRef = useRef(null);
  const editBaselineConfirmationsRef = useRef(undefined);
  const [draft, setDraft] = useState(edit?.text || item.str);
  const [overflowChoice, setOverflowChoice] = useState('');
  const [dragAppearance, setDragAppearance] = useState(null);
  const [dragPreviewStatus, setDragPreviewStatus] = useState('');
  // PDF-A15 step 2c: PDFium's picture of a text frame's reflow while the pointer rests on a handle.
  const restPreviewRef = useRef(null);
  useEffect(() => () => restPreviewRef.current?.cancel(), []);
  const cancelTextInteraction = () => {
    restPreviewRef.current?.cancel();
    restPreviewRef.current = null;
    dragRef.current?.reflowQueue?.cancel();
    dragRef.current?.reflowAbort?.abort();
    cancelActivePdfDrag(dragRef, held => {
      setDragAppearance(held?.drag?.appearance || null);
      setDragPreviewStatus(held?.drag?.previewStatus || '');
    });
  };
  usePdfInteractionCancel(cancelTextInteraction);
  useCancelDependentPdfDrag(dragRef, cancelTextInteraction);
  useEffect(() => () => {
    if (!dragRef.current?.nativeReflow) return;
    dragRef.current.reflowQueue?.cancel();
    dragRef.current.reflowAbort?.abort();
    cancelActivePdfDrag(dragRef, () => { setDragAppearance(null); setDragPreviewStatus(''); });
  }, [onLoadTextFrameReflowPreview]);
  const current = edit || {
    ...(item.textFrame === true ? {
      textFrame: true,
      textBlock: true,
      nativeTypeName: 'form',
      complexText: item.complexText === true,
      base14Rich: item.base14Rich === true,
      richTextCapability: item.richTextCapability || '',
      richTextDocument: item.richTextDocument || null,
      richTextFontResources: item.richTextFontResources || [],
      richTextAvailableFontResources: item.richTextAvailableFontResources || [],
      uniformTextAppearance: item.uniformTextAppearance === true,
      block: item.block,
      fontResourceHashes: item.fontResourceHashes || [],
      fontFamilies: item.fontFamilies || [],
      frameResourceId: item.frameResourceId || '',
      textAlign: item.block?.align || 'left',
      verticalAlign: item.block?.verticalAlign || 'top',
      textOverflow: item.block?.overflow || 'visible',
      lineHeight: item.block?.lineHeight || 1.2,
      minFontSize: item.block?.minFontSize || 4,
    } : {}),
    pageId: page.id,
    sourceId: itemId,
    objectId: item.objectId || '',
    liveStableId: item.liveStableId || item.stableId || '',
    primitives: item.primitives,
    objectIndex: Number.isInteger(Number(item.objectIndex)) ? Number(item.objectIndex) : null,
    sourceX: item.sourceX ?? item.x,
    sourceY: item.sourceY ?? item.y,
    sourceW: item.sourceW ?? item.w,
    sourceH: item.sourceH ?? item.h,
    targetSourceX: item.targetSourceX ?? item.sourceX ?? item.x,
    targetSourceY: item.targetSourceY ?? item.sourceY ?? item.y,
    targetSourceW: item.targetSourceW ?? item.sourceW ?? item.w,
    targetSourceH: item.targetSourceH ?? item.sourceH ?? item.h,
    sourceBaselineX: item.sourceBaselineX,
    sourceBaselineY: item.sourceBaselineY,
    targetSourceBaselineX: item.targetSourceBaselineX ?? item.sourceBaselineX,
    targetSourceBaselineY: item.targetSourceBaselineY ?? item.sourceBaselineY,
    inlineSize: item.inlineSize ?? (Math.abs(Math.sin(item.angle || 0)) > 0.7 ? item.h : item.w),
    blockSize: item.blockSize ?? (Math.abs(Math.sin(item.angle || 0)) > 0.7 ? item.w : item.h),
    sourceInlineSize: item.sourceInlineSize,
    sourceBlockSize: item.sourceBlockSize,
    sourceName: item.name || '',
    x: item.x,
    y: item.y,
    w: item.w,
    h: item.h,
    lineGlyphBox: item.lineGlyphBox || null,
    fontSize: item.fontSize,
    sourceFontSize: item.sourceFontSize || item.fontSize,
    angle: item.angle || 0,
    sourceAngle: item.sourceAngle ?? item.angle ?? 0,
    // Umbau U2a: an untouched line's font fields stay unknown ('') when the item has none. The places that draw
    // fall back for display only; '400'/'normal' here went into drag.edit and doc.textEdits.
    fontKey: item.fontKey || '',
    fontFamily: item.fontFamily || fontFamilyForKey(item.fontKey),
    fontWeight: item.fontWeight || '',
    fontStyle: item.fontStyle || '',
    sourceFontName: item.sourceFontName || item.block?.fontBaseName || '',
    embeddedFontFamily: item.embeddedFontFamily || '',
    pdfFontName: item.pdfFontName || item.block?.fontBaseName || '',
    sourceText: item.str,
    originalText: item.str,
    currentText: item.str,
    preserveSourceAppearance: false,
    color: item.color || '',
    text: item.str,
  };
  const richTextFrameDocument = richTextDocumentForVerifiedFrame(current);
  // Async native previews rerender TextItem while a gesture is still active.
  // Keep frame and handles on the latest imperative draft rather than letting
  // that rerender snap them back to the last committed `current` geometry.
  const displayedDragGeometry = dragRef.current?.latest || current;
  const sourceText = current.originalText ?? item.str;
  const currentText = current.currentText ?? current.text ?? current.sourceText ?? item.str;
  // The ink is a visual inset only. Native dragging, selection, snapping and export all
  // use the original baseline box, even when the ink starts several pixels inside it.
  // A committed edit can already have its own native bounds. Its old baseline insets no
  // longer apply, even when the new inspection has caught up with the changed string.
  // textOutlineRect returns current itself for a rotated or differently sized line.
  const sourceInk = item.sourceInkBox && !current.lineGlyphBox && !current.textFrame && currentText === item.str &&
    (!edit || textOutlineRect(current, item.sourceInkBox, textDisplayAngleRadians(current)) !== current)
    ? item.sourceInkBox : null;
  // Umbau U5b1: the switches of what draws this line are the stages of interaction/text-item-render-mode.js.
  const { previewIsSnapshot, needsSharperPreview, needsSampledAppearance } = textItemPreviewMode({
    edit, editing, previewBacked, current, currentText, sourceText, zoom,
  });
  const sampledAppearance = dragAppearance || (needsSampledAppearance ? onSampleTextAppearance?.(item) || {} : {});
  const { nativeDragPreview, nativeRasterDragPreview, useSampledPreview, preservePreview } = textItemAppearanceMode({
    dragAppearance, needsSharperPreview, sampledAppearance, previewIsSnapshot,
  });
  const sourceBackground = useSampledPreview
    ? (sampledAppearance.sourceBackground || current.sourceBackground || '')
    : (current.sourceBackground || sampledAppearance.sourceBackground || '');
  const sourceCoverDataUrl = nativeDragPreview
    ? dragAppearance.sourceCoverDataUrl
    : useSampledPreview
    ? (sampledAppearance.sourceCoverDataUrl || current.sourceCoverDataUrl || '')
    : (current.sourceCoverDataUrl || sampledAppearance.sourceCoverDataUrl || '');
  const currentColor = current.color || sampledAppearance.color || '#111111';
  const sourceCoverX = nativeDragPreview ? dragAppearance.sourceCoverX
    : useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverX) ? sampledAppearance.sourceCoverX
    : Number.isFinite(current.sourceCoverX) ? current.sourceCoverX
    : Number.isFinite(sampledAppearance.sourceCoverX) ? sampledAppearance.sourceCoverX
      : item.x;
  const sourceCoverY = nativeDragPreview ? dragAppearance.sourceCoverY
    : useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverY) ? sampledAppearance.sourceCoverY
    : Number.isFinite(current.sourceCoverY) ? current.sourceCoverY
    : Number.isFinite(sampledAppearance.sourceCoverY) ? sampledAppearance.sourceCoverY
      : item.y;
  const sourceCoverW = nativeDragPreview ? dragAppearance.sourceCoverW
    : useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverW) ? sampledAppearance.sourceCoverW
    : Number.isFinite(current.sourceCoverW) ? current.sourceCoverW
    : Number.isFinite(sampledAppearance.sourceCoverW) ? sampledAppearance.sourceCoverW
      : item.w;
  const sourceCoverH = nativeDragPreview ? dragAppearance.sourceCoverH
    : useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverH) ? sampledAppearance.sourceCoverH
    : Number.isFinite(current.sourceCoverH) ? current.sourceCoverH
    : Number.isFinite(sampledAppearance.sourceCoverH) ? sampledAppearance.sourceCoverH
      : item.h;
  const sourceCoverSourceX = useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverSourceX) ? sampledAppearance.sourceCoverSourceX
    : Number.isFinite(current.sourceCoverSourceX) ? current.sourceCoverSourceX
    : Number.isFinite(sampledAppearance.sourceCoverSourceX) ? sampledAppearance.sourceCoverSourceX
      : (current.sourceX ?? item.sourceX ?? item.x);
  const sourceCoverSourceY = useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverSourceY) ? sampledAppearance.sourceCoverSourceY
    : Number.isFinite(current.sourceCoverSourceY) ? current.sourceCoverSourceY
    : Number.isFinite(sampledAppearance.sourceCoverSourceY) ? sampledAppearance.sourceCoverSourceY
      : (current.sourceY ?? item.sourceY ?? item.y);
  const sourceCoverSourceW = useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverSourceW) ? sampledAppearance.sourceCoverSourceW
    : Number.isFinite(current.sourceCoverSourceW) ? current.sourceCoverSourceW
    : Number.isFinite(sampledAppearance.sourceCoverSourceW) ? sampledAppearance.sourceCoverSourceW
      : (current.sourceW ?? item.sourceW ?? item.w);
  const sourceCoverSourceH = useSampledPreview && Number.isFinite(sampledAppearance.sourceCoverSourceH) ? sampledAppearance.sourceCoverSourceH
    : Number.isFinite(current.sourceCoverSourceH) ? current.sourceCoverSourceH
    : Number.isFinite(sampledAppearance.sourceCoverSourceH) ? sampledAppearance.sourceCoverSourceH
      : (current.sourceH ?? item.sourceH ?? item.h);
  const previewDataUrl = dragAppearance?.glyphDataUrl || (useSampledPreview ? sampledAppearance.glyphDataUrl : current.dataUrl);
  const snapshotOffsetX = nativeDragPreview ? dragAppearance.snapshotOffsetX
    : useSampledPreview && Number.isFinite(sampledAppearance.snapshotOffsetX) ? sampledAppearance.snapshotOffsetX
    : Number.isFinite(current.snapshotOffsetX) ? current.snapshotOffsetX
    : Number.isFinite(sampledAppearance.snapshotOffsetX) ? sampledAppearance.snapshotOffsetX
      : 0;
  const snapshotOffsetY = nativeDragPreview ? dragAppearance.snapshotOffsetY
    : useSampledPreview && Number.isFinite(sampledAppearance.snapshotOffsetY) ? sampledAppearance.snapshotOffsetY
    : Number.isFinite(current.snapshotOffsetY) ? current.snapshotOffsetY
    : Number.isFinite(sampledAppearance.snapshotOffsetY) ? sampledAppearance.snapshotOffsetY
      : 0;
  const snapshotW = nativeDragPreview ? dragAppearance.snapshotW
    : useSampledPreview && Number.isFinite(sampledAppearance.snapshotW) ? sampledAppearance.snapshotW
    : Number.isFinite(current.snapshotW) ? current.snapshotW
    : Number.isFinite(sampledAppearance.snapshotW) ? sampledAppearance.snapshotW
      : current.w;
  const snapshotH = nativeDragPreview ? dragAppearance.snapshotH
    : useSampledPreview && Number.isFinite(sampledAppearance.snapshotH) ? sampledAppearance.snapshotH
    : Number.isFinite(current.snapshotH) ? current.snapshotH
    : Number.isFinite(sampledAppearance.snapshotH) ? sampledAppearance.snapshotH
      : current.h;

  useEffect(() => {
    if (editing) {
      const landed = rebasedRef.current !== editingRebased;
      // After such a step the page is read again, and the line comes with its text and place as the file has them.
      const readAgain = !landed && editingRebased !== undefined && rebasedOnTextRef.current !== current.text;
      const rebased = editBaselineRef.current && (landed || readAgain);
      const typed = rebased && textareaRef.current && textareaRef.current.value !== (editBaselineRef.current.text || '');
      rebasedRef.current = editingRebased;
      rebasedOnTextRef.current = current.text;
      const text = landed && typeof editingRebasedText === 'string' ? editingRebasedText : current.text || '';
      if (!editBaselineRef.current || rebased) {
        editBaselineRef.current = clonePlain(current, {});
        restoredTextRef.current = rebased && text !== (current.text || '') ? { text, currentText: text, originalText: text } : null;
        Object.assign(editBaselineRef.current, restoredTextRef.current);
        // Umbau U2c4: the confirmations the editor's base had seen; a confirmation after it rebases the commit.
        // Not while the line is only known from the step: its commit takes the step's state then (textLinesTakenBack).
        if (!restoredTextRef.current) editBaselineConfirmationsRef.current = textStore?.confirmations(itemId);
      }
      if (!typed && editBaselineRef.current !== savedBaselineRef.current) setTypingDraft(typeof editingDraftText === 'string' ? editingDraftText : text);
    } else {
      editBaselineRef.current = savedBaselineRef.current = null;
      textCommitRef.current = { value: null, at: 0 };
      // The editor closed: what it typed went to the document with the commit, or was dropped.
      drafts.typingEnded();
    }
  }, [editing, editingDraftText, editingRebased, current.text]);
  const caretPointRef = useCaretAtDoubleClickPoint(textareaRef, editing, draft);
  // A run with TJ gaps, kerning or collapsed spaces is painted by the editor
  // itself at the positions a commit writes (positioned-text-editor.js); the
  // textarea underneath keeps input, IME, undo and the clipboard.
  // PDF-F1: PDFium draws the line or frame while it is edited (the default, `?textEditRenderer=dom` turns it off).
  // What the preview cannot draw yet edits in the DOM editor below, decided by the worker's first answer
  // (`supported: false`: Form-local text, complex scripts, a missing font twin, a frame the commit would refuse).
  const [pdfiumFallback, setPdfiumFallback] = useState(null);
  const [composing, setComposing] = useState(false);
  // A slow page can show a settled frame between keys. The next input still belongs to the field.
  const slowFrame = pdfiumFallback === 'settled' || pdfiumFallback === 'retry';
  // PDFium drew the line but could not say where its characters stand: the field's own caret and selection show.
  const [pdfiumCaretUnknown, setPdfiumCaretUnknown] = useState(false);
  const { pdfiumEditing, positionedEditorEligible } = textItemEditorMode({
    editing, onTextEditPreview, pdfiumFallback: !!pdfiumFallback && pdfiumFallback !== 'settled',
    onReadTextRunLayout, richTextFrameDocument, current, page,
  });
  // The positioned DOM editor draws one baseline. Let the field show line breaks immediately.
  // If two slow replies caused the fallback, ask for the actual frame once typing has paused.
  // Keep the field visible until the picture arrives, and cancel the retry on the next key.
  const multiline = editing && /[\r\n]/u.test(draft);
  const retrying = multiline && pdfiumFallback === 'retry';
  const previewActive = pdfiumEditing || retrying;
  useEffect(() => {
    if (!editing) { setPdfiumFallback(null); setPdfiumCaretUnknown(false); setComposing(false); }
    if (!multiline || composing || pdfiumFallback !== 'slow') return undefined;
    const timer = setTimeout(() => setPdfiumFallback('retry'), 300);
    return () => clearTimeout(timer);
  }, [editing, multiline, composing, pdfiumFallback, draft]);
  const [textRunLayout, setTextRunLayout] = useState(null);
  const [positionedSelection, setPositionedSelection] = useState(null);
  const positionedCaretPointRef = useRef(null);
  const positionedDragRef = useRef(null);
  const positionedClickRef = useRef(null);
  const positionedPaintRef = useRef(null);
  useEffect(() => {
    if (editing) positionedPaintRef.current = null;
    else positionedCaretPointRef.current = null;
  }, [editing]);
  useEffect(() => {
    if (!positionedEditorEligible || multiline) {
      setTextRunLayout(null);
      return undefined;
    }
    let cancelled = false;
    const seed = editBaselineRef.current || current;
    const seedText = String(seed.text ?? '');
    Promise.resolve(onReadTextRunLayout(seed)).then(layout => {
      if (cancelled) return;
      const measure = layout ? previewGlyphMeasurer(current, layout.fontSize) : null;
      setTextRunLayout(layout && layout.text === seedText && runNeedsPositionedEditor(layout, measure) ? layout : null);
    }, () => {});
    return () => { cancelled = true; };
  }, [positionedEditorEligible, multiline]);
  const positionedEditor = useMemo(() => {
    if (!editing || !textRunLayout || multiline) return null;
    const measure = previewGlyphMeasurer(current, textRunLayout.fontSize);
    const viewBox = Array.isArray(page?.viewBox) && page.viewBox.length === 4
      ? page.viewBox.map(Number)
      : [0, 0, Number(page?.width || 0), Number(page?.height || 0)];
    return positionedEditorGlyphs(textRunLayout, draft, {
      zoom, boxX: Number(displayedDragGeometry.x) || 0, boxY: Number(displayedDragGeometry.y) || 0, viewBox, measure,
    });
  }, [editing, textRunLayout, draft, zoom, displayedDragGeometry.x, displayedDragGeometry.y, current.fontFamily,
    current.fontKey, current.fontWeight, current.fontStyle, current.embeddedFontFamily]);
  // Kept after the commit until the native result paints, so the line does not
  // jump back to a plain layout in between.
  if (positionedEditor) positionedPaintRef.current = { text: draft, editor: positionedEditor, x: displayedDragGeometry.x, y: displayedDragGeometry.y, zoom };
  const syncPositionedSelection = useCallback(() => {
    const node = textareaRef.current;
    if (!node) return;
    const next = { start: node.selectionStart, end: node.selectionEnd, focused: document.activeElement === node };
    setPositionedSelection(previous => previous && previous.start === next.start && previous.end === next.end &&
      previous.focused === next.focused ? previous : next);
  }, []);
  const positionedActive = !!positionedEditor;
  useEffect(() => {
    if (!positionedActive) return undefined;
    const node = textareaRef.current;
    const point = positionedCaretPointRef.current;
    positionedCaretPointRef.current = null;
    const svg = node?.parentElement?.querySelector(':scope > .oo-pdf-positioned-text');
    if (node && point && svg && positionedEditor && node.value === String(editBaselineRef.current?.text ?? node.value)) {
      const offset = positionedEditor.offsetAt(point.x - svg.getBoundingClientRect().left);
      // The opening double click marks the word under it (as the PDFium-drawn editor does, PDF-F44).
      const [wordStart, wordEnd] = wordRangeAt(node.value, offset);
      try { node.setSelectionRange(wordStart, wordEnd); } catch {}
    }
    syncPositionedSelection();
    const onDocumentSelection = () => { if (document.activeElement === textareaRef.current) syncPositionedSelection(); };
    document.addEventListener('selectionchange', onDocumentSelection);
    node?.addEventListener('selectionchange', syncPositionedSelection);
    return () => {
      document.removeEventListener('selectionchange', onDocumentSelection);
      node?.removeEventListener('selectionchange', syncPositionedSelection);
    };
  }, [positionedActive, syncPositionedSelection]);
  useEffect(() => { if (positionedActive) syncPositionedSelection(); }, [positionedActive, draft, syncPositionedSelection]);
  // The PDFium-drawn editor (PDF-F1) shares the mouse model below; its offsets come from the writer's caret stops.
  const editorPaintsGlyphs = () => !!positionedEditor || pdfiumEditing;
  const syncEditorSelection = () => (pdfiumEditing ? syncPdfiumSelection() : syncPositionedSelection());
  const positionedPointerOffset = (event) => {
    if (pdfiumEditing) return pdfiumPreviewRef.current?.offsetAtClient(event.clientX, event.clientY) ?? null;
    const svg = event.currentTarget.parentElement?.querySelector(':scope > .oo-pdf-positioned-text');
    if (!svg || !positionedEditor) return null;
    return positionedEditor.offsetAt(event.clientX - svg.getBoundingClientRect().left);
  };
  const { down: positionedPointerDown, move: positionedPointerMove, up: positionedPointerUp } = drawnTextPointer({
    active: editorPaintsGlyphs, offsetOf: positionedPointerOffset, sync: syncEditorSelection,
    refs: { click: positionedClickRef, drag: positionedDragRef },
  });
  // ---- PDFium draws the line while it is edited (PDF-F1, the default; `?textEditRenderer=dom` turns it off) ---------
  // The worker runs the text commit's own writer on a private page and draws the rectangle around the line into
  // overlays over the tiles (pdf-editor/text/pdfium-text-edit-preview.js); the textarea stays transparent on top for
  // input, IME and selection; caret and selection come from the writer's layout. No React state changes per key:
  // the request leaves from the input handler, the picture and the caret are drawn outside React.
  const pdfiumCanvasRef = useRef(null);
  const pdfiumCaretRef = useRef(null);
  const pdfiumPreviewRef = useRef(null);
  // PDF-A15 step 2b: the frame a draft with a paragraph commits as (set below, next to finishEdit).
  const pdfiumFrameFieldsRef = useRef(null);
  // A Form-local line or a previous font retry can require the frame writer even for one line.
  const pdfiumFrameRequiredRef = useRef(false);
  const pdfiumCurrentRef = useRef(current);
  pdfiumCurrentRef.current = current;
  const pdfiumZoomRef = useRef(zoom);
  pdfiumZoomRef.current = zoom;
  // The last picture stays after the commit until the committed page has painted (no flash of the old line).
  const [pdfiumHoldText, setPdfiumHoldText] = useState(null);
  // The width of the line in PDFium's picture, for the frame around that picture until the commit is on the page: the width
  // measured in the browser's font stood ~10 px beside the line for as long as the commit took (5 s on a dense plan).
  const pdfiumWidthRef = useRef(null);
  const [, setPdfiumWidthSeen] = useState(0);
  // PDF-F6: the commit hand-off. The editor's last picture (PDFium's, or the DOM draft) stays until the page has
  // painted the commit's revision, also for a line committed before (a second edit); a rejected commit ends it at once.
  const commitHandoff = useCommitPaintHandoff(page.id);
  // The item's committed state when the hand-off began: a different one later means the commit has landed.
  const handoffLiveCommittedRef = useRef(null);
  // Only a commit keeps the picture: leaving without a change (Esc) gives the page back at once.
  const pdfiumCommitIssuedRef = useRef(false);
  const pdfiumRasters = () => {
    const sheet = pdfiumCanvasRef.current?.closest?.('.oo-pdf-sheet');
    return [...(sheet?.querySelectorAll?.('canvas[data-render-scale]') || [])].filter(node => node.width > 0 &&
      node.style.visibility !== 'hidden' && !node.classList.contains('is-stage') && !node.classList.contains('is-retained'));
  };
  // The rasters' exact scale (`data-render-scale` is rounded to 3 decimals): the worker derives the full-page pixel
  // size from it exactly as a tile render does.
  const pdfiumScale = () => {
    const shown = pdfiumRasters().map(node => Number(node.dataset.renderScale)).filter(value => value > 0);
    const size = pageDimensions(page);
    const candidates = [pageTileRenderScale(pdfiumZoomRef.current),
      pageCanvasRenderScale(size.width, size.height, pdfiumZoomRef.current)];
    const wanted = shown.length ? Math.max(...shown) : candidates[0];
    return candidates.find(candidate => Math.abs(candidate - wanted) < 0.0005) ?? wanted;
  };
  const syncPdfiumSelection = () => {
    const node = textareaRef.current;
    if (node && pdfiumPreviewRef.current) pdfiumPreviewRef.current.select(node.selectionStart, node.selectionEnd);
  };
  useEffect(() => {
    if (!previewActive) return undefined;
    const seed = editBaselineRef.current || current;
    pdfiumFrameRequiredRef.current = false;
    setPdfiumHoldText(null);
    pdfiumPreviewRef.current?.clear();
    // A key, a typed letter or a click in the field before PDFium's first picture is the user's caret: the first
    // picture must not move it back to the double-click point (End, then typing, replaced the word, PDF-F44).
    let userActed = retrying;
    // The transparent input scrolls in the substitute font. Only follow a user edit or
    // caret move, never an unsolicited paint after a pan, zoom or initial focus.
    let followCaret = false;
    const revealCaret = () => {
      const node = textareaRef.current;
      if (!followCaret || !node || document.activeElement !== node || node.value !== preview.lastText) return;
      followCaret = false;
      const viewport = node.closest('.oo-pdf-viewport');
      const layer = pdfiumCaretRef.current;
      if (!viewport || !layer) return;
      const view = viewport.getBoundingClientRect();
      const range = node.selectionStart !== node.selectionEnd;
      // The grip boxes already include their full 44 px hit circles. A keyboard
      // selection should leave both reachable, or its moving end on a long line.
      const inset = range ? 1 : 16;
      const left = Math.max(view.left, window.visualViewport?.offsetLeft || 0) + inset;
      const right = Math.min(view.right, window.visualViewport
        ? window.visualViewport.offsetLeft + window.visualViewport.width : window.innerWidth) - inset;
      let box;
      if (range) {
        const start = layer.querySelector('[data-selection-end="start"]')?.getBoundingClientRect();
        const end = layer.querySelector('[data-selection-end="end"]')?.getBoundingClientRect();
        if (!start || !end) return;
        const both = { left: Math.min(start.left, end.left), right: Math.max(start.right, end.right) };
        box = both.right - both.left <= right - left ? both : node.selectionDirection === 'backward' ? start : end;
      } else {
        box = layer.querySelector('.oo-pdf-positioned-caret')?.getBoundingClientRect();
        if (!box) return;
      }
      if (box.right > right) viewport.scrollLeft += Math.ceil(box.right - right);
      else if (box.left < left) viewport.scrollLeft -= Math.ceil(left - box.left);
    };
    let latestRender = null;
    const keepWidth = (result, text) => {
      const single = !seed.textBlock && Math.abs(textDisplayAngleRadians(seed)) < 1e-6 && !/[\r\n]/u.test(text) && !/\s$/u.test(text);
      const width = Number(result.inkRight) - Number(seed.x);
      pdfiumWidthRef.current = single && width > 0 ? { text, width } : null;
    };
    const preview = createPdfiumTextEditPreview({
      editId: `${itemId}:${Date.now()}`,
      // A frame draft is the commit's command for the line as it is now (a style change while open landed on it).
      request: async payload => {
        if (payload.op === 'render') latestRender = payload;
        const result = await onTextEditPreview(payload.frameEdit ? pdfiumCurrentRef.current : seed, payload);
        // The worker can know about a shaped binding before the UI does. Retry with the commit's frame command.
        // The overlay canvases were transferred with the first request.
        if (result?.supported === false && ['form-local-text', 'text-frame'].includes(result.reason) && payload.op === 'render' &&
            !payload.frameEdit) {
          // A key can already be in flight when the opening reply arrives. Only the newest
          // draft of this edit may retry, otherwise the older reply consumes the key's retry.
          if (payload !== latestRender || pdfiumPreviewRef.current !== preview) return { superseded: true };
          pdfiumFrameRequiredRef.current = true;
          const fields = pdfiumFrameFieldsRef.current?.(payload.text);
          const { surfaces: _surfaces, ...rest } = payload;
          if (fields) return onTextEditPreview(pdfiumCurrentRef.current, { ...rest, ...fields });
        }
        return result;
      },
      layer: pdfiumCanvasRef.current,
      caretLayer: pdfiumCaretRef.current,
      touchField: isCoarsePdfPointer() ? textareaRef.current : null,
      rasters: pdfiumRasters,
      anchor: () => textareaRef.current?.parentElement,
      scale: pdfiumScale,
      zoom: () => pdfiumZoomRef.current,
      caretColor: currentColor,
      // Diagnostics: localStorage `oo-pdf-text-edit-offscreen` = `off` keeps the drawing on the main thread.
      ...(pdfiumOffscreenDisabled() ? { offscreen: false } : {}),
      onUnsupported: reason => setPdfiumFallback(reason === 'slow' ? 'slow' : 'unsupported'),
      onCaretKnown: known => setPdfiumCaretUnknown(!known),
      // The last key's picture, still on its way at the commit, did not come: the DOM draft holds instead.
      onClosedMiss: () => { preview.clear(); setPdfiumHoldText(null); },
      onClosedPicture: result => { keepWidth(result, result.text); setPdfiumWidthSeen(count => count + 1); },
      draftFields: text => pdfiumFrameFieldsRef.current?.(text) || null,
      // The frame follows PDFium's picture of the line, not the substitute font of the invisible field (PDF-F35).
      onPainted: result => {
        // A late picture of the longer draft must not widen a shortened line.
        const editor = textareaRef.current;
        if (editor && editor.value === preview.lastText) {
          if (retrying) setPdfiumFallback(value => value === 'retry' ? 'settled' : value);
          keepWidth(result, editor.value);
          const glyph = seed.lineGlyphBox || sourceInk;
          const single = !glyph?.followsFrame && (glyph || !seed.textBlock) && Math.abs(textDisplayAngleRadians(seed)) < 1e-6 &&
            !/[\r\n]/u.test(editor.value) && !/\s$/u.test(editor.value);
          // Keep the editor at its baseline origin. Its right inset bridges the field and the outline.
          const inset = glyph ? glyph.forW - glyph.x - glyph.w : 0;
          const width = single && Number.isFinite(result.inkRight)
            ? (result.inkRight - seed.x + inset) * pdfiumZoomRef.current : 0;
          // For a shaped line the last caret is the last character's right ink edge. Keep its distance
          // from the field's edge, just as the frame does at rest.
          const caretInset = single && (result.route === 'substitute' || result.route === 'frame')
            ? inset * pdfiumZoomRef.current : null;
          window.dispatchEvent(new CustomEvent('fernwork:text-edit-extent', { detail: {
            editor, right: preview.endClientX(), width, caretInset,
          } }));
        }
        if (followCaret) { syncPdfiumSelection(); revealCaret(); }
      },
      onFirstPaint: () => {
        // The double click that opened the editor puts the caret where PDFium drew the glyph.
        const node = textareaRef.current;
        // The whole text marked meanwhile without a key (Bold in the bar, a phone's Select all) stays marked: the double
        // click marks one word.
        const allMarked = !!node?.value && node.selectionStart === 0 && node.selectionEnd === node.value.length;
        const point = userActed || allMarked ? null : positionedCaretPointRef.current;
        positionedCaretPointRef.current = null;
        const offset = point && node ? preview.offsetAtClient(point.x, point.y) : null;
        if (offset != null) {
          // The double click that opened the editor selects the word under it, as in every text field (PDF-F44).
          const [wordStart, wordEnd] = wordRangeAt(node.value, offset);
          try { node.setSelectionRange(wordStart, wordEnd); } catch {}
        }
        syncPdfiumSelection();
      },
      log: entry => (window.__fernworkTextEditPreviewLog ||= []).push(entry),
    });
    pdfiumPreviewRef.current = preview;
    pdfiumCommitIssuedRef.current = false;
    const onSelection = () => { if (document.activeElement === textareaRef.current) syncPdfiumSelection(); };
    // A textarea reports caret moves on itself (Chrome) or on the document (other engines).
    const field = textareaRef.current;
    // IME: the composed text is in the field's value (PDFium draws it like typed text); the range is underlined on
    // PDFium's glyphs. It starts where the selection was (a selection is replaced by the composition).
    let compositionStart = null;
    // While composing, the field is hidden altogether: Chrome paints the composition's own background (yellow on
    // Linux) even on transparent text.
    const onCompositionStart = () => {
      compositionStart = field ? Math.min(field.selectionStart, field.selectionEnd) : 0;
      if (field) field.dataset.composing = 'true';
    };
    const onCompositionUpdate = (event) => {
      if (compositionStart == null) onCompositionStart();
      preview.compose({ start: compositionStart, end: compositionStart + String(event.data || '').length });
    };
    const onCompositionEnd = () => {
      compositionStart = null;
      if (field) delete field.dataset.composing;
      preview.compose(null);
      syncPdfiumSelection();
    };
    const onUserAct = event => {
      userActed = true;
      if (event.type === 'pointerdown') followCaret = false;
      else if (event.type === 'beforeinput' || /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End)$/.test(event.key)) {
        followCaret = !!field?.closest('.is-phone-layout');
      }
    };
    const afterKey = () => { syncPdfiumSelection(); revealCaret(); };
    document.addEventListener('selectionchange', onSelection);
    field?.addEventListener('selectionchange', syncPdfiumSelection);
    field?.addEventListener('keyup', afterKey);
    for (const type of ['keydown', 'beforeinput', 'pointerdown']) field?.addEventListener(type, onUserAct);
    field?.addEventListener('compositionstart', onCompositionStart);
    field?.addEventListener('compositionupdate', onCompositionUpdate);
    field?.addEventListener('compositionend', onCompositionEnd);
    preview.update(textareaRef.current?.value ?? draft);
    return () => {
      document.removeEventListener('selectionchange', onSelection);
      field?.removeEventListener('selectionchange', syncPdfiumSelection);
      field?.removeEventListener('keyup', afterKey);
      for (const type of ['keydown', 'beforeinput', 'pointerdown']) field?.removeEventListener(type, onUserAct);
      field?.removeEventListener('compositionstart', onCompositionStart);
      field?.removeEventListener('compositionupdate', onCompositionUpdate);
      field?.removeEventListener('compositionend', onCompositionEnd);
      if (field) delete field.dataset.composing;
      preview.close();
      const committed = pdfiumCommitIssuedRef.current;
      pdfiumCommitIssuedRef.current = false;
      // On a dense page the first picture can still be on its way when the line is let go. It is the one the commit writes and
      // comes long before the commit is done (0.4 s instead of 6 s on a map of 85,000 objects): the page keeps the old line
      // until then, instead of the browser's text in another font and place.
      if (committed && preview.supported && (preview.pendingText != null || preview.painted && preview.lastText != null)) {
        setPdfiumHoldText(preview.pendingText ?? preview.lastText);
      } else preview.clear();
    };
  }, [previewActive]);
  // A zoom renders other tiles: the next picture goes into overlays over those. A held picture (after the commit) is
  // cut for the old tiles and goes; the tiles of the new zoom are rendered from the committed page.
  useEffect(() => {
    if (pdfiumEditing) pdfiumPreviewRef.current?.refit(textareaRef.current?.value ?? draft);
    else if (pdfiumHoldText != null) { pdfiumPreviewRef.current?.clear(); setPdfiumHoldText(null); }
  }, [zoom]);
  useEffect(() => { if (pdfiumEditing) syncPdfiumSelection(); }, [pdfiumEditing, draft]);
  const { pdfiumHold } = textItemHoldMode({ pdfiumEditing, pdfiumHoldText, currentText, commitHandoff, edit, current });
  useEffect(() => {
    if (pdfiumHoldText != null && !pdfiumHold && !editing) {
      pdfiumPreviewRef.current?.clear();
      setPdfiumHoldText(null);
    }
  }, [pdfiumHold, editing, pdfiumHoldText]);
  // ---- Style changes: PDFium draws the new look (Rückmeldung 2026-11-12, das Bild springt beim Umstellen auf fett oder kursiv) ----
  // A change of how a committed line looks (B, I, U, S, font, size, colour from Properties, the mini toolbar or
  // Ctrl+B/I/U, and its Undo/Redo) is never drawn by the browser. Until the commit lands the page keeps its tiles (the
  // old line); then the worker draws the rectangle around the old and the new line from the committed page into
  // overlays over those tiles (`showCommitted`, the tile pixel for pixel), held until the tiles of the new revision
  // have painted (PDF-F6). The DOM draft in the substitute font it replaces changed glyph form, width and position on
  // the way and overlapped the new tile once. With `?textEditRenderer=dom`, or without a live page, the draft stays.
  // The committed line last on screen; none while (and right after) the line was edited in place.
  const lastLookRef = useRef(null);
  const lastLook = lastLookRef.current;
  const lookFields = { look: editing ? null : textLookOf(current, currentColor), text: currentText, x: Number(current.x),
    y: Number(current.y), w: Number(current.w), h: Number(current.h) };
  // The same line in another look: same text, the box where it was (a promotion to a rich frame moves it a little).
  const restyled = (before, after) => !!before && before.text === after.text &&
    Math.abs(before.x - after.x) < Math.max(2, before.h) && Math.abs(before.y - after.y) < Math.max(2, before.h) &&
    textLooksDiffer(before.look, after.look);
  // A face chosen in the font list is no exception: PDFium drew its hover preview (text/font-hover-preview.js), which
  // the page holds over the tiles until the commit has painted.
  const { committedLook, styleDraftCandidate } = textItemStyleDraftMode({
    editing, edit, current, dragAppearance, onTextEditPreview, restyled, lastLook, lookFields,
  });
  const { styleDraft } = textItemStyleDraft({ styleDraftCandidate, pageSurfaceRuntime, page });
  const lookHandoff = useCommitPaintHandoff(page.id);
  // Set while the committed picture's layer is mounted.
  const [lookHold, setLookHold] = useState(null);
  const lookLayerRef = useRef(null);
  const lookPreviewRef = useRef(null);
  // Every box the held picture covers: the old line, the draft's, the landed one.
  const lookBoxesRef = useRef([]);
  const lookBoxes = (...looks) => looks.map(({ x, y, w, h }) => ({ x, y, w, h }));
  const endLook = () => {
    lookPreviewRef.current?.clear();
    lookPreviewRef.current = null;
    lookBoxesRef.current = [];
    setLookHold(null);
  };
  // Asks for the picture of the committed page (again, over the same overlays, when the line lands in another box
  // than its draft had) and holds it until the page has painted that revision.
  const sendLook = () => {
    const preview = lookPreviewRef.current;
    const runtime = pageSurfaceRuntime(page.id);
    const revision = Number(runtime?.engine?.revision);
    if (!preview || !runtime?.releaseHandoff || !Number.isSafeInteger(revision)) { endLook(); return; }
    // Text a little outside its box (an underline, an italic overhang) is in the rectangle too.
    const pad = Math.max(1, Number(current.fontSize || 12) * 0.35);
    preview.showCommitted({ revision, pageIndex: page.sourceIndex,
      rects: lookBoxesRef.current.map(box => ({ x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad })) });
    if (!lookHandoff.track(Promise.resolve(true))) endLook();
  };
  const askLook = boxes => {
    lookBoxesRef.current = [...lookBoxesRef.current, ...boxes];
    if (lookPreviewRef.current) sendLook();
    else setLookHold(hold => hold || { id: uid() });
  };
  useLayoutEffect(() => {
    if (editing) { lastLookRef.current = null; return; }
    if (!committedLook) return;
    const previous = lastLookRef.current;
    lastLookRef.current = lookFields;
    if (restyled(previous, lookFields) && typeof onTextEditPreview === 'function') askLook(lookBoxes(previous, lookFields));
  });
  // The commit answered (the model lands later): the picture of the committed page, around the old and the draft box.
  // A draft's box may still be the old one (a frame that grows with its text gets its width from the commit): room for
  // the new size and a wider face.
  const styleDraftBoxesRef = useRef(null);
  styleDraftBoxesRef.current = styleDraft ? (() => {
    const size = look => Math.max(0, ...look.look.map(run => run[3]));
    const ratio = Math.max(1, size(lookFields) / (size(lastLook) || size(lookFields) || 1)) * 1.2;
    return [...lookBoxes(lastLook, lookFields), { x: Math.min(lastLook.x, lookFields.x), y: Math.min(lastLook.y, lookFields.y),
      w: Math.max(lastLook.w, lookFields.w) * ratio, h: Math.max(lastLook.h, lookFields.h) * ratio }];
  })() : null;
  useEffect(() => {
    if (!styleDraft) return undefined;
    const onCommitted = event => {
      const boxes = styleDraftBoxesRef.current;
      if (!boxes || event.detail?.runtime !== pageSurfaceRuntime(page.id) || !event.detail.pageIds.includes(page.id)) return;
      askLook(boxes);
    };
    window.addEventListener('fernwork:pdf-committed', onCommitted);
    return () => window.removeEventListener('fernwork:pdf-committed', onCommitted);
  }, [styleDraft]);
  // The layer is mounted: the overlays go over the tiles near the boxes.
  useLayoutEffect(() => {
    const layer = lookLayerRef.current;
    if (!lookHold || !layer || lookPreviewRef.current) return;
    const rasters = () => [...(layer.closest('.oo-pdf-sheet')?.querySelectorAll('canvas[data-render-scale]') || [])]
      .filter(node => node.width > 0 && node.style.visibility !== 'hidden' && !node.classList.contains('is-stage') &&
        !node.classList.contains('is-retained'));
    const shownScale = () => {
      const shown = rasters().map(node => Number(node.dataset.renderScale)).filter(value => value > 0);
      return shown.length ? Math.max(...shown) : pageTileRenderScale(pdfiumZoomRef.current);
    };
    const near = () => {
      const origin = layer.getBoundingClientRect();
      const z = pdfiumZoomRef.current;
      const boxes = lookBoxesRef.current;
      const left = Math.min(...boxes.map(box => box.x)) * z + origin.left;
      const top = Math.min(...boxes.map(box => box.y)) * z + origin.top;
      const right = Math.max(...boxes.map(box => box.x + box.w)) * z + origin.left;
      const bottom = Math.max(...boxes.map(box => box.y + box.h)) * z + origin.top;
      return { getBoundingClientRect: () => ({ left, top, right, bottom }) };
    };
    lookPreviewRef.current = createPdfiumTextEditPreview({
      editId: `look:${itemId}:${lookHold.id}`,
      request: payload => onTextEditPreview(current, payload),
      layer,
      rasters,
      anchor: near,
      reach: 64,
      scale: shownScale,
      zoom: () => pdfiumZoomRef.current,
      ...(pdfiumOffscreenDisabled() ? { offscreen: false } : {}),
      // One picture per commit, not a key per draft: a dense page may take longer than a key may.
      slowKeyMs: Infinity,
      // A page PDFium cannot draw this way (a turned page): the tiles bring the new line, as without the hold. A
      // picture already drawn stays until its revision has painted (a newer commit in between answers unsupported).
      onUnsupported: () => { if (!lookPreviewRef.current?.painted) lookHandoff.track(null); },
      log: entry => (window.__fernworkTextEditPreviewLog ||= []).push({ ...entry, look: true }),
    });
    sendLook();
  }, [lookHold]);
  // The hold ended (the tiles of the revision painted, a newer commit, a zoom): the tiles show the line.
  const lookHeldSeenRef = useRef(false);
  const lookHandoffHeldRef = useRef(false);
  lookHandoffHeldRef.current = lookHandoff.held;
  useEffect(() => {
    if (lookHandoff.held) { lookHeldSeenRef.current = true; return; }
    if (!lookHeldSeenRef.current) return;
    lookHeldSeenRef.current = false;
    // Two more frames: the retained tile of the old revision can still be on screen in the frame the hold ends.
    const preview = lookPreviewRef.current;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (lookPreviewRef.current === preview && !lookHandoffHeldRef.current) endLook();
    }));
  }, [lookHandoff.held]);
  // A zoom renders other tiles: the held picture is cut for the old ones.
  useEffect(() => { if (lookPreviewRef.current) lookHandoff.track(null); }, [zoom]);
  useEffect(() => () => lookPreviewRef.current?.clear(), []);
  // ---- end of style changes ------------------------------------------------------------------------------------------
  // PDF-A15 step 1: once the commit answered, PDFium's picture of the committed page replaces the draft (finishEdit,
  // PdfCommittedPictureLayer). From its first frame on, the draft stays away until the model has the commit and the
  // draft's own hand-off is over (the picture's revision may paint before a later one the draft waits for, GHT).
  const pictureCoveredRef = useRef(false);
  const [, setPictureCovered] = useState(0);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  if (editing || (current.liveCommitted && !commitHandoff.held)) pictureCoveredRef.current = false;
  const { domCommitHandoff, committedPictureShown, domDraftVisible } = textItemDraftMode({
    commitHandoff, editing, pdfiumHold, pictureCoveredRef, edit, styleDraft, nativeDragPreview, current, previewBacked,
  });
  const domDraftShownRef = useRef(false);
  const liveCommittedRef = useRef(current.liveCommitted);
  useLayoutEffect(() => {
    const landed = !liveCommittedRef.current && !!current.liveCommitted;
    liveCommittedRef.current = current.liveCommitted;
    // A first commit landed while the draft was on screen: keep that picture until the page painted it (before the
    // browser paints the frame in which the draft would have gone).
    if (landed && domDraftShownRef.current && !commitHandoff.held) {
      handoffLiveCommittedRef.current = null;
      commitHandoff.track(Promise.resolve(true));
    }
    domDraftShownRef.current = domDraftVisible;
  });
  // A font, size or colour change made while the editor is open (mini toolbar, Properties, Ctrl+B/I/U on characters,
  // which make the line a rich frame): the preview goes on with the commit's whole command, the style included
  // (PDF-A15 step 2b, the frame route), and draws the line again at once.
  // A field filled in later (a sampled colour) is not a change; a field that had a value and now has another is.
  const pdfiumStyle = [current.fontFamily, current.fontKey, current.fontSize, current.fontWeight, current.fontStyle,
    current.color, current.fontResourceHash, current.richTextDocument ? 'rich' : ''].map(value => String(value ?? ''));
  const pdfiumStyleKey = pdfiumStyle.join('|');
  const pdfiumStyleSeedRef = useRef(null);
  const pdfiumStyledRef = useRef(false);
  useEffect(() => {
    if (!pdfiumEditing) { pdfiumStyleSeedRef.current = null; pdfiumStyledRef.current = false; return; }
    const seed = pdfiumStyleSeedRef.current;
    if (!seed) { pdfiumStyleSeedRef.current = pdfiumStyle; return; }
    if (pdfiumStyle.some((value, index) => (seed[index] || index === 7) && value !== seed[index])) {
      pdfiumStyledRef.current = true;
      pdfiumPreviewRef.current?.update(textareaRef.current?.value ?? draft);
    }
  }, [pdfiumEditing, pdfiumStyleKey]);
  // ---- end of the PDFium-drawn editor ---------------------------------------------------------------------------------
  useEffect(() => { if (!editing) setOverflowChoice(''); }, [editing]);
  const overflowWarning = editing && overflowChoice !== 'keep'
    ? textLineOverflowWarning(page, current, draft, sourceText, onReadNeighbourObjects)
    : null;

  // The rich-text document's style wins over the source run's flat fields (see uniformRichTextStyle).
  const richStyle = uniformRichTextStyle(current);
  // Umbau U4a1: at rest and while moving, a line turned into a frame (Underline, a style, typing) shows the box of its
  // glyphs, as before; editing and the DOM draft keep the frame they draw in.
  // u4a1-review-leftovers (Florian: a jump is a blocker): a grip resize draws the glyph box carried with the frame
  // (text-item-drag `outlineRect`), so the frame neither jumps when the grip is pressed nor when it is let go.
  const inkPieceItem = Array.isArray(item?.inkPieces) && item.inkPieces.length > 0;
  const resizeOutline = dragRef.current?.handle ? dragRef.current.outlineRect : null;
  const pictureWidth = pdfiumHold && pdfiumWidthRef.current?.text === currentText ? pdfiumWidthRef.current.width : 0;
  const outlineGeometry = pictureWidth ? { ...displayedDragGeometry, w: pictureWidth }
    : inkPieceItem ? displayedDragGeometry
    : resizeOutline ? resizeOutline(displayedDragGeometry)
      : !editing && !dragRef.current?.handle && !domDraftVisible
        ? textOutlineRect(displayedDragGeometry, current.lineGlyphBox, textDisplayAngleRadians(current))
        : displayedDragGeometry;
  // ... and the editor and the DOM draft keep their box (the field and its caret draw in it) but draw the frame and its
  // handles at the glyphs' distances from it (theme: has-glyph-frame, --oo-pdf-glyph-*); typing moves the right edge.
  const insetGlyph = (editing || domDraftVisible) && current.lineGlyphBox
    ? glyphBoxFollowingFrame(current.lineGlyphBox, displayedDragGeometry)
    : sourceInk;
  const editGlyphRect = !inkPieceItem && insetGlyph
    ? textOutlineRect(displayedDragGeometry, insetGlyph, textDisplayAngleRadians(current))
    : displayedDragGeometry;
  const editGlyphInsets = editGlyphRect !== displayedDragGeometry ? {
    '--oo-pdf-glyph-top': `${+((editGlyphRect.y - displayedDragGeometry.y) * zoom).toFixed(2)}px`,
    '--oo-pdf-glyph-left': `${+((editGlyphRect.x - displayedDragGeometry.x) * zoom).toFixed(2)}px`,
    '--oo-pdf-glyph-bottom': `${+((displayedDragGeometry.y + displayedDragGeometry.h - editGlyphRect.y - editGlyphRect.h) * zoom).toFixed(2)}px`,
    '--oo-pdf-glyph-right': `${+((displayedDragGeometry.x + displayedDragGeometry.w - editGlyphRect.x - editGlyphRect.w) * zoom).toFixed(2)}px`,
  } : null;
  // selection-frame-through-neighbour-lines: the selected upright line's frame (1.5 px, 4 px outside the glyphs) stays in
  // the room to the text above and below (0.5 px clear of it), so a tight paragraph's neighbours are not struck through;
  // the corner handles follow the frame (theme: is-tight-frame, --oo-pdf-text-frame-gap-y).
  const frameRoom = selected && Math.abs(textDisplayAngleRadians(current)) < 0.01
    ? textFrameNeighbourRoom(page, editGlyphInsets ? editGlyphRect : outlineGeometry, onReadNeighbourObjects, current.liveStableId || current.stableId)
    : null;
  const roomGapY = frameRoom ? Math.max(0, Math.min(4, Math.min(frameRoom.top, frameRoom.bottom) * zoom - 2)) : 4;
  // selection-frame-tight-line-reads-as-underline (Rückmeldung 2026-11-30): a line closer than 9 pt to the text above or
  // below shows a light tint with its left and right edges and handles instead of a full frame (a top or bottom edge in a
  // 2-3 px gap reads as an underline). Decided in document points, so zooming never switches it.
  // The handles keep the same gap to neighbouring lines while writing.
  const roomTint = Boolean(frameRoom) && (frameRoom.covers === true || Math.min(frameRoom.top, frameRoom.bottom) < TIGHT_LINE_ROOM_PT);
  // u4a1-review-leftovers (Florian: a jump is a blocker): while a grip is held the frame keeps the gap and tint it had at
  // the press. The page re-renders the line at some of the pointer's steps only, and a frame pulled over a neighbour line
  // took that line's room from one of them: the handles moved in by 1.8 px while held and back out at the release.
  const holdingGrip = Boolean(dragRef.current?.handle);
  if (!holdingGrip) restFrameLookRef.current = { gapY: roomGapY, tint: roomTint };
  const frameGapY = holdingGrip && restFrameLookRef.current ? restFrameLookRef.current.gapY : roomGapY;
  const tintFrame = holdingGrip && restFrameLookRef.current ? restFrameLookRef.current.tint : roomTint;
  // Rückmeldung 2026-12-01 (toenung): the tint follows the ground under the line, not the theme. The ground beside the
  // line is sampled from the page picture once per selection (the shell's cached readback), in render, so the first
  // painted frame already has the right tint; a dark ground takes a light tint (theme: is-tint-dark-ground).
  const tintSampleKey = selected && tintFrame && !editing ? `${itemId}:${zoom}` : '';
  const tintOnDarkGround = useMemo(
    () => Boolean(tintSampleKey) && tintGroundIsDark(onSampleTextAppearance?.(item)?.sourceBackground),
    // Once per selected tinted line (and zoom), not per render: the key alone decides.
    [tintSampleKey],
  );
  const style = {
    ...(frameGapY < 4 ? { '--oo-pdf-text-frame-gap-y': `${+frameGapY.toFixed(2)}px` } : {}),
    ...(editGlyphInsets || {}),
    left: outlineGeometry.x * zoom,
    top: outlineGeometry.y * zoom,
    width: Math.max(8, outlineGeometry.w * zoom),
    height: Math.max(8, outlineGeometry.h * zoom),
    ...pageRoomStyle({ left: outlineGeometry.x * zoom, top: outlineGeometry.y * zoom,
      width: Math.max(8, outlineGeometry.w * zoom), height: Math.max(8, outlineGeometry.h * zoom) }, page, zoom),
    // The PDF's own size, also for small print (a minimum made 5 pt table text jump while editing).
    fontSize: Math.max(1, current.fontSize * zoom),
    fontFamily: richStyle ? `${richStyle.family}, ${fontFamilyForText(current)}` : fontFamilyForText(current),
    ...(() => {
      const spacing = richStyle ? null : previewLetterSpacing(current, fontFamilyForText(current), zoom);
      return spacing != null ? { letterSpacing: `${spacing * zoom}px` } : {};
    })(),
    fontWeight: richStyle?.weight || current.fontWeight || '400',
    fontStyle: richStyle?.style || current.fontStyle || 'normal',
    color: currentColor,
    zIndex,
    // On release, before the native commit lands, keep the rotation the drag
    // handle applied so the text does not flash back to its original angle.
    ...(Number(current.pendingRotationDegrees) && !editing
      ? { transform: `rotate(${Number(current.pendingRotationDegrees)}deg)`, transformOrigin: 'center center' }
      : {}),
  };
  const textAngle = textDisplayAngleRadians(current);
  const hasOrientedHit = !editing && Math.abs(textAngle) >= 0.01;
  // Rotated text edits in place, without a frame or source cover on its page-aligned AABB.
  const orientedEditing = editing && Math.abs(textAngle) >= 0.01;
  const overflowHitQuad = !editing ? textFrameOverflowHitQuad(page, item, current) : null;
  // U1c: a PDFium line whose ink lies in pieces (a label over two table cells) is clicked on its pieces, not on the
  // empty run between them (model/text-items-from-inspection.js inkPieces); selected, the whole box takes the drag.
  const inkPieces = !editing && !selected && !hasOrientedHit && !overflowHitQuad && Array.isArray(item?.inkPieces) &&
    ['w', 'h'].every(key => Math.abs(Number(item[key]) - Number(current[key])) <= 0.5)
    ? item.inkPieces : null;
  const previewFamily = uploadedPreviewFamilies?.get?.(current.fontResourceHash || current.fontResourceHashes?.[0]) ||
    (current.embeddedFontFamily ? uploadedPreviewFamilies?.get?.(`source:${current.embeddedFontFamily}`) : undefined);
  const previewStatus = editing ? uploadedFontPreviewStatus(current, uploadedPreviewStatuses, uploadedPreviewFamilies) : '';
  const orientedEditStyle = orientedTextContentStyle(previewFamily ? { ...current, fontFamily: previewFamily } : current, zoom);
  const editStyle = richStyle && orientedEditStyle
    ? { ...orientedEditStyle, fontFamily: `${richStyle.family}, ${orientedEditStyle.fontFamily || fontFamilyForText(current)}`,
      fontWeight: richStyle.weight, fontStyle: richStyle.style, letterSpacing: undefined }
    : orientedEditStyle;
  const sourceStyle = {
    left: sourceCoverX * zoom,
    top: sourceCoverY * zoom,
    width: Math.max(1, sourceCoverW * zoom),
    height: Math.max(1, sourceCoverH * zoom),
    zIndex,
  };
  const sourceCoverStyle = sourceBackground
    ? { ...sourceStyle, background: sourceCoverDataUrl ? 'transparent' : sourceBackground }
    : sourceStyle;
  const snapshotStyle = preservePreview
    ? {
        left: snapshotOffsetX * zoom,
        top: snapshotOffsetY * zoom,
        width: Math.max(1, snapshotW * zoom),
        height: Math.max(1, snapshotH * zoom),
      }
    : undefined;
  const nativeRasterPreviewStyle = nativeRasterDragPreview ? {
    left: (dragAppearance.nativeTextFrameReflowPreview ? sourceCoverX : current.x + snapshotOffsetX) * zoom,
    top: (dragAppearance.nativeTextFrameReflowPreview ? sourceCoverY : current.y + snapshotOffsetY) * zoom,
    width: Math.max(1, snapshotW * zoom),
    height: Math.max(1, snapshotH * zoom),
    zIndex,
  } : undefined;
  const positionNativeRasterPreview = (next = current, layoutZoom = zoom) => {
    const node = nativeRasterPreviewRef.current;
    if (!node || !nativeRasterDragPreview) return;
    // Completed reflow tiles are already positioned on the page. Never drag
    // an older response to the newer pointer position while the queue catches up.
    node.style.left = `${(dragAppearance.nativeTextFrameReflowPreview ? sourceCoverX : Number(next.x) + snapshotOffsetX) * layoutZoom}px`;
    node.style.top = `${(dragAppearance.nativeTextFrameReflowPreview ? sourceCoverY : Number(next.y) + snapshotOffsetY) * layoutZoom}px`;
  };
  const textEditBase = (patch = {}, options = {}) => {
    const transient = patch.transient === true;
    const visiblePatch = { ...patch };
    delete visiblePatch.transient;
    const appearance = options.appearance || sampledAppearance || onSampleTextAppearance?.(item) || {};
    const nextText = patch.text ?? current.text ?? item.str;
    const preserveSource = preserveSourceTextPreview(current, patch, nextText, sourceText, options.preserveSourceAppearance);
    const nextSourceRect = transient
      ? {
          x: current.targetSourceX ?? current.sourceX ?? current.x,
          y: current.targetSourceY ?? current.sourceY ?? current.y,
          w: current.targetSourceW ?? current.sourceW ?? current.w,
          h: current.targetSourceH ?? current.sourceH ?? current.h,
        }
      : textTargetSourceRectForPatch(page, current, visiblePatch);
    const nextSourceBaseline = transient
      ? {
          x: current.targetSourceBaselineX ?? current.sourceBaselineX,
          y: current.targetSourceBaselineY ?? current.sourceBaselineY,
        }
      : textTargetSourceBaselineForPatch(page, current, visiblePatch);
    return ({
      ...current,
      originalText: current.originalText ?? item.str,
      currentText: nextText,
      fontFamily: current.fontFamily || item.fontFamily,
      fontWeight: current.fontWeight || item.fontWeight || '',
      fontStyle: current.fontStyle || item.fontStyle || '',
      sourceFontName: current.sourceFontName || item.sourceFontName || '',
      embeddedFontFamily: current.embeddedFontFamily || item.embeddedFontFamily || '',
      pdfFontName: current.pdfFontName || item.pdfFontName || '',
      sourceBackground: current.sourceBackground || sourceBackground || appearance.sourceBackground || '',
      // Wave 20 (h): a colour nobody chose stays unknown (''). The drag's appearance is the outline placeholder without
      // a colour; '#111111' here was kept in doc.textEdits and the next style change wrote black into a blue line.
      // Umbau U2a: nor the pixel probe; it is for the display only.
      color: current.color || '',
      sourceCoverDataUrl: current.sourceCoverDataUrl || appearance.sourceCoverDataUrl || '',
      sourceCoverX: current.sourceCoverX ?? appearance.sourceCoverX,
      sourceCoverY: current.sourceCoverY ?? appearance.sourceCoverY,
      sourceCoverW: current.sourceCoverW ?? appearance.sourceCoverW,
      sourceCoverH: current.sourceCoverH ?? appearance.sourceCoverH,
      sourceCoverSourceX: current.sourceCoverSourceX ?? appearance.sourceCoverSourceX ?? sourceCoverSourceX,
      sourceCoverSourceY: current.sourceCoverSourceY ?? appearance.sourceCoverSourceY ?? sourceCoverSourceY,
      sourceCoverSourceW: current.sourceCoverSourceW ?? appearance.sourceCoverSourceW ?? sourceCoverSourceW,
      sourceCoverSourceH: current.sourceCoverSourceH ?? appearance.sourceCoverSourceH ?? sourceCoverSourceH,
      targetSourceX: nextSourceRect.x,
      targetSourceY: nextSourceRect.y,
      targetSourceW: nextSourceRect.w,
      targetSourceH: nextSourceRect.h,
      targetSourceBaselineX: nextSourceBaseline.x,
      targetSourceBaselineY: nextSourceBaseline.y,
      inlineSize: current.inlineSize,
      blockSize: current.blockSize,
      sourceInlineSize: current.sourceInlineSize,
      sourceBlockSize: current.sourceBlockSize,
      sampleSource: appearance.sampleSource || current.sampleSource || '',
      captureScale: appearance.captureScale || current.captureScale || 0,
      sampleZoom: appearance.sampleZoom || current.sampleZoom || 0,
      sampleRenderScale: appearance.sampleRenderScale || current.sampleRenderScale || 0,
      snapshotOffsetX: current.snapshotOffsetX ?? appearance.snapshotOffsetX,
      snapshotOffsetY: current.snapshotOffsetY ?? appearance.snapshotOffsetY,
      snapshotW: current.snapshotW ?? appearance.snapshotW,
      snapshotH: current.snapshotH ?? appearance.snapshotH,
      dataUrl: preserveSource ? (appearance.glyphDataUrl || current.dataUrl || onCapture?.(item) || '') : current.dataUrl,
      preserveSourceAppearance: preserveSource ? 'snapshot' : false,
      ...visiblePatch,
    });
  };
  const sourceCoverNode = sourceCoverDataUrl
    ? <img className="oo-pdf-text-cover" data-source-id={itemId} data-cover-kind="text-source" src={sourceCoverDataUrl} alt="" draggable="false" style={sourceCoverStyle} />
    : <div className="oo-pdf-text-cover" data-source-id={itemId} data-cover-kind="text-source" style={sourceCoverStyle} />;
  // Two fingers on the selected text turn it (its resize reflows the frame, so a pinch does not scale).
  useTwoFingerTarget(selected && !editing && !locked && !edit?.deleted, selectionItemKey({ type: 'text', sourceId: itemId }),
    (_scale, degrees) => (degrees ? onMove(itemId, { ...current, pendingRotationDegrees: degrees }, {
      commitGesture: true, gestureReason: 'text-rotate-handle', gestureKind: GestureKind.ROTATE,
      previousForCommit: clonePlain(current, {}),
    }) : null), { scales: false });
  const domDraftNode = preservePreview && !nativeRasterDragPreview
    ? <img className="oo-pdf-text-snapshot" src={previewDataUrl} alt="" draggable="false" style={snapshotStyle} />
    : edit && positionedPaintRef.current?.text === currentText && positionedPaintRef.current.zoom === zoom &&
        positionedPaintRef.current.x === displayedDragGeometry.x && positionedPaintRef.current.y === displayedDragGeometry.y
      ? <>
        {domCommitHandoff && <span className="oo-pdf-text-inline" aria-hidden="true" style={{ position: 'absolute', left: 0, top: 0,
          width: '100%', height: '100%', minWidth: 0, background: sourceBackground || 'color-mix(in srgb, var(--pdf-page) 82%, transparent)' }} />}
        <PositionedTextPaint editor={positionedPaintRef.current.editor} selection={null} color={currentColor}
          textLike={current} />
      </>
      : <span className="oo-pdf-text-inline" style={{ ...(editStyle || {}), color: currentColor,
        // After the DOM editor closed, the draft hides the line below as the editor's field did: a line committed
        // before is longer than the source's cover, and its old glyphs would show through the draft (PDF-F6).
        ...(domCommitHandoff ? { background: sourceBackground || 'color-mix(in srgb, var(--pdf-page) 82%, transparent)' } : {}) }}>
      {edit ? richTextDecorationPreview(current.richTextDocument, currentText) : ''}
    </span>;
  const frozenDomRef = useRef({ cover: null, draft: null, zoom });
  const frozenDom = frozenDomRef.current.zoom === zoom ? frozenDomRef.current : { cover: null, draft: null };
  const { coverDrawn, landedSinceHandoff, coverShown, domDraftHidden } = textItemCoverMode({
    dragAppearance, editing, edit, current, previewBacked, orientedEditing, nativeDragPreview, nativeRasterDragPreview,
    pdfiumEditing, pdfiumHold, styleDraft, domCommitHandoff, committedPictureShown, handoffLiveCommittedRef,
  });
  // The cover from before, in the line's layer of now: a selected line lies on top of all, and a cover kept from there lay
  // over the draft once the selection was gone and left only scraps of its letters.
  const domCoverElement = domCommitHandoff && frozenDom.cover
    ? cloneElement(frozenDom.cover, { style: { ...frozenDom.cover.props.style, zIndex } }) : sourceCoverNode;
  const domDraftElement = domCommitHandoff && landedSinceHandoff && frozenDom.draft ? frozenDom.draft : domDraftNode;
  useLayoutEffect(() => {
    const frozen = frozenDomRef.current;
    if (frozen.zoom !== zoom) Object.assign(frozen, { cover: null, draft: null, zoom });
    if (!domCommitHandoff && coverDrawn) frozen.cover = sourceCoverNode;
    if (domDraftVisible && !(domCommitHandoff && landedSinceHandoff)) frozen.draft = domDraftNode;
  });
  if (!shownHere) return null;

  const finishEdit = (nextText, keepOpen = false, describe = false) => {
    if (!keepOpen &&
      textCommitRef.current.value === nextText &&
      Date.now() - textCommitRef.current.at < 1_000
    ) return;
    if (!keepOpen) textCommitRef.current = { value: nextText, at: Date.now() };
    // Leaving the editor without typing changes nothing. Committing the unchanged text gave the kernel a
    // no-op ("did not produce a native PDF change") and, after a style change made meanwhile (mini toolbar,
    // Properties), wrote this editor's pre-change state back over it.
    const baseline = editBaselineRef.current || current;
    if (nextText === (baseline.currentText ?? baseline.text ?? item.str)) {
      if (keepOpen) return;
      if (waitingForFont) onCommit(itemId, null, { unchanged: true });
      else onStartEdit(null);
      return;
    }
    // A font refusal reopened the field with this pending text. Losing focus again
    // must not resubmit it. A changed value or an explicit font choice can proceed.
    if (waitingForFont && nextText === editingDraftText) { if (!keepOpen) onStartEdit(null); return; }
    const widthPatch = textWidthPatchForEdit(nextText, withLineSpacing(page, current), sourceText);
    const keepSourceAppearance = preserveSourceTextPreview(current, widthPatch, nextText, sourceText, true);
    if (!edit && nextText === item.str && baseline !== savedBaselineRef.current) {
      if (keepOpen) return;
      onStartEdit(null);
      return;
    }
    // A single PDF line does not wrap: say so when it grows off the paper
    // instead of letting the end of the sentence disappear silently.
    if (!describe && textLineLeavesPage(current, widthPatch, pageDimensions(page))) {
      showToast('This line now runs past the page edge. Drag the box narrower to wrap it, or shorten the text.', 'warning', 7000);
    }
    // "Fit to original width" condenses only this commit; a later edit asks again.
    const fitToSourceWidth = overflowChoice === 'fit' && nextText !== sourceText &&
      !!textLineOverflowWarning(page, current, nextText, sourceText, onReadNeighbourObjects)?.canFit;
    const change = {
      ...textEditBase({ text: nextText, ...widthPatch, fitToSourceWidth }, { preserveSourceAppearance: keepSourceAppearance }),
      ...(restoredTextRef.current ? { originalText: restoredTextRef.current.originalText } : {}),
    };
    const before = editBaselineRef.current || clonePlain(current, {});
    const options = {
      commitGesture: true,
      gestureReason: 'text-commit',
      gestureKind: GestureKind.TEXT_COMMIT,
      previousForCommit: before,
      ...(editBaselineRef.current && Number.isFinite(editBaselineConfirmationsRef.current)
        ? { baseConfirmations: editBaselineConfirmationsRef.current } : {}),
    };
    if (describe) return openLineText(itemId, change, options, Boolean(edit));
    // Save takes a step in the same editing session. Only leaving the field hands the picture back to the page.
    if (keepOpen && nextText !== '') {
      return keepEditOpen(editBaselineRef, savedBaselineRef, change,
        () => onCommit(itemId, change, { ...options, keepOpen }));
    }
    pdfiumCommitIssuedRef.current = pdfiumEditing;
    handoffLiveCommittedRef.current = current.liveCommitted || null;
    // In the same render that closes the editor: the overlays live in the layer that `pdfiumHold` keeps mounted, so
    // the hold must not wait for the effect's cleanup (one render without it removed the overlays, PDF-F6).
    const preview = pdfiumPreviewRef.current;
    // The last key's picture may still be on its way (Ctrl+Enter right after it, a dense plan): it comes after the
    // close and is the committed text (Lageplan-XYZ: otherwise the DOM draft came back over it for seconds).
    // It may be the first one, too: the page keeps the old line until it is there.
    const pdfiumPicture = pdfiumEditing && preview?.supported &&
      (preview.painted && preview.lastText === nextText || preview.pendingText === nextText);
    if (pdfiumPicture) setPdfiumHoldText(nextText);
    const commit = ownCommitAnswer(page.id, () => onCommit(itemId, change, options));
    commitHandoff.track(commit.pending);
    if (nextText === '' && pdfiumPicture && preview.painted && preview.lastText === '') leavePictureUntilPainted(pdfiumCanvasRef.current, page.id, commit.pending);
    // The DOM editor drew the text (a frame, several lines, rich text, a turned or Form-local line): PDFium's picture of
    // the committed page takes its place as soon as the commit answers, around the old line and the draft.
    if (!pdfiumPicture) showCommittedPicture(page.id, commit.answer, () => {
      const pad = Math.max(1, Number(current.fontSize || 12) * 0.35);
      return [{ x: Number(before.x), y: Number(before.y), w: Number(before.w), h: Number(before.h) },
        ...textDraftNodes(page.id, itemId).flatMap(node => pageBoxesOfNode(node, zoom))]
        .map(box => ({ x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad }));
    }, {
      // Not while the line is edited again (a font chosen in the banner reopens it): hiding the field took its focus,
      // and the blur committed once more behind the rejected edit.
      hide: () => (editingRef.current ? null : hideCommittedBrowserPicture(textDraftNodes(page.id, itemId))),
      onShown: () => {
        if (editingRef.current) return;
        pictureCoveredRef.current = true;
        setPictureCovered(count => count + 1);
      },
    });
  };
  // PDF-A15 step 2b: a draft with a paragraph is committed as a text frame (textWidthPatchForEdit); PDFium draws that
  // frame while it is typed, with the geometry finishEdit hands to the commit.
  pdfiumFrameFieldsRef.current = (nextText) => {
    // The commit writes Form-local and already shaped text with the frame command.
    const frameRequired = pdfiumFrameRequiredRef.current || current.nested === true ||
      (Array.isArray(current.formPath) && current.formPath.length > 0);
    if (!pdfiumStyledRef.current && !frameRequired && !pdfiumFrameDraft(current, nextText)) return null;
    const nextEdit = textEditBase({ text: nextText, ...textWidthPatchForEdit(nextText, withLineSpacing(page, current), sourceText) });
    return { frameEdit: { nextEdit, previous: editBaselineRef.current || clonePlain(current, {}) } };
  };
  const liveEdit = (nextText) => {
    // PDF-F1: ask PDFium before React renders, not in an effect after the next paint.
    if (slowFrame) setPdfiumFallback('slow');
    else if (pdfiumEditing) pdfiumPreviewRef.current?.update(nextText);
    setTypingDraft(nextText);
  };
  const textInputNaturalPx = Math.max(1, Number(current.fontSize || current.sourceFontSize || 12) * zoom);
  const textInputScale = textInputNaturalPx / 16;
  const inputEditStyle = horizontallyScaledEditStyle(current, editStyle);
  const textInputStyle = {
    ...(inputEditStyle || {}),
    color: currentColor,
    // Form controls reset letter-spacing in the UA stylesheet; the width
    // compensation set on the text box has to be inherited explicitly.
    letterSpacing: 'inherit',
    whiteSpace: current.textBlock ? 'pre-wrap' : 'pre',
    overflowWrap: current.textBlock ? 'anywhere' : 'normal',
    // A text box edits at its own line spacing and grows downwards while typing, as it will on the page.
    ...(current.textBlock ? { lineHeight: firstFinite(current.lineHeight, current.block?.lineHeight, 1.2) } : {}),
    ...(isCoarsePdfPointer()
      ? phoneTextInputStyle(inputEditStyle, textInputScale, orientedEditing)
      : current.textBlock && FIELD_SIZING_SUPPORTED && Number.isFinite(inputEditStyle?.height)
        ? { fieldSizing: 'content', height: 'auto', minHeight: inputEditStyle.height }
        : growingSingleLineEditorStyle(current, inputEditStyle)),
    // A turned line has no source cover (it would hide its neighbours in the page-aligned box), so the editor itself
    // hides the raster text: on the colour sampled around it, not on the page's white (PDF-F1, label on a grey area).
    ...(orientedEditing && sourceBackground ? { background: sourceBackground } : {}),
    ...(positionedEditor ? {
      color: 'transparent',
      caretColor: 'transparent',
      minWidth: Math.max(Number(inputEditStyle?.width) || 0, positionedEditor.extent / textFrameHorizontalScale(current) + 2),
    } : {}),
    // u4a1-leftovers-suspected-and-session: where the field shows the text itself (the DOM editor), it shows the frame's
    // underline or strike too; it went until Escape.
    ...(!positionedEditor && !pdfiumEditing ? uniformRichTextDecorationStyle(current.richTextDocument) || {} : {}),
    // PDF-F1: the page below is PDFium's own picture of the draft; the field only takes input.
    ...(pdfiumEditing ? { color: 'transparent', caretColor: pdfiumCaretUnknown ? currentColor || '#000000' : 'transparent',
      background: 'transparent', textShadow: 'none' } : {}),
    // Lines added with Enter belong to the field: a click in one of them left it, and the text was applied. The frame stays the line's.
    ...(multiline && !current.textBlock && !isCoarsePdfPointer() && Number.isFinite(inputEditStyle?.height) ? {
      height: Math.max(inputEditStyle.height, String(draft).split(/\r\n|\r|\n/u).length * 1.2 * textInputNaturalPx), borderColor: 'transparent', boxShadow: 'none' } : {}),
  };
  const selectionPayload = (pageId = current.pageId || page.id, itemPatch = current) => ({
    type: 'text',
    sourceId: itemId,
    pageId,
    sourcePageId: page.id,
    rect: { x: itemPatch.x ?? current.x, y: itemPatch.y ?? current.y, w: itemPatch.w ?? current.w, h: itemPatch.h ?? current.h },
    // Umbau U2c3: no copy of the line or the edit; readers take them by key (textSelectionEntry).
  });
  // Umbau U5b2: moving and resizing this line live in interaction/text-item-drag.js, made on every render as before.
  const { startDrag, startResize, moveDrag, finishDrag, cancelDrag } = createTextItemDrag({
    current, currentText, drafts, dragRef, edit, editing, item, itemId, locked, onCapture, onLoadTextFrameDragPreview,
    onLoadTextFrameReflowPreview, onMove, onSampleTextAppearance, onSelect, onStartEdit, page, pages,
    positionNativeRasterPreview, previewBacked, restPreviewRef, selected, selectionPayload, setDragAppearance, setDragDraft,
    setDragPreviewStatus, sourceText, textEditBase, textStore, touchTapRef, zoom,
  }, TEXT_DRAG_STEPS);

  return (
    <>
      {coverShown && domCoverElement}
      {(lookHold || styleDraft) && (
        <div ref={lookLayerRef} data-text-edit-renderer="pdfium-look" data-source-id={itemId} aria-hidden="true"
          style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'visible', pointerEvents: 'none',
            zIndex, visibility: 'hidden' }} />
      )}
      {(previewActive || pdfiumHold) && (
        <div ref={pdfiumCanvasRef} data-text-edit-renderer="pdfium" data-source-id={itemId} aria-hidden="true"
          style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'visible', pointerEvents: 'none',
            zIndex, visibility: 'hidden' }} />
      )}
      {previewActive && (
        <svg ref={pdfiumCaretRef} className="oo-pdf-positioned-text" data-text-edit-renderer="pdfium-caret"
          style={{ left: 0, top: 0, width: 1, height: 1, zIndex: zIndex + 1 }} aria-hidden="true" />
      )}
      {nativeRasterDragPreview && previewDataUrl && (
        <img ref={node => {
          nativeRasterPreviewRef.current = node;
          if (node) positionNativeRasterPreview(dragRef.current?.latest || current);
        }} className="oo-pdf-native-text-drag-preview" data-source-id={itemId} src={previewDataUrl}
          data-native-text-reflow-preview={dragAppearance?.nativeTextFrameReflowPreview ? 'true' : undefined}
          data-reflow-frame-width={dragAppearance?.nativeTextFrameReflowPreview ? dragAppearance.reflowFrameWidth : undefined}
          alt="" draggable="false" style={nativeRasterPreviewStyle} />
      )}
      <div
        className={`oo-pdf-textbox ${selected ? 'is-selected' : ''} ${frameGapY < 4 ? 'is-tight-frame' : ''} ${editGlyphInsets ? 'has-glyph-frame' : ''} ${tintFrame ? `is-tint-frame${editing ? ' is-tint-editing' : ''}${tintOnDarkGround ? ' is-tint-dark-ground' : ''}` : ''} ${locked ? 'is-locked' : ''} ${coversMostOfPage(current, page) ? 'is-full-page-object' : ''} ${edit ? 'is-edited' : ''} ${preservePreview ? 'is-preserved' : ''} ${previewBacked && edit ? 'is-preview-backed' : ''} ${hasOrientedHit ? 'has-oriented-hit-surface' : ''} ${orientedEditing ? 'is-oriented-editing' : ''} ${!editing && overflowHitQuad ? 'has-painted-overflow-hit' : ''} ${inkPieces ? 'has-ink-pieces' : ''} ${item?.renderMode === 3 ? 'is-invisible-text' : ''} ${!hasOrientedHit && !orientedEditing && Number(displayedDragGeometry.h || 0) * zoom < 26 ? 'is-flat-frame' : ''}`}
        data-source-id={itemId}
        data-selection-key={selectionItemKey({ type: 'text', sourceId: itemId })}
        data-source-text={sourceText}
        data-current-text={currentText}
        data-embedded-font={current.embeddedFontFamily || undefined}
        data-font-size={Number(current.fontSize) > 0 ? Number(current.fontSize) : undefined}
        data-live-stable-id={current.liveStableId || current.stableId || undefined}
        data-glyph-outline={outlineGeometry !== displayedDragGeometry ? 'true' : undefined}
        data-frame-dx={outlineGeometry !== displayedDragGeometry ? outlineGeometry.x - displayedDragGeometry.x : undefined}
        data-frame-dy={outlineGeometry !== displayedDragGeometry ? outlineGeometry.y - displayedDragGeometry.y : undefined}
        data-frame-w={outlineGeometry !== displayedDragGeometry ? displayedDragGeometry.w : undefined}
        data-frame-h={outlineGeometry !== displayedDragGeometry ? displayedDragGeometry.h : undefined}
        tabIndex={0}
        role="button"
        aria-pressed={selected}
        aria-label={tr("PDF text: {v1}", { v1: sourceText || currentText || tr("empty text") })}
        style={style}
        onFocus={(event) => {
          // PointerDown already applied the click's additive/cycling intent.
          // Only keyboard/programmatic focus should create a new selection;
          // otherwise the browser's follow-up focus event collapses Shift-click
          // multi-selection back to a single object.
          if (!event.currentTarget.matches(':active')) {
            onSelect(selectionPayload(current.pageId || page.id));
          }
        }}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        onDoubleClick={(event) => {
          if (editing) {
            // A double click inside the open editor is the field's own (it marks the word). Taken as the opening double
            // click it left its point as the caret for the next change: End, then typing or Ctrl+V, put the letters at
            // the double-click point ("StaQXnd", a typed space lost; caret-after-word-double-click).
            event.stopPropagation();
            return;
          }
          event.stopPropagation();
          onSelect(selectionPayload(current.pageId || page.id));
          if (locked) { showLockedObjectHint(item?.identityLockedReason, item?.textLinesRetryPageId); return; }
          window.dispatchEvent(new CustomEvent('fernwork:pdf-text-edit-start', { detail: { documentId: page?.documentId || '', sourceId: itemId, seed: current } }));
          caretPointRef.current = caretPointFromDoubleClick(event.nativeEvent || event);
          positionedCaretPointRef.current = caretPointRef.current;
          onStartEdit({ type: 'sourceText', sourceId: itemId, pageId: page.id }, current);
        }}
      >
        {hasOrientedHit && (
          <span className="oo-pdf-oriented-hit-surface" style={editStyle} aria-hidden="true" />
        )}
        {inkPieces && (
          <svg className="oo-pdf-text-ink-pieces" viewBox={`0 0 ${Math.max(1, current.w)} ${Math.max(1, current.h)}`} preserveAspectRatio="none" aria-hidden="true">
            {inkPieces.map((piece, index) => <rect key={index} x={piece.x} y={0} width={piece.w} height={Math.max(1, current.h)} />)}
          </svg>
        )}
        {!editing && overflowHitQuad && (
          <svg className="oo-pdf-text-overflow-hit-surface" viewBox={`0 0 ${Math.max(1, current.w)} ${Math.max(1, current.h)}`} preserveAspectRatio="none" aria-hidden="true">
            <polygon points={svgQuadPoints(overflowHitQuad)} />
          </svg>
        )}
        {editing ? (
          <>
          <textarea
            ref={node => { textareaRef.current = node; if (node) offerDraft(node, finishEdit); focusInlineEditorOnce(node); }}
            className={positionedEditor || pdfiumEditing ? 'is-positioned-text-input' : undefined}
            data-text-edit-pending={multiline && (retrying || pdfiumFallback === 'slow') ? 'true' : undefined}
            data-positioned-text={positionedEditor ? 'true' : undefined}
            data-text-edit-renderer={pdfiumEditing ? 'pdfium' : undefined}
            data-own-caret={pdfiumEditing && pdfiumCaretUnknown ? 'true' : undefined}
            wrap="soft"
            value={draft}
            onCompositionStart={() => {
              setComposing(true);
              if (slowFrame) setPdfiumFallback('slow');
            }}
            onCompositionEnd={() => setComposing(false)}
            onChange={(event) => liveEdit(event.target.value)}
            style={textInputStyle}
            onPointerDown={positionedEditor || pdfiumEditing ? positionedPointerDown : collapseMarkBeforePress}
            onDragStart={preventTextDrag}
            onPointerMove={positionedEditor || pdfiumEditing ? positionedPointerMove : undefined}
            onPointerUp={positionedEditor || pdfiumEditing ? positionedPointerUp : undefined}
            onSelect={positionedEditor ? syncPositionedSelection : undefined}
            onKeyUp={positionedEditor ? syncPositionedSelection : undefined}
            onFocus={positionedEditor ? syncPositionedSelection : undefined}
            onBlur={event => {
              if (positionedEditor) syncPositionedSelection();
              // The field's own value (as the Escape path): an IME composition can end in this blur, after the render
              // that `draft` comes from.
              const value = event.currentTarget.value;
              // A click in a control of the bars keeps the editor and its selection.
              if (holdEditorForBars(event, () => finishEdit(value), () => {
                const baseline = editBaselineRef.current || current;
                return value === (baseline.currentText ?? baseline.text ?? item.str);
              })) return;
              finishEdit(value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                finishEdit(draft);
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                const textObject = event.currentTarget.closest('.oo-pdf-textbox');
                finishEdit(event.currentTarget.value);
                requestAnimationFrame(() => textObject?.isConnected && textObject.focus({ preventScroll: true }));
              }
              if (positionedEditor) requestAnimationFrame(syncPositionedSelection);
            }}
          />
          {positionedEditor && (
            <PositionedTextPaint editor={positionedEditor} selection={positionedSelection} color={currentColor}
              textLike={current} borderTarget={textareaRef.current?.parentElement} />
          )}
          </>
        ) : domDraftHidden ? null : domDraftElement}
        {(previewStatus || overflowWarning) && (
          <TextNotices>
            {overflowWarning && (
              <TextOverflowWarning
                warning={overflowWarning}
                fitting={overflowChoice === 'fit'}
                onFit={() => setOverflowChoice(overflowChoice === 'fit' ? '' : 'fit')}
                onKeep={() => setOverflowChoice('keep')}
              />
            )}
            {previewStatus && <span className="oo-pdf-mini-stat" role="status">{previewStatus}</span>}
          </TextNotices>
        )}
        {dragPreviewStatus && <span className="oo-pdf-mini-stat oo-pdf-drag-preview-status" role="status">{dragPreviewStatus}</span>}
        {(selected || editing) && ['nw', 'ne', 'se', 'sw'].map(handle => (
          <span
            key={handle}
            className={`oo-pdf-resize ${handle}`}
            style={textResizeHandleStyle(displayedDragGeometry, handle, zoom)}
            onPointerDown={(event) => startResize(event, handle)}
          />
        ))}
        {selected && !editing && <ObjectRotationHandle disabled={locked} label={tr("Rotate PDF text")} style={textRotateHandleStyle(displayedDragGeometry, zoom)}
          zoneStyles={textRotateZoneStyles(displayedDragGeometry)} restPreview={rotationRestPreview(page, 'text', itemId, current)}
          onDraft={rotationDraft}
          onRotate={degrees => onMove(itemId, {
          ...current,
          pendingRotationDegrees: degrees,
        }, {
          commitGesture: true,
          gestureReason: 'text-rotate-handle',
          gestureKind: GestureKind.ROTATE,
          previousForCommit: clonePlain(current, {}),
        })} />}
      </div>
    </>
  );
}

TextItem.displayName = 'TextItem';

// A line compares the document's aspect-ratio preferences by its own entries only (its key and, as
// objectAspectRatioForItem reads them, its edit's legacy key): a preference set on another object re-renders no line.
function sameTextItemProps(previous, next) {
  const keys = Object.keys(previous);
  if (keys.length !== Object.keys(next).length) return false;
  for (const key of keys) {
    if (key !== 'objectAspectRatios' && !Object.is(previous[key], next[key])) return false;
  }
  const before = previous.objectAspectRatios;
  const after = next.objectAspectRatios;
  if (before === after) return true;
  const legacy = next.textStore?.getVisible(next.itemId)?.legacySourceId;
  return before?.[next.itemId] === after?.[next.itemId] && (!legacy || before?.[legacy] === after?.[legacy]);
}

export const MemoTextItem = memo(TextItem, sameTextItemProps);

// Glyphs, selection and caret of a positioned run (positioned-text-editor.js),
// drawn over the transparent textarea in editor pixels. The SVG sits at the
// text box's border edge so its coordinates match the page canvas.
function PositionedTextPaint({ editor, selection, color, textLike = {}, borderTarget = null }) {
  // The face the editor box (and its textarea) uses.
  const fontFamily = fontFamilyForText(textLike);
  const fontWeight = textLike.fontWeight || '400';
  const fontStyle = textLike.fontStyle || 'normal';
  const start = Math.min(selection?.start ?? 0, selection?.end ?? 0);
  const end = Math.max(selection?.start ?? 0, selection?.end ?? 0);
  const top = editor.baseline - editor.fontSize * 0.92;
  const height = editor.fontSize * 1.16;
  const left = -(Number(borderTarget?.clientLeft) || 0);
  const offsetTop = -(Number(borderTarget?.clientTop) || 0);
  return (
    <svg className="oo-pdf-positioned-text" aria-hidden="true" width="1" height="1"
      style={{ left, top: offsetTop }} data-glyph-count={editor.glyphs.length}>
      {selection?.focused && end > start && (
        <rect className="oo-pdf-positioned-selection" x={editor.caretX(start)} y={top}
          width={Math.max(0, editor.caretX(end) - editor.caretX(start))} height={height} />
      )}
      {editor.glyphs.map((glyph, index) => (
        <text key={index} x={glyph.x} y={glyph.y} data-offset={glyph.offset} fill={color}
          style={{ fontFamily, fontWeight, fontStyle, fontSize: `${editor.fontSize}px`, whiteSpace: 'pre' }}>
          {glyph.character}
        </text>
      ))}
      {selection?.focused && end === start && (
        <line className="oo-pdf-positioned-caret" x1={editor.caretX(start)} x2={editor.caretX(start)}
          y1={top} y2={top + height} />
      )}
    </svg>
  );
}

export function TextEditObject({ page, pages = [page], sourceId, edit, textStore = null, zoom, zIndex, selected, editing, editingDraftText, editingRebased, waitingForFont = false, locked = false, previewBacked = false, onSelect, onStartEdit, onCommit, onMove, uploadedPreviewFamilies = null, uploadedPreviewStatuses = null }) {
  const dragRef = useRef(null);
  useCancelPdfDragOnUnmount(dragRef);
  useActivePdfRectDraft(dragRef, zoom);
  // Umbau U2d: a text moved to another page keeps its drags, typing and turns as drafts in the store, as TextItem.
  const drafts = useTextObjectDrafts(textStore, sourceId, dragRef);
  const restPreviewRef = useRef(null);
  useEffect(() => () => restPreviewRef.current?.cancel(), []);
  const touchTapRef = useRef(null);
  const textareaRef = useRef(null);
  const textCommitRef = useRef({ value: null, at: 0 });
  const editBaselineRef = useRef(null);
  const savedBaselineRef = useRef(null);
  // An Undo asked for before the field opened has changed the line (editingAfterHistoryStep): the field builds on the new state.
  const rebasedRef = useRef(undefined);
  const [draft, setDraft] = useState(edit?.text || edit?.sourceText || '');
  const cancelTextEditInteraction = () => {
    restPreviewRef.current?.cancel();
    restPreviewRef.current = null;
    dragRef.current?.reflowQueue?.cancel();
    dragRef.current?.reflowAbort?.abort();
    cancelActivePdfDrag(dragRef);
  };
  usePdfInteractionCancel(cancelTextEditInteraction);
  useCancelDependentPdfDrag(dragRef, cancelTextEditInteraction);
  const sourceText = edit.originalText ?? edit.sourceText ?? edit.text ?? '';
  const currentText = edit.currentText ?? edit.text ?? edit.sourceText ?? '';
  const preservePreview = !!edit.dataUrl
    && edit.preserveSourceAppearance === 'snapshot'
    && currentText === sourceText
    && !hasTextAppearanceOverride(edit);
  const currentColor = edit.color || '#111111';
  const snapshotOffsetX = Number.isFinite(edit.snapshotOffsetX) ? edit.snapshotOffsetX : 0;
  const snapshotOffsetY = Number.isFinite(edit.snapshotOffsetY) ? edit.snapshotOffsetY : 0;
  const snapshotW = Number.isFinite(edit.snapshotW) ? edit.snapshotW : edit.w;
  const snapshotH = Number.isFinite(edit.snapshotH) ? edit.snapshotH : edit.h;
  const width = Math.max(8, (edit.w || 8) * zoom);
  const height = Math.max(8, (edit.h || 8) * zoom);
  const previewFamily = uploadedPreviewFamilies?.get?.(edit.fontResourceHash || edit.fontResourceHashes?.[0]) ||
    (edit.embeddedFontFamily ? uploadedPreviewFamilies?.get?.(`source:${edit.embeddedFontFamily}`) : undefined);
  const previewStatus = editing ? uploadedFontPreviewStatus(edit, uploadedPreviewStatuses, uploadedPreviewFamilies) : '';
  const editStyle = orientedTextContentStyle(previewFamily ? { ...edit, fontFamily: previewFamily } : edit, zoom);
  const hasOrientedHit = !editing && Math.abs(textDisplayAngleRadians(edit)) >= 0.01;
  // See TextItem.
  const orientedEditing = editing && Math.abs(textDisplayAngleRadians(edit)) >= 0.01;
  const richStyle = uniformRichTextStyle(edit);
  const style = {
    left: (edit.x || 0) * zoom,
    top: (edit.y || 0) * zoom,
    width,
    height,
    ...pageRoomStyle({ left: (edit.x || 0) * zoom, top: (edit.y || 0) * zoom, width, height }, page, zoom),
    fontSize: Math.max(1, (edit.fontSize || 12) * zoom),
    fontFamily: richStyle ? `${richStyle.family}, ${fontFamilyForText(edit)}` : fontFamilyForText(edit),
    ...(() => {
      const spacing = richStyle ? null : previewLetterSpacing(edit, fontFamilyForText(edit), zoom);
      return spacing != null ? { letterSpacing: `${spacing * zoom}px` } : {};
    })(),
    fontWeight: richStyle?.weight || edit.fontWeight || '400',
    fontStyle: richStyle?.style || edit.fontStyle || 'normal',
    color: currentColor,
    zIndex,
    ...(Number(edit.pendingRotationDegrees) && !editing
      ? { transform: `rotate(${Number(edit.pendingRotationDegrees)}deg)`, transformOrigin: 'center center' }
      : {}),
  };
  const snapshotStyle = preservePreview
    ? {
        left: snapshotOffsetX * zoom,
        top: snapshotOffsetY * zoom,
        width: Math.max(1, snapshotW * zoom),
        height: Math.max(1, snapshotH * zoom),
      }
    : undefined;

  useEffect(() => {
    if (editing) {
      const rebased = editBaselineRef.current && rebasedRef.current !== editingRebased;
      const typed = rebased && textareaRef.current && textareaRef.current.value !== (editBaselineRef.current.text || '');
      rebasedRef.current = editingRebased;
      if (!editBaselineRef.current || rebased) {
        editBaselineRef.current = clonePlain(edit, {});
      }
      const text = typeof editingDraftText === 'string' ? editingDraftText : edit.text || '';
      if (!typed && editBaselineRef.current !== savedBaselineRef.current) {
        setDraft(text);
        drafts.typing(text);
      }
    } else {
      editBaselineRef.current = savedBaselineRef.current = null;
      textCommitRef.current = { value: null, at: 0 };
      drafts.typingEnded();
    }
  }, [editing, editingDraftText, editingRebased, edit.text]);
  const caretPointRef = useCaretAtDoubleClickPoint(textareaRef, editing, draft);
  // Two fingers on the selected text turn it (see TextItem).
  useTwoFingerTarget(selected && !editing && !locked && !edit?.deleted, selectionItemKey({ type: 'text', sourceId }),
    (_scale, degrees) => (degrees ? onMove(sourceId, { ...edit, pendingRotationDegrees: degrees }, {
      commitGesture: true, gestureReason: 'text-rotate-handle', gestureKind: GestureKind.ROTATE,
      previousForCommit: clonePlain(edit, {}),
    }) : null), { scales: false });

  const selectionPayload = (pageId = edit.pageId, itemPatch = edit) => ({
    type: 'text',
    sourceId,
    pageId,
    rect: { x: itemPatch.x ?? edit.x, y: itemPatch.y ?? edit.y, w: itemPatch.w ?? edit.w, h: itemPatch.h ?? edit.h },
    // Umbau U2c3: no copy of the edit; readers take it from the store by key (textSelectionEntry).
  });

  // Umbau U5f: the draft of a move or resize is this edit with the gesture's frame (no line to fall back on).
  const textEditBase = (patch = {}) => {
    const nextSourceRect = textTargetSourceRectForPatch(page, edit, patch);
    const nextSourceBaseline = textTargetSourceBaselineForPatch(page, edit, patch);
    return {
      ...edit,
      ...patch,
      targetSourceX: nextSourceRect.x,
      targetSourceY: nextSourceRect.y,
      targetSourceW: nextSourceRect.w,
      targetSourceH: nextSourceRect.h,
      targetSourceBaselineX: nextSourceBaseline.x,
      targetSourceBaselineY: nextSourceBaseline.y,
    };
  };
  // Umbau U5f: moving and resizing run through TextItem's handlers (interaction/text-item-drag.js), made on every
  // render. No reflow or exact-preview loader, no raster drag preview and no status line of its own: a moved text is
  // mostly the successor of a cross-page hold, whose announcement is the only one (pdf-drag-composition-status, "a
  // transferred cold cross-page hold exposes only one live announcement"); the options say what else differs.
  const { startDrag, startResize, moveDrag, finishDrag, cancelDrag } = createTextItemDrag({
    current: edit, currentText, drafts, dragRef, edit, editing, item: edit, itemId: sourceId, locked,
    onCapture: undefined, onLoadTextFrameDragPreview: undefined, onLoadTextFrameReflowPreview: undefined, onMove,
    onSampleTextAppearance: undefined, onSelect, onStartEdit, page, pages, positionNativeRasterPreview: () => {},
    previewBacked, restPreviewRef, selected, selectionPayload, setDragAppearance: () => {}, setDragDraft: drafts.drag,
    setDragPreviewStatus: () => {}, sourceText, textEditBase, textStore, touchTapRef, zoom,
    glyphOutline: false, resizeRestPreview: edit.textBlock === true,
  }, TEXT_DRAG_STEPS);

  const finishEdit = (nextText, keepOpen = false, describe = false) => {
    if (!keepOpen &&
      textCommitRef.current.value === nextText &&
      Date.now() - textCommitRef.current.at < 1_000
    ) return;
    if (!keepOpen) textCommitRef.current = { value: nextText, at: Date.now() };
    // Leaving the editor without typing changes nothing. Committing the unchanged text gave the kernel a
    // no-op ("did not produce a native PDF change") and, after a style change made meanwhile (mini toolbar,
    // Properties), wrote this editor's pre-change state back over it.
    const baseline = editBaselineRef.current || edit;
    if (nextText === (baseline.currentText ?? baseline.text ?? '')) {
      if (!keepOpen) onCommit(sourceId, null, { unchanged: true });
      return;
    }
    // A font refusal reopened the field with this pending text. Losing focus again
    // must not resubmit it. A changed value or an explicit font choice can proceed.
    if (waitingForFont && nextText === editingDraftText) { if (!keepOpen) onStartEdit(null); return; }
    const keepSourceAppearance = preserveSourceTextPreview(edit, {}, nextText, sourceText, edit.dataUrl);
    const widthPatch = textWidthPatchForEdit(nextText, withLineSpacing(page, edit), sourceText);
    const nextSourceRect = textTargetSourceRectForPatch(page, edit, widthPatch);
    const nextSourceBaseline = textTargetSourceBaselineForPatch(page, edit, widthPatch);
    const change = {
      ...edit,
      text: nextText,
      currentText: nextText,
      ...widthPatch,
      targetSourceX: nextSourceRect.x,
      targetSourceY: nextSourceRect.y,
      targetSourceW: nextSourceRect.w,
      targetSourceH: nextSourceRect.h,
      targetSourceBaselineX: nextSourceBaseline.x,
      targetSourceBaselineY: nextSourceBaseline.y,
      preserveSourceAppearance: keepSourceAppearance ? 'snapshot' : false,
    };
    const previousForCommit = editBaselineRef.current || clonePlain(edit, {});
    const options = {
      commitGesture: true,
      gestureReason: 'text-commit',
      gestureKind: GestureKind.TEXT_COMMIT,
      previousForCommit,
    };
    if (describe) return openLineText(sourceId, change, options, true);
    const submit = () => onCommit(sourceId, change, { ...options, keepOpen });
    return keepOpen ? keepEditOpen(editBaselineRef, savedBaselineRef, change, submit) : submit();
  };
  const liveEdit = (nextText) => {
    setDraft(nextText);
    drafts.typing(nextText);
  };
  const textInputNaturalPx = Math.max(1, Number(edit.fontSize || edit.sourceFontSize || 12) * zoom);
  const textInputScale = textInputNaturalPx / 16;
  const textInputStyle = {
    ...(editStyle || {}),
    color: currentColor,
    // Form controls reset letter-spacing in the UA stylesheet; the width
    // compensation set on the text box has to be inherited explicitly.
    letterSpacing: 'inherit',
    whiteSpace: edit.textBlock ? 'pre-wrap' : 'pre',
    overflowWrap: edit.textBlock ? 'anywhere' : 'normal',
    ...(isCoarsePdfPointer()
      ? phoneTextInputStyle(editStyle, textInputScale, orientedEditing)
      : growingSingleLineEditorStyle(edit, editStyle)),
  };

  return (
    <div
      className={`oo-pdf-textbox is-edited ${selected ? 'is-selected' : ''} ${locked ? 'is-locked' : ''} ${coversMostOfPage(edit, page) ? 'is-full-page-object' : ''} ${preservePreview ? 'is-preserved' : ''} ${previewBacked ? 'is-preview-backed' : ''} ${hasOrientedHit ? 'has-oriented-hit-surface' : ''} ${orientedEditing ? 'is-oriented-editing' : ''} ${!hasOrientedHit && !orientedEditing && Number(style?.height || 0) < 26 ? 'is-flat-frame' : ''}`}
      data-source-id={sourceId}
      data-selection-key={selectionItemKey({ type: 'text', sourceId })}
      data-source-text={sourceText}
      data-current-text={currentText}
      data-embedded-font={edit.embeddedFontFamily || undefined}
      data-font-size={Number(edit.fontSize) > 0 ? Number(edit.fontSize) : undefined}
      data-live-stable-id={edit.liveStableId || edit.stableId || undefined}
      tabIndex={0}
      role="button"
      aria-pressed={selected}
      aria-label={tr("PDF text: {v1}", { v1: sourceText || currentText || tr("empty text") })}
      style={style}
      onFocus={(event) => {
        if (!event.currentTarget.matches(':active')) onSelect(selectionPayload(edit.pageId));
      }}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={finishDrag}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={cancelDrag}
      onDoubleClick={(event) => {
        if (editing) {
          // A double click inside the open editor is the field's own (it marks the word). Taken as the opening double
          // click it left its point as the caret for the next change: End, then typing or Ctrl+V, put the letters at
          // the double-click point ("StaQXnd", a typed space lost; caret-after-word-double-click).
          event.stopPropagation();
          return;
        }
        event.stopPropagation();
        onSelect(selectionPayload(edit.pageId));
        if (locked) { showLockedObjectHint(); return; }
        window.dispatchEvent(new CustomEvent('fernwork:pdf-text-edit-start', { detail: { documentId: page?.documentId || '', sourceId, seed: edit } }));
        caretPointRef.current = caretPointFromDoubleClick(event.nativeEvent || event);
        onStartEdit({ type: 'sourceText', sourceId, pageId: edit.pageId });
      }}
    >
      {hasOrientedHit && (
        <span className="oo-pdf-oriented-hit-surface" style={editStyle} aria-hidden="true" />
      )}
      {editing ? (
        <textarea
          ref={node => { textareaRef.current = node; if (node) offerDraft(node, finishEdit); focusInlineEditorOnce(node); }}
            wrap="soft"
            value={draft}
            onChange={(event) => liveEdit(event.target.value)}
          style={textInputStyle}
          onPointerDown={collapseMarkBeforePress}
          onDragStart={preventTextDrag}
          onBlur={event => {
            // The field's own value (as the Escape path): an IME composition can end in this blur.
            const value = event.currentTarget.value;
            // A click in a control of the bars keeps the editor and its selection.
            if (holdEditorForBars(event, () => finishEdit(value), () => {
              const baseline = editBaselineRef.current || edit;
              return value === (baseline.currentText ?? baseline.text ?? '');
            })) return;
            finishEdit(value);
          }}
          onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              finishEdit(draft);
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              const textObject = event.currentTarget.closest('.oo-pdf-textbox');
              finishEdit(event.currentTarget.value);
              requestAnimationFrame(() => textObject?.isConnected && textObject.focus({ preventScroll: true }));
            }
          }}
        />
      ) : !textEditObjectDomText({ editing, previewBacked, edit, currentText }) ? null : (
        preservePreview
          ? <img className="oo-pdf-text-snapshot" src={edit.dataUrl} alt="" draggable="false" style={snapshotStyle} />
          : <span className="oo-pdf-text-inline" style={editStyle ? { ...editStyle, color: currentColor } : { color: currentColor }}>
            {richTextDecorationPreview(edit.richTextDocument, currentText)}
          </span>
      )}
      {previewStatus && <TextNotices><span className="oo-pdf-mini-stat" role="status">{previewStatus}</span></TextNotices>}
      {(selected || editing) && ['nw', 'ne', 'se', 'sw'].map(handle => (
        <span
          key={handle}
          className={`oo-pdf-resize ${handle}`}
          style={textResizeHandleStyle(edit, handle, zoom)}
          onPointerDown={(event) => startResize(event, handle)}
        />
      ))}
      {selected && !editing && <ObjectRotationHandle disabled={locked} label={tr("Rotate PDF text")} style={textRotateHandleStyle(edit, zoom)}
        zoneStyles={textRotateZoneStyles(edit)} restPreview={rotationRestPreview(page, 'text', sourceId, edit)}
        onDraft={(degrees, phase) => drafts.rotation({ ...edit, pendingRotationDegrees: degrees }, phase)}
        onRotate={degrees => onMove(sourceId, {
        ...edit,
        pendingRotationDegrees: degrees,
      }, {
        commitGesture: true,
        gestureReason: 'text-rotate-handle',
        gestureKind: GestureKind.ROTATE,
        previousForCommit: clonePlain(edit, {}),
      })} />}
    </div>
  );
}
