// @ts-check
// The texts of a page in the order the page writes them, for the reading layer (Ctrl+A, Ctrl+C with Pan). The list the page works with
// has the text frames in front, a click finds them first there: copied from it, a changed paragraph stood before the heading.

/**
 * @template {{ textSource?: string, objectIndex?: number | null }} T
 * @param {T[]} items lines (`textSource: 'pdfium'`) in reading order, and frames anywhere among them
 * @returns {T[]}
 */
export function inPageOrder(items) {
  const isLine = item => item.textSource === 'pdfium';
  const at = item => (Number.isInteger(item.objectIndex) ? Number(item.objectIndex) : Infinity);
  const lines = items.filter(isLine);
  const frames = items.filter(item => !isLine(item));
  if (!lines.length || !frames.length) return items;
  const ordered = [...lines];
  for (const frame of frames.sort((left, right) => at(left) - at(right))) {
    const next = ordered.findIndex(item => at(item) !== Infinity && at(item) > at(frame));
    ordered.splice(next < 0 ? ordered.length : next, 0, frame);
  }
  return ordered;
}
