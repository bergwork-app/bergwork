// Umbau U5a3: the commit of a live source edit (text, image, object), moved out of pdf-tools-shell.jsx.
// `createLiveSourceCommitter(deps)` returns the former `commitLiveSourceEdit`: guards and the gesture double, binding
// to a PDFium stable id, the commands (model/source-edit-commands.js), the confirmed state (`finalizeUiTransition`),
// `kernel.execute` and what follows the acknowledgement. The shell hands in its React state (`activeDoc`, `setDocs`,
// `setLiveCommitCount`, the runtime ref, `bindSemanticTextTarget`) and the steps that still live there. The two
// document updates are reducers (`docsWithFinalizedHistory`, `docsWithConfirmedSourceEdit`).
import { CommandType } from './commands.js';
import { rebaseOpenStep } from './text-object-store.js';
import { NATIVE_IMAGE_OPACITY_MODE, nativeImageOpacityControlValue } from './native-image-opacity.js';
import { projectedNativeTextOpacity } from './native-text-opacity.js';
import { interactionDraftRuntime } from '../interaction/draft-runtime.js';
import { nextFrame } from '../interaction/next-frame.js';
import {
  hasTopologyPreservingReplacementProof, requiresImmediateCommittedPageInspection,
} from '../rendering/post-commit-inspection.js';
import {
  beginLiveEditCommit, captureAnnotationUiState, clonePlain, finalizeOptimisticUiHistory, firstFinite, isLatestLiveEditCommit,
  liveCommitInspection, liveFrameFontUnavailable, liveFrameIsWhereTextWas, liveFrameMatchingSemanticText,
  liveObjectBounds, liveObjectDescriptor, livePageIdFromSourceId, liveRuntimeSafetyState, normalizedDelta,
  pendingLatestEdit, rebasedTextStep, reinspectUnfinalizedCommitPages, rememberConfirmedUiState,
  reportCommittedInspectionFailure, scheduleLivePageReinspection, selectionItemKey, setPendingLatestEdit, styleTraceOf,
  textObjectStores, traceStyleStep, transformRectForRotation,
} from './live-commit-runtime.js';
import {
  buildSourceEditCommands, canonicalSemanticSourceText, GestureKind, pdfPointToSourceTopLeft, sourceRectForDisplayRect,
  textCommitSourceTexts, textFontIdentity,
} from './source-edit-commands.js';
import { displayRectForSourceRect, glyphBoxFollowingFrame, grownTextFramePatch } from './text-frame-geometry.js';
import { withExactMarks, withPartsMoved } from './line-companion-commands.js';
import { committedChangedStableIds, inspectionAfterCommittedEffects, publishCommittedInspection } from './committed-inspection.js';

export const PDF_TRUE_EDIT_PRIMARY_ENGINE = 'pdfium-wasm';

/** Typed text decides, and the formatting follows it: a commit of typing, and its second try in another font (`typedText`). */
export function isTypedTextCommit(options = {}) {
  return options.typedText === true || ['text-commit', 'text-inspector-commit', 'text-paragraph'].includes(options.gestureReason);
}

export const PDF_TRUE_EDIT_FIDELITY = Object.freeze({
  TRUE_OBJECT_EDIT: 'true-object-edit',
  LEGACY_STREAM_REMOVAL: 'legacy-stream-removal',
  REPLACEMENT_OVERLAY: 'replacement-overlay',
  APPEARANCE_FALLBACK: 'appearance-fallback',
  REGION_RASTER_FALLBACK: 'region-raster-fallback',
  UNSUPPORTED: 'unsupported',
});

export function resolveLiveStableId(runtime, sourceId, edit = {}, kind = 'text') {
  const pageId = edit.pageId || livePageIdFromSourceId(sourceId, kind);
  const inspection = liveCommitInspection(runtime, pageId);
  if (!inspection) return null;
  const expectedType = kind === 'image' ? 'image' : kind === 'text' ? 'text' : '';
  const expectedText = kind === 'text'
    ? String(edit.semanticIdentityText ?? edit.currentText ?? edit.text ?? edit.sourceText ?? '')
        .replace(/\s+/g, '')
        .toLowerCase()
    : '';
  const textIdentityMatches = object => {
    if (!expectedText) return true;
    const objectText = String(object?.text || '').replace(/\s+/g, '').toLowerCase();
    if (!objectText) return false;
    if (objectText === expectedText) return true;
    // A top-level PDF.js item may be backed by several adjacent native text
    // objects; its carrier is the first prefix until the worker publishes the
    // complete logical group.
    return (
      expectedText.startsWith(objectText) ||
      objectText.startsWith(expectedText)
    );
  };
  const explicitStableId = edit.liveStableId || edit.stableId;
  const explicitObject = explicitStableId
    ? liveObjectDescriptor(inspection, explicitStableId)
    : null;
  if (
    explicitObject && (!expectedType || explicitObject?.typeName === expectedType) &&
    textIdentityMatches(explicitObject)
  ) {
    runtime.stableBySemanticSourceId?.set(sourceId, explicitStableId);
    return explicitStableId;
  }
  const pinnedStableId = runtime.stableBySemanticSourceId?.get(sourceId);
  // U1b: a text item carries its object's id; it is never found by text, an earlier pin of another object, its locator
  // or proximity. Only the committed-text lineage of that same id (below) still counts. U1d3: also on a page without its
  // line list (a PDF.js row there is locked until the line comes).
  if (kind === 'text' &&
      (!explicitStableId || edit.identityLocked === true || pinnedStableId !== explicitStableId)) {
    return null;
  }
  if (pinnedStableId) {
    const pinnedObject = liveObjectDescriptor(inspection, pinnedStableId);
    const committedText = kind === 'text'
      ? String(edit.liveCommitted?.uiText ?? edit.liveCommitted?.text ?? '').replace(/\s+/g, '').toLowerCase()
      : '';
    const hasCommittedTextLineage = kind === 'text' &&
      edit.liveStableId === pinnedStableId &&
      Boolean(expectedText) &&
      committedText === expectedText;
    if (
      (!pinnedObject && !hasCommittedTextLineage) ||
      (pinnedObject && expectedType && pinnedObject.typeName !== expectedType &&
        !(kind === 'text' && pinnedObject.typeName === 'form' && pinnedObject.complexText === true)) ||
      (pinnedObject && !textIdentityMatches(pinnedObject) && !hasCommittedTextLineage)
    ) {
      // Once a logical UI object has a native identity, never silently remap
      // it by proximity. A missing lineage is an actionable binding failure;
      // choosing a neighbour here corrupts otherwise unrelated PDF content.
      return null;
    }
    runtime.stableBySemanticSourceId?.set(sourceId, pinnedStableId);
    return pinnedStableId;
  }
  const remember = stableId => {
    if (stableId) runtime.stableBySemanticSourceId?.set(sourceId, stableId);
    return stableId || null;
  };
  if (edit.objectId) {
    const objectKey = `${pageId}:${edit.objectId}`;
    const direct = runtime.initialStableByObjectKey?.get(objectKey) ||
      runtime.stableByObjectKey.get(objectKey);
    if (direct && liveObjectDescriptor(inspection, direct)) return remember(direct);
  }
  if (kind === 'object') {
    const objectMarker = ':object:';
    const markerIndex = String(sourceId).indexOf(objectMarker);
    const objectId = markerIndex >= 0 ? String(sourceId).slice(markerIndex + objectMarker.length) : '';
    const objectKey = `${pageId}:${objectId}`;
    const direct = runtime.initialStableByObjectKey?.get(objectKey) ||
      runtime.stableByObjectKey.get(objectKey);
    if (direct && liveObjectDescriptor(inspection, direct)) return remember(direct);
  }
  if (inspection.hitInspection) {
    // Only the objects under a click: an object is found by its locator, never by text or proximity (an object
    // outside them could match better). Not found: the caller inspects the whole page.
    const markerIndex = kind === 'object' ? String(sourceId).indexOf(':object:') : -1;
    const objectId = edit.objectId ?? (markerIndex >= 0 ? String(sourceId).slice(markerIndex + ':object:'.length) : null);
    const hit = objectId == null ? null : (inspection.objects || []).find(object =>
      object.stableId && String(object.objectId) === String(objectId) && (!expectedType || object.typeName === expectedType));
    return hit ? remember(hit.stableId) : null;
  }
  const candidates = (inspection.objects || []).filter(object => (
    object.stableId &&
    (!expectedType || object.typeName === expectedType) &&
    textIdentityMatches(object)
  ));
  if (!candidates.length) return null;
  const sourceRect = [edit.sourceX, edit.sourceY, edit.sourceW, edit.sourceH]
    .every(value => Number.isFinite(Number(value)))
    ? {
        x: Number(edit.sourceX),
        y: Number(edit.sourceY),
        w: Math.max(1, Number(edit.sourceW)),
        h: Math.max(1, Number(edit.sourceH)),
      }
    : null;
  const pageRotation = normalizedDelta(Number(inspection.rotation || 0) * 90);
  const target = sourceRect
    ? pageRotation
      ? transformRectForRotation(
          sourceRect,
          Number(inspection.unrotatedWidth || inspection.width || 0),
          Number(inspection.unrotatedHeight || inspection.height || 0),
          pageRotation,
        )
      : sourceRect
    : {
        x: firstFinite(edit.x, 0),
        y: firstFinite(edit.y, 0),
        w: Math.max(1, firstFinite(edit.w, 1)),
        h: Math.max(1, firstFinite(edit.h, 1)),
      };
  const ranked = candidates.map(object => {
    const bounds = liveObjectBounds(inspection, object);
    if (!bounds) return { object, score: Infinity };
    const score =
      Math.abs(bounds.x - target.x) / target.w +
      Math.abs(bounds.y - target.y) / target.h +
      Math.abs(bounds.w - target.w) / target.w +
      Math.abs(bounds.h - target.h) / target.h;
    return { object, score };
  }).sort((left, right) => left.score - right.score);
  if (!Number.isFinite(ranked[0]?.score) || ranked[0].score > 4) return null;
  if (ranked[1] && Math.abs(ranked[1].score - ranked[0].score) < 0.0001) return null;
  return remember(ranked[0].object.stableId);
}

/**
 * After a move onto another page, the page the object left (`sourcePage`): its inspection with the commit's objects
 * patched (an object whose confirmed binding is on the other page leaves it, and its line with it) goes through the
 * seam, and the page's whole inspection is scheduled. Before, only the target page was inspected again; the source
 * page's line list kept the moved line as a text object without ink until something else inspected that page (note
 * moved-line-leftover-after-the-way-back). A hit inspection or none: only the scheduled whole inspection. Returns
 * what was published (null: nothing).
 */
export function publishSourcePageAfterCrossPageMove(runtime, sourcePage, stableId, result) {
  if (!runtime || !sourcePage?.id) return null;
  const base = runtime.pageInspections?.get(sourcePage.id);
  let published = null;
  if (base && !base.hitInspection) {
    let patched = base;
    for (const id of new Set([stableId, ...(result?.effects || []).map(effect => effect?.stableId)].filter(Boolean))) {
      patched = inspectionAfterCommittedEffects(patched, id, result?.effects || []);
    }
    if (patched !== base) {
      const pageEpochKept = Number(result?.pageEpochs?.[sourcePage.id] ?? base.pageEpoch ?? 0) ===
        Number(base.pageEpoch || 0);
      published = publishCommittedInspection(runtime, sourcePage.id, patched, {
        base,
        pageEpochKept,
        effects: result?.effects,
        changedStableIds: committedChangedStableIds(result?.effects || [], [], {
          pageEpochChanged: !pageEpochKept,
          batched: patched.inspectionBatch?.complete === false,
        }),
      }) || patched;
    }
  }
  scheduleLivePageReinspection(runtime, sourcePage, null,
    error => reportCommittedInspectionFailure(runtime, sourcePage, result, error));
  return published;
}

/**
 * The former `commitLiveSourceEdit` of the shell, closed over the shell's state of one render (`activeDoc`,
 * `bindSemanticTextTarget`) like the useCallback it was.
 */
export function createLiveSourceCommitter({
  livePdfRuntimeRef, activeDoc, bindSemanticTextTarget, setDocs, setLiveCommitCount,
  checkpointToPdfSnapshotResource, imageDataUrlToRgbaResource, paragraphLineDeletionCommands, textMarkupChangeCommands,
  textMarkupTransitionChanges, rememberCommittedTextMarkup, deriveEditGeometryFromDescriptor, lineGlyphBoxForInspection,
  primitivesFromDescriptor,
}) {
  return async function commitLiveSourceEdit(kind, sourceId, previous, nextEdit, options = {}) {
    const queuedContext = options.queuedCommitContext || null;
    const runtime = queuedContext?.runtime || livePdfRuntimeRef.current;
    const doc = queuedContext?.doc || activeDoc;
    if (!runtime?.kernel || !doc || runtime.documentId !== doc.id || runtime.ready !== true) {
      if (!queuedContext) return false;
      const error = new Error('The queued PDF edit lost its writable document session before it could commit.');
      error.code = 'session-closed';
      throw error;
    }
    const safety = liveRuntimeSafetyState(runtime, doc.id);
    if (safety.mutationBlocked) {
      const error = new Error(safety.reason);
      error.code = safety.readOnly ? 'writer-lease-unavailable' : 'session-tainted';
      throw error;
    }
    const gestureKey = `${kind}:${sourceId}`;
    if (kind === 'text') {
      // Umbau U2c4: a step whose base PDFium has confirmed meanwhile goes onto the confirmed state.
      const rebased = rebasedTextStep(runtime, sourceId, previous, nextEdit, options.baseConfirmations);
      if (rebased) ({ previous, nextEdit } = rebased);
    }
    const draftTarget = options.rollbackContext?.targets?.find(target => target.key === gestureKey && target.draftTransition);
    if (kind === 'text' && draftTarget) {
      const baseline = draftTarget.draftTransition.baselineState || runtime.confirmedUiStates?.get(gestureKey);
      if (baseline?.exists && baseline.value) {
        previous = { ...previous, ...baseline.value };
      } else {
        const originalText = String(previous.originalText ?? previous.sourceText ?? '');
        previous = { ...previous, text: originalText, currentText: originalText };
      }
    }
    const commitGeneration = options.rollbackContext?.targets?.[0]?.generation ??
      beginLiveEditCommit(runtime, gestureKey);
    const legacyTextCommit = kind === 'text' && isTypedTextCommit(options);
    const semanticNextText = kind === 'text'
      ? legacyTextCommit && typeof nextEdit.text === 'string'
        ? nextEdit.text.replace(/\r\n?/gu, '\n')
        : canonicalSemanticSourceText(nextEdit,
          nextEdit.textFrame === true || nextEdit.nativeTypeName === 'form',
          nextEdit.currentText, nextEdit.text, previous.currentText,
          previous.liveCommitted?.text, previous.richTextDocument?.text)
      : '';
    const gestureDigest = JSON.stringify(
      kind === 'text' && options.gestureKind === GestureKind.TEXT_COMMIT
        ? {
            deleted: !!nextEdit.deleted,
            text: semanticNextText,
            // A same-text retry with an explicit replacement font is a new
            // transaction, not a duplicate of the missing-glyph rejection.
            fontIdentity: textFontIdentity(nextEdit),
            fontOverride: nextEdit.fontOverride === true,
          }
        : {
            deleted: !!nextEdit.deleted,
            text: semanticNextText,
            x: nextEdit.targetSourceX ?? nextEdit.x,
            y: nextEdit.targetSourceY ?? nextEdit.y,
            w: nextEdit.targetSourceW ?? nextEdit.w,
            h: nextEdit.targetSourceH ?? nextEdit.h,
            color: nextEdit.color,
            colorOverride: nextEdit.colorOverride,
            fontSize: nextEdit.fontSize,
            fontSizeOverride: nextEdit.fontSizeOverride,
            fontKey: nextEdit.fontKey,
            fontWeight: nextEdit.fontWeight,
            fontStyle: nextEdit.fontStyle,
            fontOverride: nextEdit.fontOverride,
            textBlock: nextEdit.textBlock,
            textAlign: nextEdit.textAlign,
            verticalAlign: nextEdit.verticalAlign,
            textOverflow: nextEdit.textOverflow,
            lineHeight: nextEdit.lineHeight,
            maxLines: nextEdit.maxLines,
            fontResourceHashes: nextEdit.fontResourceHashes,
            resizeHandle: nextEdit.resizeHandle,
            resizeScale: nextEdit.resizeScale,
            resizeScaleX: nextEdit.resizeScaleX,
            resizeScaleY: nextEdit.resizeScaleY,
            resizeAnchorPdf: nextEdit.resizeAnchorPdf,
            pendingRotationDegrees: nextEdit.pendingRotationDegrees,
            fillColor: nextEdit.fillColor,
            strokeColor: nextEdit.strokeColor,
            strokeWidth: nextEdit.strokeWidth,
            fillEnabled: nextEdit.fillEnabled,
            strokeEnabled: nextEdit.strokeEnabled,
            opacity: nextEdit.opacity,
            richTextDocument: nextEdit.richTextDocument,
            pathSegments: nextEdit.pathSegments,
            dataUrl: nextEdit.dataUrl,
            pictureChange: options.pictureChange,
          },
    );
    const existingGesture = runtime.gestureCommits.get(gestureKey);
    if (
      existingGesture?.digest === gestureDigest &&
      Date.now() - existingGesture.createdAt < 1_000
    ) {
      return existingGesture.promise;
    }
    const pageId = nextEdit.pageId || livePageIdFromSourceId(sourceId, kind);
    const page = doc.pages.find(item => item.id === pageId);
    if (!page) throw new Error('The edited PDF page is no longer present.');
    const sourcePageId = previous.pageId || livePageIdFromSourceId(sourceId, kind) || pageId;
    const sourcePage = doc.pages.find(item => item.id === sourcePageId) || page;
    if (options.refreshBeforePrepare) {
      await runtime.ensurePageInspection(sourcePage, sourcePage.sourceIndex, { force: true });
      if (sourcePage.id !== page.id) await runtime.ensurePageInspection(page, page.sourceIndex, { force: true });
    }
    // During a cross-page move the object still belongs to its source-page
    // inspection until the delete+insert transaction commits. Resolve the
    // stable native identity there, never against the empty target page.
    const bindingEdit = {
      ...nextEdit,
      pageId: sourcePage.id,
      ...(kind === 'text'
        ? {
            semanticIdentityText: previous.currentText ??
              previous.liveCommitted?.text ??
              previous.text ??
              nextEdit.sourceText ??
              '',
          }
        : {}),
    };
    let stableId = null;
    if (kind === 'text') {
      // An unverified Fernwork frame exposes its native Form children while
      // its bundled font is unavailable. Diagnose (and retry) that frame before
      // the Form-local resolver can claim a child as an ordinary nested edit.
      let unavailableFont = liveFrameFontUnavailable(
        runtime.pageInspections.get(sourcePage.id), bindingEdit.semanticIdentityText,
      );
      if (unavailableFont) {
        await runtime.ensurePageInspection(sourcePage, sourcePage.sourceIndex, { force: true });
        unavailableFont = liveFrameFontUnavailable(
          runtime.pageInspections.get(sourcePage.id), bindingEdit.semanticIdentityText,
        );
        if (unavailableFont) {
          throw Object.assign(new Error(unavailableFont.message), {
            code: unavailableFont.code || 'font-unavailable',
            details: { family: unavailableFont.family || '' },
          });
        }
      }
      const frameInspection = runtime.pageInspections.get(sourcePage.id);
      const verifiedFrame = liveFrameMatchingSemanticText(
        frameInspection,
        bindingEdit.semanticIdentityText,
        object => object.textFrame === true && Boolean(object.stableId) &&
          liveFrameIsWhereTextWas(frameInspection, object, previous),
      );
      if (verifiedFrame) {
        stableId = verifiedFrame.stableId;
        runtime.stableBySemanticSourceId?.set(sourceId, stableId);
      }
    }
    if (kind === 'text' && !stableId) {
      const bound = await bindSemanticTextTarget({
        type: 'text', sourceId, pageId: sourcePage.id, item: bindingEdit, edit: bindingEdit,
      // A failed binding is thrown and reported once by the commit's caller (one message, not a warning beside it).
      });
      stableId = bound?.stableId || null;
    }
    stableId ||= resolveLiveStableId(runtime, sourceId, bindingEdit, kind);
    if (!stableId && kind === 'text') {
      // A reopened text frame whose built-in font could not be fetched is not
      // bound. Validate it once more (the font may be reachable again), and
      // otherwise say why instead of reporting a binding failure.
      let unavailableFont = liveFrameFontUnavailable(
        runtime.pageInspections.get(sourcePage.id), bindingEdit.semanticIdentityText,
      );
      if (unavailableFont) {
        await runtime.ensurePageInspection(sourcePage, sourcePage.sourceIndex, { force: true });
        stableId = resolveLiveStableId(runtime, sourceId, bindingEdit, kind);
        unavailableFont = stableId ? null : liveFrameFontUnavailable(
          runtime.pageInspections.get(sourcePage.id), bindingEdit.semanticIdentityText,
        );
      }
      if (unavailableFont) {
        throw Object.assign(new Error(unavailableFont.message), {
          code: unavailableFont.code || 'font-unavailable',
          details: { family: unavailableFont.family || '' },
        });
      }
    }
    if (!stableId) {
      throw new Error(`The ${kind} edit target could not be uniquely bound to a PDFium object.`);
    }
    const crossesPages = sourcePage.id !== page.id;
    const sourceInspection = liveCommitInspection(runtime, sourcePage.id) ||
      await runtime.ensurePageInspection?.(sourcePage, sourcePage.sourceIndex);
    const targetInspection = crossesPages ? runtime.pageInspections.get(page.id) : sourceInspection;
    const inspectedObject = liveObjectDescriptor(sourceInspection, stableId);
    const currentObject = inspectedObject || (
      [nextEdit?.stableId, nextEdit?.liveStableId].includes(stableId) &&
          (nextEdit?.matrix || nextEdit?.pageMatrix)
        ? nextEdit
        : [previous?.stableId, previous?.liveStableId].includes(stableId) &&
            (previous?.matrix || previous?.pageMatrix)
          ? previous
        : null
    );
    const sourceTexts = kind === 'text'
      ? textCommitSourceTexts({ previous, nextEdit, currentObject, semanticNextText })
      : { uiPreviousText: '', previousText: '', semanticNativeNextText: '', beforeLocator: {} };
    const { uiPreviousText, previousText, semanticNativeNextText } = sourceTexts;
    const liveBeforeSemanticLocator = sourceTexts.beforeLocator;
    const liveAfterSemanticLocator = kind === 'text'
      ? {
          ...liveBeforeSemanticLocator,
          sourceText: semanticNativeNextText,
          sourceX: firstFinite(nextEdit.targetSourceX, nextEdit.sourceX, nextEdit.x, 0),
          sourceY: firstFinite(nextEdit.targetSourceY, nextEdit.sourceY, nextEdit.y, 0),
          sourceW: firstFinite(nextEdit.targetSourceW, nextEdit.sourceW, nextEdit.w, 1),
          sourceH: firstFinite(nextEdit.targetSourceH, nextEdit.sourceH, nextEdit.h, 1),
        }
      : {};
    // Umbau U5a2: the commands and their inverses (model/source-edit-commands.js). It returns synchronously filled when
    // no step needed the engine (a snapshot, an image resource, carried marks): then nothing is awaited here, exactly
    // as before the move.
    const builtCommands = {};
    const buildingCommands = buildSourceEditCommands({
      runtime, doc, kind, sourceId, previous, nextEdit, options, gestureKey, pageId, page, sourcePage, crossesPages,
      stableId, currentObject, sourceInspection, legacyTextCommit, semanticNextText, uiPreviousText, previousText,
      semanticNativeNextText, liveBeforeSemanticLocator, liveAfterSemanticLocator,
    }, builtCommands, {
      checkpointToPdfSnapshotResource, imageDataUrlToRgbaResource, paragraphLineDeletionCommands,
      textMarkupChangeCommands, textMarkupTransitionChanges,
    });
    if (!builtCommands.complete) await buildingCommands;
    const {
      commands, inverseCommands, committedImageResourceHash, committedRichTextDocument, canonicalTextBaseline,
      markupChanges, companionPlan, partMarks,
    } = builtCommands;
    // The marks as the engine places them, in this step's history and on screen.
    const exactMarks = (annotations, estimated) => withExactMarks(annotations, companionPlan, pageId, point =>
      displayRectForSourceRect(page, { ...pdfPointToSourceTopLeft(page, point), w: 0, h: 0 }), estimated);
    // Marks on the parts behind the line, where they still are as this step found them.
    const partMarksMoved = annotations => (partMarks?.length ? withExactMarks(annotations, { annotations: partMarks }, pageId, point =>
      displayRectForSourceRect(page, { ...pdfPointToSourceTopLeft(page, point), w: 0, h: 0 }), doc.annotations) : annotations);
    const partsMoved = textEdits => withPartsMoved(textEdits, companionPlan, pageId, point =>
      displayRectForSourceRect(page, { ...pdfPointToSourceTopLeft(page, point), w: 0, h: 0 }), point => pdfPointToSourceTopLeft(page, point));
    const estimatedMarks = options.uiTransition?.after?.annotations;
    const uiTransition = markupChanges.length && companionPlan && estimatedMarks
      ? { ...options.uiTransition, after: { ...options.uiTransition.after, annotations: exactMarks(estimatedMarks) } }
      : options.uiTransition;
    let confirmedStateProjection = null;
    let confirmedPatchedInspection = null;
    // Bold or italic for letters of the line: the line knows it with the commit, not only when the page has been read again.
    const styleCommand = commands.find(command => command.targetId === stableId && command.payload?.characterStyle)?.payload;
    const committedCharacterStyle = styleCommand ? { ...styleCommand.characterStyle, text: styleCommand.text } : null;
    const finalizeUiTransition = (result, optimisticTransition) => {
      const finalEffect = (result.effects || []).filter(effect => effect?.stableId === stableId).at(-1);
      const confirmedBinding = finalEffect?.afterBinding;
      if (finalEffect?.afterBindingError || !confirmedBinding?.descriptor || confirmedBinding.pageId !== page.id) {
        throw new Error(finalEffect?.afterBindingError?.message || 'The committed PDF object metadata is unavailable.');
      }
      const inspection = inspectionAfterCommittedEffects(
        targetInspection || { ...confirmedBinding.page, objects: [] },
        stableId,
        result.effects || [],
        committedCharacterStyle,
      );
      confirmedPatchedInspection = inspection;
      const object = liveObjectDescriptor(inspection, stableId);
      const confirmedMatrix = object?.pageMatrix || object?.matrix;
      const confirmedTextBaseline = kind === 'text' &&
        Number.isFinite(Number(confirmedMatrix?.e)) && Number.isFinite(Number(confirmedMatrix?.f))
        ? pdfPointToSourceTopLeft(page, { x: Number(confirmedMatrix.e), y: Number(confirmedMatrix.f) })
        : canonicalTextBaseline;
      const displayBounds = object ? liveObjectBounds(inspection, object) : null;
      const sourceBounds = displayBounds ? sourceRectForDisplayRect(page, displayBounds) : null;
      const movementOnly = options.gestureKind === GestureKind.MOVE;
      const preservesRequestedTextFrame = kind === 'text' && currentObject?.textFrame === true &&
        nextEdit.textBlock === true && [
        GestureKind.RESIZE,
        GestureKind.TEXT_COMMIT,
        GestureKind.STYLE,
        GestureKind.POLICY,
      ].includes(options.gestureKind);
      const preservesRequestedGeometry = movementOnly || preservesRequestedTextFrame;
      const geometry = object ? deriveEditGeometryFromDescriptor(page, inspection, object) : null;
      const grown = preservesRequestedTextFrame ? grownTextFramePatch(nextEdit, commands, object) : null;
      const grownSource = grown ? sourceRectForDisplayRect(page, grown) : null;
      // A TextFrame with visible overflow can paint outside its requested
      // block. PDFium's object bounds describe that paint, not the editable
      // frame written in the command; adopting them makes the handle jump and
      // feeds an ever-growing box into the next rapid resize.
      const finalDisplayBounds = grown || (preservesRequestedGeometry
        ? {
            x: firstFinite(nextEdit.x, displayBounds?.x, 0),
            y: firstFinite(nextEdit.y, displayBounds?.y, 0),
            w: firstFinite(nextEdit.w, displayBounds?.w, 1),
            h: firstFinite(nextEdit.h, displayBounds?.h, 1),
            // Shown higher until now (expectedGrownFrame), and the worker kept the height: its two sizes go back together.
            ...(preservesRequestedTextFrame && Number.isFinite(nextEdit.blockSize) ? { inlineSize: nextEdit.inlineSize, blockSize: nextEdit.blockSize } : {}),
          }
        : geometry || displayBounds);
      const finalSourceBounds = grownSource || (preservesRequestedGeometry
        ? {
            x: firstFinite(nextEdit.targetSourceX, sourceBounds?.x, nextEdit.sourceX, 0),
            y: firstFinite(nextEdit.targetSourceY, sourceBounds?.y, nextEdit.sourceY, 0),
            w: firstFinite(nextEdit.targetSourceW, nextEdit.sourceW, sourceBounds?.w, 1),
            h: firstFinite(nextEdit.targetSourceH, nextEdit.sourceH, sourceBounds?.h, 1),
          }
        : geometry
          ? {
              x: geometry.targetSourceX,
              y: geometry.targetSourceY,
              w: geometry.targetSourceW,
              h: geometry.targetSourceH,
            }
          : sourceBounds);
      const matrixA = Number(object?.matrix?.a);
      const matrixB = Number(object?.matrix?.b);
      const rawOrientation = Number.isFinite(matrixA) && Number.isFinite(matrixB) &&
        Math.hypot(matrixA, matrixB) > 0.000001
        ? Number(page.rotation || 0) - Math.atan2(matrixB, matrixA) * 180 / Math.PI
        : NaN;
      const orientationDegrees = Number.isFinite(rawOrientation)
        ? ((rawOrientation + 180) % 360 + 360) % 360 - 180
        : options.projectedState?.value?.orientationDegrees;
      const state = clonePlain(options.projectedState || {
        exists: true,
        value: nextEdit,
        layerPlacements: [],
      }, {});
      state.exists = true;
      state.value = {
        ...(state.value || nextEdit),
        sourceId,
        pageId,
        liveStableId: stableId,
        pendingRotationDegrees: undefined,
        ...(finalDisplayBounds || {}),
        // Umbau U4a1: the outline of a line frame follows its glyphs (null clears a box of an earlier state).
        // u4a1-review-leftovers: a frame a grip resized (no longer a line PDFium measures) keeps the box the grip drew,
        // carried to the frame it got, so letting go does not move the selection frame.
        ...(kind === 'text' ? { lineGlyphBox: lineGlyphBoxForInspection(inspection, object, finalDisplayBounds) ||
          (nextEdit?.lineGlyphBox?.followsFrame ? glyphBoxFollowingFrame(nextEdit.lineGlyphBox, finalDisplayBounds) : null) } : {}),
        ...(finalSourceBounds ? {
          targetSourceX: finalSourceBounds.x,
          targetSourceY: finalSourceBounds.y,
          targetSourceW: finalSourceBounds.w,
          targetSourceH: finalSourceBounds.h,
        } : {}),
        ...(kind === 'image' ? {
          dataUrl: '', previewDataUrl: '',
          opacity: nativeImageOpacityControlValue(null, object),
          opacityMode: NATIVE_IMAGE_OPACITY_MODE,
        } : {}),
        ...(kind === 'text' ? {
          // A text block keeps its opacity in its characters' colour, so the
          // object's graphics state reads 1 and only the request knows the value.
          opacity: nextEdit.textBlock === true && options.gestureKind === GestureKind.STYLE &&
              typeof nextEdit.opacity === 'number'
            ? nextEdit.opacity
            : projectedNativeTextOpacity(null, object),
          currentText: semanticNextText,
          ...(committedRichTextDocument ? { richTextDocument: committedRichTextDocument } : {}),
          dataUrl: '',
          sourceCoverDataUrl: '',
          preserveSourceAppearance: false,
          ...(confirmedTextBaseline ? {
            targetSourceBaselineX: confirmedTextBaseline.x,
            targetSourceBaselineY: confirmedTextBaseline.y,
          } : {}),
        } : {}),
        ...(Number.isFinite(orientationDegrees) ? { orientationDegrees } : {}),
        ...(object ? { primitives: primitivesFromDescriptor(object) } : {}),
        liveCommitted: {
          text: kind === 'text' ? semanticNativeNextText : undefined,
          uiText: kind === 'text' ? semanticNextText : undefined,
          resourceHash: kind === 'image' ? committedImageResourceHash : undefined,
          x: finalSourceBounds?.x ?? nextEdit.targetSourceX ?? nextEdit.x,
          y: finalSourceBounds?.y ?? nextEdit.targetSourceY ?? nextEdit.y,
          w: finalSourceBounds?.w ?? nextEdit.targetSourceW ?? nextEdit.w,
          h: finalSourceBounds?.h ?? nextEdit.targetSourceH ?? nextEdit.h,
        },
      };
      // Preserve the angle chosen in this editing session separately from a scan's intrinsic turn.
      if (kind === 'image' || object?.typeName === 'form') {
        const steps = options.coalescedTransformSteps || [{ gestureKind: options.gestureKind, next: nextEdit }];
        const turn = steps.reduce((sum, step) => step.gestureKind === GestureKind.ROTATE
          ? sum + Number(step.next.pendingRotationDegrees || 0) : sum, 0);
        if (turn) state.value.pictureTurn = normalizedDelta((previous.pictureTurn || 0) + turn);
      }
      confirmedStateProjection = state;
      const confirmedTransition = clonePlain(optimisticTransition, {});
      const collectionName = kind === 'text' ? 'textEdits' : kind === 'image' ? 'imageEdits' : 'objectEdits';
      if (!confirmedTransition.after?.[collectionName]?.[sourceId]) {
        throw new Error(`The optimistic PDF UI transition does not own ${collectionName}.${sourceId}.`);
      }
      confirmedTransition.after[collectionName][sourceId] = clonePlain(state.value, {});
      return confirmedTransition;
    };
    const commitStartedAt = performance.now();
    const commitPromise = runtime.kernel.execute({
      commands,
      inverseCommands,
      label: options.gestureReason || `${kind} edit`,
      uiTransition,
      finalizeUiTransition,
    }).then(async result => {
      if (builtCommands.noRoomBelow) options.noteNoRoomBelow?.();
      const kernelFinishedAt = performance.now();
      const selectionType = kind === 'image' ? 'imageRegion' : kind === 'object' ? 'nativeObject' : 'text';
      const activeSelectionKey = selectionItemKey({ type: selectionType, sourceId });
      // A worker acknowledgement may arrive after the next pointer-down but
      // before pointer-up creates its optimistic generation. Do not publish
      // an inspection/state that can replace the element under that pointer;
      // input continues on the predicted DOM and the acknowledgement joins
      // the normal queue immediately after release.
      while (interactionDraftRuntime.hasActiveSelectionKey(activeSelectionKey)) {
        await nextFrame();
      }
      if (result.uiTransitionFinalizationError) {
        reinspectUnfinalizedCommitPages(runtime, doc, result);
        // Native commit succeeded. Keep the already-visible optimistic value
        // as this revision's UI projection, close any draft history merge, and
        // let the queue persist its revision marker. Canonical refinement is
        // unavailable, so no owned fields are rewritten and no second Undo
        // step is introduced.
        const optimisticCommittedState = clonePlain(options.projectedState || {
          exists: true,
          value: nextEdit,
          layerPlacements: [],
        }, {});
        if (kind === 'text' && optimisticCommittedState.exists !== false) {
          // Text-loss fix leftovers (2): what was written does not depend on the missing binding: the text and the
          // rich-text document of the commands, as on the confirmed path (fix 1). Before, the prediction's document
          // stood as confirmed; in a frame the next typing or style failed against it ("Rich-text command text must
          // equal its canonical plain-text projection", "no longer matches its confirmed formatting") and was lost.
          optimisticCommittedState.value = {
            ...(optimisticCommittedState.value || nextEdit),
            currentText: semanticNextText,
            ...(committedRichTextDocument ? { richTextDocument: committedRichTextDocument } : {}),
            liveCommitted: {
              ...(optimisticCommittedState.value?.liveCommitted || {}),
              text: semanticNativeNextText,
              uiText: semanticNextText,
            },
          };
          rememberConfirmedUiState(runtime, gestureKey, optimisticCommittedState, commitGeneration);
          if (options.projectedState?.exists) {
            textObjectStores.forDoc(doc.id).rememberConfirmedPrediction(
              sourceId, options.projectedState.value, optimisticCommittedState.value,
            );
          }
          setDocs(currentDocs => docsWithConfirmedSourceEdit(currentDocs, {
            runtime, docId: doc.id, kind, sourceId, pageId, gestureKey, commitGeneration, selectionType,
            committedState: optimisticCommittedState, rollbackContext: options.rollbackContext,
            projectedState: options.projectedState,
          }));
          return true;
        }
        rememberConfirmedUiState(runtime, gestureKey, optimisticCommittedState, commitGeneration);
        setDocs(currentDocs => docsWithFinalizedHistory(currentDocs, doc.id, options.rollbackContext));
        return true;
      }
      const patchedInspection = confirmedPatchedInspection || inspectionAfterCommittedEffects(
        targetInspection, stableId, result.effects || [], committedCharacterStyle,
      );
      const committedPageEpoch = Number(result.pageEpochs?.[pageId] || 0);
      const inspectedPageEpoch = Number(targetInspection?.pageEpoch || 0);
      // Deep Form edits clone the selected draw instance. Its object locator
      // and projected page matrix must be read back before the drag preview is
      // removed; a locally patched descriptor would retain stale ancestry.
      const requiresImmediateRebind = requiresImmediateCommittedPageInspection({
        crossesPages,
        nested: currentObject?.nested === true,
        committedPageEpoch,
        inspectedPageEpoch,
        result,
        pageIndex: page.sourceIndex,
      });
      // "Edit as paragraph" also deleted the paragraph's other lines; drop them from the patched inspection
      // until the deferred page inspection replaces it.
      const paragraphDeletedIds = new Set(options.paragraphLines?.length
        ? commands.filter(command => command.type === CommandType.OBJECT_DELETE).map(command => command.targetId) : []);
      let inspection = paragraphDeletedIds.size && patchedInspection
        ? { ...patchedInspection, objects: (patchedInspection.objects || [])
          .filter(object => !paragraphDeletedIds.has(object.stableId)) }
        : patchedInspection;
      let inspectionMs = 0;
      let inspectionDegraded = false;
      if (requiresImmediateRebind) {
        const inspectionStartedAt = performance.now();
        try {
          // Umbau U5a3: the whole re-inspection publishes through the seam too (nothing to patch from: null).
          inspection = await runtime.ensurePageInspection(page, page.sourceIndex, {
            force: true,
            publish: (inspectedPageId, inspected) => publishCommittedInspection(runtime, inspectedPageId, inspected, {
              base: targetInspection, changedStableIds: null,
            }),
          });
        } catch (error) {
          // The kernel transaction and journal entry are already committed.
          // Keep their UI/history transition and retry handle hydration rather
          // than reporting a failed edit and rolling React back to revision N.
          inspectionDegraded = true;
          inspection = patchedInspection;
          reportCommittedInspectionFailure(runtime, page, result, error);
        }
        inspectionMs = Math.round(performance.now() - inspectionStartedAt);
      } else if (inspection) {
        // XC-6 rest: the target was bound among the objects under a click (liveCommitInspection). Only those are
        // patched and stand for the page at the new revision; the whole inspection (scheduled below) replaces them.
        // Umbau U5a3: both the patched page and the hit inspection publish through the seam for U5e.
        // U5e: a text replacement may advance the page epoch; this branch then runs only on the worker's proof that
        // every untouched object kept its place (requiresImmediateCommittedPageInspection), so the patched page is
        // still its base with the commit's objects changed and keeps the delta (the receivers check it).
        const pageEpochKept = committedPageEpoch === inspectedPageEpoch ||
          hasTopologyPreservingReplacementProof(result, page.sourceIndex);
        publishCommittedInspection(runtime, pageId, inspection.hitInspection
          ? { ...inspection, revision: Number(result.committedRevision ?? runtime.engine?.revision) }
          : inspection, {
          base: targetInspection,
          pageEpochKept,
          effects: result.effects,
          // U5e S0: a hit inspection and a page inspected in batches publish no delta (null: rebuild).
          changedStableIds: committedChangedStableIds(result.effects, paragraphDeletedIds, {
            pageEpochChanged: !pageEpochKept,
            hitInspection: Boolean(inspection.hitInspection),
            batched: inspection.inspectionBatch?.complete === false,
          }),
        });
      }
      // A move onto another page also changed the page it left: until then nothing published or scheduled an
      // inspection of that page, whose line list kept the object as a text object without ink (note
      // moved-line-leftover-after-the-way-back). Its inspection without the object now, the whole one when idle.
      if (crossesPages) publishSourcePageAfterCrossPageMove(runtime, sourcePage, stableId, result);
      window.__fernworkLastLivePdfTiming = {
        kind,
        objectCount: inspection?.objects?.length || 0,
        kernelMs: Math.round(kernelFinishedAt - commitStartedAt),
        inspectionMs,
        totalMs: Math.round(performance.now() - commitStartedAt),
        reinspectionDeferred: !requiresImmediateRebind,
        inspectionDegraded,
        workerTiming: result.diagnostics?.timing || null,
      };
      window.__fernworkLastLivePdfTransaction = {
        transactionId: result.transactionId,
        committedRevision: result.committedRevision,
        effectDigest: result.effectDigest,
        dirtyPages: result.dirtyPages,
        normalEditPath: 'semantic-kernel-session',
      };
      window.__fernworkLastPdfApplyReport = {
        activeEngine: PDF_TRUE_EDIT_PRIMARY_ENGINE,
        normalEditPath: 'semantic-kernel-session',
        revision: result.committedRevision,
        summary: {
          trueObjectEdits: 1,
          appearanceFallbacks: 0,
          replacementOverlays: 0,
          regionRasterFallbacks: 0,
          unsupported: 0,
        },
        operations: (result.effects || []).map(effect => ({
          type: effect.typeName === 'text' ? 'text' : 'object',
          engine: PDF_TRUE_EDIT_PRIMARY_ENGINE,
          fidelity: PDF_TRUE_EDIT_FIDELITY.TRUE_OBJECT_EDIT,
          stableId: effect.stableId,
          action: effect.action,
          mutationMode: effect.action === CommandType.OBJECT_TRANSFORM
            ? effect.nested
              ? 'pdfium-transform-form-object'
              : 'pdfium-transform-page-object'
            : effect.action === CommandType.OBJECT_DELETE
              ? effect.nested
                ? 'pdfium-remove-form-object'
                : 'pdfium-remove-page-object'
              : 'pdfium-session-page-object',
        })),
      };
      const committedState = clonePlain(confirmedStateProjection, {});
      rememberConfirmedUiState(runtime, gestureKey, committedState, commitGeneration);
      // A20: a history snapshot taken while this step was open holds its prediction; Undo/Redo restore this instead.
      if (kind === 'text' && options.projectedState?.exists && committedState.exists !== false) {
        textObjectStores.forDoc(doc.id).rememberConfirmedPrediction(sourceId, options.projectedState.value, committedState.value);
      }
      if (markupChanges.length) rememberCommittedTextMarkup(runtime, uiTransition);
      // The first resize of a PDF.js text run promotes it to an owned native
      // frame. A successor gesture can already own the latest optimistic
      // generation when that promotion is acknowledged. Carry only the
      // authoritative binding/baseline into that newer prediction: replacing
      // its geometry would lose the successor delta, while omitting the
      // binding makes the row briefly change selection identity.
      const pendingSuccessor = runtime.pendingObjectEdits?.get(gestureKey);
      const successorEdit = pendingLatestEdit(pendingSuccessor);
      if (successorEdit) {
        setPendingLatestEdit(pendingSuccessor, {
          ...successorEdit,
          sourceId,
          pageId,
          liveStableId: committedState.value?.liveStableId || successorEdit.liveStableId,
          objectId: committedState.value?.objectId || successorEdit.objectId,
          objectIndex: committedState.value?.objectIndex ?? successorEdit.objectIndex,
          ...(committedState.value?.textFrame === true ? { textFrame: true, textBlock: true } : {}),
          ...(committedState.value?.liveCommitted
            ? { liveCommitted: clonePlain(committedState.value.liveCommitted, {}) }
            : {}),
        });
      }
      const markedDoc = { ...doc, annotations: partMarksMoved(doc.annotations) };
      for (const [index, annotation] of (markedDoc.annotations || []).entries()) {
        if (annotation !== doc.annotations[index]) rememberConfirmedUiState(runtime, `annotation:${annotation.id}`, captureAnnotationUiState(markedDoc, annotation.id));
      }
      for (const [key, state] of companionPlan ? [...(runtime.confirmedUiStates || [])] : []) {
        const value = key.startsWith('text:') && state?.value ? partsMoved({ [key]: state.value })[key] : state?.value;
        if (value !== state?.value) rememberConfirmedUiState(runtime, key, { ...state, value });
      }
      setDocs(currentDocs => docsWithConfirmedSourceEdit(currentDocs, {
        runtime, docId: doc.id, kind, sourceId, pageId, gestureKey, commitGeneration, selectionType, committedState,
        rollbackContext: options.rollbackContext, projectedState: options.projectedState,
      }).map(currentDoc => {
        if (uiTransition === options.uiTransition || currentDoc.id !== doc.id) return currentDoc;
        const annotations = exactMarks(currentDoc.annotations, estimatedMarks);
        return annotations === currentDoc.annotations ? currentDoc : { ...currentDoc, annotations };
      }).map(currentDoc => {
        if (currentDoc.id !== doc.id) return currentDoc;
        const [textEdits, annotations] = [partsMoved(currentDoc.textEdits), partMarksMoved(currentDoc.annotations)];
        return textEdits === currentDoc.textEdits && annotations === currentDoc.annotations ? currentDoc
          : { ...currentDoc, textEdits, annotations };
      }));
      if (!requiresImmediateRebind) {
        scheduleLivePageReinspection(runtime, page, null, error => {
          reportCommittedInspectionFailure(runtime, page, result, error);
        });
      }
      return true;
    });
    setLiveCommitCount(count => count + 1);
    const queueOwnsCommit = options.queueOwnsCommit === true;
    if (!queueOwnsCommit) {
      runtime.pendingCommits.add(commitPromise);
      runtime.onNativeQueueChanged?.();
    }
    const settleCommit = () => {
      if (!queueOwnsCommit) {
        runtime.pendingCommits.delete(commitPromise);
        if (runtime.gestureCommits.get(gestureKey)?.promise === commitPromise) {
          runtime.gestureCommits.delete(gestureKey);
        }
        runtime.onNativeQueueChanged?.();
      }
      setLiveCommitCount(count => Math.max(0, count - 1));
    };
    commitPromise.then(settleCommit, settleCommit);
    if (!queueOwnsCommit) {
      runtime.gestureCommits.set(gestureKey, {
        digest: gestureDigest,
        createdAt: Date.now(),
        promise: commitPromise,
      });
    }
    return commitPromise;
  };
}

/** Umbau U5a3: the documents once the commit closed its optimistic history step (no canonical refinement). */
export function docsWithFinalizedHistory(currentDocs, docId, rollbackContext) {
  return currentDocs.map(currentDoc => currentDoc.id === docId
    ? finalizeOptimisticUiHistory(currentDoc, rollbackContext)
    : currentDoc);
}

/**
 * Umbau U5a3: the documents once PDFium confirmed one source edit (the commit's former setDocs updater). It reads the
 * runtime's commit generations, the Inspector drafts and the pointer drafts when React runs it, as before, and writes
 * nothing but the debug style trace.
 */
export function docsWithConfirmedSourceEdit(currentDocs, {
  runtime, docId, kind, sourceId, pageId, gestureKey, commitGeneration, selectionType, committedState, rollbackContext,
  projectedState,
}) {
  return currentDocs.map(currentDoc => {
    if (currentDoc.id !== docId) return currentDoc;
    const historyDoc = finalizeOptimisticUiHistory(currentDoc, rollbackContext);
    const collectionName = kind === 'text'
      ? 'textEdits'
      : kind === 'image'
        ? 'imageEdits'
        : 'objectEdits';
    const currentEdit = historyDoc[collectionName]?.[sourceId];
    if (!currentEdit) return historyDoc;
    // A later gesture may already have updated this object while the
    // PDFium inspection for this commit was still in flight. A draft on the
    // Inspector counts too: it gets its generation only when it commits.
    if (!isLatestLiveEditCommit(runtime, gestureKey, commitGeneration) ||
        runtime.uiDraftTargets?.has(gestureKey)) {
      traceStyleStep('applied-not-latest', { sourceId, generation: commitGeneration, value: styleTraceOf(committedState.value) });
      // Umbau U2c4: a text keeps what PDFium confirmed (the frame, its rich-text document, its place) under the
      // fields the newer steps changed against this step's prediction. Before, only the binding came over and the
      // next step started from the prediction (+3.7 pt, "no longer matches its confirmed formatting").
      const prediction = kind === 'text' && projectedState?.exists ? projectedState.value : null;
      if (prediction && committedState.value && typeof committedState.value === 'object') {
        return {
          ...historyDoc,
          [collectionName]: {
            ...historyDoc[collectionName],
            [sourceId]: {
              ...rebaseOpenStep(prediction, currentEdit, clonePlain(committedState.value, currentEdit)),
              sourceId,
              pageId,
            },
          },
        };
      }
      return {
        ...historyDoc,
        [collectionName]: {
          ...historyDoc[collectionName],
          [sourceId]: {
            ...currentEdit,
            sourceId,
            pageId,
            liveStableId: committedState.value?.liveStableId || currentEdit.liveStableId,
            objectId: committedState.value?.objectId || currentEdit.objectId,
            objectIndex: committedState.value?.objectIndex ?? currentEdit.objectIndex,
            ...(committedState.value?.textFrame === true ? { textFrame: true, textBlock: true } : {}),
            ...(committedState.value?.liveCommitted
              ? { liveCommitted: clonePlain(committedState.value.liveCommitted, {}) }
              : {}),
          },
        },
      };
    }
    // Pointer-down precedes creation of the next optimistic generation.
    // If the preceding commit lands during that narrow interval, replacing
    // the selected node with its acknowledged geometry cancels the active
    // gesture and can lose its delta. The pointer draft is the newer state;
    // its release publishes and generations it normally.
    if (interactionDraftRuntime.hasActiveSelectionKey(
      selectionItemKey({ type: selectionType, sourceId }),
    )) return historyDoc;
    traceStyleStep('applied-latest', { sourceId, generation: commitGeneration, value: styleTraceOf(committedState.value) });
    return {
      ...historyDoc,
      [collectionName]: {
        ...historyDoc[collectionName],
        [sourceId]: clonePlain(committedState.value, currentEdit),
      },
    };
  });
}
