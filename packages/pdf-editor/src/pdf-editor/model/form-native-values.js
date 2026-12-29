// Which form values PDFium already draws (PDF-A15 step 8, formular1). The tiles draw every AcroForm field with the
// page (pdfium-worker `drawPageFormFields`); a value the user enters is written into the live document by
// `form.set-value` and drawn by the tiles of that revision. Until then, and wherever PDFium cannot hold the value,
// the form layer's own box shows it in the field's look. This store says, per field name, which value was written and
// in which revision, for the open document's editing session. Pure state, no React.

const EMPTY = Object.freeze({ docId: '', sessionKey: '', ready: false, entries: Object.freeze({}) });

// On reload the native document already contains the journal's writes. The workspace can be
// newer, including an empty override map when the last input restored the original values.
export function recoveredFormEntries(entries) {
  const fields = new Map();
  for (const entry of entries || []) {
    if (entry.status !== 'committed') continue;
    for (const command of entry.transaction?.commands || []) {
      if (command.type !== 'form.set-value' || !command.targetId?.startsWith('form-field:')) continue;
      const name = command.targetId.slice('form-field:'.length);
      const { value, sourceValue } = command.payload;
      fields.set(name, Object.freeze({ value, sourceValue, revision: entry.committedRevision }));
    }
  }
  return Object.freeze(Object.fromEntries(fields));
}

// An override disappears when a field is reset. A native file may still hold the previous
// choice, e.g. a radio group that cannot be cleared with a viewer gesture or an unmounted page.
export function formValuesForExport(values, entries) {
  const remaining = new Map(Object.entries(values));
  for (const [name, entry] of Object.entries(entries || {})) {
    const wanted = remaining.get(name) ?? entry.sourceValue;
    if (wanted === entry.value) remaining.delete(name);
    else if (typeof wanted === 'string') remaining.set(name, wanted);
  }
  return Object.fromEntries(remaining);
}

export function createFormNativeStore() {
  let state = EMPTY;
  const listeners = new Set();
  const publish = next => {
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** A new session (or none): written values of an earlier session are not known to be in this one. */
    open(docId, sessionKey, ready, recovered = EMPTY.entries) {
      if (state.docId === docId && state.sessionKey === sessionKey) {
        if (state.ready !== ready) publish({ ...state, ready, entries: ready ? recovered : state.entries });
        return;
      }
      publish({ docId, sessionKey, ready, entries: recovered, editing: state.editing || null });
    },
    /** `value` for field `name` is on its way into the session (null: the write ended). */
    writing(docId, sessionKey, name, value) {
      if (state.docId !== docId || state.sessionKey !== sessionKey) return;
      const pending = { ...(state.pending || {}) };
      if (value == null) delete pending[name];
      else pending[name] = value;
      publish({ ...state, pending: Object.freeze(pending) });
    },
    /** `value` as requested for field `name` is in revision `revision` of the session. */
    written(docId, sessionKey, name, value, revision, sourceValue) {
      if (state.docId !== docId || state.sessionKey !== sessionKey) return;
      publish({ ...state, entries: Object.freeze({ ...state.entries, [name]: Object.freeze({ value, revision, sourceValue }) }) });
    },
    /** PDFium cannot hold `value` for field `name` (a document without a form directory): not asked again. */
    refused(docId, sessionKey, name, value) {
      if (state.docId !== docId || state.sessionKey !== sessionKey) return;
      publish({ ...state, refused: Object.freeze({ ...(state.refused || {}), [name]: value }) });
    },
    /** A history step replaced document state: every written value is written again. */
    forget(docId) {
      if (state.docId !== docId || !Object.keys(state.entries).length) return;
      publish({ ...state, stale: true });
    },
    /** Where the appearances set each text field's value (object number -> { fontSize, x, y }, formular2). */
    textMetrics(docId, sessionKey, metrics) {
      if (state.docId !== docId || state.sessionKey !== sessionKey) return;
      publish({ ...state, metrics: Object.freeze({ ...(state.metrics || {}), ...metrics }) });
    },
    /**
     * Text field `name` is being edited (null: editing ended). Its typed value already reaches the editor state; PDFium
     * gets it when the field is left, as a viewer commits on blur, so Escape returns to the PDF's own appearance.
     */
    editing(name) {
      const next = name || null;
      if ((state.editing || null) === next) return;
      publish({ ...state, editing: next });
    },
    /** The rewrites after a history step are queued. */
    fresh(docId) {
      if (state.docId === docId && state.stale) publish({ ...state, stale: false });
    },
    reset() {
      publish(EMPTY);
    },
  };
}

export const formNativeStore = createFormNativeStore();

// Do not queue an unsupported value on every pass. After a partial list write the worker
// wraps the same refusal in its rollback notice and keeps the reason in originalMessage.
export function formWriteRefused(error) {
  const reason = error?.details?.originalMessage || error?.message || '';
  return error?.details?.code === 'character-without-font' || error?.code === 'unsupported-operation' ||
    /could not fill in this form field/u.test(reason);
}

// Drafts of focused text fields that the typing timer has not yet written into the editor state. The workspace's unload
// handlers flush them first, so the leave question and the recovery copy see the typed value (re-check 3f, finding B).
// Listener order at the window is registration order, so a field's own capture listener would run too late.
const formDraftFlushers = new Set();
export function registerFormDraftFlusher(flush) {
  formDraftFlushers.add(flush);
  return () => formDraftFlushers.delete(flush);
}
export function flushFormDrafts({ checkpoint = false } = {}) {
  for (const flush of [...formDraftFlushers]) flush(checkpoint);
}

/** The value PDFium holds for a field: the last written one, else what the file had. */
export function nativeFormValue(state, widget) {
  const entry = state?.entries?.[widget?.name];
  return entry ? entry.value : widget?.sourceValue ?? '';
}

/**
 * Whether the tiles on screen draw the field's value: the session is the document's, the value shown is the one
 * PDFium holds, and the page shows a revision at least as new as the one that wrote it.
 */
export function formValueDrawnByPdfium(state, docId, widget, value, shownRevision) {
  if (!state?.ready || state.docId !== docId || !(Number.isSafeInteger(shownRevision) && shownRevision >= 0)) return false;
  if (value !== nativeFormValue(state, widget)) return false;
  const entry = state.entries?.[widget.name];
  return !entry || shownRevision >= entry.revision;
}

/**
 * A check box or radio button whose new state is on its way into the session: the tiles keep its old picture for that
 * moment instead of a browser-drawn mark in another style (PDF-A15 step 1, hold instead of a substitute).
 */
export function formToggleHeldForPdfium(state, docId, widget, value, shownRevision) {
  if (!state?.ready || state.docId !== docId || !(Number.isSafeInteger(shownRevision) && shownRevision >= 0)) return false;
  if (Object.hasOwn(state.pending || {}, widget.name)) return state.pending[widget.name] === value;
  // Written, its tiles still on the way.
  return value === nativeFormValue(state, widget);
}

/**
 * The fields whose value must be written: their value differs from what PDFium holds (or, after a history step, every
 * field written before). `widgetsByName` maps a field name to its widgets; `formValueFor` reads the shown value.
 */
export function formValueWrites(state, widgetsByName, valueOf) {
  const writes = [];
  for (const [name, widgets] of widgetsByName) {
    const widget = widgets[0];
    if (!widget) continue;
    const value = valueOf(widget);
    // The field in editing is written once it is left (see `editing`).
    if (state.editing === name) continue;
    if (state.refused?.[name] === value) continue;
    const entry = state.entries?.[name];
    if (value === (entry ? entry.value : widget.sourceValue) && !(state.stale && entry)) continue;
    writes.push({ name, value, widgets });
  }
  return writes;
}
