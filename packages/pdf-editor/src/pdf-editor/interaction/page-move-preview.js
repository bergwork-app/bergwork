import { applyPageMoves } from './page-selection.js';
import { nextFrame } from './next-frame.js';

// Only the Pages drawer reads ahead. The document, its source indices and its
// history always advance together in the existing page transaction queue.
export function createPageMovePreview() {
  let latest = null;
  const listeners = new Set();
  const publish = value => {
    latest = value;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => latest,
    stage(before, moves) {
      const group = latest?.group || { failed: false };
      const entry = { group, ids: applyPageMoves(before, moves), painted: nextFrame().then(nextFrame) };
      publish(entry);
      return {
        // Reserve the queue now, but give the drawer a paint before the editor
        // rebuilds the sheet tree. Include a second tap on that same frame
        // without waiting indefinitely for a burst of moves to stop.
        painted: entry.painted.then(() => latest?.painted),
        check(pages) {
          if (group.failed || pages.length !== before.length || pages.some((page, i) => page.id !== before[i])) {
            throw new Error('The previous page order changed. Please try the move again.');
          }
        },
        isLatest: () => latest === entry,
        finish() {
          if (latest === entry) publish(null);
        },
        cancel() {
          group.failed = true;
          if (latest?.group === group) publish(null);
        },
      };
    },
  };
}

export function previewPages(pages, preview) {
  if (!preview || pages.length !== preview.ids.length) return pages;
  const byId = new Map(pages.map(page => [page.id, page]));
  const ordered = preview.ids.map(id => byId.get(id));
  return ordered.every(Boolean) ? ordered : pages;
}
