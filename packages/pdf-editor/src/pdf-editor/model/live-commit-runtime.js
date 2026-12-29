// Umbau U5a1: the runtime side of a live PDF edit, moved unchanged out of pdf-tools-shell.jsx (no React state here;
// `rejectOptimisticUiCommit` and `cancelSeededUiDraft` receive the shell's `setDocs`).
// - Object lookup in the committed inspection (`liveObjectDescriptor`, `liveFrameMatchingSemanticText`, ...).
// - The native commit queue (`enqueueLiveNativeCommit`, generations and `isLatestLiveEditCommit`, the continuation
//   after a rejected predecessor).
// - Confirmed, optimistic and rolled-back UI state (`rememberConfirmedUiState` writes the text-object store,
//   `beginOptimisticUiChange`, `rollbackOptimisticUiChange`, `rejectOptimisticUiCommit`) and the page re-inspection
//   after a commit.
// - Small plain helpers the shell and TextItem share with it (`clonePlain`, `firstFinite`, `selectionItemKey`,
//   `richTextDocumentForSourceCommit`, layer keys, page geometry).
import { fmt, t as tr } from '../i18n.js';
import { showToast as showNotification } from '../../../../web-kit/src/toast.js';
import { log } from '../../../../web-kit/src/debug-log.js';
import { normalizeLayerPresentation } from './layer-presentation.js';
import { normalizeLayoutGuides } from './layout-guides.js';
import { normalizeFormValues } from './form-fields.js';
import { normalizeFormDesignerWidgets } from './form-designer.js';
import { normalizeBookmarks } from './bookmarks.js';
import { uid } from '../../../../web-kit/src/utils.js';
import { noteFailedChange } from './refused-changes.js';
import { historyFutureWhenRefused } from './history-step.js';
import { refreshableBindingError } from './user-facing-error.js';
import { EDITED_ELSEWHERE } from '../persistence/document-ownership.js';
import { createTextObjectStoreRegistry, rebaseOpenStep } from './text-object-store.js';
import { interactionDraftRuntime } from '../interaction/draft-runtime.js';
import { nextFrame } from '../interaction/next-frame.js';
import { flushSync } from 'react-dom';
import {
  canStartDeferredPageInspection, isStalePageReinspection, pageReinspectionDelay, SERIES_PAGE_REINSPECTION_DELAYS_MS,
} from '../rendering/post-commit-inspection.js';
import { replaceRichTextPlainProjection } from './rich-text-document.js';

// A refused or failed operation must stay readable: error notices remain
// until dismissed, confirmations and hints still fade. A notice whose action
// repairs a state ("Load again", "Retry") stays until the user uses it or
// closes it (session U1d4 A: the "Load again" hints vanished after a few
// seconds); an "Undo" offer still fades.
export const PERSISTENT_TOAST_ACTIONS = Object.freeze(['Load again', 'Retry']);
export function showToast(message, type = 'info', duration = undefined, options = undefined) {
  // Legacy hosts pass the original English action name. Translated labels never determine persistence.
  const action = options?.action;
  const keep = type === 'error' || (action?.id
    ? action.id === 'load-again' || action.id === 'retry'
    : PERSISTENT_TOAST_ACTIONS.includes(action?.label));
  const translated = options?.action ? { ...options, action: { ...options.action, label: tr(options.action.label) } } : options;
  return showNotification(tr(message), type, keep ? 0 : duration, {
    ...translated,
    dismissLabel: tr("Dismiss notification"),
    repeatLabel: n => tr("{n} notifications", { n: fmt.number(n) }),
  });
}

export const PDF_CANCEL_DEPENDENT_DRAG_EVENT = 'oo-pdf-cancel-dependent-drag';

// The most objects one gesture changes (Delete, a move, Arrange, the shared fields): bulk-action-over-256-objects-rejected.
// The worker takes up to maxObjectsPerPage in one transaction, but the editor keeps an Undo state and a journal record
// per object: 2000 stay usable (Delete 1.2 s, a drag 1.9 s, Undo 1.0 s on the PC), 8000 took 4-12 s and the 36 000 of a
// plan's map would take about half a minute and more than 3 GB. Above it the gesture is refused before anything changes.
export const MAX_OBJECTS_PER_CHANGE = 2000;
export function tooManyObjectsMessage(verb, count) {
  const values = { limit: fmt.number(MAX_OBJECTS_PER_CHANGE), count: fmt.number(count) };
  switch (verb) {
    case 'deleted': return tr("At most {limit} objects can be deleted at once; {count} are selected.", values);
    case 'turned': return tr("At most {limit} objects can be turned at once; {count} are selected.", values);
    case 'resized': return tr("At most {limit} objects can be resized at once; {count} are selected.", values);
    default: return tr("At most {limit} objects can be moved at once; {count} are selected.", values);
  }
}

export function describeLivePdfError(error) {
  log.warn('pdf.live-error', {
    code: error?.code,
    message: error?.message || String(error || ''),
    details: error?.details,
  });
  const base = String(error?.message || error || '');
  const original = error?.details?.originalMessage;
  return original ? `${base} [${error.details.originalCode || 'cause'}: ${original}]` : base;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function clonePlain(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof structuredClone === 'function') return structuredClone(value);
  if (Array.isArray(value)) return value.map(item => clonePlain(item, item));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clonePlain(item, item)]),
    );
  }
  return value;
}

export function imagePreferencePatch(preference) {
  return typeof preference?.keepAspectRatio === 'boolean'
    ? { keepAspectRatio: preference.keepAspectRatio }
    : {};
}

export function normalizedImagePreferences(preferences) {
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return {};
  return Object.fromEntries(Object.entries(preferences)
    .filter(([, value]) => typeof value?.keepAspectRatio === 'boolean')
    .map(([key, value]) => [key, imagePreferencePatch(value)]));
}

export function normalizedObjectAspectRatios(preferences) {
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return {};
  return Object.fromEntries(Object.entries(preferences)
    .filter(([, value]) => typeof value?.keepAspectRatio === 'boolean')
    .map(([key, value]) => [key, {
      keepAspectRatio: value.keepAspectRatio,
      ...(typeof value.pageId === 'string' ? { pageId: value.pageId } : {}),
      ...(['text', 'image', 'object', 'annotation'].includes(value.kind) ? { kind: value.kind } : {}),
    }]));
}

// History needs its own arrays, but the layer keys are immutable strings.
// Keep the deep-copy fallback for older records with a different shape.
function snapshotLayerOrder(order) {
  if (!order) return {};
  if (Object.getPrototypeOf(order) !== Object.prototype) return clonePlain(order, {});
  const entries = Object.entries(order);
  if (!entries.every(([, keys]) => Array.isArray(keys) && keys.every(key => typeof key === 'string'))) {
    return clonePlain(order, {});
  }
  return Object.fromEntries(entries.map(([pageId, keys]) => [pageId, keys.slice()]));
}

export function editableDocSnapshot(doc = {}) {
  return {
    pages: clonePlain(doc.pages, []),
    annotations: clonePlain(doc.annotations, []),
    textEdits: clonePlain(doc.textEdits, {}),
    imageEdits: clonePlain(doc.imageEdits, {}),
    imagePreferences: normalizedImagePreferences(doc.imagePreferences),
    objectAspectRatios: normalizedObjectAspectRatios(doc.objectAspectRatios),
    objectEdits: clonePlain(doc.objectEdits, {}),
    nativeObjectDuplications: clonePlain(doc.nativeObjectDuplications, {}),
    nativeGroups: clonePlain(doc.nativeGroups, {}),
    nativePathDetachments: clonePlain(doc.nativePathDetachments, {}),
    layerOrder: snapshotLayerOrder(doc.layerOrder),
    layerPresentation: normalizeLayerPresentation(doc.layerPresentation),
    layoutGuides: normalizeLayoutGuides(doc.layoutGuides, doc.pages),
    metadata: clonePlain(doc.metadata, {}),
    stripMetadataOnExport: doc.stripMetadataOnExport === true,
    // Attached files every written PDF leaves out ('all' or their keys, carried-content.js).
    attachmentsRemovedOnExport: doc.attachmentsRemovedOnExport?.length ? clonePlain(doc.attachmentsRemovedOnExport, undefined) : undefined,
    formValues: normalizeFormValues(doc.formValues),
    formDesignerWidgets: clonePlain(normalizeFormDesignerWidgets(doc.formDesignerWidgets), null),
    bookmarks: Array.isArray(doc.bookmarks) ? normalizeBookmarks(doc.bookmarks, doc.pages) : undefined,
    ocrLayers: clonePlain(doc.ocrLayers, []),
    pageStamps: clonePlain(doc.pageStamps, []),
    // Measurements, page scales and pdf-lib-written markups read from the PDF; Undo restores them with
    // the snapshot.
    pageMarkup: clonePlain(doc.pageMarkup, null),
    // The calibration belongs to the values the measurements show: Undo takes both back together.
    measureCalibrations: Object.keys(doc.measureCalibrations || {}).length ? clonePlain(doc.measureCalibrations, {}) : undefined,
  };
}

export function kernelUiTransition(runtime, beforeDoc, afterDoc) {
  return {
    before: editableDocSnapshot(beforeDoc),
    after: editableDocSnapshot(afterDoc),
    baseUiRevision: Math.max(0, Number(beforeDoc?.kernelUiRevision || runtime?.engine?.revision || 0)),
  };
}

export function withoutOptimisticHistoryTransition(doc, optimisticId, rollback = {}) {
  if (!optimisticId) return doc;
  const historyPast = [...(doc.historyPast || [])];
  const matchingIndexes = historyPast.flatMap((snapshot, index) =>
    snapshot?.__historyTransition?.optimisticId === optimisticId ? [index] : []);
  if (!matchingIndexes.length) return doc;
  const matching = new Set(matchingIndexes);
  const wasLatestTransition = matching.has(historyPast.length - 1);
  return {
    ...doc,
    editVersion: Math.max(
      0,
      Number(doc.editVersion || 0) - Math.max(1, Number(rollback.editVersionDelta || 1)),
    ),
    historyPast: historyPast.filter((_snapshot, index) => !matching.has(index)),
    historyFuture: wasLatestTransition && Array.isArray(rollback.historyFuture)
      ? historyFutureWhenRefused(historyPast[matchingIndexes[0]]) || rollback.historyFuture
      : doc.historyFuture || [],
    historyMerge: wasLatestTransition ? rollback.historyMerge || null : doc.historyMerge || null,
  };
}

export function livePageIdFromSourceId(sourceId, kind) {
  const marker = kind === 'object' ? ':object:' : kind === 'image' ? ':img:' : ':txt:';
  const index = String(sourceId || '').indexOf(marker);
  return index > 0 ? String(sourceId).slice(0, index) : '';
}

export function liveObjectBounds(pageInspection, object) {
  const unrotatedWidth = Number(pageInspection?.unrotatedWidth || pageInspection?.width || 0);
  const unrotatedHeight = Number(pageInspection?.unrotatedHeight || pageInspection?.height || 0);
  const unrotated = pdfiumBoundsToTopLeft(
    object?.pageBounds || object?.bounds,
    unrotatedHeight,
    pageInspection?.pageBox || pageInspection?.mediaBox,
  );
  if (!unrotated) return null;
  const rotation = normalizedDelta(Number(pageInspection?.rotation || 0) * 90);
  return rotation
    ? transformRectForRotation(unrotated, unrotatedWidth, unrotatedHeight, rotation)
    : unrotated;
}

// The first position of every value in a long list, built once per list: a gesture over N objects of a dense page
// looked up each object by a walk over the page's list (N × 36 000 on a plan's map, bulk-action-over-256-objects-rejected).
// The lists are replaced, not changed; a hit is checked and a list of another length is indexed again all the same.
const LIST_INDEX_MIN = 64;
const listIndexes = new WeakMap();
function firstPositionOf(list, value, valueOf) {
  if (list.length < LIST_INDEX_MIN) return list.findIndex(item => valueOf(item) === value);
  let entry = listIndexes.get(list);
  if (!entry || entry.valueOf !== valueOf || entry.length !== list.length) {
    const positions = new Map();
    list.forEach((item, position) => {
      const key = valueOf(item);
      if (!positions.has(key)) positions.set(key, position);
    });
    entry = { valueOf, length: list.length, positions };
    listIndexes.set(list, entry);
  }
  const position = entry.positions.get(value);
  if (position === undefined) return -1;
  return valueOf(list[position]) === value ? position : list.findIndex(item => valueOf(item) === value);
}
const stableIdOf = object => object?.stableId;
const itself = value => value;

function objectWithStableId(objects, stableId) {
  if (!Array.isArray(objects)) return null;
  const position = firstPositionOf(objects, stableId, stableIdOf);
  return position < 0 ? null : objects[position];
}

export function liveObjectDescriptor(pageInspection, stableId) {
  return objectWithStableId(pageInspection?.objects || [], stableId) ||
    // U1c: a text object of a page in batches known from its text-only inspection (joinTextOnlyPageInspection).
    objectWithStableId(pageInspection?.textOnlyObjects || [], stableId) || null;
}

// XC-6 rest: the objects a commit binds its target in. Until a page's (new) inspection is published, the objects under
// a click (a hit inspection) stand for it when every one of them carries the Stable ID the whole inspection gives it
// (`certain`, worker bindHitInspection) and it answers the engine's revision: an object picked from it is deleted or
// moved at once instead of after the whole page (seconds on a dense plan). A target not among them is not resolved there
// (resolveLiveStableId), so its commit still waits for the page's inspection.
export function liveCommitInspection(runtime, pageId) {
  const whole = runtime?.pageInspections?.get(pageId) || null;
  if (whole && !runtime.historyRefreshPageIds?.has(pageId)) return whole;
  const hit = runtime?.pageHitInspections?.get(pageId) || null;
  const safe = hit?.hitInspection?.certain === true && hit.hitInspection.supported !== false &&
    Number(hit.revision) === Number(runtime.engine?.revision);
  return safe ? hit : whole;
}

export function liveFrameMatchingSemanticText(pageInspection, text, predicate = () => true) {
  const key = String(text ?? '').replace(/\s+/gu, '');
  if (!key) return null;
  const frames = (pageInspection?.objects || []).filter(object =>
    object.complexTextCandidate?.semanticText != null && predicate(object));
  const exact = frames.find(object =>
    String(object.complexTextCandidate?.semanticText ?? '').replace(/\s+/gu, '') === key);
  if (exact) return exact;
  // PDF.js may split a verified Fernwork frame into several visual rows while
  // the frame metadata retains the complete semantic text. A unique prefix is
  // still the same unavailable frame; ambiguity must remain unbound.
  const partial = frames.filter(object => {
    const candidate = String(object.complexTextCandidate?.semanticText ?? '').replace(/\s+/gu, '');
    return candidate && (candidate.startsWith(key) || key.startsWith(candidate));
  });
  return partial.length === 1 ? partial[0] : null;
}

// Wave 20 (d): a Fernwork frame stands for the edited text only where that text is now. By text alone (equal, or one
// a prefix of the other) the drag of a title ("NORDLICHT") bound to the underlined header's frame
// ("NORDLICHT PLANUNG GMBH | …"): the header moved and the title sprang back. Without a known place the shortcut is
// not taken; the resolvers after it rank by place or refuse.
export function liveFrameIsWhereTextWas(pageInspection, object, edit) {
  const was = ['x', 'y', 'w', 'h'].every(key => Number.isFinite(Number(edit?.[key])))
    ? { x: Number(edit.x), y: Number(edit.y), w: Math.max(1, Number(edit.w)), h: Math.max(1, Number(edit.h)) }
    : null;
  const bounds = liveObjectBounds(pageInspection, object);
  return Boolean(was && bounds && rectOverlapRatio(was, bounds) >= 0.5);
}

// The worker's reason a text frame with this text is not editable because a
// font built into Fernwork could not be fetched, or null.
export function liveFrameFontUnavailable(pageInspection, text) {
  return liveFrameMatchingSemanticText(
    pageInspection,
    text,
    object => Boolean(object.textFrameValidation?.fontUnavailable?.message),
  )?.textFrameValidation.fontUnavailable || null;
}

// Umbau U2d1: the newest edit a coalesced gesture (runtime.pendingObjectEdits) holds. For a text it is the gesture's
// draft in the text-object store (owner: the pending entry); other kinds keep it on the entry.
export function pendingLatestEdit(pending) {
  if (!pending) return undefined;
  return pending.draftStore ? pending.draftStore.draft(pending.sourceId, pending) : pending.latestEdit;
}

export function setPendingLatestEdit(pending, value) {
  if (pending.draftStore) pending.draftStore.setDraft(pending.sourceId, value, pending);
  else pending.latestEdit = value;
}

export function beginLiveEditCommit(runtime, key) {
  if (!(runtime?.editCommitGenerations instanceof Map)) {
    runtime.editCommitGenerations = new Map();
  }
  const generation = Number(runtime.editCommitGenerations.get(key) || 0) + 1;
  runtime.editCommitGenerations.set(key, generation);
  return generation;
}

export async function persistLiveUiBaseline(runtime, baselineDoc) {
  if (!baselineDoc) return;
  if (typeof runtime?.persistUiBaseline !== 'function' || !await runtime.persistUiBaseline(baselineDoc)) {
    const error = new Error('The pre-edit recovery state could not be saved. Export or reopen the PDF before editing.');
    error.code = 'recovery-storage-failed';
    throw error;
  }
}

// Whole-document operations and queued edits must never fail with (or be
// blamed for) an unrelated earlier edit. The worker keeps a rejected edit's
// session at the last committed revision and that edit reports its own
// failure (its font prompt, its toast) and rolls back its optimistic UI.
function queuedAfterRejectedEditError(predecessorError) {
  const error = new Error('This change was not applied because the edit queued before it failed. Nothing else was changed; make this change again.');
  error.code = 'queued-predecessor-rejected';
  error.details = {
    predecessorCode: typeof predecessorError?.code === 'string' ? predecessorError.code : 'internal',
    predecessorMessage: String(predecessorError?.message || predecessorError || ''),
  };
  return error;
}

export async function waitForRejectedEditRollback() {
  // The rejected entry's own handler runs after this queue continuation and
  // schedules the React rollback; let it reach the workspace snapshot ref.
  for (let frame = 0; frame < 2; frame += 1) {
    await nextFrame();
  }
}

function continueAfterRejectedPredecessor(runtime, predecessorError, resumeIndependent) {
  // A session-level failure (tainted, read-only) stops every queued entry
  // with the same reason; the persistent session notice already names it.
  if (runtime.readOnly === true || runtime.exportBlocked === true || runtime.engine?.state === 'tainted') {
    return Promise.reject(predecessorError);
  }
  // An independent entry reads the current document when it runs, so it
  // proceeds from the committed state once the rollback is visible.
  if (resumeIndependent) return waitForRejectedEditRollback().then(resumeIndependent);
  // A dependent entry's projection was built on the rejected optimistic
  // state and must not commit. Attribute its cancellation, instead of
  // re-raising the predecessor's error (e.g. its font choice) as its own.
  return Promise.reject(queuedAfterRejectedEditError(predecessorError));
}

// A change the engine could not write and took back (takeBackFailedChange in the worker). The user goes on, but the cause is
// a fault of ours: it stays in the debug log and, for the random walks and tests, in a list on the window.
function noteTakenBackChange(error) {
  if (error?.details?.takenBack !== true) return;
  const entry = { at: Date.now(), code: error.details.originalCode || '', message: error.details.originalMessage || '' };
  log.error('pdf.change-taken-back', entry);
  if (typeof window !== 'undefined') (window.__fernworkPdfTakenBackChanges ||= []).push(entry);
}

// A tab can be left before a font, paste or history step reaches the native queue. Keep that session and its
// persistence callbacks alive just as for a queued commit. These waits must stay outside the commit tail: the
// input itself needs to enter that queue. An opening session can be cancelled by unmount and must never wait on itself.
export function holdDocumentInput(runtime, input) {
  if (!runtime?.ready || runtime.retiring || !input?.then) return input;
  const pending = runtime.pendingInputs ||= new Set();
  pending.add(input);
  const release = () => pending.delete(input);
  input.then(release, release);
  return input;
}

/**
 * Waits for the inputs held now, not for those that come meanwhile. `false`: one hangs. A file must neither leave it out
 * unsaid nor wait for ever.
 */
export async function documentInputsSettled(runtime, limit = 60_000, mayWaitAgain = () => false) {
  const inputs = [...(runtime?.pendingInputs || [])];
  if (!inputs.length) return true;
  const settled = Promise.allSettled(inputs).then(() => true);
  const wait = async () => {
    let timer;
    try {
      return await Promise.race([settled, new Promise(resolve => { timer = setTimeout(() => resolve(false), limit); })]);
    } finally { clearTimeout(timer); }
  };
  if (await wait()) return true;
  // Only retry the wait, on the very same inputs. Keep the refusal watcher and the destination,
  // and never retry a write, a rejected change or a cancelled picker.
  return mayWaitAgain() && await wait() && mayWaitAgain();
}

/**
 * Every change the engine refuses from now until `stop()`, in `errors`. What sent it often handles the refusal itself and
 * ends normally (typed text asks for a font), so waiting for that input alone does not show it.
 */
export function watchRefusedCommits(runtime) {
  const errors = [];
  const watches = runtime ? runtime.refusedCommitWatches ||= new Set() : new Set();
  watches.add(errors);
  return { errors, stop: () => { watches.delete(errors); } };
}

export function enqueueLiveNativeCommit(runtime, work, baselineDoc = null, options = {}) {
  if (runtime?.ready === false && runtime.readyPromise && !runtime.readOnly && !runtime.exportBlocked) {
    // The opening/restoration promise is already the authoritative gate. A
    // gesture which landed just before disabled controls rendered waits on it
    // and then enters the same commit queue.
    return Promise.resolve(runtime.readyPromise).then(opened => {
      if (!opened || !runtime.ready) throw new Error('The PDF editing session could not be opened. Reopen the PDF and retry.');
      return enqueueLiveNativeCommit(runtime, work, baselineDoc, options);
    });
  }
  if (runtime.pageStructureBusy) {
    // Page actions already publish a busy state that disables editing. An
    // input event which crossed that render boundary is normal queueing, not
    // a user error: resume it after the topology barrier releases.
    return new Promise((resolve, reject) => {
      const resume = () => {
        const safety = liveRuntimeSafetyState(runtime);
        if (safety.readOnly || safety.tainted || runtime.retiring) {
          reject(new Error(safety.reason || 'The PDF editing session is no longer writable.'));
          return;
        }
        if (runtime.pageStructureBusy) {
          void nextFrame().then(resume);
          return;
        }
        resolve(enqueueLiveNativeCommit(runtime, work, baselineDoc, options));
      };
      void nextFrame().then(resume);
    });
  }
  const predecessor = runtime.nativeCommitTail || null;
  const atomicCommit = options.atomicCommit || {
    id: `unknown:${uid()}`, pages: [...(runtime.pageOrder || [])],
    targetIds: [], kind: 'other',
  };
  if (atomicCommit.pages?.length) runtime.atomicGeneration?.commitPending(atomicCommit);
  const optimisticGeneration = Number(runtime.optimisticUiGeneration || 0);
  const execute = async refreshBeforePrepare => {
    // Capture the persistence callback before a tab switch unmounts the
    // viewport. The queued transaction owns this callback through its durable
    // commit boundary even if the next document installs another runtime.
    const persistCommittedUiState = runtime.persistUiState;
    // Persist the exact logical state preceding this transaction before its
    // pending journal record can be written. This retains intervening UI-only
    // history and gives recovery an authoritative baseline if the tab closes
    // between the native commit and React's debounced workspace write.
    // The write runs beside the checkpoint; the kernel waits for it right before the pending record (PDF-A15 step 4:
    // 0.1 s of the text commit on Musterdorf-1120 was this write).
    const baselinePersisted = persistLiveUiBaseline(runtime, baselineDoc);
    const baselineFailure = baselinePersisted.then(() => null, error => error);
    runtime.journalEntryGate = baselinePersisted;
    runtime.activeAtomicCommit = atomicCommit;
    let result;
    try {
      const revisionBefore = Number(runtime.engine?.revision || 0);
      try {
        result = await work(refreshBeforePrepare);
      } catch (error) {
        const revisionAfter = Number(runtime.engine?.revision || 0);
        if (refreshBeforePrepare || revisionAfter !== revisionBefore || !refreshableBindingError(error)) throw error;
        console.warn('[PDF binding retry]', error);
        globalThis.__fernworkDebugLog?.write?.('warn', 'pdf.binding-retry', {
          code: error?.code || '', error: error?.message || String(error),
        });
        result = await work(true);
      }
    } catch (error) {
      throw await baselineFailure || error;
    } finally {
      if (runtime.activeAtomicCommit === atomicCommit) runtime.activeAtomicCommit = null;
      if (runtime.journalEntryGate === baselinePersisted) runtime.journalEntryGate = null;
    }
    const baselineError = await baselineFailure;
    if (baselineError) throw baselineError;
    // The command journal is durable before execute() resolves. Keep its UI
    // projection/history durable at the same boundary; otherwise a reload in
    // the debounce window can pair three native entries with only two UI
    // snapshots and Undo will apply the wrong projection.
    await persistCommittedUiState?.({
      // A newer gesture can already have changed React state before its native
      // queue entry exists. Treat that as a successor too; its own pre-edit
      // baseline is the first safe place to persist the preceding revision.
      isCurrentQueueTail: () => (
        runtime.nativeCommitTail === run &&
        Number(runtime.optimisticUiGeneration || 0) === optimisticGeneration
      ),
    });
    return result;
  };
  const run = predecessor
    ? predecessor.then(() => execute(true), error => continueAfterRejectedPredecessor(
      runtime, error, options.independent === true ? () => execute(true) : null,
    ))
    // `startNow`: with nothing queued ahead, the commit starts in this call, so its pre-edit checkpoint is posted to
    // the worker before React renders the optimistic edit (the render took ~140 ms of the map's text commit lead-in,
    // text-commit-lead-in-render). Nothing renders before `run` is the queue tail below.
    : options.startNow === true ? execute(false) : Promise.resolve().then(() => execute(false));
  runtime.nativeCommitTail = run;
  runtime.pendingCommits?.add(run);
  runtime.onNativeQueueChanged?.();
  // Before the caller's own handler, which takes it back when it keeps the change itself (refused-changes.js).
  run.catch(error => {
    noteFailedChange(runtime.documentId, error);
    for (const errors of runtime.refusedCommitWatches || []) errors.push(error);
    noteTakenBackChange(error);
  });
  const settle = () => {
    runtime.atomicGeneration?.commitRejected(atomicCommit.id);
    runtime.pendingCommits?.delete(run);
    if (runtime.nativeCommitTail === run) runtime.nativeCommitTail = null;
    // The inner native commit can settle before its durable UI write. Notify
    // React again at this outer boundary so controls do not retain a stale
    // pending=true prop after the final queue entry has disappeared.
    runtime.onNativeQueueChanged?.();
  };
  run.then(settle, settle);
  return run;
}

export function flushPendingLiveObjectEdits(runtime, exceptKey = '') {
  const pending = [...(runtime?.pendingObjectEdits?.entries?.() || [])];
  for (const [key, entry] of pending) {
    if (key !== exceptKey) entry.flush?.({ force: true });
  }
  return pending.filter(([key]) => key !== exceptKey).map(([, entry]) => entry.promise);
}

export function isLatestLiveEditCommit(runtime, key, generation) {
  return runtime?.editCommitGenerations?.get(key) === generation;
}

// Umbau U2c0: under `__fernworkPdfDebug` the steps of a style change (base read, queued, applied, stale, rejected) go
// to `window.__fernworkStyleTrace` with a time stamp, so a test can show which base a second change took.
export function traceStyleStep(step, detail = {}) {
  if (typeof window === 'undefined' || !window.__fernworkPdfDebug) return;
  (window.__fernworkStyleTrace ||= []).push({ at: Math.round(performance.now()), step, ...detail });
}

export const styleTraceOf = edit => (edit ? {
  weight: edit.fontWeight || '', style: edit.fontStyle || '', frame: Boolean(edit.richTextDocument || edit.textFrame),
  underline: Boolean(edit.richTextDocument?.runs?.some?.(run => run?.style?.decoration?.underline) ||
    edit.richTextDocument?.defaultCharacterStyle?.decoration?.underline),
  runs: edit.richTextDocument?.runs?.map?.(run => `${run?.style?.weight || ''}/${run?.style?.style || ''}`).join(',') || '',
} : null);

export function liveRuntimeSafetyState(runtime, documentId = '') {
  const applies = Boolean(runtime && (!documentId || runtime.documentId === documentId));
  const readOnly = applies && runtime.readOnly === true;
  const tainted = applies && (
    runtime.exportBlocked === true || runtime.engine?.state === 'tainted'
  );
  const opening = applies && runtime.ready === false && !tainted;
  const retiring = applies && runtime.retiring === true;
  const pageStructureBusy = applies && runtime.pageStructureBusy === true;
  const mutationBlocked = readOnly || tainted || opening || retiring || pageStructureBusy;
  return Object.freeze({
    applies,
    readOnly,
    tainted,
    opening,
    retiring,
    pageStructureBusy,
    mutationBlocked,
    exportBlocked: tainted,
    reason: readOnly
      ? runtime.mutationBlockedReason || EDITED_ELSEWHERE
      : tainted
        ? runtime.mutationBlockedReason || 'The PDF editing session is no longer safe. Reopen the PDF before editing or exporting.'
        : retiring ? 'The previous PDF editing session is still closing.'
          : opening ? 'The PDF editing session is opening and restoring saved changes.'
          : pageStructureBusy ? 'The page update is still running.' : '',
  });
}

export function waitForLivePageStructureIdle(runtime) {
  if (!runtime?.pageStructureBusy) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const poll = () => {
      const safety = liveRuntimeSafetyState(runtime);
      if (safety.readOnly || safety.tainted || runtime.retiring) {
        reject(new Error(safety.reason || 'The PDF editing session is no longer writable.'));
      } else if (runtime.pageStructureBusy) {
        void nextFrame().then(poll);
      } else {
        resolve(true);
      }
    };
    void nextFrame().then(poll);
  });
}

function markLiveCommitFailure(runtime, error) {
  if (!runtime) return liveRuntimeSafetyState(runtime);
  const code = typeof error?.code === 'string' ? error.code : 'internal';
  const taintedCodes = new Set(['session-tainted', 'transaction-unknown', 'pdfium-failure']);
  // The session orchestrator preserves OPEN for every failure whose native
  // outcome is known. Treat its state as the authority instead of turning a
  // local validation/lease error into a permanent export block.
  const tainted = runtime.exportBlocked === true || runtime.engine?.state === 'tainted' ||
    taintedCodes.has(code);
  runtime.lastRejectedCommit = {
    code,
    message: error?.message || String(error),
    details: error?.details && typeof error.details === 'object' ? { ...error.details } : null,
    at: Date.now(),
    tainted,
  };
  log.error('pdf.commit-rejected', {
    documentId: runtime.documentId,
    code,
    message: runtime.lastRejectedCommit.message,
    details: runtime.lastRejectedCommit.details,
    tainted,
    engineState: runtime.engine?.state,
    revision: runtime.engine?.revision,
  });
  if (tainted) {
    // Keep the failure that paused the session; the banner and the copied
    // diagnostics must name it even if a later queued commit is refused too.
    runtime.taintCause ||= runtime.lastRejectedCommit;
    runtime.exportBlocked = true;
    runtime.mutationBlockedReason = 'A PDF change had an unknown outcome. Reopen the PDF before editing or exporting.';
    if (window.__fernworkPdfSession?.documentId === runtime.documentId) {
      window.__fernworkPdfSession = {
        ...window.__fernworkPdfSession,
        status: 'tainted',
        exportBlocked: true,
        error: runtime.lastRejectedCommit.message,
      };
    }
  }
  return liveRuntimeSafetyState(runtime);
}

export function sourceEditCollectionName(kind) {
  return kind === 'text' ? 'textEdits' : kind === 'image' ? 'imageEdits' : 'objectEdits';
}

export function sourceEditLayerKey(kind, sourceId) {
  return kind === 'text'
    ? textLayerKey(sourceId)
    : kind === 'image'
      ? imageLayerKey(sourceId)
      : objectLayerKey(sourceId);
}

function captureLayerPlacements(doc, layerKey) {
  return Object.entries(doc.layerOrder || {}).flatMap(([pageId, keys]) => {
    const index = Array.isArray(keys) ? firstPositionOf(keys, layerKey, itself) : -1;
    return index < 0 ? [] : [{ pageId, index }];
  });
}

function restoreLayerPlacements(doc, layerKey, placements = []) {
  const layerOrder = Object.fromEntries(Object.entries(doc.layerOrder || {}).map(([pageId, keys]) => [
    pageId,
    Array.isArray(keys) ? keys.filter(key => key !== layerKey) : [],
  ]));
  for (const placement of placements) {
    const keys = [...(layerOrder[placement.pageId] || [])];
    keys.splice(clamp(Number(placement.index || 0), 0, keys.length), 0, layerKey);
    layerOrder[placement.pageId] = keys;
  }
  return { ...doc, layerOrder };
}

export function captureSourceUiState(doc, kind, sourceId) {
  const collectionName = sourceEditCollectionName(kind);
  const collection = doc?.[collectionName] || {};
  const exists = Object.prototype.hasOwnProperty.call(collection, sourceId);
  const layerKey = sourceEditLayerKey(kind, sourceId);
  return {
    exists,
    value: exists ? clonePlain(collection[sourceId], {}) : null,
    layerPlacements: captureLayerPlacements(doc, layerKey),
  };
}

export function restoreSourceUiState(doc, kind, sourceId, state) {
  if (!state) return doc;
  const collectionName = sourceEditCollectionName(kind);
  const collection = { ...(doc[collectionName] || {}) };
  if (state.exists) collection[sourceId] = clonePlain(state.value, {});
  else delete collection[sourceId];
  return restoreLayerPlacements(
    { ...doc, [collectionName]: collection },
    sourceEditLayerKey(kind, sourceId),
    state.layerPlacements,
  );
}

// restoreSourceUiState for many targets at once, with exactly the result of applying it to each in turn: the edit
// collections are copied once, the page layer lists once, and a key leaves only the pages that hold it. Folded per
// target it copied the whole collection and every page list for each of them (O(N²) for a gesture over N objects of a
// dense page, bulk-action-over-256-objects-rejected). `entries`: [{ kind, id, state }] in order.
export function restoreSourceUiStates(doc, entries) {
  const collections = new Map();
  let layerOrder = null;
  let pagesByKey = null;
  for (const { kind, id, state } of entries) {
    if (!state) continue;
    const collectionName = sourceEditCollectionName(kind);
    if (!collections.has(collectionName)) collections.set(collectionName, { ...(doc[collectionName] || {}) });
    const collection = collections.get(collectionName);
    if (state.exists) collection[id] = clonePlain(state.value, {});
    else delete collection[id];
    if (!layerOrder) {
      layerOrder = Object.fromEntries(Object.entries(doc.layerOrder || {}).map(([pageId, keys]) => [
        pageId,
        Array.isArray(keys) ? [...keys] : [],
      ]));
      pagesByKey = new Map();
      for (const [pageId, keys] of Object.entries(layerOrder)) {
        for (const key of keys) {
          if (!pagesByKey.has(key)) pagesByKey.set(key, new Set());
          pagesByKey.get(key).add(pageId);
        }
      }
    }
    const layerKey = sourceEditLayerKey(kind, id);
    for (const pageId of pagesByKey.get(layerKey) || []) {
      layerOrder[pageId] = layerOrder[pageId].filter(key => key !== layerKey);
    }
    pagesByKey.delete(layerKey);
    const placements = state.layerPlacements === undefined ? [] : state.layerPlacements;
    for (const placement of placements) {
      const keys = layerOrder[placement.pageId] || (layerOrder[placement.pageId] = []);
      keys.splice(clamp(Number(placement.index || 0), 0, keys.length), 0, layerKey);
      if (!pagesByKey.has(layerKey)) pagesByKey.set(layerKey, new Set());
      pagesByKey.get(layerKey).add(placement.pageId);
    }
  }
  if (!layerOrder) return doc;
  return { ...doc, ...Object.fromEntries(collections), layerOrder };
}

export function captureAnnotationUiState(doc, annotationId) {
  const index = (doc.annotations || []).findIndex(annotation => annotation.id === annotationId);
  return {
    exists: index >= 0,
    index,
    value: index >= 0 ? clonePlain(doc.annotations[index], {}) : null,
    layerPlacements: captureLayerPlacements(doc, annotationLayerKey(annotationId)),
  };
}

export function restoreAnnotationUiState(doc, annotationId, state) {
  if (!state) return doc;
  const annotations = (doc.annotations || []).filter(annotation => annotation.id !== annotationId);
  if (state.exists) {
    annotations.splice(clamp(Number(state.index || 0), 0, annotations.length), 0, clonePlain(state.value, {}));
  }
  return restoreLayerPlacements(
    { ...doc, annotations },
    annotationLayerKey(annotationId),
    state.layerPlacements,
  );
}

function confirmedUiState(runtime, key, initialState) {
  if (!(runtime.confirmedUiStates instanceof Map)) runtime.confirmedUiStates = new Map();
  if (!runtime.confirmedUiStates.has(key)) {
    runtime.confirmedUiStates.set(key, clonePlain(initialState, initialState));
  }
  return runtime.confirmedUiStates.get(key);
}

export function rememberConfirmedUiState(runtime, key, state, generation) {
  if (!(runtime.confirmedUiStates instanceof Map)) runtime.confirmedUiStates = new Map();
  runtime.confirmedUiStates.set(key, clonePlain(state, state));
  // Umbau U2c4: the confirmed state of a text object is kept in the document's text-object store, with the step it
  // closes; a writer whose base is older than this confirmation is rebased onto it (`rebasedTextStep`).
  if (typeof key === 'string' && key.startsWith('text:') && runtime.documentId != null) {
    textObjectStores.forDoc(runtime.documentId)
      .confirm(key.slice(5), state?.exists === false ? undefined : clonePlain(state?.value, state?.value), generation);
  }
}

/**
 * Umbau U2c4: the base and the step a text commit sends, moved onto what PDFium confirmed since the step's base was
 * read (`options.baseConfirmations`, the store's count then). Before, a second typing or a style that started while
 * the first change was still "Applying change" sent the prediction it was opened on: the frame's old place (+3.7 pt)
 * and its old rich-text document ("no longer matches its confirmed formatting").
 */
export function rebasedTextStep(runtime, sourceId, previous, nextEdit, baseConfirmations) {
  if (!Number.isFinite(baseConfirmations) || runtime?.documentId == null) return null;
  const store = textObjectStores.forDoc(runtime.documentId);
  if (store.confirmations(sourceId) <= baseConfirmations) return null;
  const confirmed = store.inFile(sourceId);
  if (!confirmed || typeof confirmed !== 'object' || plainRenderValuesEqual(confirmed, previous)) return null;
  const rebased = rebaseOpenStep(previous, nextEdit, confirmed);
  traceStyleStep('rebased-on-confirmed', { sourceId, baseConfirmations, confirmations: store.confirmations(sourceId) });
  return { previous: { ...previous, ...confirmed }, nextEdit: rebased };
}

/**
 * A20 (27.11., review U2c-b2 F3): the history snapshot `snapshot` with every text edit that is the prediction of a step
 * PDFium has since confirmed replaced by the confirmed state. A typing handed over while a style (U) was still being
 * applied took U's prediction as its history snapshot; Undo put it back, and the next typing took it as confirmed
 * (beginOptimisticUiChange, no commit in flight) and sent the frame's old place (+3.8 pt). The snapshot in the history
 * stays as it is (the journal's baseline of the typing is that prediction); only the state Undo and Redo apply changes.
 */
export function confirmedHistorySnapshot(docId, snapshot) {
  const textEdits = snapshot?.textEdits;
  if (docId == null || !textEdits || typeof textEdits !== 'object') return snapshot;
  const store = textObjectStores.forDoc(docId);
  let replaced = null;
  for (const [key, value] of Object.entries(textEdits)) {
    const confirmed = store.confirmedForPrediction(key, value);
    if (confirmed === undefined) continue;
    (replaced ||= { ...textEdits })[key] = clonePlain(confirmed, value);
    traceStyleStep('history-confirmed-prediction', { sourceId: key });
  }
  return replaced ? { ...snapshot, textEdits: replaced } : snapshot;
}

export function beginOptimisticUiChange(runtime, doc, targetSpecs) {
  if (!(runtime.pendingUiCommitCounts instanceof Map)) runtime.pendingUiCommitCounts = new Map();
  if (!(runtime.uiDraftTargets instanceof Map)) runtime.uiDraftTargets = new Map();
  runtime.optimisticUiGeneration = Number(runtime.optimisticUiGeneration || 0) + 1;
  const optimisticId = `optimistic-${uid()}`;
  const targets = targetSpecs.map(target => {
    const key = target.kind === 'annotation'
      ? `annotation:${target.id}`
      : `${target.kind}:${target.id}`;
    const initialState = target.kind === 'annotation'
      ? captureAnnotationUiState(doc, target.id)
      : captureSourceUiState(doc, target.kind, target.id);
    const draftTransition = runtime.uiDraftTargets.get(key) || null;
    const hasSeededDraft = runtime.uiDraftTargets.delete(key);
    if (!hasSeededDraft && Number(runtime.pendingUiCommitCounts.get(key) || 0) === 0) {
      // With no commit in flight, the current React state is the last state
      // confirmed by the kernel (including a completed undo/redo).
      rememberConfirmedUiState(runtime, key, initialState);
    } else {
      confirmedUiState(runtime, key, initialState);
    }
    return {
      ...target,
      key,
      initialState,
      generation: beginLiveEditCommit(runtime, key),
      draftTransition,
    };
  });
  return {
    optimisticId,
    historyFuture: doc.historyFuture || [],
    historyMerge: doc.historyMerge || null,
    targets,
    draftTransitions: [...new Map(targets.flatMap(target => target.draftTransition
      ? [[target.draftTransition.optimisticId, target.draftTransition]]
      : [])).values()],
  };
}

export function seedConfirmedUiStateForDraft(runtime, doc, kind, id) {
  if (!runtime || !doc) return;
  if (!(runtime.pendingUiCommitCounts instanceof Map)) runtime.pendingUiCommitCounts = new Map();
  if (!(runtime.uiDraftTargets instanceof Map)) runtime.uiDraftTargets = new Map();
  const key = kind === 'annotation' ? `annotation:${id}` : `${kind}:${id}`;
  if (liveRuntimeSafetyState(runtime, doc.id).mutationBlocked) return '';
  const existingDraft = runtime.uiDraftTargets.get(key);
  if (existingDraft) {
    existingDraft.editVersionDelta += 1;
    return existingDraft.optimisticId;
  }
  const hasPendingPredecessor = Number(runtime.pendingUiCommitCounts.get(key) || 0) > 0;
  const state = kind === 'annotation'
    ? captureAnnotationUiState(doc, id)
    : captureSourceUiState(doc, kind, id);
  // A draft can begin while an insert/update for the same target is queued.
  // Its UI history still belongs to the later native commit, but the runtime's
  // confirmed state must remain the last native acknowledgement so a rejected
  // successor rolls back correctly. Retain the visible pre-draft state only as
  // that successor's transition baseline.
  if (!hasPendingPredecessor) rememberConfirmedUiState(runtime, key, state);
  const draft = {
    optimisticId: `optimistic-draft-${uid()}`,
    editVersionDelta: 1,
    historyFuture: doc.historyFuture || [],
    historyMerge: doc.historyMerge || null,
    ...(hasPendingPredecessor ? { baselineState: clonePlain(state, state) } : {}),
  };
  // Invalidate an older native commit's post-persist check before publishing
  // any newer, unjournaled draft into React state.
  runtime.optimisticUiGeneration = Number(runtime.optimisticUiGeneration || 0) + 1;
  runtime.uiDraftTargets.set(key, draft);
  return draft.optimisticId;
}

export function cancelSeededUiDraft(runtime, setDocs, docId, kind, id) {
  const key = kind === 'annotation' ? `annotation:${id}` : `${kind}:${id}`;
  const draft = runtime?.uiDraftTargets?.get(key);
  if (!draft) return false;
  const confirmed = draft.baselineState || runtime.confirmedUiStates?.get(key) || null;
  runtime.uiDraftTargets.delete(key);
  runtime.optimisticUiGeneration = Number(runtime.optimisticUiGeneration || 0) + 1;
  setDocs(current => current.map(doc => {
    if (doc.id !== docId) return doc;
    let restored = withoutOptimisticHistoryTransition(doc, draft.optimisticId, draft);
    if (confirmed) {
      restored = kind === 'annotation'
        ? restoreAnnotationUiState(restored, id, confirmed)
        : restoreSourceUiState(restored, kind, id, confirmed);
    }
    return restored;
  }));
  return true;
}

export function retainOptimisticTargets(runtime, rollback) {
  // The changes on screen that the file does not have yet: an Undo asked for before them is not about them.
  if (rollback?.optimisticId) (runtime.openUiChanges ||= new Set()).add(rollback.optimisticId);
  if (!(runtime.pendingUiCommitCounts instanceof Map)) runtime.pendingUiCommitCounts = new Map();
  for (const target of rollback?.targets || []) {
    runtime.pendingUiCommitCounts.set(
      target.key,
      Number(runtime.pendingUiCommitCounts.get(target.key) || 0) + 1,
    );
  }
}

export function releaseOptimisticTargets(runtime, rollback) {
  runtime.openUiChanges?.delete(rollback?.optimisticId);
  for (const target of rollback?.targets || []) {
    const remaining = Math.max(0, Number(runtime.pendingUiCommitCounts?.get(target.key) || 0) - 1);
    if (remaining) runtime.pendingUiCommitCounts.set(target.key, remaining);
    else runtime.pendingUiCommitCounts?.delete(target.key);
  }
}

export function rollbackOptimisticUiChange(doc, {
  optimisticId,
  historyFuture,
  historyMerge,
  draftTransitions = [],
  targets = [],
}) {
  let nextDoc = withoutOptimisticHistoryTransition(doc, optimisticId, {
    historyFuture,
    historyMerge,
  });
  for (const draft of draftTransitions) {
    nextDoc = withoutOptimisticHistoryTransition(nextDoc, draft.optimisticId, draft);
  }
  // Runs of source targets restore together (restoreSourceUiStates); an annotation between them keeps its place.
  let run = [];
  for (const target of targets) {
    if (!target.restore) continue;
    if (target.kind !== 'annotation') {
      run.push({ kind: target.kind, id: target.id, state: target.state });
      continue;
    }
    if (run.length) nextDoc = restoreSourceUiStates(nextDoc, run);
    run = [];
    nextDoc = restoreAnnotationUiState(nextDoc, target.id, target.state);
  }
  return run.length ? restoreSourceUiStates(nextDoc, run) : nextDoc;
}

export function finalizeOptimisticUiHistory(doc, rollback) {
  if (!rollback?.draftTransitions?.length) return doc;
  // A live preview already recorded the pre-gesture snapshot. If the final
  // commit patch also changed React state, collapse that extra snapshot so
  // one kernel transaction always corresponds to one UI undo transition.
  return withoutOptimisticHistoryTransition(doc, rollback.optimisticId, {
    historyFuture: doc.historyFuture || [],
    historyMerge: doc.historyMerge || null,
  });
}

export function optimisticKernelUiTransition(runtime, doc, rollback, applyProjectedChange) {
  const beforeDoc = optimisticKernelUiBaseline(runtime, doc, rollback);
  const afterDoc = applyProjectedChange(beforeDoc);
  return kernelUiTransition(runtime, beforeDoc, afterDoc);
}

export function optimisticKernelUiBaseline(runtime, doc, rollback) {
  const targets = (rollback?.targets || []).map(target => ({
    ...target,
    restore: true,
    // A draft gesture must start from its last acknowledged state. A second
    // already-committed gesture queued behind the same target starts from the
    // first gesture's optimistic result, which is its captured initialState.
    state: target.draftTransition
      ? target.draftTransition.baselineState ||
        confirmedUiState(runtime, target.key, target.initialState)
      : target.initialState,
  }));
  return rollbackOptimisticUiChange(doc, { ...rollback, targets });
}

// Umbau U2c4: a refused commit closes its step and the steps built on it in the document's text-object store.
function rejectTextObjectSteps(docId, targets = []) {
  if (docId == null) return;
  for (const target of targets) {
    if (typeof target.key === 'string' && target.key.startsWith('text:')) {
      textObjectStores.forDoc(docId).rejectStep(target.key.slice(5), target.generation);
    }
  }
}

export function rejectOptimisticUiCommit(runtime, setDocs, docId, rollback, error) {
  const safety = markLiveCommitFailure(runtime, error);
  rejectTextObjectSteps(docId, rollback.targets);
  const targets = (rollback.targets || []).map(target => ({
    ...target,
    restore: isLatestLiveEditCommit(runtime, target.key, target.generation),
    state: confirmedUiState(runtime, target.key, target.initialState),
  }));
  window.__fernworkLastLivePdfError = describeLivePdfError(error);
  window.__fernworkLastLivePdfRollback = {
    documentId: docId,
    optimisticId: rollback.optimisticId,
    restoredTargets: targets.filter(target => target.restore).map(target => target.key),
    preservedNewerTargets: targets.filter(target => !target.restore).map(target => target.key),
    exportBlocked: safety.exportBlocked,
    code: typeof error?.code === 'string' ? error.code : 'internal',
    details: error?.details && typeof error.details === 'object' ? { ...error.details } : null,
    error: window.__fernworkLastLivePdfError,
  };
  // Cancel a gesture that captured the rejected model before React publishes
  // the rollback. An unsettled draft needs its members and selection frame
  // committed in this task, and so does an object put back: a key pressed before
  // the next render started from the refused place and took it as confirmed, and
  // the frame stood beside the object from then on. Of a cascade only the last
  // change puts back, the others stay batched.
  const publishRollback = () => {
    setDocs(current => current.map(doc => doc.id !== docId
      ? doc
      : rollbackOptimisticUiChange(doc, { ...rollback, targets })));
    window.dispatchEvent(new CustomEvent(PDF_CANCEL_DEPENDENT_DRAG_EVENT, {
      detail: { runtime, documentId: docId },
    }));
  };
  if (interactionDraftRuntime.hasUnsettledDrafts() || targets.some(target => target.restore)) flushSync(publishRollback);
  else publishRollback();
  if (!safety.exportBlocked) persistRejectedUiWhenIdle(runtime);
  return safety;
}

function persistRejectedUiWhenIdle(runtime) {
  const persistUiState = runtime?.persistUiState;
  if (typeof persistUiState !== 'function') return null;
  if (!(runtime.pendingUiPersistence instanceof Set)) runtime.pendingUiPersistence = new Set();
  const optimisticGeneration = Number(runtime.optimisticUiGeneration || 0);
  const isFinalRolledBackState = () => (
    runtime.exportBlocked !== true &&
    runtime.engine?.state !== 'tainted' &&
    Number(runtime.optimisticUiGeneration || 0) === optimisticGeneration &&
    !runtime.nativeCommitTail &&
    !runtime.pendingObjectEdits?.size &&
    !runtime.pendingCommits?.size &&
    !runtime.gestureCommits?.size &&
    !runtime.pendingUiCommitCounts?.size &&
    !runtime.uiDraftTargets?.size
  );
  let task = null;
  task = (async () => {
    // The rejection handler first schedules the React rollback. Wait through
    // the queue's remaining rejection handlers and their layout commit before
    // advancing the durable UI revision to the known native revision.
    await nextFrame();
    while (runtime.pendingObjectEdits?.size || runtime.pendingCommits?.size || runtime.gestureCommits?.size) {
      flushPendingLiveObjectEdits(runtime);
      await Promise.allSettled([
        ...[...(runtime.pendingObjectEdits?.values() || [])].map(entry => entry.promise),
        ...(runtime.pendingCommits || []),
        ...[...(runtime.gestureCommits?.values() || [])].map(entry => entry.promise),
      ]);
      await nextFrame();
    }
    await nextFrame();
    if (!isFinalRolledBackState()) return true;
    return persistUiState({ isCurrentQueueTail: isFinalRolledBackState });
  })().catch(() => false).finally(() => {
    runtime.pendingUiPersistence?.delete(task);
  });
  runtime.pendingUiPersistence.add(task);
  return task;
}

export function scheduleLivePageReinspection(runtime, page, onInspection = null, onError = null, attempt = 0) {
  if (!runtime?.ensurePageInspection || !page?.id) return Promise.resolve(null);
  if (!(runtime.deferredPageInspectionTasks instanceof Map)) runtime.deferredPageInspectionTasks = new Map();
  if (!(runtime.pendingDeferredInspections instanceof Set)) runtime.pendingDeferredInspections = new Set();
  if (!(runtime.pageReinspectionsInFlight instanceof Map)) runtime.pageReinspectionsInFlight = new Map();
  if (!(runtime.pageCommitAnswers instanceof Map)) runtime.pageCommitAnswers = new Map();
  // Rückmeldung 21.11.: 150 ms after a lone commit, the earlier debounce within a series of commits on this page.
  const now = performance.now();
  const previous = runtime.deferredPageInspectionTasks.get(page.id) || null;
  const { delay } = pageReinspectionDelay({
    now,
    previousCommitAt: runtime.pageCommitAnswers.get(page.id),
    previousReadbackPending: Boolean(previous),
    attempt,
  });
  runtime.pageCommitAnswers.set(page.id, now);
  if (previous) {
    // A readback this commit overtook publishes nothing (isStalePageReinspection); this task reads the page again.
    previous.superseded = true;
    previous.finish?.();
  }

  let resolveTask;
  const promise = new Promise(resolve => { resolveTask = resolve; });
  const task = {
    attempt,
    force: false,
    running: false,
    settled: false,
    superseded: false,
    waitingForReadback: false,
    timer: null,
    promise,
    start: null,
    finish: null,
  };
  const finish = value => {
    if (task.settled) return;
    task.settled = true;
    if (task.timer) window.clearTimeout(task.timer);
    if (runtime.pageReinspectionTimers?.get(page.id) === task.timer) {
      runtime.pageReinspectionTimers.delete(page.id);
    }
    if (runtime.deferredPageInspectionTasks?.get(page.id) === task) {
      runtime.deferredPageInspectionTasks.delete(page.id);
    }
    runtime.pendingDeferredInspections?.delete(promise);
    resolveTask(value);
    // The selected object's drag preparation waits for this readback (selectionPrewarmBlocked); let it start.
    runtime.onDeferredPageInspectionSettled?.();
  };
  const schedule = delay => {
    if (task.settled) return;
    if (task.timer) window.clearTimeout(task.timer);
    task.timer = window.setTimeout(() => inspectWhenIdle(task.force), delay);
    runtime.pageReinspectionTimers?.set(page.id, task.timer);
  };
  const inspectWhenIdle = (force = false) => {
    if (task.settled || task.running) return;
    task.force ||= force;
    // At most one readback per page: one that a newer commit superseded finishes in the worker (and is dropped) first.
    const readbackInFlight = runtime.pageReinspectionsInFlight.get(page.id);
    if (readbackInFlight) {
      if (!task.waitingForReadback) {
        task.waitingForReadback = true;
        void readbackInFlight.then(() => {
          task.waitingForReadback = false;
          inspectWhenIdle(task.force);
        });
      }
      return;
    }
    const currentRevision = Number(runtime.engine?.revision || 0);
    const coverage = runtime.visibleTileCoverageByPage?.get(page.id) || null;
    if (!task.force && !canStartDeferredPageInspection({
      currentRevision,
      coverage,
      schedulerRunning: Number(runtime.scheduler?.running || 0),
      schedulerQueued: Number(runtime.scheduler?.queued || 0),
      pendingCommitCount: Number(runtime.pendingCommits?.size || 0),
    })) {
      schedule(100);
      return;
    }
    task.running = true;
    runtime.pageReinspectionTimers?.delete(page.id);
    const startedAt = performance.now();
    let dropped = false;
    const publish = (pageId, inspection) => {
      // The worker's delta chain (session orchestrator) already advanced; only the publication is withheld.
      if (isStalePageReinspection({
        superseded: task.superseded,
        startedRevision: currentRevision,
        currentRevision: Number(runtime.engine?.revision || 0),
        pendingCommitCount: Number(runtime.pendingCommits?.size || 0),
      })) {
        dropped = true;
        return runtime.pageInspections?.get(pageId) ?? inspection;
      }
      return runtime.publishPageInspection(pageId, inspection);
    };
    const readback = Promise.resolve(runtime.ensurePageInspection(page, page.sourceIndex, { force: true, publish }));
    // Registered first, so the page is free again before this task settles or a waiting successor resumes.
    const clearInFlight = () => {
      if (runtime.pageReinspectionsInFlight?.get(page.id) === readbackSettled) {
        runtime.pageReinspectionsInFlight.delete(page.id);
      }
    };
    const readbackSettled = readback.then(clearInFlight, clearInFlight);
    runtime.pageReinspectionsInFlight.set(page.id, readbackSettled);
    void readback
      .then(inspection => {
        if (task.superseded || task.settled) return;
        if (dropped) {
          // A commit that did not answer here yet (another page, or a queued one) overtook it: once more after it.
          // An export boundary (forced start) reads it again at once.
          task.running = false;
          if (task.force) inspectWhenIdle(true);
          else schedule(SERIES_PAGE_REINSPECTION_DELAYS_MS[0]);
          return;
        }
        window.__fernworkLastLivePdfReinspection = {
          pageId: page.id,
          objectCount: inspection.objects?.length || 0,
          elapsedMs: Math.round(performance.now() - startedAt),
        };
        onInspection?.(inspection);
        finish(inspection);
      })
      .catch(error => {
        if (task.superseded || task.settled) return;
        task.running = false;
        window.__fernworkLastLivePdfReinspection = {
          pageId: page.id,
          error: error?.message || String(error),
          attempt: task.attempt + 1,
        };
        if (task.attempt < 2) {
          task.attempt += 1;
          schedule(SERIES_PAGE_REINSPECTION_DELAYS_MS[task.attempt] || 2_400);
        } else {
          onError?.(error);
          finish(null);
        }
      });
  };
  task.start = force => {
    if (task.timer) window.clearTimeout(task.timer);
    task.timer = null;
    inspectWhenIdle(force);
  };
  task.finish = finish;
  runtime.deferredPageInspectionTasks.set(page.id, task);
  runtime.pendingDeferredInspections.add(promise);
  schedule(delay);
  return promise;
}

// A commit whose UI transition could not be confirmed keeps the optimistic view the user sees and stays editable,
// Undo and Redo included; its pages are read back from PDFium so the next edit binds the committed objects (XC-1).
export function reinspectUnfinalizedCommitPages(runtime, doc, result) {
  window.__fernworkLastLivePdfUiTransitionError = result.uiTransitionFinalizationError;
  console.warn('[PDF commit without confirmed UI transition]', result.uiTransitionFinalizationError);
  for (const pageId of result.dirtyPages || []) {
    const page = doc?.pages?.find(item => item.id === pageId);
    if (page) void scheduleLivePageReinspection(runtime, page);
  }
}

export function reportCommittedInspectionFailure(runtime, page, result, error, onInspection = null) {
  const warning = {
    code: 'post-commit-inspection-failed',
    documentId: runtime?.documentId || '',
    pageId: page?.id || '',
    transactionId: result?.transactionId || '',
    committedRevision: Number(result?.committedRevision || runtime?.engine?.revision || 0),
    error: error?.message || String(error),
    retryScheduled: Boolean(runtime?.ensurePageInspection && page?.id),
  };
  window.__fernworkLastLivePdfInspectionWarning = warning;
  console.warn('[PDF post-commit inspection retry]', warning);
  globalThis.__fernworkDebugLog?.write?.('warn', 'pdf.post-commit-inspection-retry', warning);
  const retry = () => scheduleLivePageReinspection(runtime, page, onInspection, exhausted);
  const exhausted = retryError => {
    const detail = { ...warning, retryScheduled: false, error: retryError?.message || String(retryError) };
    window.__fernworkLastLivePdfInspectionWarning = detail;
    console.warn('[PDF post-commit inspection exhausted]', detail);
    showToast(
      'The PDF change was saved, but this page is not ready for another object edit yet.',
      'warning',
      0,
      { action: { label: 'Retry', onClick: retry } },
    );
  };
  retry();
  return warning;
}

export function pdfiumBoundsToTopLeft(bounds, pageHeight, pageBox = null) {
  if (!bounds) return null;
  const sourceLeft = Number.isFinite(Number(pageBox?.left)) ? Number(pageBox.left) : 0;
  const sourceTop = Number.isFinite(Number(pageBox?.top)) ? Number(pageBox.top) : Number(pageHeight || 0);
  return {
    x: bounds.left - sourceLeft,
    y: sourceTop - bounds.top,
    w: Math.max(0, bounds.right - bounds.left),
    h: Math.max(0, bounds.top - bounds.bottom),
  };
}

/**
 * The box of an open document's page as `pdfiumBoundsToTopLeft` takes it. Such a page has a `viewBox` (its CropBox),
 * no `pageBox`: that one is on the engine's inspections. Without it everything on a cropped page came out shifted by its margin.
 */
export function documentPageBox(page) {
  const box = Array.isArray(page?.viewBox) && page.viewBox.length === 4 ? page.viewBox.map(Number) : [];
  return box.length && box.every(Number.isFinite) ? { left: box[0], bottom: box[1], right: box[2], top: box[3] } : null;
}

export function rectOverlapRatio(a, b) {
  if (!a || !b || !a.w || !a.h || !b.w || !b.h) return 0;
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const area = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return area / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
}

export function normalizedDelta(delta) {
  return ((delta % 360) + 360) % 360;
}

export function transformRectForRotation(rect, width, height, delta) {
  const d = normalizedDelta(delta);
  const x = rect.x || 0;
  const y = rect.y || 0;
  const w = rect.w || 0;
  const h = rect.h || 0;
  if (d === 90) return { x: height - y - h, y: x, w: h, h: w };
  if (d === 180) return { x: width - x - w, y: height - y - h, w, h };
  if (d === 270) return { x: y, y: width - x - w, w: h, h: w };
  return { x, y, w, h };
}

export function firstFinite(...values) {
  for (const value of values) {
    if (Number.isFinite(value)) return value;
  }
  return undefined;
}

export function richTextDocumentForSourceCommit(nextEdit, currentObject, previousText, nextText, legacyTextCommit) {
  const document = nextEdit.richTextDocument || currentObject?.richTextDocument;
  if (!document) return document;
  if (!legacyTextCommit) {
    // A style or geometry gesture keeps the native string, which can differ from the UI's document only in
    // whitespace that PDF.js or a frame's line layout leaves out ("788.70 " of a CAD label, Italic after Bold). The
    // command's text must be the document's projection: carry that whitespace into the document, nothing else.
    const sameInk = typeof nextText === 'string' && document.text !== nextText &&
      document.text.replace(/\s+/gu, '') === nextText.replace(/\s+/gu, '');
    return sameInk ? { version: 1, ...replaceRichTextPlainProjection(document, nextText) } : document;
  }
  // A derived capability on an original native Text can describe only the
  // physical carrier member of a larger PDF.js semantic run. It is never the
  // authoritative formatting document for the first plain-text replacement.
  if (currentObject?.typeName === 'text' && currentObject.textFrame !== true &&
      currentObject.complexText !== true && currentObject.nativeTypeName !== 'form') return undefined;
  // Only a known previous projection may be carried forward by a legacy
  // textarea. Never silently repair an unrelated or contradictory rich edit.
  if (document.text !== previousText && document.text !== nextText) {
    throw new Error('The text edit no longer matches its confirmed formatting. Reopen the text editor.');
  }
  if (document.text === nextText) return document;
  return { version: 1, ...replaceRichTextPlainProjection(document, nextText) };
}

// Structural equality of render props built from plain data (text runs,
// edits). Anything that is not a plain object/array (functions, Maps, class
// instances) must be the same reference. A bounded walk: past the budget the
// values count as different, which only costs a re-render.
export function plainRenderValuesEqual(left, right, budget = { nodes: 20_000 }) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if ((budget.nodes -= 1) < 0) return false;
  const leftArray = Array.isArray(left);
  if (leftArray !== Array.isArray(right)) return false;
  if (leftArray) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!plainRenderValuesEqual(left[index], right[index], budget)) return false;
    }
    return true;
  }
  const plainPrototype = value => {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  };
  if (!plainPrototype(left) || !plainPrototype(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !plainRenderValuesEqual(left[key], right[key], budget)) return false;
  }
  return true;
}

export function selectionItemKey(item = {}) {
  if (!item) return '';
  if (item.type === 'annotation') return `annotation:${item.id}`;
  if (item.type === 'text') return `text:${item.sourceId}`;
  if (item.type === 'imageRegion') return `imageRegion:${item.sourceId}`;
  if (item.type === 'nativeObject') return `nativeObject:${item.sourceId}`;
  return '';
}

export function textLayerKey(sourceId) {
  return `text:${sourceId}`;
}

export function imageLayerKey(sourceId) {
  return `image:${sourceId}`;
}

export function objectLayerKey(sourceId) {
  return `object:${sourceId}`;
}

export function annotationLayerKey(id) {
  return `ann:${id}`;
}

// Umbau U2c1: one text-object store per open document (model/text-object-store.js). The shell has one App.
export const textObjectStores = createTextObjectStoreRegistry();
