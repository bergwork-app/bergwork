// Page commands (delete, move, duplicate, insert) and their Undo leave the content of every other page untouched, but
// the worker's page-local object IDs carry the page's index at description ("p1:o42", nested "p1:o42/f3"). What was
// learnt about a surviving page (the worker's cached descriptors and Stable bindings, the shell's inspection) moves to
// the page's new index as it is, instead of describing a dense page again (PDF-F15: ~4-5 s on Musterdorf-1120's
// 43 518-object map); objects are compared by their page-local IDs.

const PAGE_PREFIX = /^p\d+:/u;

/**
 * An object ID without its page prefix ("p1:o42/f3" -> "o42/f3"): the same object whatever index its page had when it
 * was described.
 */
export function pageLocalObjectId(objectId) {
  return typeof objectId === 'string' ? objectId.replace(PAGE_PREFIX, '') : objectId;
}

/**
 * The shell's inspection of a page that survived a page command unchanged, at the page's new index and the committed
 * revision. Its objects stay the very same objects, object IDs included: the scene keeps every object it built from them
 * (new objects made the shell rebuild all 43 518 of Musterdorf's map, a 1 s render), and the IDs the editor knows them
 * by (`<page>:object:p1:o42`) do not change under the user's selection. Edits address objects by Stable ID.
 */
export function carriedPageInspection(inspection, { pageIndex, revision }) {
  if (!inspection) return null;
  return { ...inspection, pageIndex, revision };
}

/**
 * The shell's inspections that a committed page command (or its Undo) leaves valid, moved to their pages' new indexes:
 * pages the worker reports as preserved at the epoch the inspection was made at. Map(pageId -> inspection).
 */
export function carriedTopologyInspections(inspections, result, pageById) {
  const carried = new Map();
  const preserved = new Set(result?.preservedPages || []);
  // The worker's committed page order decides the index; the shell's pages follow it.
  const committedIndex = new Map((result?.pageIds || []).map((pageId, pageIndex) => [pageId, pageIndex]));
  for (const [pageId, inspection] of inspections || []) {
    const page = pageById.get(pageId);
    if (!page || !preserved.has(pageId) || !inspection || inspection.hitInspection) continue;
    if (Number(inspection.pageEpoch) !== Number(result.pageEpochs?.[pageId])) continue;
    carried.set(pageId, carriedPageInspection(inspection, {
      pageIndex: committedIndex.get(pageId) ?? page.sourceIndex,
      revision: result.committedRevision,
    }));
  }
  return carried;
}
