// @ts-check

function firstFinite(...values) {
  for (const value of values) {
    if (Number.isFinite(value)) return value;
  }
  return undefined;
}

/**
 * The shape every text edit takes when a saved session is loaded (rehydratePdfDoc). Recovery compares the loaded
 * state with journal snapshots that were taken from the live, not yet normalized state; both sides go through this
 * rule first, so the load step alone never reads as a difference. Idempotent.
 */
export function normalizeRecoveredTextEdit(edit) {
  const currentText = String(edit?.currentText ?? edit?.text ?? edit?.sourceText ?? '');
  const originalText = String(edit?.originalText ?? edit?.sourceText ?? edit?.text ?? '');
  const fontSize = firstFinite(edit?.primitives?.fontSize, edit?.sourceFontSize, edit?.fontSize);
  return {
    ...edit,
    currentText,
    sourceText: originalText,
    originalText,
    primitives: {
      ...(edit?.primitives || {}),
      ...(Number.isFinite(fontSize) ? { fontSize } : {}),
    },
  };
}

export function normalizeRecoveredTextEdits(textEdits) {
  if (!textEdits || typeof textEdits !== 'object' || Array.isArray(textEdits)) return textEdits;
  return Object.fromEntries(Object.entries(textEdits)
    .map(([sourceId, edit]) => [sourceId, normalizeRecoveredTextEdit(edit)]));
}

/**
 * What the workspace record keeps of a text edit (serializePdfDoc): the rendered pictures stay behind. A saved edit
 * therefore never carries `dataUrl`/`sourceCoverDataUrl`/`previewDataUrl`, while the journal's snapshot of the live
 * state does (often as ""), so the whole-entry comparison of an Undo that removes the edit failed on them.
 */
export function persistedTextEdit(edit) {
  const { dataUrl, sourceCoverDataUrl, previewDataUrl, ...serializable } = edit || {};
  return serializable;
}

/** What the workspace record keeps of an image edit (serializePdfDoc). */
export function persistedImageEdit(edit) {
  const { previewDataUrl, ...serializable } = edit || {};
  const liveCommitted = serializable.liveCommitted
    ? Object.fromEntries(Object.entries(serializable.liveCommitted).filter(([key]) => key !== 'dataUrl'))
    : serializable.liveCommitted;
  return { ...serializable, liveCommitted };
}

function mapEntries(record, map) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record;
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, map(value)]));
}

/**
 * An editable snapshot (doc state, transition side or history entry) in the shape a saved session has after
 * loading: saved (serializePdfDoc) and loaded (rehydratePdfDoc). Idempotent.
 */
export function normalizeRecoveredSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  return {
    ...snapshot,
    ...(snapshot.textEdits
      ? { textEdits: mapEntries(snapshot.textEdits, edit => normalizeRecoveredTextEdit(persistedTextEdit(edit))) }
      : {}),
    ...(snapshot.imageEdits ? { imageEdits: mapEntries(snapshot.imageEdits, persistedImageEdit) } : {}),
  };
}

export function normalizeRecoveredUiTransition(transition) {
  if (!transition || typeof transition !== 'object') return transition;
  return {
    ...transition,
    ...(transition.before ? { before: normalizeRecoveredSnapshot(transition.before) } : {}),
    ...(transition.after ? { after: normalizeRecoveredSnapshot(transition.after) } : {}),
    ...(transition.optimisticAfter
      ? { optimisticAfter: normalizeRecoveredSnapshot(transition.optimisticAfter) }
      : {}),
  };
}

/**
 * Resolves the only two durable UI phases that may accompany a committed
 * native transaction whose workspace revision marker still trails it.
 */
export function resolveCommittedUiProjection({
  currentState,
  transition,
  historyBaselineMatches,
  firstMismatch,
  applyDifference,
}) {
  if (!historyBaselineMatches || !transition?.before || !transition?.after) return null;
  const optimisticAfter = transition.optimisticAfter;
  if (
    !firstMismatch(currentState, transition.after, transition.before) &&
    (!optimisticAfter || !firstMismatch(currentState, transition.after, optimisticAfter))
  ) {
    return { phase: 'confirmed', state: currentState };
  }
  if (
    optimisticAfter &&
    !firstMismatch(currentState, optimisticAfter, transition.before) &&
    !firstMismatch(currentState, optimisticAfter, transition.after)
  ) {
    return {
      phase: 'optimistic',
      state: applyDifference(currentState, optimisticAfter, transition.after),
    };
  }
  return null;
}

const OWNED_FIELD_LABELS = {
  textEdits: 'text',
  objectEdits: 'object',
  imageEdits: 'image',
  annotations: 'annotation or comment',
  pages: 'page list',
  metadata: 'document properties',
  formValues: 'form field',
  formDesignerWidgets: 'form field layout',
  bookmarks: 'bookmarks',
  layerOrder: 'layer order',
  layerPresentation: 'layer visibility',
  layoutGuides: 'guides',
  nativeGroups: 'group',
  nativeObjectDuplications: 'duplicated object',
  nativePathDetachments: 'shape',
  pageStamps: 'page stamp',
  ocrLayers: 'text recognition layer',
  pageMarkup: 'measurement or markup',
  imagePreferences: 'image setting',
  objectAspectRatios: 'aspect ratio setting',
};

const HISTORY_STEP_LABELS = { undo: 'Undo', redo: 'Redo', edit: 'edit' };

function quoted(text) {
  const value = String(text || '').replace(/\s+/gu, ' ').trim();
  if (!value) return '';
  return value.length > 40 ? `“${value.slice(0, 39)}…”` : `“${value}”`;
}

/**
 * A user-facing line for one recovery fallback: which step and which object took the state after that step although
 * the saved editor state did not line up with it. `path` is firstOwnedSnapshotMismatch's path
 * (`textEdits.<id>.field`, `annotations["id"]`, …); `state` is the editable snapshot the fallback produced.
 */
export function describeRecoveryFallback({ path, historyMode, state, beforeState }) {
  const topKey = String(path || '').split(/[.[]/u)[0] || '';
  const label = OWNED_FIELD_LABELS[topKey] || 'editor state';
  const step = HISTORY_STEP_LABELS[historyMode || 'edit'] || 'edit';
  const objectId = String(path || '').slice(topKey.length).replace(/^\./u, '').split('.')[0]
    .replace(/^\["?|"?\]$/gu, '');
  let detail = '';
  if (topKey === 'textEdits' && objectId) {
    const edit = state?.textEdits?.[objectId] || beforeState?.textEdits?.[objectId];
    detail = quoted(edit?.currentText ?? edit?.text ?? edit?.originalText);
  } else if (topKey === 'annotations' && objectId && Array.isArray(state?.annotations)) {
    const annotation = state.annotations.find(item => item?.id === objectId) ||
      beforeState?.annotations?.find?.(item => item?.id === objectId);
    detail = quoted(annotation?.contents ?? annotation?.text);
  }
  const pageId = topKey === 'textEdits' ? (state?.textEdits?.[objectId]?.pageId || beforeState?.textEdits?.[objectId]?.pageId)
    : topKey === 'objectEdits' ? (state?.objectEdits?.[objectId]?.pageId || beforeState?.objectEdits?.[objectId]?.pageId)
      : '';
  const pageIndex = pageId && Array.isArray(state?.pages) ? state.pages.findIndex(page => page?.id === pageId) : -1;
  return `${label}${detail ? ` ${detail}` : ''}${pageIndex >= 0 ? ` on page ${pageIndex + 1}` : ''} (${step})`;
}

/** The warning shown when recovery fell back to the state after a step instead of refusing the session. */
export function recoveryFallbackWarning(fallbacks = []) {
  if (!fallbacks.length) return '';
  const lines = fallbacks.slice(0, 3).map(fallback => fallback.description).filter(Boolean);
  const more = fallbacks.length > lines.length ? ` and ${fallbacks.length - lines.length} more` : '';
  return 'Your unsaved changes were restored after the editor closed unexpectedly. ' +
    `The editor state of ${fallbacks.length === 1 ? 'one change' : `${fallbacks.length} changes`} did not match ` +
    `the restored PDF and was taken from the PDF instead: ${lines.join('; ')}${more}. ` +
    'Unsaved edits made to these items in the last moments before the crash may be missing; check them before saving. ' +
    'Undo history before this point may not step back exactly.';
}
