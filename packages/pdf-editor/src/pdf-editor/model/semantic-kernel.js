// @ts-check

import { CommandType, canonicalSerialize, createPdfCommand, createPdfTransaction } from './commands.js';
import {
  appendPendingTransaction,
  commitTransaction,
  createCommandJournal,
  rejectTransaction,
} from './journal.js';
import { resourceBindingRecords } from './journal-store.js';
import { describeSavedChange, legacyJournalTargets } from './legacy-journal-targets.js';
import { replayAnnotationPayload } from './annotation-recovery.js';
import { JournalValuePool } from './journal-value-pool.js';
import { exportPortablePdfNativeState } from './portable-project-state.js';

// Resources handed to the engine or to callers carry their binding records
// as objects, never as the journal's pre-encoded sidecar.
function engineResourceWithBindings(resource) {
  if (!(resource?.bindingsSidecar instanceof Uint8Array)) return resource;
  const { bindingsSidecar: _sidecar, bindingsSidecarBlocks: _blocks, ...plain } = resource;
  return { ...plain, bindings: resourceBindingRecords(resource) };
}

function regeneratedCommands(commands, prefix, before = null) {
  return commands.map((command, index) => createPdfCommand({
    commandId: `${prefix}:command-${index + 1}`,
    type: command.type,
    targetId: command.targetId,
    payload: command.type === CommandType.ANNOTATION_SET ? replayAnnotationPayload(command, before) : command.payload,
  }));
}

// A Stable ID can stand for one piece or for a whole line, depending on the click before the command. Keep the
// worker's exact targets with every commit (including Undo and Redo), shared with the history and equal later steps.
function replayTargets({ targetPageIds, linePieces }) {
  return {
    ...(targetPageIds ? { targetPageIds } : {}),
    ...(linePieces ? { linePieces } : {}),
  };
}

function commandResourceHashes(commands) {
  return [...new Set(commands
    .flatMap(command => [
      command?.payload?.resourceHash,
      command?.payload?.fontResourceHash,
      ...(Array.isArray(command?.payload?.fontResourceHashes)
        ? command.payload.fontResourceHashes
        : []),
      ...(Array.isArray(command?.payload?.fontSupplement?.hashes) ? command.payload.fontSupplement.hashes : []),
    ])
    .filter(hash => typeof hash === 'string' && hash))].sort();
}

// The small pictures an annotation command carries: the text of a drawn shape and of a text box with its own font.
// Their hash sits one level down. A step that does not name them keeps working while the engine still holds them, and
// is refused after a restart. They are no document copies: they do not count towards the limit of kept snapshots.
function carriedPictureHashes(commands) {
  return [...new Set(commands
    .flatMap(command => [command?.payload?.shapeText?.resourceHash, command?.payload?.textOverlay?.resourceHash])
    .filter(hash => typeof hash === 'string' && hash))];
}

// The worker requires every embedded face of a rich-text document (requestedFontResourceHashes), not only the
// requested ones: a frame keeps its whole face catalog, so Italic after Bold still lists the bold face. In a live
// session that face is resident from the earlier edit; a recovery that starts at a later checkpoint replays only the
// Italic and has to send it. Faces the worker loads itself (its fallbacks) are not kernel resources and stay out.
function richTextFontResourceHashes(commands) {
  return [...new Set(commands.flatMap(command => (
    Array.isArray(command?.payload?.richTextDocument?.fontResources)
      ? command.payload.richTextDocument.fontResources
        .filter(resource => resource?.kind === 'embedded')
        .map(resource => resource.resourceId)
      : []
  )).filter(hash => typeof hash === 'string' && hash))];
}

function semanticCommandsDigest(commands = []) {
  return canonicalSerialize(commands.map(command => ({
    type: command.type,
    targetId: command.targetId,
    payload: command.payload,
  })));
}

// A UI transition in the journal's form: plain JSON in canonical key order (as JSON.parse(canonicalSerialize(…))),
// deeply frozen, every part the journal already holds shared from `pool` (journal-value-pool.js), and no
// `optimisticAfter` when it equals `after` (the confirmed state is the optimistic one; recovery reads the two alike).
// A transition the pool handed out is returned as it is.
function normalizedUiTransition(pool, value) {
  if (!value || typeof value !== 'object' || !value.before || !value.after) return null;
  if (pool.owns(value)) return value;
  const plain = JSON.parse(canonicalSerialize({
    before: value.before,
    after: value.after,
    ...(value.optimisticAfter ? { optimisticAfter: value.optimisticAfter } : {}),
    baseUiRevision: Number.isSafeInteger(value.baseUiRevision) && value.baseUiRevision >= 0
      ? value.baseUiRevision
      : 0,
  }));
  const before = pool.intern(plain.before);
  const after = pool.intern(plain.after);
  const optimisticAfter = plain.optimisticAfter ? pool.intern(plain.optimisticAfter) : null;
  return pool.intern({
    after,
    baseUiRevision: plain.baseUiRevision,
    before,
    ...(optimisticAfter && optimisticAfter !== after ? { optimisticAfter } : {}),
  });
}

function uiTransitionFinalizationError(value) {
  if (!value || typeof value !== 'object') return null;
  const message = typeof value.message === 'string' && value.message
    ? value.message
    : 'A committed PDF change has an incomplete UI recovery transition.';
  const error = new Error(message);
  error.code = 'ui-transition-finalization-failed';
  return error;
}

function reversedUiTransition(pool, value) {
  const transition = normalizedUiTransition(pool, value);
  return transition
    ? pool.intern({
        after: transition.before,
        baseUiRevision: transition.baseUiRevision,
        before: transition.after,
      })
    : null;
}

const restoresWholeDocument = item => item.inverseCommands.length === 1 &&
  item.inverseCommands[0].type === CommandType.DOCUMENT_RESTORE_SNAPSHOT;

function recoveredHistoryMode(entry) {
  if (['edit', 'undo', 'redo', 'none'].includes(entry?.historyMode)) {
    return entry.historyMode;
  }
  // Records written before historyMode was added used these exact prefixes
  // for compensating transactions. Keep those drafts recoverable.
  if (String(entry?.label || '').startsWith('Undo ')) return 'undo';
  if (String(entry?.label || '').startsWith('Redo ')) return 'redo';
  return 'edit';
}

function recoveredHistoryLabel(entry, mode) {
  if (typeof entry?.historyLabel === 'string' && entry.historyLabel) {
    return entry.historyLabel;
  }
  const label = entry?.label || 'Recovered PDF edit';
  if (mode === 'undo' && label.startsWith('Undo ')) return label.slice(5);
  if (mode === 'redo' && label.startsWith('Redo ')) return label.slice(5);
  return label;
}

const ON_AN_OBJECT = new Set([CommandType.OBJECT_DELETE, CommandType.OBJECT_TRANSFORM, CommandType.OBJECT_SET_PROPERTIES,
  CommandType.ANNOTATION_SET]);

const writesAnnotationAnew = ({ type, payload }) => type === CommandType.ANNOTATION_SET && payload?.deleted !== true &&
  (Array.isArray(payload?.reattach) || (payload?.annotationObjectNumber == null && payload?.annotationIndex == null));

/**
 * A command on something the same transaction deleted before has nothing left to do: a selected underline goes with its
 * selected line, too. The engine finds no target then, after the first commands are written, and the document was locked.
 * An annotation that goes to another page is taken off the one and put on the other under the same name: that is no such
 * command. Left out, the comment, mark or link was gone from the file (2026-12-23).
 */
export function withoutCommandsOnDeleted(commands) {
  if (!Array.isArray(commands) || commands.length < 2) return commands;
  const deleted = new Set();
  const kept = commands.filter(command => {
    const { type, targetId, payload } = command || {};
    if (deleted.has(targetId) && ON_AN_OBJECT.has(type) && !writesAnnotationAnew(command)) return false;
    if (type === CommandType.OBJECT_DELETE || (type === CommandType.ANNOTATION_SET && payload?.deleted === true)) deleted.add(targetId);
    else deleted.delete(targetId); // written anew (a move across pages)
    return true;
  });
  return kept.length === commands.length ? commands : kept;
}

/**
 * Semantic transaction owner above the PDFium mechanism. It persists pending
 * intent before mutation, records the worker effect digest, and implements
 * undo/redo as compensating transactions rather than document snapshots.
 */
// The objects of the view a history step is about, as its commands name them.
const changedSourceIds = item => [...new Set([...item.commands, ...item.inverseCommands].map(command => command.payload?.semanticSourceId).filter(Boolean))];

export class PdfSemanticKernel {
  #engine;
  #store;
  #documentKey;
  #journal;
  #entries = [];
  #undo = [];
  #redo = [];
  // An Undo/Redo item is popped before its transaction runs and pushed onto
  // the opposite stack only after it committed. Meanwhile it is on neither
  // stack, but its snapshot resources are still needed (see
  // #pruneResourceMetadata).
  #historyInFlight = new Set();
  // Steps have left the history: the first one in it no longer starts from the opened file.
  #historyTrimmed = false;
  #sequence = 0;
  #checkpointEvery;
  #onCommit;
  #checkpointRevision = 0;
  #checkpointBytes = null;
  #checkpointBindings = [];
  // The records of a checkpoint the worker encoded itself (`bindingsSidecar`, the journal's sidecar bytes): kept and
  // stored as one buffer, never as 43 518 objects on the main thread (periodic-checkpoint-holds-its-commit).
  #checkpointBindingsSidecar = null;
  // Revision of a commit that reached checkpointEvery; its checkpoint runs after `onCommit`, on the execution tail.
  #periodicCheckpointDue = 0;
  #executionTail = Promise.resolve();
  #persistSequence = 0;
  #persistWriter = `kernel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  #lastSemanticDigest = '';
  #lastSemanticTransactionId = '';
  #lastSemanticResult = null;
  #lastUndoError = null;
  #resources = new Map();
  #residentResourceHashes = new Set();
  // Snapshots the inverse of the last transaction needs, left in the engine for its Undo (or Redo).
  #keptForHistory = new Set();
  // Snapshots on their way to the engine ahead of the step that needs them (#prefetchSnapshots), by hash.
  #snapshotPrefetches = new Map();
  #activeUiTransition = null;
  #snapshotHistoryLimit;
  #persistScheduled = null;
  // Journal saves run one after the other, each writing the kernel as it stands when its turn comes. Two at once (the
  // periodic checkpoint's after `onCommit` and the save of the next edit's resource) let a store read a record older
  // than the other save's, and the first to end took bytes out of the kernel the other had not written
  // (rapid-arrow-keys-recovery-bytes-unavailable).
  #persistTail = Promise.resolve();
  // Resources registered for an execution that has not started yet: hash -> executions enqueued at registration. The
  // periodic checkpoint between an edit and the next (fast arrow keys) must not prune the next edit's Undo snapshot.
  #awaitingExecution = new Map();
  #executionsEnqueued = 0;
  #writerLease;
  #onRecoveryState;
  #recoveryError = null;
  // Until every committed step has been recovered, even a checkpoint on tab close would overwrite the original.
  #preserveJournal = false;
  #replaying = null;
  // The save of a committed marker that failed after the engine committed (#recoveryError until a later save works).
  #markerSaveError = null;
  #uiTransitionFinalizationError = null;
  #onNativeCommit;
  #beforeJournalEntry;
  // Equal UI states and command payloads of the journal entries are held once (journal-value-pool.js).
  #values = new JournalValuePool();

  constructor({
    engine,
    store,
    documentKey,
    checkpointEvery = 20,
    snapshotHistoryLimit = 80,
    onCommit = () => {},
    // Called as soon as the worker has committed a transaction, before the journal is persisted and before `onCommit`
    // (with the same `{ historyMode, historyItem }`): only to show the committed picture and prepare the revision's
    // tiles early (PDF-A15), never to publish state.
    onNativeCommit = () => {},
    // Returns what must be durable before an edit's pending journal record is written (or nothing): the view saves
    // its pre-edit UI state beside the checkpoint instead of before it (PDF-A15 step 4).
    beforeJournalEntry = () => null,
    writerLease = null,
    onRecoveryState = () => {},
  }) {
    if (!engine?.sessionId) throw new TypeError('An open PDF engine session is required.');
    if (!store?.load || !store?.save) throw new TypeError('A command journal store is required.');
    if (typeof documentKey !== 'string' || !documentKey) throw new TypeError('documentKey is required.');
    this.#engine = engine;
    this.#store = store;
    this.#documentKey = documentKey;
    this.#journal = createCommandJournal(engine.sessionId);
    this.#checkpointEvery = checkpointEvery;
    this.#snapshotHistoryLimit = Math.max(1, Number(snapshotHistoryLimit));
    this.#onCommit = onCommit;
    this.#onNativeCommit = onNativeCommit;
    this.#beforeJournalEntry = beforeJournalEntry;
    this.#writerLease = writerLease;
    this.#onRecoveryState = onRecoveryState;
  }

  get revision() {
    return this.#engine.revision;
  }

  get undoDepth() {
    return this.#undo.length;
  }

  get canUndo() {
    return this.#undo.length > 0;
  }

  get canRedo() {
    return this.#redo.length > 0;
  }

  /**
   * An Undo was refused, and it held back every step before it as well. The way on needs nothing of the refused step: so
   * many steps (`together`) go back at once to a whole copy of the document, the nearest one the history keeps, else the
   * file as it was opened (`fromStart`; the caller has it). Redo then brings back the steps before the refused one.
   */
  get wayPastBlockedStep() {
    if (!this.#lastUndoError || !this.#undo.length) return null;
    const at = this.#undo.slice(0, -1).findLastIndex(restoresWholeDocument);
    const fromStart = at < 0;
    // The opened file is the state before the first step only when every step since is still in the history.
    if (fromStart && (this.#historyTrimmed ||
      this.#entries.find(entry => entry.status === 'committed')?.committedRevision !== 1 ||
      this.#entries.some(entry => entry.status === 'committed' && entry.historyMode === 'none'))) return null;
    return Object.freeze({ together: this.#undo.length - Math.max(0, at), fromStart });
  }

  get blockedEntry() {
    if (!this.#lastUndoError || !this.#undo.length) return null;
    const item = this.#undo[this.#undo.length - 1];
    return Object.freeze({ label: item.label, description: describeSavedChange(item), error: this.#lastUndoError });
  }

  get entries() {
    return Object.freeze([...this.#entries]);
  }

  get recoveryState() {
    const error = this.#uiTransitionFinalizationError || this.#recoveryError;
    return Object.freeze({
      durable: error == null,
      editingBlocked: this.#preserveJournal || this.#uiTransitionFinalizationError != null,
      error,
      checkpointRevision: this.#checkpointRevision,
    });
  }

  async loadRecoveryRecord() {
    return this.#store.load(this.#documentKey);
  }

  #requireRecoveredJournal() {
    if (this.#preserveJournal) throw new Error('The saved PDF changes are still awaiting recovery.');
  }

  exportPortableState() {
    this.#writerLease?.assertWritable();
    const run = this.#executionTail.then(async () => {
      await this.checkpoint();
      return exportPortablePdfNativeState({
        store: this.#store,
        documentKey: this.#documentKey,
        expectedRevision: this.#engine.revision,
      });
    });
    this.#executionTail = run.then(() => undefined, () => undefined);
    return run;
  }

  // If recovery throws, the caller can start a fresh worker and stop immediately before this step. The worker
  // that failed might already have written part of the command, even when its revision did not advance.
  get interruptedReplay() {
    return this.#replaying;
  }

  /**
   * @param {{ fromCheckpointRevision?: number, record?: object | null, stopBefore?: object | null, tryLegacyFrom?: object | null }} [options]  `record`: the journal record the
   *   caller has just read for this document (`null`: it has none), so recovery does not read it again
   */
  async recover({ fromCheckpointRevision = 0, record: knownRecord = undefined, stopBefore = null, tryLegacyFrom = null } = {}) {
    this.#preserveJournal = true;
    this.#replaying = null;
    const record = knownRecord === undefined ? await this.loadRecoveryRecord() : knownRecord;
    for (const resource of record?.resources || []) {
      if (!resource || typeof resource.hash !== 'string') continue;
      this.#resources.set(resource.hash, Object.freeze({
        ...resource,
        ...(resource.bytes instanceof Uint8Array && resource.bytes.byteLength
          ? { bytes: resource.bytes.slice() }
          : { bytes: null }),
      }));
    }
    const checkpointRevision = Number.isSafeInteger(fromCheckpointRevision)
      ? fromCheckpointRevision
      : 0;
    this.#checkpointRevision = checkpointRevision;
    this.#checkpointBytes = checkpointRevision > 0 && record?.checkpointBytes
      ? record.checkpointBytes
      : null;
    this.#checkpointBindings = checkpointRevision > 0
      ? record?.checkpointBindings || []
      : [];
    this.#checkpointBindingsSidecar = null;
    const durableEntries = (record?.entries || []).map((entry, journalIndex) => ({
      ...entry,
      journalIndex,
    }));
    // The font retry (and a retry with a different text writer) commits the very same optimistic edit after
    // a rejection. Its confirmed after-state can differ. The rejected attempt no longer owns a UI rollback,
    // even in journals written before this fix. Compare the shared states, not the native command payloads.
    let successor = null;
    for (let index = durableEntries.length - 1; index >= 0; index--) {
      const entry = durableEntries[index];
      if (entry.status !== 'rejected') {
        successor = entry.status === 'committed' ? entry : null;
      } else if (entry.uiTransition && successor?.uiTransition && entry.baseRevision === successor.baseRevision &&
        (entry.historyMode || 'edit') === (successor.historyMode || 'edit')) {
        const rejected = normalizedUiTransition(this.#values, entry.uiTransition);
        const accepted = successor.uiTransition = normalizedUiTransition(this.#values, successor.uiTransition);
        if (rejected && accepted && rejected.before === accepted.before &&
          rejected.after === (accepted.optimisticAfter || accepted.after)) entry.uiTransition = null;
      }
    }
    const discardedUiTransitions = durableEntries
      .filter(entry => entry.status !== 'committed' && entry.uiTransition)
      .map(entry => ({
        status: entry.status === 'rejected' ? 'rejected' : 'pending',
        journalIndex: entry.journalIndex,
        historyMode: entry.historyMode || 'edit',
        ...(entry.undoneSteps ? { undoneSteps: entry.undoneSteps } : {}),
        uiTransition: normalizedUiTransition(this.#values, entry.uiTransition),
      }));
    const committed = durableEntries
      .filter(entry => entry.status === 'committed')
      .sort((left, right) => left.committedRevision - right.committedRevision);
    if (!committed.length) {
      this.#preserveJournal = false;
      return {
        recoveredTransactions: 0,
        checkpointedTransactions: 0,
        revision: this.revision,
        checkpointRevision,
        uiTransitions: discardedUiTransitions,
      };
    }
    this.#entries = [];
    this.#undo = [];
    this.#redo = [];
    this.#journal = createCommandJournal(this.#engine.sessionId);
    const historical = committed.filter(entry => entry.committedRevision <= checkpointRevision);
    const replay = committed.filter(entry => entry.committedRevision > checkpointRevision);
    // Only the very same record can be shortened for preview. A newer writer may already have fixed it.
    const indexOfStep = step => step ? replay.findIndex(entry =>
      entry.journalIndex === step.journalIndex && entry.transactionId === step.transactionId &&
      entry.committedRevision === step.committedRevision) : -1;
    const stopIndex = indexOfStep(stopBefore);
    const legacyIndex = indexOfStep(tryLegacyFrom);
    const review = [];
    const missing = stopIndex < 0 ? [] : replay.slice(stopIndex);
    let lastInspection = null;
    for (const [index, entry] of committed.entries()) {
      if (entry === missing[0]) break;
      const isHistorical = entry.committedRevision <= checkpointRevision;
      if (!isHistorical) {
        this.#replaying = Object.freeze({ journalIndex: entry.journalIndex, transactionId: entry.transactionId,
          committedRevision: entry.committedRevision });
      }
      const prefix = this.#nextId(isHistorical
        ? `checkpoint-history-${index + 1}`
        : `recovery-${index + 1}`);
      const commands = regeneratedCommands(entry.commands || [], prefix, entry.uiTransition?.before)
        .map(command => this.#values.intern(command));
      const inverseCommands = regeneratedCommands(entry.inverseCommands || [], `${prefix}:inverse`, entry.uiTransition?.after)
        .map(command => this.#values.intern(command));
      const mode = recoveredHistoryMode(entry);
      const historyLabel = recoveredHistoryLabel(entry, mode);
      let targets = replayTargets(entry);
      let transaction = createPdfTransaction({
        transactionId: `${prefix}:transaction`,
        sessionId: this.#engine.sessionId,
        baseRevision: this.#engine.revision,
        createdAt: Number.isSafeInteger(entry.createdAt) ? entry.createdAt : Date.now(),
        commands,
        resourceHashes: this.#withCarriedResources(
          entry.resourceHashes || commandResourceHashes([...commands, ...inverseCommands]),
          [...commands, ...inverseCommands],
        ),
      });
      let result = null;
      if (!isHistorical) {
        // Recovery mutates only this private engine session. It must never
        // rewrite the durable journal while replay is incomplete: a crash or
        // rejected tail command leaves the original complete record intact.
        if (!entry.linePieces && !entry.targetPageIds) {
          targets = await legacyJournalTargets(commands, entry.uiTransition, this.#engine, lastInspection);
        }
        lastInspection = null;
        await this.#ensureTransactionResources(transaction.resourceHashes);
        try {
          // A replayed command targets objects nobody inspected since the
          // preceding replayed entry; let the worker rebind them first.
          result = await this.#engine.applyTransaction(transaction, {
            rebindStaleTargets: true, verifyJournalTargets: true, ...targets,
          });
        } catch (error) {
          // A preflight refusal, before any write. Only the user's explicit choice can retry the older
          // carrier-only interpretation. A missing object, a bad resource or a native failure still stops here.
          if (!error?.details?.unconfirmedTextTarget || entry.linePieces || entry.targetPageIds) throw error;
          if (legacyIndex < 0 || entry.committedRevision < replay[legacyIndex].committedRevision) {
            this.#replaying = Object.freeze({ ...this.#replaying, canTryLegacy: true });
            throw error;
          }
          transaction = createPdfTransaction({ ...transaction, transactionId: `${prefix}:legacy` });
          result = await this.#engine.applyTransaction(transaction, { rebindStaleTargets: true, ...targets });
          review.push(describeSavedChange(entry));
        } finally {
          await this.#releaseTransactionSnapshots(transaction.resourceHashes);
        }
        // Structural commands advance the worker's page epoch. The ordinary
        // live-edit path inspects each dirty page before preparing the next
        // gesture, which rebinds every untouched sibling to that epoch.
        // Recovery must establish the same invariant between journal entries;
        // otherwise the next command can see a valid sibling Stable ID as
        // stale solely because replay runs without UI inspection.
        if (typeof this.#engine.inspectPage === 'function') {
          for (const pageId of new Set(result.dirtyPages || [])) {
            lastInspection = await this.#engine.inspectPage({ pageId });
          }
        }
        this.#onCommit(result);
      }
      const recoveredEntry = {
        label: entry.label || 'Checkpointed PDF edit',
        transaction,
        inverseCommands,
        status: 'committed',
        committedRevision: result?.committedRevision ?? entry.committedRevision,
        effectDigest: result?.effectDigest || entry.effectDigest,
        // Keep the worker's verified recipe for a later Undo, Redo or restart of a migrated draft.
        ...this.#values.intern(result ? { ...targets, ...replayTargets(result) } : targets),
        historyMode: mode,
        historyLabel,
        ...(entry.undoneSteps ? { undoneSteps: entry.undoneSteps } : {}),
        uiTransition: normalizedUiTransition(this.#values, entry.uiTransition),
        uiTransitionFinalizationError: entry.uiTransitionFinalizationError || null,
        journalIndex: entry.journalIndex,
      };
      this.#entries.push(recoveredEntry);
      this.#rebuildRecoveredHistory(recoveredEntry);
    }
    this.#trimHistory();
    this.#replaying = null;
    this.#preserveJournal = missing.length > 0;
    return {
      recoveredTransactions: replay.length - missing.length,
      ...(review.length ? { review } : {}),
      ...(missing.length ? {
        missing: { count: missing.length, firstRevision: missing[0].committedRevision,
          label: missing[0].label || missing[0].historyLabel || 'PDF edit',
          description: describeSavedChange(missing[0]), canTryLegacy: stopBefore.canTryLegacy === true },
        // Only the user choosing this version allows edits and checkpoints to replace the journal. Save the choice
        // after its workspace baseline is durable, so closing the editor cannot bring the missing steps back.
        acceptRecoveredVersion: async ({ persist = true } = {}) => {
          this.#writerLease?.assertWritable();
          this.#preserveJournal = false;
          if (persist) await this.#persist();
        },
      } : {}),
      checkpointedTransactions: historical.length,
      revision: this.revision,
      checkpointRevision,
      uiTransitions: [...discardedUiTransitions, ...missing.map(entry => ({
        status: 'unrestored',
        journalIndex: entry.journalIndex,
        committedRevision: entry.committedRevision,
        historyMode: recoveredHistoryMode(entry),
        ...(entry.undoneSteps ? { undoneSteps: entry.undoneSteps } : {}),
        uiTransition: normalizedUiTransition(this.#values, entry.uiTransition),
      })), ...this.#entries
        .filter(entry => entry.status === 'committed' && entry.uiTransition)
        .map(entry => ({
          status: 'committed',
          journalIndex: entry.journalIndex,
          committedRevision: entry.committedRevision,
          historyMode: entry.historyMode,
          ...(entry.undoneSteps ? { undoneSteps: entry.undoneSteps } : {}),
          uiTransition: entry.uiTransition,
        }))]
        .sort((left, right) => left.journalIndex - right.journalIndex),
    };
  }

  async withUiTransition(uiTransition, work) {
    if (typeof work !== 'function') throw new TypeError('UI transition work must be a function.');
    const previous = this.#activeUiTransition;
    this.#activeUiTransition = normalizedUiTransition(this.#values, uiTransition);
    try {
      return await work();
    } finally {
      this.#activeUiTransition = previous;
    }
  }

  /**
   * Makes a content-addressed binary resource durable before it can be
   * referenced by a typed command.
   */
  async registerResource(resource, { persist = true, recovery = false } = {}) {
    if (!recovery) this.#writerLease?.assertWritable();
    if (recovery && persist) {
      throw new TypeError('Recovery resources cannot be persisted during replay.');
    }
    if (
      !resource ||
      typeof resource.hash !== 'string' ||
      !(resource.bytes instanceof Uint8Array)
    ) {
      throw new TypeError('A hashed Uint8Array resource is required.');
    }
    // A checkpoint the engine session retained as a resource
    // (checkpoint({ retainAsResource: true })) is already resident there; do
    // not send the document-sized bytes back. Never persist the marker.
    const { engineResidentSessionId, ...plainResource } = resource;
    const engineResident = typeof engineResidentSessionId === 'string' &&
      engineResidentSessionId === this.#engine.sessionId;
    const existing = this.#resources.get(resource.hash);
    if (!recovery) this.#awaitingExecution.set(resource.hash, this.#executionsEnqueued);
    if (!existing) {
      // Pre-encoded binding records (bindingsSidecar) stay encoded for the
      // journal; only an engine that does not hold them yet needs objects.
      const owned = Object.freeze({ ...plainResource, bytes: resource.bytes.slice() });
      if (!engineResident) await this.#putEngineResourceWithinBudget(engineResourceWithBindings(owned));
      this.#residentResourceHashes.add(resource.hash);
      this.#resources.set(resource.hash, owned);
      // A checkpoint the engine retained precedes the edit that references it: it becomes durable with that edit's
      // pending journal record (one journal write instead of two, PDF-A15 step 4), still before the command runs.
      if (persist && !engineResident) await this.#persist();
    } else if (!this.#residentResourceHashes.has(resource.hash)) {
      if (!engineResident) {
        let bindingSource = existing;
        if (!resourceBindingRecords(existing).length && Number(existing.bindingsCount) > 0 &&
            typeof this.#store.loadResource === 'function') {
          // Persisted snapshots keep their records only in the journal.
          bindingSource = await this.#store.loadResource(this.#documentKey, resource.hash) || existing;
        }
        await this.#putEngineResourceWithinBudget(engineResourceWithBindings({
          ...existing,
          bindings: resourceBindingRecords(bindingSource),
          bytes: resource.bytes.slice(),
        }));
      }
      this.#residentResourceHashes.add(resource.hash);
    }
    return resource.hash;
  }

  // Clipboard ownership is independent of the source session and journal.
  // Return an owned copy; never detach the kernel's resident resource bytes.
  async copyResource(hash) {
    let resource = this.#resources.get(hash);
    if (!resource) throw new Error(`PDF clipboard resource is unavailable: ${hash}`);
    if (!(resource.bytes instanceof Uint8Array) || !resource.bytes.byteLength) {
      resource = await this.#store.loadResource(this.#documentKey, hash);
    }
    if (!(resource?.bytes instanceof Uint8Array) || !resource.bytes.byteLength) {
      throw new Error(`PDF clipboard resource cannot be read: ${hash}`);
    }
    return { ...engineResourceWithBindings(resource), bytes: resource.bytes.slice() };
  }

  /**
   * @param {object} input
   * @param {import('./commands.js').PdfCommand[]} input.commands
   * @param {import('./commands.js').PdfCommand[]} [input.inverseCommands]
   * @param {string} [input.label]
   * @param {string} [input.transactionId]
   * @param {boolean} [input.recordHistory]
   * @param {string[]} [input.resourceHashes]
   * @param {(result: object, transition: object) => object} [input.finalizeUiTransition]
   */
  execute(input) {
    try {
      this.#writerLease?.assertWritable();
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.#uiTransitionFinalizationError) {
      return Promise.reject(this.#uiTransitionFinalizationError);
    }
    const prepared = {
      ...input,
      commands: withoutCommandsOnDeleted(input.commands),
      uiTransition: normalizedUiTransition(this.#values, input.uiTransition || this.#activeUiTransition),
    };
    const order = this.#executionsEnqueued += 1;
    const run = this.#executionTail.then(() => this.#execute(prepared));
    // A resource registered before this execution was enqueued was for it or an earlier one: from now on it is held
    // by the journal and the history like any other, or by nothing.
    const settled = () => {
      for (const [hash, enqueued] of this.#awaitingExecution) {
        if (enqueued < order) this.#awaitingExecution.delete(hash);
      }
    };
    // The periodic checkpoint only shortens replay: the commit's entries and marker are durable before `onCommit`.
    // It runs after the commit is published and before the next queued execution (it held the commit that reached
    // checkpointEvery ~0.75 s on the dense map, periodic-checkpoint-holds-its-commit).
    this.#executionTail = run.then(settled, settled).then(() => this.#periodicCheckpoint());
    return run;
  }

  // Settles when every queued execution and the periodic checkpoint after it have run (tests, export).
  idle() {
    return this.#executionTail;
  }

  async #periodicCheckpoint() {
    if (!this.#periodicCheckpointDue) return;
    this.#periodicCheckpointDue = 0;
    try {
      await this.checkpoint();
    } catch (checkpointError) {
      this.#recoveryError = checkpointError;
      this.#onRecoveryState(this.recoveryState);
    }
  }

  async #execute({
    commands,
    inverseCommands = [],
    label = 'PDF edit',
    transactionId = this.#nextId('tx'),
    recordHistory = true,
    historyMode = recordHistory ? 'edit' : 'none',
    historyLabel = label,
    uiTransition = null,
    finalizeUiTransition = null,
    // Undo/Redo: the page of each target at the original commit.
    replayTargetPageIds = null,
    // And the pieces (Stable IDs) of the lines it changed.
    replayLinePieces = null,
    // Undo/Redo: the history step replayed; `onCommit` gets it (with the step a recorded edit creates), so the view
    // can reuse what it learned from the step's first commit (which pixels changed, PDF-A15 step 3).
    historyItem = null,
    // An Undo of several steps at once.
    undoneSteps = 0,
    // Inverse commands can own resources too. A pre-edit document snapshot is
    // the exact inverse for destructive font-family replacement, and it must
    // remain durable even though the forward command does not reference it.
    resourceHashes = this.#withCarriedResources(
      commandResourceHashes([...commands, ...inverseCommands]),
      [...commands, ...inverseCommands],
    ),
  }) {
    this.#requireRecoveredJournal();
    // execute() can enqueue behind an in-flight native transaction. Recheck
    // the durable block at dequeue time so a successor prepared before a
    // finalizer failure cannot create a journal row or reach the engine.
    if (this.#uiTransitionFinalizationError) {
      throw this.#uiTransitionFinalizationError;
    }
    // The journal entry, the history step and the transaction hold the commands with their payloads shared from the
    // pool: an Undo replays the edit's inverse payload, a Redo its forward one, and a repeated edit the same payload.
    commands = commands.map(command => this.#values.intern(command));
    inverseCommands = inverseCommands.map(command => this.#values.intern(command));
    const semanticDigest = canonicalSerialize(commands.map(command => ({
      type: command.type,
      targetId: command.targetId,
      payload: command.payload,
    })));
    // Only collapse a retry of the exact same transaction. Two intentional
    // edits can have identical semantic payloads and must still create two
    // revisions (for example inserting the same image twice).
    if (
      transactionId === this.#lastSemanticTransactionId &&
      semanticDigest === this.#lastSemanticDigest &&
      this.#lastSemanticResult
    ) {
      return this.#lastSemanticResult;
    }
    const journalGate = this.#beforeJournalEntry();
    const transaction = createPdfTransaction({
      transactionId,
      sessionId: this.#engine.sessionId,
      baseRevision: this.#engine.revision,
      createdAt: Date.now(),
      commands,
      resourceHashes,
    });
    const entry = {
      label,
      transaction,
      inverseCommands,
      status: 'pending',
      committedRevision: null,
      effectDigest: null,
      historyMode,
      historyLabel,
      ...(undoneSteps ? { undoneSteps } : {}),
      uiTransition: normalizedUiTransition(this.#values, uiTransition),
    };
    // The pending record is durable (after what the view must save first) before the engine changes anything. An
    // engine that can hold its transaction for it (`supportsDurableIntent`) gets the transaction at once and runs its
    // read-only preflight while the record is written (PDF-A15 step 4, w16-leadin: 0.2-0.3 s before the worker on
    // Lageplan-XYZ); a record that cannot be saved stops the transaction before it changes anything.
    const durable = (async () => {
      await journalGate;
      this.#journal = appendPendingTransaction(this.#journal, transaction);
      this.#entries.push(entry);
      await this.#persist();
    })();
    const holdsForDurable = this.#engine.supportsDurableIntent === true;
    if (holdsForDurable) durable.catch(() => {});
    else await durable;
    let nativeResult = null;
    let committedResult = null;
    let finalizationError = null;
    // The history step this commit records (filled in below) or replays; the view keys what it learns by it.
    // Several steps that go back at once are none the view knows: with the parts of the page one of them had changed, it kept
    // the picture of the others (refused-undo-goes-on).
    const step = recordHistory || undoneSteps ? {} : historyItem;
    try {
      await this.#ensureTransactionResources(transaction.resourceHashes);
      // Undo/Redo replays commands authored for the document state the
      // history has just restored. Their targets' pages need not have been
      // inspected since (page-structure steps keep bindings only until the
      // next inspection, and the editor refreshes only visible pages), so the
      // worker rebinds stale targets exactly as an inspection would.
      const replay = historyMode === 'undo' || historyMode === 'redo';
      const legacyTargets = replay && historyItem?.verifyJournalTargets
        ? await legacyJournalTargets(transaction.commands, entry.uiTransition, this.#engine) : {};
      const engineOptions = {
        ...(replay ? {
          rebindStaleTargets: true,
          ...legacyTargets,
          ...(historyItem?.verifyJournalTargets ? { verifyJournalTargets: true } : {}),
          ...(replayTargetPageIds ? { targetPageIds: replayTargetPageIds } : {}),
          ...(replayLinePieces ? { linePieces: replayLinePieces } : {}),
        } : {}),
        ...(holdsForDurable ? { durable } : {}),
      };
      const result = await this.#engine.applyTransaction(
        transaction,
        ...(Object.keys(engineOptions).length ? [engineOptions] : []),
      );
      // Settled before the engine changed anything; awaited for the ordering of the writes below.
      await durable;
      nativeResult = result;
      committedResult = result;
      try {
        this.#onNativeCommit(result, { historyMode, historyItem: step });
      } catch {
        // A view hook cannot fail a committed transaction.
      }
      if (typeof finalizeUiTransition === 'function' && entry.uiTransition) {
        const originalTransition = entry.uiTransition;
        try {
          // The finalizer receives the journal's transition, deeply frozen (journal-value-pool.js): a buggy callback
          // cannot mutate the pending transition that is already durable (it throws, and the edit stays optimistic).
          const finalizedValue = finalizeUiTransition(result, originalTransition);
          if (finalizedValue && typeof finalizedValue.then === 'function') {
            throw new TypeError('PDF UI transition finalizers must be synchronous.');
          }
          const finalized = normalizedUiTransition(this.#values, finalizedValue);
          if (!finalized) throw new TypeError('The confirmed PDF UI transition is invalid.');
          if (
            (finalized.before !== originalTransition.before &&
              canonicalSerialize(finalized.before) !== canonicalSerialize(originalTransition.before)) ||
            finalized.baseUiRevision !== originalTransition.baseUiRevision
          ) {
            throw new TypeError('A confirmed PDF UI transition cannot change its baseline.');
          }
          // The optimistic state is kept beside the confirmed one only where they differ (recovery of a commit whose
          // confirmed UI state was not yet saved); both share every unchanged part.
          entry.uiTransition = this.#values.intern({
            after: finalized.after,
            baseUiRevision: finalized.baseUiRevision,
            before: finalized.before,
            ...(originalTransition.after !== finalized.after ? { optimisticAfter: originalTransition.after } : {}),
          });
        } catch (cause) {
          const error = new Error(
            `The native PDF change was committed, but its UI transition could not be finalized: ${cause?.message || String(cause)}`,
          );
          error.code = 'ui-transition-finalization-failed';
          error.cause = cause;
          // The history step keeps the optimistic transition (what the user sees); the view re-inspects the native
          // pages. Editing, Undo and Redo go on unless the committed marker below cannot be made durable (XC-1).
          finalizationError = error;
          entry.uiTransitionFinalizationError = Object.freeze({
            code: error.code,
            message: error.message,
          });
          committedResult = {
            ...result,
            uiTransitionFinalizationError: entry.uiTransitionFinalizationError,
          };
        }
      }
      this.#journal = commitTransaction(
        this.#journal,
        transactionId,
        result.committedRevision,
        result.effectDigest,
      );
      entry.status = 'committed';
      entry.committedRevision = result.committedRevision;
      entry.effectDigest = result.effectDigest;
      const targets = this.#values.intern(replayTargets(result));
      Object.assign(entry, targets);
      if (recordHistory) {
        Object.assign(step, {
          label, commands, inverseCommands, uiTransition: entry.uiTransition,
          ...targets,
        });
        this.#undo.push(step);
        this.#redo = [];
        this.#trimHistory();
        this.#pruneResourceMetadata();
      }
      // Releasing the worker copies is cleanup only; publishing the commit
      // must not wait for that round trip behind queued renders. The
      // snapshots this transaction's inverse needs stay: the likely next step
      // is its Undo (after an Undo, its Redo), and sending a 1.6 MB snapshot
      // back took 0.5 s of the Undo of a page command (PDF-F15). Those kept
      // for the step before go.
      const keptForHistory = new Set(commandResourceHashes(inverseCommands));
      // After an Undo the likely next step is the Undo before it (three Undo in a row): its snapshot goes to the
      // engine now, while the view inspects this step's pages, instead of on that Undo's path (dense plan, cloud:
      // 0.33-0.40 s of each later step, reading it back from the store and the engine's put).
      const nextUndoSnapshots = historyMode === 'undo'
        ? commandResourceHashes(this.#undo.at(-1)?.inverseCommands || [])
          .filter(hash => this.#resources.get(hash)?.kind === 'pdf-snapshot')
        : [];
      for (const hash of nextUndoSnapshots) keptForHistory.add(hash);
      this.#releaseTransactionSnapshotsInBackground([...new Set([...transaction.resourceHashes, ...this.#keptForHistory])]
        .filter(hash => !keptForHistory.has(hash)));
      this.#keptForHistory = new Set([...keptForHistory].filter(hash =>
        this.#residentResourceHashes.has(hash) || nextUndoSnapshots.includes(hash)));
      this.#prefetchSnapshots(nextUndoSnapshots);
      try {
        await this.#schedulePersist();
      } catch (markerError) {
        if (finalizationError) throw markerError;
        // The engine has committed: the edit stands. Reporting it refused let the view roll the object back while
        // PDFium kept the change (canvas and object apart; rapid-arrow-keys-recovery-bytes-unavailable). The marker
        // goes with the next save that works; until then recovery is limited, and the view says so.
        this.#markerSaveError = markerError;
        this.#recoveryError = markerError;
        try {
          this.#onRecoveryState(this.recoveryState);
        } catch {
          // A diagnostic hook cannot reject an already committed edit.
        }
      }
      if (
        this.#checkpointEvery > 0 &&
        result.committedRevision % this.#checkpointEvery === 0
      ) {
        this.#periodicCheckpointDue = result.committedRevision;
      }
      this.#onCommit(committedResult, { historyMode, historyItem: step });
      this.#lastSemanticDigest = semanticDigest;
      this.#lastSemanticTransactionId = transactionId;
      this.#lastSemanticResult = committedResult;
      return committedResult;
    } catch (error) {
      if (nativeResult && finalizationError) {
        // Nothing after a successful native mutation may turn this operation
        // into a rejected/retriable edit. If persisting the committed marker
        // or notifying the shell also fails, block editing and let
        // the user export the authoritative in-memory native document.
        this.#uiTransitionFinalizationError = finalizationError;
        try {
          await this.#releaseTransactionSnapshots(transaction.resourceHashes);
        } catch {
          // Resource release is cleanup only after the native commit.
        }
        try {
          this.#onRecoveryState(this.recoveryState);
        } catch {
          // A diagnostic hook cannot reject an already committed edit.
        }
        this.#lastSemanticDigest = semanticDigest;
        this.#lastSemanticTransactionId = transactionId;
        this.#lastSemanticResult = committedResult;
        return committedResult;
      }
      // The rejection is written over the pending record, never beside a save of it still running. A record that was
      // not saved leaves the edit where a failed save before the engine call left it.
      const durableError = await durable.then(() => null, cause => cause);
      await this.#releaseTransactionSnapshots(transaction.resourceHashes);
      if (durableError) throw durableError;
      const rejection = {
        code: typeof error?.code === 'string' ? error.code : 'internal',
        message: error?.message || String(error),
      };
      this.#journal = rejectTransaction(this.#journal, transactionId, rejection);
      entry.status = 'rejected';
      entry.rejection = rejection;
      await this.#persist();
      throw error;
    }
  }

  /** `together`, `start`: see wayPastBlockedStep; `start` is the opened file, `{ resource, targetId }`. */
  async undo({ uiTransition = null, together = 0, start = null } = {}) {
    const way = together ? this.wayPastBlockedStep : null;
    if (together && (way?.together !== together || way.fromStart !== Boolean(start))) throw new Error('These changes cannot be undone together.');
    if (start) await this.registerResource(start.resource);
    const above = together > 1 ? this.#undo.splice(1 - together) : [];
    const item = this.#undo.pop();
    if (!item) return null;
    if (!item.inverseCommands.length) {
      this.#undo.push(item);
      throw new Error(`Edit cannot be undone without inverse commands: ${item.label}`);
    }
    const prefix = this.#nextId('undo');
    for (const step of [item, ...above]) this.#historyInFlight.add(step);
    try {
      const result = await this.execute({
        commands: regeneratedCommands(start ? [createPdfCommand({ commandId: `${prefix}:start`,
          type: CommandType.DOCUMENT_RESTORE_SNAPSHOT, targetId: start.targetId, payload: { resourceHash: start.resource.hash } })]
          : item.inverseCommands, prefix),
        inverseCommands: regeneratedCommands(item.commands, `${prefix}:inverse`),
        label: `Undo ${item.label}`,
        transactionId: `${prefix}:transaction`,
        recordHistory: false,
        historyMode: 'undo',
        historyItem: item,
        undoneSteps: together,
        replayTargetPageIds: item.targetPageIds || null,
        // New text has new pieces: its Undo finds them itself.
        replayLinePieces: item.inverseCommands.some(command => /^text/u.test(command.type)) ? null : item.linePieces || null,
        historyLabel: item.label,
        uiTransition: normalizedUiTransition(this.#values, uiTransition) || reversedUiTransition(this.#values, item.uiTransition),
      });
      this.#redo.push(...above.reverse(), item);
      this.#trimHistory();
      // The step's committed marker is durable (execute saved it before `onCommit`); what changes here is only which
      // snapshot resources the history still needs, so the next save writes them. A save of its own here was the third
      // full journal write on the path of every Undo (~0.5 s on the dense map, journal-saves-hold-every-commit).
      this.#pruneResourceMetadata();
      this.#lastUndoError = null;
      return result && { ...result, changedSourceIds: changedSourceIds(item) };
    } catch (error) {
      this.#undo.push(item, ...above);
      this.#lastUndoError = error;
      throw error;
    } finally {
      for (const step of [item, ...above]) this.#historyInFlight.delete(step);
    }
  }

  async redo({ uiTransition = null } = {}) {
    const item = this.#redo.pop();
    if (!item) return null;
    const prefix = this.#nextId('redo');
    this.#historyInFlight.add(item);
    try {
      const result = await this.execute({
        commands: regeneratedCommands(item.commands, prefix),
        inverseCommands: regeneratedCommands(item.inverseCommands, `${prefix}:inverse`),
        label: `Redo ${item.label}`,
        transactionId: `${prefix}:transaction`,
        recordHistory: false,
        historyMode: 'redo',
        historyItem: item,
        replayTargetPageIds: item.targetPageIds || null,
        replayLinePieces: item.linePieces || null,
        historyLabel: item.label,
        uiTransition: normalizedUiTransition(this.#values, uiTransition) || normalizedUiTransition(this.#values, item.uiTransition),
      });
      this.#undo.push(item);
      this.#trimHistory();
      // As in undo(): the committed marker is durable already; the pruned resources go with the next save.
      this.#pruneResourceMetadata();
      this.#lastUndoError = null;
      return result && { ...result, changedSourceIds: changedSourceIds(item) };
    } catch (error) {
      this.#redo.push(item);
      throw error;
    } finally {
      this.#historyInFlight.delete(item);
    }
  }

  /** Makes the current state durable where the last checkpoint is older: an inactive tab is saved from the store alone. */
  checkpointIfStale() {
    if (this.#engine.revision <= this.#checkpointRevision) return Promise.resolve(false);
    const run = this.#executionTail.then(() => (this.#engine.revision > this.#checkpointRevision ? this.checkpoint() : null)).then(Boolean);
    this.#executionTail = run.then(() => undefined, () => undefined);
    return run;
  }

  async checkpoint() {
    this.#requireRecoveredJournal();
    // The kernel only stores the records: the worker hands them over pre-encoded as one transferable buffer.
    const checkpoint = await this.#engine.checkpoint({ encodeBindings: true });
    const previous = {
      revision: this.#checkpointRevision,
      bytes: this.#checkpointBytes,
      bindings: this.#checkpointBindings,
      sidecar: this.#checkpointBindingsSidecar,
    };
    const sidecar = checkpoint.bindingsSidecar instanceof Uint8Array && Number.isSafeInteger(checkpoint.bindingsCount)
      ? { bytes: checkpoint.bindingsSidecar, count: checkpoint.bindingsCount }
      : null;
    this.#checkpointRevision = checkpoint.revision;
    this.#checkpointBytes = checkpoint.bytes;
    this.#checkpointBindings = sidecar ? [] : checkpoint.bindings || [];
    this.#checkpointBindingsSidecar = sidecar;
    try {
      this.#pruneResourceMetadata();
      await this.#persist();
      this.#recoveryError = null;
      this.#onRecoveryState(this.recoveryState);
    } catch (error) {
      this.#checkpointRevision = previous.revision;
      this.#checkpointBytes = previous.bytes;
      this.#checkpointBindings = previous.bindings;
      this.#checkpointBindingsSidecar = previous.sidecar;
      throw error;
    }
    return checkpoint;
  }

  // Journal writes run one after the other (rapid-arrow-keys-recovery-bytes-unavailable), and each still carries its
  // order: the store never writes an older state of this kernel over a newer one (underline-lost-after-quick-bold-and-
  // typing: Underline, then at once a double-click, Ctrl+B and typing lost both when the older write ended last).
  #persist() {
    const run = this.#persistTail.then(() => this.#persistNow());
    this.#persistTail = run.then(() => undefined, () => undefined);
    return run;
  }

  async #persistNow() {
    this.#requireRecoveredJournal();
    const resources = [...this.#resources.values()];
    const saveOrder = { writer: this.#persistWriter, sequence: ++this.#persistSequence };
    const saved = await this.#store.save(this.#documentKey, {
      saveOrder,
      entries: this.#entries.map(entry => ({
        label: entry.label,
        transactionId: entry.transaction.transactionId,
        baseRevision: entry.transaction.baseRevision,
        createdAt: entry.transaction.createdAt,
        commands: entry.transaction.commands,
        resourceHashes: entry.transaction.resourceHashes,
        inverseCommands: entry.inverseCommands,
        ...replayTargets(entry),
        status: entry.status,
        committedRevision: entry.committedRevision,
        effectDigest: entry.effectDigest,
        rejection: entry.rejection || null,
        historyMode: entry.historyMode || 'none',
        historyLabel: entry.historyLabel || entry.label,
        ...(entry.undoneSteps ? { undoneSteps: entry.undoneSteps } : {}),
        uiTransition: entry.uiTransition || null,
        uiTransitionFinalizationError: entry.uiTransitionFinalizationError || null,
      })),
      checkpointRevision: this.#checkpointRevision,
      checkpointBytes: this.#checkpointBytes,
      checkpointBindings: this.#checkpointBindings,
      ...(this.#checkpointBindingsSidecar ? {
        checkpointBindingsSidecar: this.#checkpointBindingsSidecar.bytes,
        checkpointBindingsCount: this.#checkpointBindingsSidecar.count,
      } : {}),
      resources,
    });
    if (this.#markerSaveError && this.#recoveryError === this.#markerSaveError) {
      // This save wrote every committed marker: recovery is whole again.
      this.#markerSaveError = null;
      this.#recoveryError = null;
      try {
        this.#onRecoveryState(this.recoveryState);
      } catch {
        // A diagnostic hook cannot fail a save that worked.
      }
    }
    // Snapshot bytes are durable in the resource backend. Keep only metadata in
    // the kernel heap; undo/recovery hydrate the exact bytes by content hash.
    // Only those this save wrote: one registered while it ran keeps its bytes for the next save.
    for (const resource of resources) {
      const hash = resource.hash;
      if (resource.kind !== 'pdf-snapshot' || !(resource.bytes instanceof Uint8Array)) continue;
      if (this.#resources.get(hash) !== resource) continue;
      const { bindingsSidecar: _persistedSidecar, bindingsSidecarBlocks: _persistedBlocks, ...metadata } = resource;
      this.#resources.set(hash, Object.freeze({
        ...metadata,
        bytes: null,
        byteLength: resource.bytes.byteLength,
      }));
    }
    return saved;
  }

  #withCarriedResources(resourceHashes, commands) {
    const known = [...richTextFontResourceHashes(commands), ...carriedPictureHashes(commands)]
      .filter(hash => this.#resources.has(hash));
    return known.every(hash => resourceHashes.includes(hash))
      ? resourceHashes
      : [...new Set([...resourceHashes, ...known])].sort();
  }

  async #ensureTransactionResources(resourceHashes = []) {
    for (const hash of resourceHashes) {
      // A snapshot sent ahead is put once: this step waits for that put instead of sending it again.
      const prefetch = this.#snapshotPrefetches.get(hash);
      if (prefetch) await prefetch;
      if (this.#residentResourceHashes.has(hash)) continue;
      const metadata = this.#resources.get(hash);
      if (!metadata) throw new Error(`PDF transaction resource is unavailable: ${hash}`);
      let resource = metadata;
      if (!(resource.bytes instanceof Uint8Array) || !resource.bytes.byteLength) {
        if (typeof this.#store.loadResource !== 'function') {
          throw new Error(`PDF recovery resource cannot be hydrated: ${hash}`);
        }
        resource = await this.#store.loadResource(this.#documentKey, hash);
      }
      if (!(resource?.bytes instanceof Uint8Array) || !resource.bytes.byteLength) {
        throw new Error(`PDF recovery resource is unavailable: ${hash}`);
      }
      await this.#putEngineResourceWithinBudget(engineResourceWithBindings(resource), resourceHashes);
      this.#residentResourceHashes.add(hash);
    }
  }

  // The engine session holds at most maxSessionResourceBytes (256 MB) of
  // resources. Document snapshots of a large scan (143 MB for
  // wikimedia-commons/NDL0000000_part1.pdf) fill that with two, so the undo
  // of an edit whose snapshot was evicted could never be sent back. Snapshots
  // are durable here (bytes in memory or in the journal store) and are
  // re-sent on demand by #ensureTransactionResources, so when the engine
  // refuses a put for its budget, the resident snapshots this transaction
  // does not need are released and the put is tried once more.
  async #putEngineResourceWithinBudget(resource, keepHashes = []) {
    try {
      return await this.#engine.putResource(resource);
    } catch (error) {
      if (error?.code !== 'resource-limit' || !(error?.details?.reason === 'session-resource-bytes' ||
          /session resource byte limit/iu.test(String(error?.message || '')))) {
        throw error;
      }
      const keep = new Set([resource.hash, ...keepHashes]);
      const releasable = [...this.#residentResourceHashes].filter(hash => {
        if (keep.has(hash)) return false;
        const held = this.#resources.get(hash);
        return held?.kind === 'pdf-snapshot' &&
          ((held.bytes instanceof Uint8Array && held.bytes.byteLength > 0) || typeof this.#store.loadResource === 'function');
      });
      if (!releasable.length || typeof this.#engine.releaseResource !== 'function') throw error;
      for (const hash of releasable) {
        try {
          await this.#engine.releaseResource(hash);
          this.#residentResourceHashes.delete(hash);
        } catch {
          // Still resident; the retry below reports the budget again.
        }
      }
      return this.#engine.putResource(resource);
    }
  }

  async #releaseTransactionSnapshots(resourceHashes = []) {
    if (typeof this.#engine.releaseResource !== 'function') return;
    for (const hash of resourceHashes) {
      const resource = this.#resources.get(hash);
      if (resource?.kind !== 'pdf-snapshot' || !this.#residentResourceHashes.has(hash)) continue;
      try {
        await this.#engine.releaseResource(hash);
        this.#residentResourceHashes.delete(hash);
      } catch {
        // A failed release leaves a bounded worker resource resident; it must
        // not turn an already committed transaction into a reported failure.
      }
    }
  }

  // Sends snapshots a likely next step needs to the engine in the background (outside the execution queue). A put
  // that fails (budget, closed session) is left to that step, which sends it itself as before. A snapshot no step
  // keeps any more when its put has answered (an edit came first) is released again, so it never stays resident.
  #prefetchSnapshots(resourceHashes = []) {
    if (typeof this.#engine.putResource !== 'function') return;
    for (const hash of resourceHashes) {
      if (this.#residentResourceHashes.has(hash) || this.#snapshotPrefetches.has(hash)) continue;
      const prefetch = (async () => {
        let resource = this.#resources.get(hash);
        if (!(resource?.bytes instanceof Uint8Array) || !resource.bytes.byteLength) {
          if (typeof this.#store.loadResource !== 'function') return;
          resource = await this.#store.loadResource(this.#documentKey, hash);
        }
        if (!(resource?.bytes instanceof Uint8Array) || !resource.bytes.byteLength) return;
        if (!this.#keptForHistory.has(hash) || this.#residentResourceHashes.has(hash)) return;
        await this.#engine.putResource(engineResourceWithBindings(resource));
        this.#residentResourceHashes.add(hash);
        if (!this.#keptForHistory.has(hash)) this.#releaseTransactionSnapshotsInBackground([hash]);
      })().catch(() => {
        // The step that needs it hydrates and sends it (#ensureTransactionResources).
      }).finally(() => {
        if (this.#snapshotPrefetches.get(hash) === prefetch) this.#snapshotPrefetches.delete(hash);
      });
      this.#snapshotPrefetches.set(hash, prefetch);
    }
  }

  // Same effect as #releaseTransactionSnapshots without awaiting the engine.
  // The hashes stop counting as resident immediately, so a following
  // transaction that needs one of them (an immediate Undo) re-sends it, and
  // the engine handles that put after this release.
  #releaseTransactionSnapshotsInBackground(resourceHashes = []) {
    if (typeof this.#engine.releaseResource !== 'function') return;
    for (const hash of resourceHashes) {
      const resource = this.#resources.get(hash);
      if (resource?.kind !== 'pdf-snapshot' || !this.#residentResourceHashes.has(hash)) continue;
      this.#residentResourceHashes.delete(hash);
      try {
        void Promise.resolve(this.#engine.releaseResource(hash)).catch(() => {
          // A failed release leaves a bounded worker resource resident; a
          // later put of the same hash is answered as a duplicate.
        });
      } catch {
        // See above: cleanup only after the native commit.
      }
    }
  }

  #trimHistory() {
    if (this.#resources.size === 0) return;
    const trimSnapshots = stack => {
      let retained = 0;
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        const item = stack[index];
        const ownsSnapshot = commandResourceHashes([...item.commands, ...item.inverseCommands])
          .some(hash => this.#resources.get(hash)?.kind === 'pdf-snapshot');
        if (!ownsSnapshot) continue;
        retained += 1;
        if (retained <= this.#snapshotHistoryLimit) continue;
        stack.splice(index, 1);
        this.#historyTrimmed = true;
      }
    };
    trimSnapshots(this.#undo);
    trimSnapshots(this.#redo);
  }

  #pruneResourceMetadata() {
    if (this.#resources.size === 0) return;
    const retainedSnapshots = new Set();
    // A checkpoint can run while an Undo/Redo item is between its stacks (it
    // ran inside the transaction until 2026-11-28; now it follows on the
    // execution tail). Without the in-flight item, its snapshot was dropped
    // and the next Redo/Undo of it failed with "PDF transaction resource is
    // unavailable".
    for (const item of [...this.#undo, ...this.#redo, ...this.#historyInFlight]) {
      const commands = [...item.commands, ...item.inverseCommands];
      for (const hash of [...commandResourceHashes(commands), ...carriedPictureHashes(commands)]) {
        if (this.#resources.get(hash)?.kind === 'pdf-snapshot') retainedSnapshots.add(hash);
      }
    }
    for (const entry of this.#entries) {
      if (
        entry.status !== 'pending' &&
        Number(entry.committedRevision || 0) <= this.#checkpointRevision
      ) continue;
      for (const hash of [...commandResourceHashes(entry.transaction.commands),
        ...carriedPictureHashes([...entry.transaction.commands, ...entry.inverseCommands])]) {
        if (this.#resources.get(hash)?.kind === 'pdf-snapshot') retainedSnapshots.add(hash);
      }
    }
    for (const [hash, resource] of this.#resources) {
      if (resource.kind === 'pdf-snapshot' && !retainedSnapshots.has(hash) && !this.#awaitingExecution.has(hash)) {
        this.#resources.delete(hash);
        this.#residentResourceHashes.delete(hash);
      }
    }
  }

  #rebuildRecoveredHistory(entry) {
    const mode = entry.historyMode;
    if (mode === 'none') return;
    const commands = entry.transaction.commands;
    const inverseCommands = entry.inverseCommands;
    if (mode === 'edit') {
      this.#undo.push({
        label: entry.historyLabel,
        commands,
        inverseCommands,
        ...replayTargets(entry),
        // A checkpoint already contains the edit, but a later Redo must still check a legacy target. A plain
        // insertion has no previous target: its inverse deletes exactly the object the step itself created.
        verifyJournalTargets: !entry.linePieces && !entry.targetPageIds && !(commands.length === 1 &&
          commands[0].type === CommandType.OBJECT_INSERT && inverseCommands.length === 1 &&
          inverseCommands[0].type === CommandType.OBJECT_DELETE && inverseCommands[0].targetId === commands[0].targetId),
        uiTransition: entry.uiTransition || null,
      });
      this.#redo = [];
      return;
    }
    if (mode === 'undo') {
      if (entry.undoneSteps) {
        // Several steps went back at once, to a copy of the document (`together` in undo()).
        if (this.#undo.length < entry.undoneSteps) throw new Error(`Recovered Undo history has too few steps: ${entry.historyLabel}`);
        this.#redo.push(...this.#undo.splice(-entry.undoneSteps).reverse());
        return;
      }
      const item = this.#undo.at(-1);
      if (!item || semanticCommandsDigest(item.inverseCommands) !== semanticCommandsDigest(commands)) {
        throw new Error(`Recovered Undo history does not match its preceding edit: ${entry.historyLabel}`);
      }
      this.#undo.pop();
      this.#redo.push(item);
      return;
    }
    if (mode === 'redo') {
      const item = this.#redo.at(-1);
      if (!item || semanticCommandsDigest(item.commands) !== semanticCommandsDigest(commands)) {
        throw new Error(`Recovered Redo history does not match its preceding Undo: ${entry.historyLabel}`);
      }
      this.#redo.pop();
      this.#undo.push(item);
    }
  }

  #schedulePersist() {
    if (this.#persistScheduled) return this.#persistScheduled;
    const scheduled = new Promise((resolve, reject) => {
      queueMicrotask(() => {
        this.#persist().then(resolve, reject);
      });
    });
    let wrapped = null;
    wrapped = scheduled.finally(() => {
      if (this.#persistScheduled === wrapped) {
        this.#persistScheduled = null;
      }
    });
    this.#persistScheduled = wrapped;
    return wrapped;
  }

  #nextId(kind) {
    this.#sequence += 1;
    return `${kind}-${Date.now()}-${this.#sequence}`;
  }
}
