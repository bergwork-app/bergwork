// @ts-check

import {
  EngineErrorCode,
  EngineRequestType,
  createEngineRequest,
  parseEngineResponse,
} from './protocol.js';
import { canonicalSerialize } from '../model/commands.js';
import { countObjectDelta, objectDeltaEnabled, recordObjectsDelta, traceObjectLists } from '../model/object-delta.js';
import { RenderPriority } from '../rendering/render-scheduler.js';
import { characterWithoutFontMessage } from '../text/letters-outside-standard-faces.js';

export const EngineSessionState = Object.freeze({
  CLOSED: 'closed',
  OPENING: 'opening',
  OPEN: 'open',
  TAINTED: 'tainted',
  CLOSING: 'closing',
});

export class PdfEngineError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(code, message, details) {
    const { code: reason, characters } = /** @type {{ code?: string, characters?: string[] }} */ (details ?? {});
    super(reason === 'character-without-font' && characters?.length ? characterWithoutFontMessage(characters) : message);
    this.name = 'PdfEngineError';
    this.code = code;
    this.details = details;
  }
}

/**
 * @typedef {object} EngineTransport
 * @property {(request: import('./protocol.js').EngineRequest, transfer?: Transferable[]) => Promise<unknown>} request
 * @property {(() => void | Promise<void>)=} close
 */

/**
 * Main-thread owner for one worker-side PDFium session. Structural operations
 * are serialized here even though the worker independently enforces its own
 * single-writer queue.
 */
const SLOW_TILE_MS = 150;
/** K8: the edit worker parses a page the render workers draw this long after they started, when idle. */
const EDIT_WARM_DELAY_MS = 1_000;
const SLOW_TILES_BEFORE_HELPERS = 2;
// Requests a user waits for: they cancel a running sharp drag-preview stage (PDF-F56), which only refines the
// quick preview. Tile renders (visible ones cancel every preparation), selection previews and cancels do not.
const PREEMPTS_SHARP_DRAG_STAGE = new Set([
  EngineRequestType.TEXT_EDIT_PREVIEW,
  EngineRequestType.RENDER_TEXT_FRAME_DRAG_PREVIEW,
  EngineRequestType.RENDER_TEXT_FRAME_REFLOW_PREVIEW,
  EngineRequestType.INSPECT_PAGE,
  EngineRequestType.EXTRACT_PAGE_TEXT,
  EngineRequestType.READ_ANNOTATIONS,
  EngineRequestType.PROBE_FREETEXT_CAPABILITY,
  EngineRequestType.EXPORT,
  EngineRequestType.CHECKPOINT,
  EngineRequestType.RECOVERY_SNAPSHOT,
]);

// Settled transactions kept for an exact retry (coalescing), newest first; writes in flight are kept apart from this.
export const SETTLED_TRANSACTION_WINDOW = 4;

export class PdfEngineSessionOrchestrator {
  #transport;
  #requestSequence = 0;
  #writeTail = Promise.resolve();
  #writesInFlight = 0;
  // Writes the shell has announced but not sent yet (an Undo saves its recovery baseline first, PDF-P6).
  #writesExpected = 0;
  #transactions = new Map();
  #renderJobs = new Map();
  #dragCompositionJobs = new Set();
  #state = EngineSessionState.CLOSED;
  #taintedAtClose = false;
  #sessionId = null;
  // The last whole-page inspection per page ID with the worker's token, the base of its next delta (PDF-P6).
  #inspections = new Map();
  #revision = 0;
  #pageEpochs = new Map();
  /** The worker's page order at #revision (open, page commands and snapshot restores report it). */
  #pageIds = [];
  #limits = null;
  #revisionListeners = new Set();
  #workCompletedListeners = new Set();
  #completedWorkSequence = 0;
  #lastFailedTransaction = null;
  /** @type {import('./render-helpers.js').RenderHelperPool | null} */
  #renderHelpers = null;
  #inspectFontNames = false;
  #slowTiles = 0;
  /** Page inspections the edit worker has not answered yet (K8 routing: seconds on a dense page). */
  #editInspectionsInFlight = 0;
  #editRendersInFlight = 0;
  /** pageIndex -> revision at which the edit worker holds the page parsed in its render page cache. */
  #editParsedPages = new Map();
  #editRenderPageStamp = null;
  #editWarmTimers = new Map();

  /**
   * @param {object} input
   * @param {EngineTransport} input.transport
   */
  /**
   * @param {{ transport: EngineTransport, renderHelpers?: object | null, inspectFontNames?: boolean }} options
   * `inspectFontNames`: page inspections ask the worker for the names of fonts PDFium leaves unnamed (a Type 3 font,
   * read from the file; the PDFium text source needs them, the PDF.js one does not: review ein F2).
   */
  constructor({ transport, renderHelpers = null, inspectFontNames = false }) {
    this.#renderHelpers = renderHelpers;
    this.#inspectFontNames = inspectFontNames === true;
    // K8 render workers reopen after an idle close from the edit worker's committed snapshot.
    renderHelpers?.setSnapshotSource?.(() => this.recoverySnapshot({ forRendering: true }));
    if (!transport || typeof transport.request !== 'function') {
      throw new TypeError('A PDF engine transport is required.');
    }
    this.#transport = transport;
  }

  get state() {
    return this.#state;
  }

  /** Content-free summary of the most recent transaction the engine refused. */
  get lastFailedTransaction() {
    return this.#lastFailedTransaction;
  }

  get sessionId() {
    return this.#sessionId;
  }

  // applyTransaction takes `durable`: the worker holds the transaction after its read-only preflight until it settles.
  get supportsDurableIntent() {
    return true;
  }

  get revision() {
    return this.#revision;
  }

  get completedWorkSequence() {
    return this.#completedWorkSequence;
  }

  /** A queue-full refusal does not notify; an admitted worker response does. */
  onWorkCompleted(listener) {
    if (typeof listener !== 'function') throw new TypeError('Work completion listener required.');
    this.#workCompletedListeners.add(listener);
    return () => this.#workCompletedListeners.delete(listener);
  }

  get limits() {
    return this.#limits;
  }

  /**
   * @param {string} pageId
   */
  pageEpoch(pageId) {
    return this.#pageEpochs.get(pageId) || 0;
  }

  /**
   * The page's index at the current revision, by its ID; `fallback` when the worker did not name its pages. A page
   * command or its Undo/Redo advances the revision before the shell's page list has the new order: a render asked for by
   * the old index would draw another page and be cached under this page's ID at the new revision.
   * @param {string} pageId
   * @param {number} [fallback]
   */
  pageIndexOf(pageId, fallback) {
    const index = this.#pageIds.indexOf(pageId);
    return index >= 0 ? index : fallback;
  }

  /**
   * @param {(revision: number, details: Record<string, unknown>) => void} listener
   */
  subscribeRevision(listener) {
    if (typeof listener !== 'function') throw new TypeError('Revision listener must be a function.');
    this.#revisionListeners.add(listener);
    return () => this.#revisionListeners.delete(listener);
  }

  /**
   * @param {Uint8Array} bytes
   * @param {Record<string, unknown>} [options]
   */
  async open(bytes, options = {}) {
    if (this.#state !== EngineSessionState.CLOSED) {
      throw new Error(`Cannot open PDF engine session from ${this.#state}.`);
    }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new TypeError('open requires non-empty Uint8Array PDF bytes.');
    }
    this.#state = EngineSessionState.OPENING;
    try {
      const sessionBytes = bytes.slice();
      const followRevisions = this.#followsRevisions();
      // Render workers open the same bytes while the edit worker opens them (K8): both start their WASM at once.
      const expectedRevision = Number(options.initialRevision || 0);
      if (followRevisions) void this.#renderHelpers.adopt(expectedRevision, bytes.slice());
      const request = createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.OPEN_SESSION,
        payload: { ...options, bytes: sessionBytes, ...(followRevisions ? { renderWorkers: true } : {}) },
      });
      const response = await this.#send(request, [sessionBytes.buffer]);
      const result = response.result || {};
      const sessionId = response.sessionId || result.sessionId;
      if (typeof sessionId !== 'string' || !sessionId) {
        throw new PdfEngineError(EngineErrorCode.INTERNAL, 'Worker did not return a session ID.');
      }
      this.#sessionId = sessionId;
      this.#inspections.clear();
      this.#revision = response.revision ?? Number(result.revision || 0);
      this.#limits = result.limits || null;
      this.#editRenderPageStamp = result.editRenderPageStamp ?? null;
      this.#editParsedPages.clear();
      this.#replacePageEpochs(result.pageEpochs);
      this.#pageIds = Array.isArray(result.pageIds) ? result.pageIds.map(String) : [];
      this.#state = EngineSessionState.OPEN;
      // A session that opened at another revision than announced: its tiles come from the edit worker.
      if (followRevisions && this.#revision !== expectedRevision) void this.#renderHelpers.adopt(this.#revision, null);
      this.#notifyRevision({ reason: 'open', pageEpochs: result.pageEpochs || {} });
      return Object.freeze({ ...result, sessionId, revision: this.#revision });
    } catch (error) {
      this.#state = EngineSessionState.CLOSED;
      if (this.#followsRevisions()) this.#renderHelpers.reset();
      throw error;
    }
  }

  /**
   * @param {{ pageId?: string, pageIndex?: number, objectCursor?: number, objectBatchSize?: number,
   *   hitPoint?: { x: number, y: number, tolerance?: number }, textOnly?: boolean, press?: boolean }} input
   */
  async inspectPage({ pageId, pageIndex, objectCursor, objectBatchSize, hitPoint, textOnly, press }) {
    this.#requireOpen();
    // U1c: only the page's text objects and lines (a page inspected in batches); never a base for the next delta.
    if (textOnly === true && !hitPoint) {
      const request = createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.INSPECT_PAGE,
        sessionId: this.#sessionId,
        revision: this.#revision,
        // erstklick: `press` (a press on text waits for these lines) puts it ahead like a hit inspection.
        payload: { pageId, pageIndex, textOnly: true, ...(press === true ? { press: true } : {}),
          ...(this.#inspectFontNames ? { fontNames: true } : {}) },
      });
      return (await this.#send(request)).result;
    }
    // XC-6: the objects under a point (top-left page space) first, before the page's whole inspection is done. Never a
    // base for the next delta.
    if (hitPoint) {
      const request = createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.INSPECT_PAGE,
        sessionId: this.#sessionId,
        revision: this.#revision,
        payload: { pageId, pageIndex, hitPoint: { x: Number(hitPoint.x), y: Number(hitPoint.y),
          tolerance: Number(hitPoint.tolerance) || 0 } },
      });
      return (await this.#send(request)).result;
    }
    // A request from the first object may get the whole page back; the worker decides whether it is a delta.
    const fromStart = objectCursor == null || Number(objectCursor) === 0;
    // Umbau U5e: a request by page index only (diagnostics, tests) names the page's last answer too. Otherwise the
    // worker answers it whole and takes that unpublished list as its next base, and the following delta no longer
    // joins the published list's chain (the scene rebuilt whole after every such request).
    // PDF_OBJECT_DELTA off: only a request by page id names a previous answer (as before U5e).
    const pageKey = pageId ?? (objectDeltaEnabled() && pageIndex != null && Number.isSafeInteger(Number(pageIndex))
      ? this.#pageIds[Number(pageIndex)] : null) ?? null;
    const known = fromStart && pageKey != null ? this.#inspections.get(pageKey) || null : null;
    const sessionId = this.#sessionId;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.INSPECT_PAGE,
      sessionId,
      revision: this.#revision,
      payload: {
        pageId,
        pageIndex,
        ...(objectCursor == null ? {} : { objectCursor }),
        ...(objectBatchSize == null ? {} : { objectBatchSize }),
        ...(known ? { knownInspectionToken: known.token } : {}),
        ...(this.#inspectFontNames ? { fontNames: true } : {}),
      },
    });
    const result = (await this.#send(request)).result;
    if (!result || typeof result.inspectionToken !== 'string' || this.#sessionId !== sessionId) return result;
    let objects = result.objects;
    if (result.deltaOf == null && known && fromStart) {
      // Umbau U5e: the worker answered a page it had answered before with the whole page (no delta): counted, so the
      // everyday sequence tells how often the scene rebuilds whole for it and whether the page epoch changed.
      // E2: a request by index whose page moved before the worker read it is another page's answer (review U5e1).
      countObjectDelta('inspections', result.pageId != null && result.pageId !== pageKey ? 'worker-other-page'
        : Number(known.pageEpoch) === Number(result.pageEpoch) ? 'worker-whole' : 'worker-whole-new-epoch');
    }
    if (result.deltaOf != null) {
      // The worker sent unchanged objects as their position in the inspection it sent before (PDF-P6). It answers
      // with a delta only to the token named here, so the base is this page's previous answer.
      const base = known?.token === result.deltaOf ? known.objects : null;
      if (!base) {
        this.#inspections.delete(result.pageId);
        return this.inspectPage({ pageId, pageIndex, objectCursor, objectBatchSize });
      }
      // Umbau U5e E2: a description the worker sent anew with the same content as the base's (after a text commit
      // that started a page epoch the worker describes every object again) is the base's object: the scene objects,
      // display copies, layers and lines above keep theirs, and the change list names only what changed.
      const entries = objectDeltaEnabled()
        ? descriptorEntriesWithPreservedIdentity(result.objects, base)
        : result.objects;
      objects = entries.map(entry => (typeof entry === 'number' ? base[entry] : entry));
      if (objects.some(object => object == null)) {
        this.#inspections.delete(result.pageId);
        return this.inspectPage({ pageId, pageIndex, objectCursor, objectBatchSize });
      }
      // Umbau U5e S0: the objects the worker sent anew (and those it left out) are the page's changes since its
      // previous answer; the scene and the caches above it patch those (model/object-delta.js).
      recordObjectsDelta(objects, base, workerDeltaChangedStableIds(entries, base), 'worker-delta-order',
        'worker');
    }
    // Umbau U5e S3: the worker sends the page's line list whole with every answer; a line equal to one of the page's
    // previous answer keeps that object (and the list itself when nothing changed), so the line, text item and text
    // layer caches above key on it. Off with PDF_OBJECT_DELTA.
    const textLines = objectDeltaEnabled() && known && known.pageId === result.pageId
      ? textLinesWithPreservedIdentity(known.textLines, result.textLines)
      : result.textLines;
    this.#inspections.set(result.pageId, {
      token: result.inspectionToken, objects, pageEpoch: result.pageEpoch, pageId: result.pageId, textLines,
    });
    traceObjectLists(result.deltaOf != null ? 'worker-delta' : 'worker-whole', result.pageId,
      { known: known?.objects, out: objects });
    const { deltaOf: _deltaOf, inspectionToken: _token, ...inspection } = result;
    return textLines === result.textLines ? { ...inspection, objects } : { ...inspection, objects, textLines };
  }

  /**
   * @param {string} stableId
   */
  async inspectBinding(stableId) {
    this.#requireOpen();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.INSPECT_BINDING,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { stableId },
    });
    return (await this.#send(request)).result;
  }

  /**
   * Resolves one PDF.js visual text item to its exact native object group and
   * registers that Stable Binding without changing page content or revision.
   * @param {Record<string, unknown>} input
   */
  async bindSemanticText(input) {
    await this.#writeTail;
    this.#requireOpen();
    const expectedRevision = this.#revision;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.BIND_SEMANTIC_TEXT,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: { ...input },
    });
    const response = await this.#send(request);
    if (response.revision !== expectedRevision || response.result?.revision !== expectedRevision) {
      throw new PdfEngineError(
        EngineErrorCode.REVISION_CONFLICT,
        'Semantic text binding does not match the requested document revision.',
      );
    }
    return response.result;
  }

  /**
   * Glyph boxes of one page (PDF user space) for redaction snapping, preview
   * and search. Waits for issued writes so the geometry matches this revision.
   *
   * @param {object} input
   * @param {number} input.pageIndex
   */
  async pageTextGlyphs({ pageIndex }) {
    await this.#writeTail;
    this.#requireOpen();
    const expectedRevision = this.#revision;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.PAGE_TEXT_GLYPHS,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: { pageIndex },
    });
    const response = await this.#send(request);
    if (response.revision !== expectedRevision || response.result?.revision !== expectedRevision) {
      throw new PdfEngineError(
        EngineErrorCode.REVISION_CONFLICT,
        'Text glyph response does not match the requested document revision.',
      );
    }
    return response.result;
  }

  /**
   * Glyph origins and natural advances of one single-line text run, so the
   * inline editor can show the positioned layout a text commit writes
   * (positioned-run-layout.js). Read-only; waits for issued writes.
   *
   * @param {Record<string, unknown>} input
   */
  async textRunLayout(input) {
    await this.#writeTail;
    this.#requireOpen();
    const expectedRevision = this.#revision;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.TEXT_RUN_LAYOUT,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: { ...input },
    });
    const response = await this.#send(request);
    if (response.revision !== expectedRevision || response.result?.revision !== expectedRevision) {
      throw new PdfEngineError(
        EngineErrorCode.REVISION_CONFLICT,
        'Text run layout does not match the requested document revision.',
      );
    }
    return response.result;
  }

  /**
   * What follows a line whose text changes (underlines, marks, links, buttons), with its new place: the shell sends it
   * in the text's own transaction. Read-only; waits for issued writes.
   *
   * @param {Record<string, unknown>} input
   */
  async lineCompanions(input) {
    await this.#writeTail;
    this.#requireOpen();
    const expectedRevision = this.#revision;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.LINE_COMPANIONS,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: { ...input },
    });
    const response = await this.#send(request);
    if (response.revision !== expectedRevision || response.result?.revision !== expectedRevision) {
      throw new PdfEngineError(
        EngineErrorCode.REVISION_CONFLICT,
        'Line companions do not match the requested document revision.',
      );
    }
    return response.result;
  }

  /**
   * Inline text editor preview (PDF-F1, the default; `?textEditRenderer=dom` turns it off): the worker runs the text commit's own
   * writer on a private page handle it never writes back and renders the device rectangle around the line. `op` is
   * 'open', 'render' or 'close'. `surfaces` (optional) are OffscreenCanvas overlays, transferred: the worker then
   * draws into them itself. Read-only for the document; waits for issued writes. The worker runs it ahead of queued
   * tiles and inspections and answers a waiting render that a newer one replaced with `{ superseded: true }`.
   *
   * @param {Record<string, unknown>} input
   */
  async textEditPreview(input) {
    // Who writes does not drag: the raster made ahead for a drag of the line gives way to its first picture (on a map of
    // 85,000 objects that waited 2 s behind it). Pressing the line again prepares a drag again.
    if (input?.op === 'open' || input?.op === 'render') this.#cancelDragCompositionPreparation();
    // Posted in the same task when no write is pending: a key's preview must leave before React renders the key
    // (a discrete input event flushes React synchronously, an await here would wait for that).
    if (this.#writesInFlight) await this.#writeTail;
    this.#requireOpen();
    const expectedRevision = this.#revision;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.TEXT_EDIT_PREVIEW,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: { ...input },
    });
    const surfaces = Array.isArray(input?.surfaces) ? input.surfaces : [];
    const response = await this.#send(request, surfaces.map(surface => surface.canvas).filter(Boolean));
    if (response.revision !== expectedRevision || response.result?.revision !== expectedRevision) {
      throw new PdfEngineError(
        EngineErrorCode.REVISION_CONFLICT,
        'Text edit preview does not match the requested document revision.',
      );
    }
    return response.result;
  }

  /**
   * Reads a page's text in PDFium reading order with one display-space box
   * per character (Find in PDF). Read-only; the revision is reported back.
   * @param {{ pageId?: string, pageIndex?: number }} input
   */
  async extractPageText({ pageId, pageIndex }) {
    this.#requireOpen();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.EXTRACT_PAGE_TEXT,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { pageId, pageIndex },
    });
    const response = await this.#send(request);
    return { ...response.result, revision: response.revision };
  }

  /**
   * Uploads a content-addressed binary resource without changing the document
   * revision. The worker independently verifies the SHA-256 identifier.
   *
   * @param {object} resource
   * @param {string} resource.hash
   * @param {string} resource.kind
   * @param {number} [resource.width]
   * @param {number} [resource.height]
   * @param {string} [resource.format]
   * @param {string} [resource.family]
   * @param {Uint8Array} resource.bytes
   */
  async putResource({ hash, kind, width, height, format, family, bindings, bytes }) {
    this.#requireWritable();
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new TypeError('Resource bytes must be a non-empty Uint8Array.');
    }
    const ownedBytes = bytes.slice();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.PUT_RESOURCE,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { hash, kind, width, height, format, family, bindings, bytes: ownedBytes },
    });
    return (await this.#send(request, [ownedBytes.buffer])).result;
  }

  async probeFreeTextCapability(payload) {
    await this.#writeTail;
    this.#requireOpen();
    const expectedRevision = this.#revision;
    if (payload?.revision !== expectedRevision) {
      throw new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'FreeText capability probe revision is stale.');
    }
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.PROBE_FREETEXT_CAPABILITY,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload,
    });
    const response = await this.#send(request);
    const result = response.result || {};
    if (this.#revision !== expectedRevision || response.revision !== expectedRevision ||
        result.revision !== expectedRevision || result.stableId !== payload.stableId) {
      throw new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'FreeText capability probe response is stale.');
    }
    return result;
  }

  async extractFontResource(targetId) {
    this.#requireWritable();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.EXTRACT_FONT_RESOURCE,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { targetId },
    });
    return (await this.#send(request)).result;
  }

  /** Release a content-addressed resource after its transaction is complete. */
  async releaseResource(hash) {
    this.#requireWritable();
    if (typeof hash !== 'string' || !hash) {
      throw new TypeError('A non-empty resource hash is required.');
    }
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.RELEASE_RESOURCE,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { hash },
    });
    return (await this.#send(request)).result;
  }

  /**
   * @param {import('../model/commands.js').PdfTransaction} transaction
   * @param {{ rebindStaleTargets?: boolean, targetPageIds?: Record<string, string>, linePieces?: Record<string, string[]>, verifyJournalTargets?: boolean }} [options]
   *   History replay (Undo, Redo, recovery) asks the worker to re-inspect the
   *   pages of targets whose Stable Binding is not live at the current page
   *   epoch before preflight; targetPageIds (from the original commit's
   *   result) names the page of a target whose binding is gone, linePieces the objects of a line it changes.
   *   `durable` (a promise: the transaction's pending journal record is being saved): the worker preflights at once
   *   and changes nothing until it resolved; when it rejects, the transaction is rejected unchanged (w16-leadin).
   */
  applyTransaction(transaction, { rebindStaleTargets = false, targetPageIds = null, linePieces = null, verifyJournalTargets = false, durable = null } = {}) {
    this.#requireWritable();
    if (transaction.sessionId !== this.#sessionId) {
      return Promise.reject(new Error('Transaction session does not match the open engine session.'));
    }
    const transactionId = transaction.transactionId;
    const serialized = canonicalSerialize(transaction);
    const existing = this.#transactions.get(transactionId);
    if (existing) {
      if (existing.serialized !== serialized) {
        return Promise.reject(new Error(`Transaction ID collision: ${transactionId}`));
      }
      return existing.promise;
    }

    // A speculative drag raster must not keep a real edit behind the worker's
    // proof/render queue. CANCEL_RENDER is handled between native bands.
    this.#cancelDragCompositionPreparation();

    const promise = this.#enqueueWrite(async () => {
      // We may have queued this write before the previous transaction lost its reply. Never send another
      // mutation into an unknown revision. A normal close still drains the writes it already accepted.
      this.#requireWritable({ queued: true });
      if (transaction.baseRevision !== this.#revision) {
        throw new PdfEngineError(
          EngineErrorCode.REVISION_CONFLICT,
          `Transaction ${transactionId} targets revision ${transaction.baseRevision}; current revision is ${this.#revision}.`,
        );
      }
      const request = createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.APPLY_TRANSACTION,
        sessionId: this.#sessionId,
        revision: transaction.baseRevision,
        transactionId,
        payload: {
          commands: transaction.commands,
          resourceHashes: transaction.resourceHashes,
          ...(rebindStaleTargets === true ? { rebindStaleTargets: true } : {}),
          ...(rebindStaleTargets === true && targetPageIds && typeof targetPageIds === 'object'
            ? { targetPageIds: { ...targetPageIds } }
            : {}),
          ...(rebindStaleTargets === true && linePieces ? { linePieces: { ...linePieces } } : {}),
          ...(rebindStaleTargets && verifyJournalTargets ? { verifyJournalTargets: true } : {}),
          // K8: the committed revision's bytes come back with the result for the render workers.
          ...(this.#followsRevisions() ? { publishCommittedSnapshot: true } : {}),
          ...(durable ? { awaitDurable: true } : {}),
        },
      });
      try {
        // A deterministic test gate pauses dispatch while the preview remains
        // held. Production has no hook and incurs no extra scheduling step.
        if (typeof globalThis.__fernworkPdfDragCommitGate === 'function') {
          await globalThis.__fernworkPdfDragCommitGate({ transactionId,
            baseRevision: transaction.baseRevision,
            commandTypes: transaction.commands.map(command => command.type) });
        }
        const sent = this.#send(request);
        if (durable) this.#signalDurableIntent(transactionId, durable);
        const response = await sent;
        const { committedSnapshot = null, editRenderPageStamp = null, ...result } = response.result || {};
        const { editCommittedPageIndexes } = result;
        const committedRevision = response.revision ?? Number(result.committedRevision);
        if (!Number.isSafeInteger(committedRevision) || committedRevision !== this.#revision + 1) {
          this.#state = EngineSessionState.TAINTED;
          throw new PdfEngineError(
            EngineErrorCode.SESSION_TAINTED,
            `Invalid committed revision for ${transactionId}.`,
            { previousRevision: this.#revision, committedRevision },
          );
        }
        this.#revision = committedRevision;
        this.#replacePageEpochs(result.pageEpochs);
        if (Array.isArray(result.pageIds)) this.#pageIds = result.pageIds.map(String);
        // The edit worker's parsed pages survive only a commit that kept its render page cache (annotation-only).
        const keptParsedPages = editRenderPageStamp != null && editRenderPageStamp === this.#editRenderPageStamp;
        this.#editRenderPageStamp = editRenderPageStamp;
        if (keptParsedPages) {
          for (const pageIndex of this.#editParsedPages.keys()) this.#editParsedPages.set(pageIndex, committedRevision);
        } else {
          this.#editParsedPages.clear();
        }
        // PDF-A1: the page the commit parsed as the committed page draws there without a parse (the worker's
        // renderableCommittedPage), so the first tiles after the commit go to the idle edit worker.
        for (const pageIndex of Array.isArray(editCommittedPageIndexes) ? editCommittedPageIndexes : []) {
          if (Number.isSafeInteger(pageIndex)) this.#editParsedPages.set(pageIndex, committedRevision);
        }
        if (this.#followsRevisions()) {
          void this.#renderHelpers.adopt(committedRevision,
            committedSnapshot instanceof Uint8Array ? committedSnapshot : null);
        }
        this.#notifyRevision({
          reason: 'transaction',
          transactionId,
          dirtyPages: result.dirtyPages || [],
          pageEpochs: result.pageEpochs || {},
        });
        return Object.freeze({ ...result, committedRevision });
      } catch (error) {
        this.#lastFailedTransaction = Object.freeze({
          transactionId,
          baseRevision: transaction.baseRevision,
          commandTypes: Object.freeze(transaction.commands.map(command => String(command?.type || ''))),
          code: typeof error?.code === 'string' ? error.code : 'internal',
          at: Date.now(),
        });
        if (
          error instanceof PdfEngineError &&
          (error.code === EngineErrorCode.SESSION_TAINTED ||
            error.code === EngineErrorCode.TRANSACTION_UNKNOWN ||
            error.code === EngineErrorCode.PDFIUM_FAILURE)
        ) {
          this.#state = EngineSessionState.TAINTED;
        }
        throw error;
      }
    });
    // Transaction identity is only needed for retry coalescing around the active request window: every write in
    // flight, and a few settled ones after it. A settled entry holds its result (the committed effects, each with the
    // object's fresh descriptor), so a long window kept one more descriptor per edit and per Undo alive
    // (resttrend 2026-11-26: 512 settled transactions, +2 descriptors per move+Undo pair in the heap guard).
    const record = { serialized, promise, settled: false };
    this.#transactions.set(transactionId, record);
    const settle = () => {
      record.settled = true;
      this.#pruneSettledTransactions();
    };
    promise.then(settle, settle);
    return promise;
  }

  // Drops the oldest settled transactions beyond the retry window; writes in flight are never dropped.
  #pruneSettledTransactions() {
    let settled = 0;
    for (const record of this.#transactions.values()) if (record.settled) settled += 1;
    for (const [transactionId, record] of this.#transactions) {
      if (settled <= SETTLED_TRANSACTION_WINDOW) break;
      if (!record.settled) continue;
      this.#transactions.delete(transactionId);
      settled -= 1;
    }
  }

  // Tells the worker whether the transaction's pending journal record became durable. A transaction that never reaches
  // the worker leaves one bounded entry there.
  #signalDurableIntent(transactionId, durable) {
    void Promise.resolve(durable).then(() => true, () => false).then(ok => {
      if (!this.#sessionId || this.#state === EngineSessionState.CLOSED) return undefined;
      return this.#send(createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.TRANSACTION_DURABLE,
        sessionId: this.#sessionId,
        revision: this.#revision,
        transactionId,
        payload: { ok },
      }));
    }).catch(() => {});
  }

  /**
   * @param {string} transactionId
   */
  async getTransactionStatus(transactionId) {
    this.#requireOpen();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.GET_TRANSACTION_STATUS,
      sessionId: this.#sessionId,
      revision: this.#revision,
      transactionId,
    });
    const response = await this.#send(request);
    return response.result;
  }

  /**
   * @param {object} input
   * @param {string} input.pageId
   * @param {number} input.pageIndex
   * @param {number} input.scale
   * @param {{ x: number, y: number, width: number, height: number } | null} [input.tile]
   * @param {number} [input.rotation] quarter turns relative to the page's /Rotate
   * @param {number} [input.displayRotation] absolute quarter turns to render in (overrides `rotation`)
   * @param {boolean} [input.linkOutlines]
   * @param {'document' | 'semantic-overlays'} [input.annotationMode]
   * @param {string} input.jobId
   * @param {number} [input.priority]
   * @param {boolean} [input.onScreen] the raster is of a page in view: the workers keep that page parsed. Apart from the
   *   priority, which also ends the preparation of a drag preview.
   * @param {AbortSignal} [input.signal]
   */
  async render({
    pageId,
    pageIndex: requestedPageIndex,
    scale,
    tile = null,
    rotation = 0,
    displayRotation = null,
    annotationMode = 'document',
    linkOutlines = false,
    hiddenNativeStableIds = [],
    hiddenAnnotationObjectNumbers = [],
    byteOrder = 'BGRA',
    priority = RenderPriority.VISIBLE,
    onScreen = priority === RenderPriority.VISIBLE,
    jobId,
    signal,
  }) {
    this.#requireOpen();
    if (signal?.aborted) throw new DOMException('Render cancelled.', 'AbortError');
    const pageIndex = this.pageIndexOf(pageId, requestedPageIndex);
    // Only visible work can displace speculative drag preparation. Overscan
    // and background prefetch must not repeatedly cancel an active preview.
    if (priority === RenderPriority.VISIBLE) this.#cancelDragCompositionPreparation();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.RENDER,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: {
        pageId,
        pageIndex,
        pageEpoch: this.pageEpoch(pageId),
        scale,
        tile,
        rotation,
        ...(displayRotation == null ? {} : { displayRotation }),
        byteOrder,
        annotationMode, linkOutlines,
        hiddenNativeStableIds,
        hiddenAnnotationObjectNumbers,
        jobId,
      },
    });
    const cancellation = () => {
      void this.cancelRender(jobId);
    };
    signal?.addEventListener('abort', cancellation, { once: true });
    const startedAt = performance.now();
    const expectedRevision = this.#revision;
    // Render workers (K8) take tiles and whole-page rasters; the former helpers only tiles. Hidden objects are named
    // by the edit session's Stable IDs, so those renders stay with the edit worker.
    const helperResult = (tile || this.#followsRevisions()) &&
      !hiddenNativeStableIds?.length && !hiddenAnnotationObjectNumbers?.length &&
      !this.#editWorkerIsQuicker(expectedRevision, pageIndex, onScreen)
      ? this.#renderHelpers?.render({ payload: request.payload, jobId, revision: expectedRevision, signal,
        onScreen })
      : null;
    if (helperResult) {
      // Not for thumbnails: parsing their pages stood in front of the next change in the edit worker (0.1 s each).
      if (onScreen) this.#scheduleEditWarm(pageIndex, pageId);
      this.#renderJobs.set(jobId, helperResult);
      try {
        const result = await helperResult;
        // The tile belongs to the revision it was asked for, like a primary reply.
        if (this.#revision !== expectedRevision) {
          throw new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'The document changed while a tile rendered.');
        }
        this.#noteRenderHelperWork();
        return { ...result, revision: expectedRevision, pageEpoch: this.pageEpoch(pageId), pageId };
      } catch (error) {
        if (error?.code === EngineErrorCode.RENDER_CANCELLED || error instanceof PdfEngineError) throw error;
        // A helper that fails costs the tile nothing: the primary renders it.
        if (this.#renderHelpers && 'fallbacks' in this.#renderHelpers) this.#renderHelpers.fallbacks += 1;
        if (signal?.aborted) throw new DOMException('Render cancelled.', 'AbortError');
      } finally {
        this.#renderJobs.delete(jobId);
        signal?.removeEventListener('abort', cancellation);
      }
      signal?.addEventListener('abort', cancellation, { once: true });
    }
    const promise = this.#send(request);
    this.#renderJobs.set(jobId, promise);
    this.#editRendersInFlight += 1;
    try {
      const response = await promise;
      if (Number.isSafeInteger(pageIndex) && !hiddenNativeStableIds?.length) this.#editParsedPages.set(pageIndex, expectedRevision);
      if (tile) {
        this.#noteTileCost(Number(response.result?.timing?.wallMs ?? performance.now() - startedAt), expectedRevision);
      }
      return response.result;
    } finally {
      this.#editRendersInFlight -= 1;
      this.#renderJobs.delete(jobId);
      signal?.removeEventListener('abort', cancellation);
    }
  }

  /**
   * K8 routing: a render worker that has not parsed the page at this revision yet has to parse it first (a whole
   * dense map: hundreds of ms), while an idle edit worker usually still holds it parsed (annotation-only commits keep
   * it, the worker reports its render page stamp with each commit). Such rasters go to the edit worker only while no
   * write or page inspection (seconds on a dense page) is in flight there, so they never wait behind editing: all of
   * them for a page it holds parsed, otherwise one at a time while the render workers parse the page for later tiles.
   * @param {number} revision
   * @param {number} pageIndex
   */
  /**
   * The edit worker keeps a page parsed across annotation-only commits, so the first rasters after one are quickest
   * there, but only if it parsed the page for rendering before. When render workers draw a page it has not parsed at
   * this revision, it parses it with a tiny raster once nothing else is running there (as it did when it drew every
   * tile).
   */
  #scheduleEditWarm(pageIndex, pageId) {
    if (!this.#followsRevisions() || !Number.isSafeInteger(pageIndex) || this.#editWarmTimers.has(pageIndex) ||
        this.#editParsedPages.get(pageIndex) === this.#revision) return;
    const attempt = () => {
      const revision = this.#revision;
      if (this.#state !== EngineSessionState.OPEN || this.#editParsedPages.get(pageIndex) === revision) {
        this.#editWarmTimers.delete(pageIndex);
        return;
      }
      if (this.#writesInFlight || this.#writesExpected || this.#editInspectionsInFlight || this.#editRendersInFlight) {
        this.#editWarmTimers.set(pageIndex, setTimeout(attempt, EDIT_WARM_DELAY_MS));
        return;
      }
      const requestId = this.#nextRequestId();
      this.#editRendersInFlight += 1;
      void this.#send(createEngineRequest({
        requestId, type: EngineRequestType.RENDER, sessionId: this.#sessionId, revision,
        payload: { pageId, pageIndex, pageEpoch: this.pageEpoch(pageId), scale: 0.02, tile: null, rotation: 0,
          byteOrder: 'RGBA', annotationMode: 'document', hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
          editWarm: true, jobId: `edit-warm-${requestId}` },
      })).then(() => { this.#editParsedPages.set(pageIndex, revision); }, () => {}).finally(() => {
        this.#editRendersInFlight -= 1;
        this.#editWarmTimers.delete(pageIndex);
      });
    };
    this.#editWarmTimers.set(pageIndex, setTimeout(attempt, EDIT_WARM_DELAY_MS));
  }

  /**
   * The shell is about to send a write (an Undo/Redo saves its recovery baseline before its transaction). Until the
   * returned release is called (or `timeoutMs` passed), rasters are not routed to the edit worker, where a dense
   * page's tile (half a second) would sit in front of the write (PDF-P6).
   * @param {number} [timeoutMs]
   * @returns {() => void}
   */
  expectWrite(timeoutMs = 5_000) {
    this.#writesExpected += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      this.#writesExpected -= 1;
    };
    const timer = setTimeout(release, timeoutMs);
    return release;
  }

  #editWorkerIsQuicker(revision, pageIndex, onScreen = true) {
    const pool = this.#renderHelpers;
    if (!pool?.followsRevisions || typeof pool.warmFor !== 'function') return false;
    pool.prepare?.(revision);
    if (pool.warmFor(revision, pageIndex)) return false;
    if (this.#writesInFlight || this.#writesExpected || this.#editInspectionsInFlight) return false;
    // A page the edit worker still holds parsed: all its tiles may queue there (drawing only, like the render workers'
    // after their parse). Otherwise one raster at a time, the rest parse in render workers. Either way the render
    // workers parse the page shortly after and take over its tiles.
    const quicker = this.#editParsedPages.get(Number(pageIndex)) === revision || this.#editRendersInFlight === 0;
    // Only for a page in view: for a thumbnail every render worker parsed its page, and the next picture waited behind.
    if (quicker && onScreen) pool.warm?.(revision, Number(pageIndex));
    return quicker;
  }

  #noteRenderHelperWork() {
    this.#completedWorkSequence += 1;
    for (const listener of this.#workCompletedListeners) {
      try { listener(this.#completedWorkSequence); }
      catch { /* A UI retry observer cannot compromise the session. */ }
    }
  }

  /**
   * Two slow tiles of one revision open the helpers; cheap pages never pay for
   * them. They need the committed bytes, which only exist for a verified revision.
   * @param {number} elapsedMs
   * @param {number} revision
   */
  #noteTileCost(elapsedMs, revision) {
    const pool = this.#renderHelpers;
    if (!pool || pool.followsRevisions || pool.opening || pool.readyFor(revision) || revision !== this.#revision) return;
    this.#slowTiles = elapsedMs >= SLOW_TILE_MS ? this.#slowTiles + 1 : this.#slowTiles;
    if (this.#slowTiles < SLOW_TILES_BEFORE_HELPERS) return;
    this.#slowTiles = 0;
    void pool.open(() => this.recoverySnapshot({ forRendering: true }), () => this.#revision).catch(() => {});
  }

  /**
   * Render one bound native image into image-local coordinates.
   * Reads wait for already-issued writes; the worker then serializes the
   * request with every other operation and verifies this revision again.
   *
   * @param {object} input
   * @param {string} input.stableId
   * @param {number} [input.maxEdge] long edge, up to 4096 (the image's size on screen, PDF-F56)
   * @param {number} [input.maxPixels] pixel count, up to 8 Mi
   * @param {boolean} [input.fullPicture] include pixels outside the crop for editing
   * @param {boolean} [input.alphaOnly] only where the picture paints: quick also on a dense page
   */
  async renderImagePreview({ stableId, maxEdge = 512, maxPixels = undefined, alphaOnly = false, fullPicture = false }) {
    await this.#writeTail;
    this.#requireOpen();
    if (typeof stableId !== 'string' || !stableId) {
      throw new TypeError('Image preview requires a non-empty Stable ID.');
    }
    if (!Number.isSafeInteger(maxEdge) || maxEdge < 1 || maxEdge > 4096) {
      throw new PdfEngineError(
        EngineErrorCode.RESOURCE_LIMIT,
        'Image preview maxEdge must be an integer from 1 through 4096.',
      );
    }
    if (maxPixels !== undefined && (!Number.isSafeInteger(maxPixels) || maxPixels < 1 ||
        maxPixels > 8 * 1024 * 1024)) {
      throw new PdfEngineError(EngineErrorCode.RESOURCE_LIMIT, 'Image preview maxPixels is out of range.');
    }
    const expectedRevision = this.#revision;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.RENDER_IMAGE_PREVIEW,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: { stableId, maxEdge, ...(maxPixels !== undefined ? { maxPixels } : {}), ...(alphaOnly ? { alphaOnly } : {}), ...(fullPicture ? { fullPicture } : {}) },
    });
    const response = await this.#send(request);
    const result = response.result || {};
    if (response.revision !== expectedRevision || result.revision !== expectedRevision) {
      throw new PdfEngineError(
        EngineErrorCode.REVISION_CONFLICT,
        'Image preview response does not match the requested document revision.',
      );
    }
    if (result.stableId !== stableId) {
      throw new PdfEngineError(EngineErrorCode.INTERNAL, 'Image preview returned the wrong Stable ID.');
    }
    return result;
  }

  async renderAnnotationPreview({ stableId, pageIndex, pageEpoch, annotationIndex, annotationObjectNumber, annotationName, maxEdge = 512 }) {
    await this.#writeTail;
    this.#requireOpen();
    if (typeof stableId !== 'string' || !stableId) throw new TypeError('Annotation preview requires a non-empty Stable ID.');
    if (!Number.isSafeInteger(maxEdge) || maxEdge < 1 || maxEdge > 512) {
      throw new PdfEngineError(EngineErrorCode.RESOURCE_LIMIT, 'Annotation preview maxEdge must be an integer from 1 through 512.');
    }
    const expectedRevision = this.#revision;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.RENDER_ANNOTATION_PREVIEW,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: { stableId, pageIndex, pageEpoch, annotationIndex, annotationObjectNumber,
        ...(typeof annotationName === 'string' && annotationName ? { annotationName } : {}), maxEdge },
    });
    const response = await this.#send(request);
    const result = response.result || {};
    if (response.revision !== expectedRevision || result.revision !== expectedRevision || result.stableId !== stableId) {
      throw new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'Annotation preview response is stale or belongs to another annotation.');
    }
    return result;
  }

  async renderTextFrameDragPreview({
    stableId,
    pageIndex,
    pageEpoch,
    rotation = 0,
    scale = 1,
    maxEdge = 2048, linkOutlines = false,
    hiddenNativeStableIds = [],
    hiddenAnnotationObjectNumbers = [],
  }) {
    await this.#writeTail;
    this.#requireOpen();
    if (typeof stableId !== 'string' || !stableId) {
      throw new TypeError('Text-frame drag preview requires a non-empty Stable ID.');
    }
    if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 ||
      !Number.isSafeInteger(pageEpoch) || pageEpoch < 0 ||
      !Number.isInteger(rotation) || rotation < 0 || rotation > 3 ||
      !Number.isFinite(scale) || scale <= 0 ||
      !Number.isSafeInteger(maxEdge) || maxEdge < 1 || maxEdge > 2048) {
      throw new PdfEngineError(EngineErrorCode.INVALID_REQUEST, 'Text-frame drag preview parameters are invalid.');
    }
    if (!Array.isArray(hiddenNativeStableIds) || !Array.isArray(hiddenAnnotationObjectNumbers) ||
      hiddenNativeStableIds.length > 512 || hiddenAnnotationObjectNumbers.length > 512 ||
      hiddenNativeStableIds.some(value => typeof value !== 'string' || !value || value === stableId) ||
      hiddenAnnotationObjectNumbers.some(value => !Number.isSafeInteger(value) || value <= 0)) {
      throw new PdfEngineError(EngineErrorCode.INVALID_REQUEST, 'Text-frame drag preview visibility identities are invalid.');
    }
    const canonicalHiddenNativeStableIds = [...new Set(hiddenNativeStableIds)].sort();
    const canonicalHiddenAnnotationObjectNumbers = [...new Set(hiddenAnnotationObjectNumbers)].sort((left, right) => left - right);
    const expectedRevision = this.#revision;
    const expectedSessionId = this.#sessionId;
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.RENDER_TEXT_FRAME_DRAG_PREVIEW,
      sessionId: this.#sessionId,
      revision: expectedRevision,
      payload: {
        stableId, pageIndex, pageEpoch, rotation, scale, maxEdge, linkOutlines,
        hiddenNativeStableIds: canonicalHiddenNativeStableIds,
        hiddenAnnotationObjectNumbers: canonicalHiddenAnnotationObjectNumbers,
      },
    });
    const response = await this.#send(request);
    const result = response.result || {};
    const sameList = (actual, expected) => Array.isArray(actual) && actual.length === expected.length &&
      actual.every((value, index) => value === expected[index]);
    const expectedBytes = Number(result.stride) * Number(result.height);
    const validPixels = pixels => (pixels instanceof ArrayBuffer || ArrayBuffer.isView(pixels)) &&
      pixels.byteLength === expectedBytes;
    const rasterScale = Number(result.rasterScale);
    const boundsScaleConsistent = result.bounds && Number.isFinite(rasterScale) && rasterScale > 0 && rasterScale <= scale &&
      Math.abs(result.bounds.width * rasterScale - result.width) <= 1.01 &&
      Math.abs(result.bounds.height * rasterScale - result.height) <= 1.01;
    const outline = result.previewKind === 'outline';
    const raster = result.previewKind === 'raster';
    const validPayload = (outline && result.reason === 'backdrop-dependent-native-paint' &&
      result.format == null && result.foregroundPixels == null && result.backgroundPixels == null) ||
      (raster && result.format === 'RGBA' && validPixels(result.foregroundPixels) && validPixels(result.backgroundPixels));
    if (this.#sessionId !== expectedSessionId || this.#revision !== expectedRevision ||
      response.sessionId !== expectedSessionId || response.revision !== expectedRevision || result.revision !== expectedRevision ||
      result.stableId !== stableId || result.pageIndex !== pageIndex ||
      result.pageEpoch !== pageEpoch || result.rotation !== rotation || result.scale !== scale ||
      result.coordinateSpace !== 'page-display-aabb' || !validPayload ||
      !Number.isSafeInteger(result.width) || !Number.isSafeInteger(result.height) ||
      result.width < 1 || result.height < 1 || result.width > maxEdge || result.height > maxEdge ||
      result.stride !== result.width * 4 ||
      !sameList(result.hiddenNativeStableIds, canonicalHiddenNativeStableIds) ||
      !sameList(result.hiddenAnnotationObjectNumbers, canonicalHiddenAnnotationObjectNumbers) ||
      !result.bounds || ![result.bounds.x, result.bounds.y, result.bounds.width, result.bounds.height].every(Number.isFinite) ||
      result.bounds.x < 0 || result.bounds.y < 0 || result.bounds.width <= 0 || result.bounds.height <= 0 ||
      !boundsScaleConsistent) {
      throw new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'Text-frame drag preview response is stale or belongs to another object.');
    }
    return result;
  }

  async renderDragComposition(payload) {
    this.#requireOpen();
    // The sharp stage (PDF-F56) only refines a preview that is already shown: any interactive request goes first.
    const job = { jobId: String(payload?.jobId || ''), cancelled: false, dispatched: false,
      background: payload?.stage === 'sharp' };
    this.#dragCompositionJobs.add(job);
    try {
      await this.#writeTail;
      if (job.cancelled) throw new DOMException('Drag preparation cancelled.', 'AbortError');
      this.#requireOpen();
      const expectedRevision = this.#revision;
      const expectedSessionId = this.#sessionId;
      job.dispatched = true;
      const response = await this.#send(createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.RENDER_DRAG_COMPOSITION,
        sessionId: expectedSessionId,
        revision: expectedRevision,
        payload,
      })).catch(error => {
        if (error?.code === EngineErrorCode.SESSION_TAINTED) this.#state = EngineSessionState.TAINTED;
        throw error;
      });
      if (job.cancelled) throw new DOMException('Drag preparation cancelled.', 'AbortError');
      const result = response.result || {};
      if (this.#sessionId !== expectedSessionId || this.#revision !== expectedRevision ||
          response.sessionId !== expectedSessionId || result.revision !== expectedRevision ||
          result.pageIndex !== payload.pageIndex || result.pageEpoch !== payload.pageEpoch) {
        throw new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'Drag composition response became stale.');
      }
      if (result.previewKind === 'outline') return result;
      const size = Number(result.width) * Number(result.height) * 4;
      const spriteSize = Number(result.spriteWidth) * Number(result.spriteHeight) * 4;
      // Without anything painting above the target the upper layer is one transparent pixel (PDF-F56).
      const upperSize = Number(result.upperWidth ?? result.width) * Number(result.upperHeight ?? result.height) * 4;
      if (result.previewKind !== 'raster' || ![size, spriteSize, upperSize].every(value =>
        Number.isSafeInteger(value) && value >= 4 && value <= 128 * 1024 * 1024) ||
          ![[result.belowPixels, size], [result.spritePixels, spriteSize], [result.upperPixels, upperSize]]
            .every(([value, expected]) => (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) &&
              value.byteLength === expected)) {
        throw new PdfEngineError(EngineErrorCode.INVALID_REQUEST, 'Drag composition buffers are invalid.');
      }
      return result;
    } finally {
      this.#dragCompositionJobs.delete(job);
    }
  }

  #cancelDragCompositionPreparation({ backgroundOnly = false } = {}) {
    for (const job of this.#dragCompositionJobs) {
      if (job.cancelled || (backgroundOnly && !job.background)) continue;
      job.cancelled = true;
      if (job.dispatched && job.jobId) void this.cancelRender(job.jobId).catch(() => {});
    }
  }

  async renderTextFrameReflowPreview({
    stableId, pageIndex, pageEpoch, width, height, placement,
    rotation = 0, scale = 1, maxEdge = 2048, linkOutlines = false,
    hiddenNativeStableIds = [], hiddenAnnotationObjectNumbers = [],
    signal,
  }) {
    if (signal?.aborted) throw new DOMException('Text-frame reflow preview cancelled.', 'AbortError');
    await this.#writeTail;
    this.#requireOpen();
    if (signal?.aborted) throw new DOMException('Text-frame reflow preview cancelled.', 'AbortError');
    if (typeof stableId !== 'string' || !stableId ||
      !Number.isSafeInteger(pageIndex) || pageIndex < 0 ||
      !Number.isSafeInteger(pageEpoch) || pageEpoch < 0 ||
      !Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0 ||
      !placement || ![placement.x,placement.y,placement.width,placement.height].every(Number.isFinite) ||
      placement.width<=0 || placement.height<=0 ||
      (placement.baselineX!=null&&!Number.isFinite(placement.baselineX)) ||
      (placement.baselineY!=null&&!Number.isFinite(placement.baselineY)) ||
      !Number.isInteger(rotation) || rotation < 0 || rotation > 3 ||
      !Number.isFinite(scale) || scale <= 0 ||
      !Number.isSafeInteger(maxEdge) || maxEdge < 1 || maxEdge > 2048 ||
      !Array.isArray(hiddenNativeStableIds) || !Array.isArray(hiddenAnnotationObjectNumbers) ||
      hiddenNativeStableIds.length > 512 || hiddenAnnotationObjectNumbers.length > 512 ||
      hiddenNativeStableIds.some(value => typeof value !== 'string' || !value || value === stableId) ||
      hiddenAnnotationObjectNumbers.some(value => !Number.isSafeInteger(value) || value <= 0)) {
      throw new PdfEngineError(EngineErrorCode.INVALID_REQUEST, 'Text-frame reflow preview parameters are invalid.');
    }
    const expectedRevision = this.#revision;
    const expectedSessionId = this.#sessionId;
    const requestId = this.#nextRequestId();
    const jobId = `text-reflow:${requestId}`;
    const request = createEngineRequest({
      requestId, type: EngineRequestType.RENDER_TEXT_FRAME_REFLOW_PREVIEW,
      sessionId: expectedSessionId, revision: expectedRevision,
      payload: { stableId, pageIndex, pageEpoch, width, height, placement:{...placement}, rotation, scale, maxEdge, linkOutlines,
        jobId, deadlineAt: Date.now() + 5_000,
        hiddenNativeStableIds: [...new Set(hiddenNativeStableIds)].sort(),
        hiddenAnnotationObjectNumbers: [...new Set(hiddenAnnotationObjectNumbers)].sort((a, b) => a - b) },
    });
    const cancellation = () => { void this.cancelRender(jobId).catch(() => {}); };
    signal?.addEventListener('abort', cancellation, { once: true });
    const pending = this.#send(request);
    this.#renderJobs.set(jobId, pending);
    let response;
    try {
      response = await pending;
    } finally {
      this.#renderJobs.delete(jobId);
      signal?.removeEventListener('abort', cancellation);
    }
    if (signal?.aborted) throw new DOMException('Text-frame reflow preview cancelled.', 'AbortError');
    const result = response.result || {};
    const expectedBytes=Number(result.stride)*Number(result.height);
    const validPixels=value=>(value instanceof ArrayBuffer||ArrayBuffer.isView(value))&&value.byteLength===expectedBytes;
    const validRaster=result.previewKind==='raster'&&result.format==='RGBA'&&
      validPixels(result.foregroundPixels)&&validPixels(result.backgroundPixels);
    const validOutline=result.previewKind==='outline'&&result.reason==='backdrop-dependent-native-paint'&&
      result.foregroundPixels==null&&result.backgroundPixels==null;
    const rasterScale=Number(result.rasterScale);
    const expectedFrame={frameWidth:width,frameHeight:height,placement:{...placement}};
    const sameFrame=JSON.stringify(result.proposedFrame)===JSON.stringify(expectedFrame);
    const scaleMatches=Number.isFinite(rasterScale)&&rasterScale>0&&rasterScale<=scale&&result.bounds&&
      Math.abs(result.bounds.width*rasterScale-result.width)<=1.01&&
      Math.abs(result.bounds.height*rasterScale-result.height)<=1.01;
    if (this.#sessionId !== expectedSessionId || this.#revision !== expectedRevision ||
      response.sessionId !== expectedSessionId || response.revision !== expectedRevision ||
      result.stableId !== stableId || result.pageIndex !== pageIndex || result.pageEpoch !== pageEpoch ||
      result.revision !== expectedRevision || result.rotation!==rotation || result.scale!==scale || !sameFrame || !scaleMatches ||
      result.coordinateSpace !== 'page-display-aabb' ||
      !(validRaster||validOutline) || !Number.isSafeInteger(result.width)||!Number.isSafeInteger(result.height)||
      result.width<1||result.height<1||result.width>maxEdge||result.height>maxEdge||result.stride!==result.width*4||
      !result.bounds||![result.bounds.x,result.bounds.y,result.bounds.width,result.bounds.height].every(Number.isFinite)||
      result.bounds.x<0||result.bounds.y<0||result.bounds.width<=0||result.bounds.height<=0||
      !Array.isArray(result.hiddenNativeStableIds)||!Array.isArray(result.hiddenAnnotationObjectNumbers)||
      result.hiddenNativeStableIds.join('\0')!==request.payload.hiddenNativeStableIds.join('\0')||
      result.hiddenAnnotationObjectNumbers.join(',')!==request.payload.hiddenAnnotationObjectNumbers.join(',')) {
      throw new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'Text-frame reflow preview response is stale or invalid.');
    }
    return result;
  }


  /**
   * @param {string} jobId
   */
  async cancelRender(jobId) {
    if (!this.#sessionId || this.#state === EngineSessionState.CLOSED) return false;
    if (this.#renderHelpers?.hasJob(jobId)) return this.#renderHelpers.cancel(jobId);
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.CANCEL_RENDER,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { jobId },
    });
    const response = await this.#send(request);
    return response.result?.cancelled === true;
  }

  /**
   * @param {object} [options]
   * @param {boolean} [options.retainAsResource] also keep the snapshot as a
   *   worker-resident pdf-snapshot resource (`result.retainedAsResource`), so
   *   registering it does not have to send the bytes back.
   * @param {boolean} [options.encodeBindings] hand the binding records over as
   *   the journal's sidecar bytes (`result.bindingsSidecar`, one transferable
   *   buffer) instead of as objects; the kernel only stores them.
   * @param {boolean} [options.keepDetached] a copy to go back to: with the
   *   annotations deleted in this session, for their Undo. The two above are
   *   such copies, too. Without any of them the bytes are the document alone.
   */
  async checkpoint({ retainAsResource = false, encodeBindings = false, keepDetached = false } = {}) {
    // A retained checkpoint is the pre-edit snapshot of a real edit (its transaction follows right away): like
    // applyTransaction, it must not wait behind a speculative drag raster (Bold on the dense map waited 110-340 ms
    // behind the selection's renderDragComposition, style-change-first-picture-slow).
    if (retainAsResource) this.#cancelDragCompositionPreparation();
    return this.#enqueueWrite(async () => {
      this.#requireOpen();
      const request = createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.CHECKPOINT,
        sessionId: this.#sessionId,
        revision: this.#revision,
        ...(retainAsResource || encodeBindings || keepDetached
          ? { payload: { ...(retainAsResource ? { retainAsResource: true } : {}),
            ...(encodeBindings ? { encodeBindings: true } : {}), ...(keepDetached ? { keepDetached: true } : {}) } }
          : {}),
      });
      return (await this.#send(request)).result;
    });
  }

  /**
   * Bytes of the last successfully committed revision, also after a failed
   * mutation tainted the session. `bytes` is null when no verified snapshot
   * of that revision is retained (for example above the snapshot size limit).
   * Without what was deleted; `forRendering`: as the worker holds them, which
   * is quicker and may still have it, for page pictures only.
   */
  async recoverySnapshot({ forRendering = false } = {}) {
    return this.#enqueueWrite(async () => {
      this.#requireOpen();
      const request = createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.RECOVERY_SNAPSHOT,
        sessionId: this.#sessionId,
        revision: this.#revision,
        ...(forRendering ? { payload: { forRendering: true } } : {}),
      });
      const result = (await this.#send(request)).result || {};
      const bytes = result.bytes instanceof Uint8Array && result.bytes.byteLength > 0 &&
        result.revision === this.#revision ? result.bytes : null;
      return Object.freeze({ revision: this.#revision, bytes });
    });
  }

  /**
   * @param {Record<string, unknown>} [options]
   */
  async export(options = {}) {
    return this.#enqueueWrite(async () => {
      this.#requireOpen();
      const request = createEngineRequest({
        requestId: this.#nextRequestId(),
        type: EngineRequestType.EXPORT,
        sessionId: this.#sessionId,
        revision: this.#revision,
        payload: options,
      });
      return (await this.#send(request)).result;
    });
  }

  async close() {
    if (this.#state === EngineSessionState.CLOSED) return;
    const sessionId = this.#sessionId;
    // A caller can close in the first failed write's catch, before the next write leaves the queue.
    if (this.#state === EngineSessionState.TAINTED) this.#taintedAtClose = true;
    this.#state = EngineSessionState.CLOSING;
    await this.#writeTail.catch(() => {});
    try {
      if (sessionId) {
        const request = createEngineRequest({
          requestId: this.#nextRequestId(),
          type: EngineRequestType.CLOSE_SESSION,
          sessionId,
          revision: this.#revision,
        });
        await this.#send(request);
      }
    } finally {
      await this.#renderHelpers?.close().catch(() => {});
      await this.#transport.close?.();
      for (const timer of this.#editWarmTimers.values()) clearTimeout(timer);
      this.#editWarmTimers.clear();
      this.#state = EngineSessionState.CLOSED;
      this.#taintedAtClose = false;
      this.#sessionId = null;
      this.#inspections.clear();
      this.#revision = 0;
      this.#pageEpochs.clear();
      this.#pageIds = [];
      this.#transactions.clear();
      this.#renderJobs.clear();
    }
  }

  /** K8 render workers follow every confirmed revision (render-workers.js); the former helpers do not. */
  #followsRevisions() {
    return this.#renderHelpers?.followsRevisions === true;
  }

  #nextRequestId() {
    this.#requestSequence += 1;
    return `engine-${this.#requestSequence}`;
  }

  #requireOpen() {
    if (this.#state !== EngineSessionState.OPEN && this.#state !== EngineSessionState.TAINTED) {
      throw new Error(`PDF engine session is not open (${this.#state}).`);
    }
  }

  #requireWritable({ queued = false } = {}) {
    if (this.#state === EngineSessionState.TAINTED || this.#taintedAtClose) {
      throw new PdfEngineError(EngineErrorCode.SESSION_TAINTED, 'PDF engine session is tainted.');
    }
    if (queued && this.#state === EngineSessionState.CLOSING) return;
    if (this.#state !== EngineSessionState.OPEN) {
      throw new Error(`PDF engine session is not writable (${this.#state}).`);
    }
  }

  /**
   * @param {() => Promise<unknown>} operation
   */
  #enqueueWrite(operation) {
    this.#writesInFlight += 1;
    const next = this.#writeTail.then(operation, operation);
    this.#writeTail = next.then(() => undefined, () => undefined).finally(() => { this.#writesInFlight -= 1; });
    return next;
  }

  /**
   * @param {unknown} value
   */
  #replacePageEpochs(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [pageId, epoch] of Object.entries(value)) {
      if (Number.isSafeInteger(epoch) && Number(epoch) >= 0) {
        this.#pageEpochs.set(pageId, Number(epoch));
      }
    }
  }

  /**
   * @param {import('./protocol.js').EngineRequest} request
   * @param {Transferable[]} [transfer]
   */
  async #send(request, transfer = []) {
    if (PREEMPTS_SHARP_DRAG_STAGE.has(request.type)) this.#cancelDragCompositionPreparation({ backgroundOnly: true });
    let completedWorkerWork = false;
    const inspection = request.type === EngineRequestType.INSPECT_PAGE;
    if (inspection) this.#editInspectionsInFlight += 1;
    try {
      const response = parseEngineResponse(await this.#transport.request(request, transfer));
      // A queue-full refusal never entered the worker's bounded job queue.
      // Counting that refusal would immediately wake its own tile retry.
      // The inline editor's preview (one per key, ahead of the queue) frees no render capacity: counting it woke
      // every page's tile scheduler, a full page re-render per key on a dense plan (PDF-F1).
      completedWorkerWork = ![
        EngineRequestType.CANCEL_RENDER,
        EngineRequestType.TRANSACTION_DURABLE,
        EngineRequestType.GET_TRANSACTION_STATUS,
        EngineRequestType.GET_ENGINE_LIMITS,
        EngineRequestType.CLOSE_SESSION,
        EngineRequestType.TEXT_EDIT_PREVIEW,
      ].includes(request.type) && !(response.ok === false &&
        response.error?.code === EngineErrorCode.RESOURCE_LIMIT &&
        /queue is full/iu.test(String(response.error?.message || '')));
      if (response.requestId !== request.requestId || response.type !== request.type) {
        throw new PdfEngineError(EngineErrorCode.INVALID_REQUEST, 'Mismatched PDF engine response.');
      }
      if (!response.ok) {
        throw new PdfEngineError(
          response.error?.code || EngineErrorCode.INTERNAL,
          response.error?.message || 'PDF engine request failed.',
          response.error?.details,
        );
      }
      return response;
    } finally {
      if (inspection) this.#editInspectionsInFlight -= 1;
      if (completedWorkerWork) {
        this.#completedWorkSequence += 1;
        for (const listener of this.#workCompletedListeners) {
          try { listener(this.#completedWorkSequence); }
          catch { /* A UI retry observer cannot compromise the session. */ }
        }
      }
    }
  }

  /**
   * Annotations and /VP of live pages, entries as PDF syntax (PDF-C3): what the measure layer, the comment list and
   * a deletion's exact Undo read instead of parsing a whole-document snapshot. Waits for issued writes.
   * `comments`: also the comment-annotation list of those pages (what the editor imports as annotations).
   * `appearanceOf`: object numbers whose records also carry `appearance` ({ bytes, matrix? }: /AP /N as a one-page
   * fragment), what an Undo re-imports to give another program's annotation its own picture back.
   * `subtypes`: only annotations of these subtypes, as { index, subtype, objectNumber?, rect } (no entries), read
   * without parsing the page's content (the links a moved line takes along, the link layer's current areas).
   * @param {{ pageIndexes?: number[], comments?: boolean, appearanceOf?: number[], subtypes?: number[] }} [input]
   */
  async readAnnotations({ pageIndexes, comments = false, appearanceOf, subtypes, formText = false } = {}) {
    await this.#writeTail;
    this.#requireOpen();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.READ_ANNOTATIONS,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { ...(Array.isArray(pageIndexes) ? { pageIndexes: [...pageIndexes] } : {}), ...(comments ? { comments: true } : {}),
        ...(Array.isArray(appearanceOf) && appearanceOf.length ? { appearanceOf: [...appearanceOf] } : {}),
        ...(Array.isArray(subtypes) && subtypes.length ? { subtypes: [...subtypes] } : {}),
        // `formText`: per widget the font size and first text position of its appearance (the form layer's editing box).
        ...(formText ? { formText: true } : {}) },
    });
    const response = await this.#send(request);
    return { ...response.result, revision: response.revision };
  }

  /**
   * PDFium's form filler draws the appearances of the given widgets (object numbers) in `bytes`, a PDF the form
   * designer wrote (formular3); returns the bytes with them. Touches no session state.
   * @param {{ bytes: Uint8Array, objectNumbers: number[] }} input
   */
  async regenerateFormAppearances({ bytes, objectNumbers }) {
    this.#requireOpen();
    const copy = bytes.slice();
    const request = createEngineRequest({
      requestId: this.#nextRequestId(),
      type: EngineRequestType.REGENERATE_FORM_APPEARANCES,
      sessionId: this.#sessionId,
      revision: this.#revision,
      payload: { bytes: copy, objectNumbers: [...objectNumbers] },
    });
    const response = await this.#send(request, [copy.buffer]);
    return response.result;
  }

  #notifyRevision(details) {
    if (details?.reason !== 'open') this.#renderHelpers?.invalidate();
    this.#slowTiles = 0;
    for (const listener of this.#revisionListeners) {
      try {
        listener(this.#revision, Object.freeze({ ...details }));
      } catch {
        // A UI observer cannot compromise engine state.
      }
    }
  }
}

// Umbau U5e S0: the stable ids a worker inspection delta changed against its base: every object sent whole, and every
// base object no longer named. Null when the named base objects change their order (a rebuild, not a patch).
function samePlainValue(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') {
    return Number.isNaN(left) && Number.isNaN(right);
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) if (!samePlainValue(left[index], right[index])) return false;
    return true;
  }
  if (Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(right, key) || !samePlainValue(left[key], right[key])) return false;
  }
  return true;
}

const lineKey = line => line?.stableId || line?.carrierObjectId || null;

/**
 * Umbau U5e S3: `next` (a page's line list from the worker, structured-cloned, so every line is a new object) with each
 * line that equals one of `previous` replaced by that previous object; `previous` itself when every line is equal and
 * in the same order. Lines are matched by position, then by their stable id or carrier object.
 */
export function textLinesWithPreservedIdentity(previous, next) {
  if (!Array.isArray(previous) || !Array.isArray(next) || !previous.length) return next;
  let byKey = null;
  let same = previous.length === next.length;
  const lines = new Array(next.length);
  for (let index = 0; index < next.length; index += 1) {
    const line = next[index];
    const atIndex = previous[index];
    if (atIndex !== undefined && samePlainValue(atIndex, line)) {
      lines[index] = atIndex;
      continue;
    }
    same = false;
    if (!byKey) {
      byKey = new Map();
      for (const old of previous) {
        const key = lineKey(old);
        if (key != null && !byKey.has(key)) byKey.set(key, old);
      }
    }
    const key = lineKey(line);
    const candidate = key == null ? null : byKey.get(key);
    lines[index] = candidate && samePlainValue(candidate, line) ? candidate : line;
  }
  return same ? previous : lines;
}

// The same description apart from the worker's cache id (`descriptorId` names a cached description, not content).
function sameDescriptorContent(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  let count = 0;
  for (const key of Object.keys(right)) {
    if (key === 'descriptorId') continue;
    if (!Object.prototype.hasOwnProperty.call(left, key) || !samePlainValue(left[key], right[key])) return false;
    count += 1;
  }
  for (const key of Object.keys(left)) if (key !== 'descriptorId') count -= 1;
  return count === 0;
}

/**
 * Umbau U5e E2: the worker's delta entries (positions in `base` or descriptions sent anew) with every description
 * sent anew that equals the base's description of the same object (by object id, content apart from the cache id)
 * replaced by that base position, as long as the positions stay in order; otherwise it stays as sent.
 */
export function descriptorEntriesWithPreservedIdentity(entries, base) {
  if (!Array.isArray(entries) || !Array.isArray(base) || !base.length) return entries;
  let byObjectId = null;
  let lastIndex = -1;
  let changed = false;
  const next = new Array(entries.length);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (typeof entry === 'number') {
      next[index] = entry;
      lastIndex = entry;
      continue;
    }
    if (!byObjectId) {
      byObjectId = new Map();
      for (let at = 0; at < base.length; at += 1) {
        const objectId = base[at]?.objectId;
        if (objectId != null) byObjectId.set(objectId, byObjectId.has(objectId) ? -1 : at);
      }
    }
    const at = entry?.objectId != null ? byObjectId.get(entry.objectId) : undefined;
    if (at != null && at > lastIndex && sameDescriptorContent(base[at], entry)) {
      next[index] = at;
      lastIndex = at;
      changed = true;
      continue;
    }
    next[index] = entry;
  }
  return changed ? next : entries;
}

export function workerDeltaChangedStableIds(entries, base) {
  const ids = new Set();
  const named = new Uint8Array(base.length);
  let lastBaseIndex = -1;
  for (const entry of entries) {
    if (typeof entry === 'number') {
      if (entry <= lastBaseIndex) return null;
      lastBaseIndex = entry;
      named[entry] = 1;
    } else if (entry?.stableId != null) {
      ids.add(String(entry.stableId));
    } else {
      return null;
    }
  }
  for (let index = 0; index < base.length; index += 1) {
    if (named[index]) continue;
    if (base[index]?.stableId == null) return null;
    ids.add(String(base[index].stableId));
  }
  return ids;
}
