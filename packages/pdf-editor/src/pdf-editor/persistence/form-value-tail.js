// The form values the user left the page with (Leitstand re-check 3g, finding C, 2026-12-15).
//
// The recovery copy in IndexedDB trails the editor state by the 350 ms workspace timer, and a write started while the page
// goes away does not reliably finish. A form value typed, discarded with Escape, undone or redone just before a confirmed
// leave was therefore missing from, or wrongly present in, the recovered document. Form values are small, so on unload
// they are written synchronously to localStorage, tied to the stored state of their document they were taken over (when it
// was saved, `timeOf(id)`). On restore they replace the stored values only if that state is still the one they were taken
// over; a later successful write of the recovery copy removes them. Browser tabs share the entry, each for the documents
// it edits.

const KEY_PREFIX = 'oo-pdf-form-tail-v1:';

const keyFor = workspaceId => `${KEY_PREFIX}${workspaceId || 'default'}`;

function readTail(storage, workspaceId) {
  try {
    const tail = JSON.parse(storage?.getItem(keyFor(workspaceId)) || 'null');
    return tail && typeof tail === 'object' && tail.docs && typeof tail.docs === 'object' ? tail : null;
  } catch {
    return null;
  }
}

const sameValues = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);

/** Called on unload while the recovery copy is not current. */
export function writeFormValueTail(storage, workspaceId, timeOf, docs) {
  if (!storage) return false;
  try {
    const entries = { ...readTail(storage, workspaceId)?.docs };
    for (const doc of docs || []) {
      if (!doc?.id) continue;
      entries[doc.id] = {
        base: timeOf(doc.id) ?? null,
        formValues: doc.formValues || {},
        pendingFormValues: doc.pendingFormValues || null,
        // Saved at the moment the page went away (e.g. Escape back to the saved value just before): the restored document is
        // saved too, instead of carrying the mark of the older recovery record (Leitstand re-check on fa039838d, 12 of 12).
        clean: Number(doc.editVersion || 0) === Number(doc.savedEditVersion || 0),
      };
    }
    storage.setItem(keyFor(workspaceId), JSON.stringify({ docs: entries }));
    return true;
  } catch {
    return false;
  }
}

/** Called once the recovery copy of these documents is current again. */
export function clearFormValueTail(storage, workspaceId, ids) {
  try {
    const entries = { ...readTail(storage, workspaceId)?.docs };
    for (const id of ids) delete entries[id];
    if (Object.keys(entries).length) storage?.setItem(keyFor(workspaceId), JSON.stringify({ docs: entries }));
    else storage?.removeItem(keyFor(workspaceId));
  } catch {
    // Storage blocked: nothing was written either.
  }
}

/**
 * Restored documents with the form values the user left with. Only applied over the stored state the values were taken
 * over, and only to documents this tab edits (`own`); a document whose values change counts as edited, so the unsaved mark and the leave question follow.
 */
export function applyFormValueTail(storage, workspaceId, timeOf, docs, {
  normalizeValues = v => v, normalizeQueue = q => q, own = () => true,
} = {}) {
  const tail = readTail(storage, workspaceId);
  if (!tail) return docs;
  clearFormValueTail(storage, workspaceId, Object.keys(tail.docs).filter(own));
  let changed = false;
  const next = docs.map(doc => {
    const entry = own(doc?.id) ? tail.docs[doc?.id] : null;
    if (!entry || (entry.base ?? tail.base ?? null) !== (timeOf(doc.id) ?? null)) return doc;
    const formValues = normalizeValues(entry.formValues);
    const queue = normalizeQueue(entry.pendingFormValues);
    const pendingFormValues = queue.length ? queue : undefined;
    if (sameValues(normalizeValues(doc.formValues), formValues) && sameValues(normalizeQueue(doc.pendingFormValues), queue)) return doc;
    changed = true;
    if (entry.clean === true) return { ...doc, formValues, pendingFormValues, savedEditVersion: Number(doc.editVersion || 0) };
    return { ...doc, formValues, pendingFormValues, editVersion: Number(doc.editVersion || 0) + 1 };
  });
  return changed ? next : docs;
}
