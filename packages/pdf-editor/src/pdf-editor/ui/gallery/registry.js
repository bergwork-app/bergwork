/**
 * The gallery's entries. Each entry is one section of the gallery page and one baseline screenshot per theme and
 * width (sites/fernwork/test/e2e/pdf-ui-gallery.spec.ts):
 *
 *   defineGalleryEntry({
 *     id: 'measure-bar',            // stable: names the baseline images
 *     title: 'Distance options',    // shown above the section
 *     kind: 'surface',              // 'block' (ui/ building block) or 'surface' (a real bar, panel or dialog)
 *     wide: true,                   // optional: one cell per row
 *     cells: () => [{ label: 'Scale not set', node: <MeasureOptionsBar … /> }, …],
 *   });
 *
 * Blocks live in blocks.gallery.jsx, real editor surfaces in surfaces.gallery.jsx (one entry per bar, panel and
 * dialog, rendered with fixed sample data; every state the surface can be in is one cell: empty, mixed, locked,
 * error, loading).
 */
export const galleryEntries = [];

export function defineGalleryEntry(entry) {
  if (!entry?.id || !entry.title || typeof entry.cells !== 'function') throw new Error('gallery entry needs id, title and cells()');
  if (galleryEntries.some(existing => existing.id === entry.id)) throw new Error(`gallery entry ${entry.id} exists twice`);
  galleryEntries.push({ kind: 'block', ...entry });
  return entry;
}
