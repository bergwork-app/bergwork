// Edits of page objects are kept by source id, and a source id names the object's place in the page's paint order
// (`…:object:p0:o12`). After Delete the objects behind it move up: the next inspection has another object at the same place, and it took the
// deleted one's record. Its frame was gone and it could not be clicked any more, although the page still drew it (random walks, 2026-12-25).
// The Stable ID says whose record it is.

const stableIdOf = value => String(value?.liveStableId || value?.stableId || '');

/** Whether the record belongs to this object; a record or object without a Stable ID is taken by its place, as before. */
export function objectEditIsOf(edit, object) {
  const own = stableIdOf(edit), now = stableIdOf(object);
  return !own || !now || own === now;
}

/** The record of the object that has this source id now, else undefined. */
export function objectEditFor(objectEdits, sourceId, object) {
  const edit = objectEdits?.[sourceId];
  return edit && objectEditIsOf(edit, object) ? edit : undefined;
}

/** The records without those whose place on this page another object has now. `objects`: the page's objects as inspected. */
export function objectEditsOfPresentObjects(objectEdits, objects, pageId) {
  const entries = Object.entries(objectEdits || {}), prefix = `${pageId}:object:`;
  const byPlace = new Map(entries.filter(([id, edit]) => edit && id.startsWith(prefix)).map(([id, edit]) => [id.slice(prefix.length), edit]));
  if (!byPlace.size) return entries;
  const foreign = new Set();
  // Only the few places with a record are compared: a dense page has 43 518 objects.
  for (const object of objects || []) {
    const place = String(object?.objectId || object?.objectIndex);
    const edit = byPlace.get(place);
    if (edit && !objectEditIsOf(edit, object)) foreign.add(`${prefix}${place}`);
  }
  return foreign.size ? entries.filter(([id]) => !foreign.has(id)) : entries;
}
