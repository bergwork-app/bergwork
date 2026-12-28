// Which rectangles of which pages a commit can have changed (PDF-A15 step 3, PDF-A1), in display points of the tile
// grid. Tiles outside them keep their pixels under the new revision; tiles under them are patched or rendered again.
// Every function answers null when it cannot account for every dirty page: then those pages repaint whole.

/**
 * From the worker's `dirtyRegions` (per page, bounds in PDF user space of every object the commit touched, before and
 * after). `toDisplayRect(page, bounds)` maps one bounds object to `{ x, y, w, h }` of the sheet.
 * @returns {Map<string, { x: number, y: number, w: number, h: number }[]> | null}
 */
export function workerCommitDirtyRegions(result, pageById, toDisplayRect, padding) {
  const regions = result?.dirtyRegions;
  const dirtyPages = Array.isArray(result?.dirtyPages) ? result.dirtyPages : [];
  if (!regions || typeof regions !== 'object' || !dirtyPages.length) return null;
  const byPage = new Map();
  for (const pageId of dirtyPages) {
    const list = regions[pageId];
    const page = pageById(pageId);
    if (!Array.isArray(list) || !page) return null;
    const rects = [];
    for (const bounds of list) {
      const rect = toDisplayRect(page, bounds);
      if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return null;
      rects.push({ x: rect.x - padding, y: rect.y - padding, w: rect.w + padding * 2, h: rect.h + padding * 2 });
    }
    byPage.set(pageId, rects);
  }
  return byPage;
}

/**
 * Undo or Redo of a history step goes between the same two states as the step's first commit, so it changes the same
 * pixels: its rectangles, and nothing on any other page (a snapshot inverse reports every page as dirty).
 * @param {Map<string, any[]> | null | undefined} stepRegions
 */
export function historyCommitDirtyRegions(result, stepRegions) {
  const dirtyPages = Array.isArray(result?.dirtyPages) ? result.dirtyPages : [];
  if (!(stepRegions instanceof Map) || !dirtyPages.length) return null;
  return new Map(dirtyPages.map(pageId => [pageId, stepRegions.get(pageId) || []]));
}

/**
 * The pages a content commit changed, remembered with its history step: Undo and Redo of the step change no others,
 * although a snapshot inverse reports every page. Null after a page command, whose Undo brings its own list.
 */
export function stepChangedPages(result) {
  const dirtyPages = Array.isArray(result?.dirtyPages) ? result.dirtyPages : [];
  return dirtyPages.length && !Array.isArray(result.preservedPages) && !Array.isArray(result.pageIds) ? new Set(dirtyPages) : null;
}

/** The pages of `result` that really changed; all its dirty pages where the step's own are not known. */
export function changedPagesOf(result, stepPages) {
  const dirtyPages = Array.isArray(result?.dirtyPages) ? result.dirtyPages : [];
  if (!(stepPages instanceof Set) || Array.isArray(result.preservedPages)) return dirtyPages;
  return dirtyPages.filter(pageId => stepPages.has(pageId));
}
