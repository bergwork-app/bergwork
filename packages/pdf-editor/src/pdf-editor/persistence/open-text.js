// @ts-check
// The words of a text field that is still open, for the next start after a crash.
//
// Typing in a line, a text box, a shape or a comment changes the document only when the field is left or the file is
// saved. A crash before that took everything typed. Taking a real step at every pause would add Undo steps, draw the page
// again under the caret and wrap or refuse a half-written line. So the pause only stores what leaving the field would send
// now, beside the document's journal (it goes when the document is closed). Nothing on screen or in the document changes.
//
// The stored words go as soon as the document has them, or nobody wants them any more: the field was left, saved,
// emptied or set back, or a refused text was discarded. After a crash they are written once, as leaving the field would
// have done, and only where the text they replace still stands.

/**
 * @typedef {object} OpenText  the shape of a kept refused text (model/refused-changes.js), so both are sent the same way
 * @property {string} key  the line, text box, shape or comment
 * @property {string} pageId
 * @property {string} draftText
 * @property {string} before  the words the document has
 * @property {boolean} [edited]  the line had been changed before
 * @property {any} retry
 */

const words = value => String(value ?? '');

/** Whether the restored document still stands as it did under the open field. */
export function openTextApplies(doc, /** @type {OpenText} */ entry) {
  if (!entry?.retry || !doc?.pages?.some(page => page.id === entry.pageId)) return false;
  const { sourceId, annotation, patch, inserts } = entry.retry;
  if (sourceId) {
    const edit = doc.textEdits?.[sourceId];
    return edit ? words(edit.currentText ?? edit.text) === entry.before : entry.edited !== true;
  }
  const found = doc.annotations?.find(item => item.id === annotation?.id);
  if (!found) return inserts === true;
  return words(patch?.shapeText ? found.shapeText?.text : found.text) === entry.before;
}

/** The commits and held inputs of a session, also those that follow while it waits. */
export async function sessionInputsDone(runtime) {
  for (;;) {
    const pending = [...(runtime?.pendingInputs || []), ...(runtime?.pendingCommits || [])];
    if (!pending.length) return;
    await Promise.allSettled(pending);
  }
}

/**
 * `store`: saveOpenText(documentId, entry | null) and loadOpenText(documentId);
 * `held(documentId, key)`: a notice still holds this text (refused, or waiting for a font).
 * A field offers `openTextDraft()`: what leaving it now would send, or nothing.
 */
export function createOpenTexts({ store, held = (_documentId, _key) => false, inputsDone = sessionInputsDone }) {
  /** @type {Map<string, { field: any, runtime: any, entry: OpenText }>} */
  const kept = new Map();
  // The storage runs these in the order they are asked for. Without storage typing goes on as before.
  const write = (documentId, entry) => Promise.resolve().then(() => store.saveOpenText(documentId, entry))
    .catch(error => console.warn('[pdf] open text could not be stored', error));
  const draftOf = field => (field?.isConnected && field.value ? field.openTextDraft?.() || null : null);

  const settle = async documentId => {
    const own = kept.get(documentId);
    if (!own) return;
    await inputsDone(own.runtime);
    if (kept.get(documentId) !== own || draftOf(own.field) || held(documentId, own.entry.key)) return;
    kept.delete(documentId);
    await write(documentId, null);
  };

  return {
    /** After a pause in typing. */
    note(documentId, field, runtime) {
      const entry = draftOf(field);
      if (!entry) return settle(documentId);
      kept.set(documentId, { field, runtime, entry });
      return write(documentId, entry);
    },
    settle,
    settleAll: () => Promise.all([...kept.keys()].map(settle)),
    /** What the last run left; nothing while this run has words of its own there. */
    async stored(documentId) {
      if (kept.has(documentId)) return null;
      const entry = await Promise.resolve().then(() => store.loadOpenText(documentId)).catch(() => null);
      return kept.has(documentId) ? null : entry;
    },
    /** The words of the last run are on their way into the document. */
    adopt(documentId, entry, runtime) { kept.set(documentId, { field: null, runtime, entry }); },
    drop(documentId) {
      kept.delete(documentId);
      return write(documentId, null);
    },
  };
}
