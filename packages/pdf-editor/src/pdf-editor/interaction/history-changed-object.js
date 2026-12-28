// With nothing selected, Undo and Redo select what they changed: the object whose frame moved or that came back. It is
// read from the page before and after the step, so it works for every kind of object. Places count on the object's own
// page: on the screen everything "moves" when the view scrolls or zooms meanwhile, and every object of a page that only
// then comes into view looks new. The first of those was taken: a logo on page 1 after an Undo on page 2, one Delete away
// from being lost.

/** The objects on the sheets now: `{ pages: Set of page ids, frames: Map(selection key → { pageId, frame }) }`. */
export function objectFramesByPage(viewport, zoom = 1) {
  const pages = new Set();
  const frames = new Map();
  for (const sheet of viewport?.querySelectorAll?.('.oo-pdf-sheet[data-page-id]') || []) {
    const pageId = sheet.getAttribute('data-page-id');
    const origin = sheet.getBoundingClientRect();
    const nodes = sheet.querySelectorAll('[data-selection-key]');
    if (nodes.length) pages.add(pageId);
    for (const node of nodes) {
      const box = node.getBoundingClientRect();
      if (!(box.width > 0)) continue;
      frames.set(node.getAttribute('data-selection-key'), { pageId,
        frame: [box.left - origin.left, box.top - origin.top, box.width, box.height].map(value => value / (zoom || 1)) });
    }
  }
  return { pages, frames };
}

// Half a point: less is the rounding of another zoom or scroll position.
const sameFrame = (a, b) => a.every((value, index) => Math.abs(value - b[index]) <= 0.5);

/**
 * The key of the first object the step changed: on a page it touched, whose objects were on the sheet before; '' if none. The
 * objects the step names (`sourceIds`) come first, also when they stand where they stood (a word made bold): after a step that
 * brings the document back, a line drawn below could look new and was selected instead.
 */
export function changedObjectKey(before, after, touchedPageIds, sourceIds = []) {
  const touched = new Set(touchedPageIds || []);
  const named = [...after.frames].filter(([key, { pageId }]) => touched.has(pageId) && before.pages.has(pageId) && sourceIds.some(id => id && key.endsWith(`:${id}`)));
  if (named.length) return named[0][0];
  // A step on text whose line has another name now: another text may be it, a picture or a rule never is.
  const textOnly = sourceIds.length > 0 && sourceIds.every(id => String(id).includes(':txt:'));
  for (const [key, { pageId, frame }] of after.frames) {
    if (!touched.has(pageId) || !before.pages.has(pageId) || textOnly && !key.startsWith('text:')) continue;
    const was = before.frames.get(key);
    if (!was || was.pageId !== pageId || !sameFrame(was.frame, frame)) return key;
  }
  return '';
}

/** Whether any of the pages' sheets is at least partly in view. */
export function anyPageInView(viewport, pageIds) {
  const view = viewport?.getBoundingClientRect?.();
  if (!view) return false;
  return [...viewport.querySelectorAll('.oo-pdf-sheet[data-page-id]')].some(sheet => {
    if (!pageIds.includes(sheet.getAttribute('data-page-id'))) return false;
    const box = sheet.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom && box.right > view.left && box.left < view.right;
  });
}
