// Geometry index of a page's objects (audit K3 "DOM per object", interne Notiz parity-shortcuts).
// A dense plan has tens of thousands of objects; a DOM node with listeners for each one cost the main thread seconds
// whenever the page re-rendered, mounted (switching to Select, zooming) or took a commit. Like PDF-XChange, Acrobat,
// Figma and tldraw, the page finds the objects near the pointer in a spatial index and gives only those (plus the
// selected and edited ones) a DOM node; the one hit rule in selection-stack.js reads them as before.
// Report: interne Notiz main-thread-overlay.

const GRID_CELLS = 128;
// An object whose box spans more cells than this (a frame, a hatching over the whole plan) is checked on every query
// instead of being entered in hundreds of cells.
const LARGE_ITEM_CELLS = 256;

const number = value => (Number.isFinite(Number(value)) ? Number(value) : 0);

/**
 * Builds a uniform grid over `items` (any objects; `rectOf(item)` gives `{x, y, w, h}` in page units). The query keeps
 * the input order (the page's paint order), so callers see the same order as a full list would have.
 */
export function createObjectHitIndex(items = [], { rectOf = item => item?.bbox, width = 0, height = 0 } = {}) {
  const rects = [];
  let maxX = number(width);
  let maxY = number(height);
  for (const item of items) {
    const rect = rectOf(item) || {};
    const x = number(rect.x);
    const y = number(rect.y);
    const w = Math.max(0, number(rect.w));
    const h = Math.max(0, number(rect.h));
    rects.push(x, y, x + w, y + h);
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  }
  const cell = Math.max(1, Math.max(maxX, maxY) / GRID_CELLS);
  const cols = Math.max(1, Math.ceil(maxX / cell) + 1);
  const rows = Math.max(1, Math.ceil(maxY / cell) + 1);
  const cells = new Map();
  const large = [];
  const clampCol = value => Math.max(0, Math.min(cols - 1, Math.floor(value / cell)));
  const clampRow = value => Math.max(0, Math.min(rows - 1, Math.floor(value / cell)));
  for (let index = 0; index < items.length; index += 1) {
    const at = index * 4;
    const c0 = clampCol(rects[at]);
    const c1 = clampCol(rects[at + 2]);
    const r0 = clampRow(rects[at + 1]);
    const r1 = clampRow(rects[at + 3]);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > LARGE_ITEM_CELLS) {
      large.push(index);
      continue;
    }
    for (let row = r0; row <= r1; row += 1) {
      for (let col = c0; col <= c1; col += 1) {
        const key = row * cols + col;
        const list = cells.get(key);
        if (list) list.push(index);
        else cells.set(key, [index]);
      }
    }
  }
  const seen = new Uint32Array(items.length);
  let stamp = 0;

  /** Indices of the items whose box, grown by `radius`, contains the page point; in input order. */
  function indicesAt(x, y, radius = 0) {
    const px = number(x);
    const py = number(y);
    const r = Math.max(0, number(radius));
    stamp += 1;
    if (stamp === 0xffffffff) { seen.fill(0); stamp = 1; }
    const hits = [];
    const test = index => {
      if (seen[index] === stamp) return;
      seen[index] = stamp;
      const at = index * 4;
      if (px >= rects[at] - r && px <= rects[at + 2] + r && py >= rects[at + 1] - r && py <= rects[at + 3] + r) {
        hits.push(index);
      }
    };
    for (let row = clampRow(py - r); row <= clampRow(py + r); row += 1) {
      for (let col = clampCol(px - r); col <= clampCol(px + r); col += 1) {
        const list = cells.get(row * cols + col);
        if (list) for (const index of list) test(index);
      }
    }
    for (const index of large) test(index);
    return hits.sort((left, right) => left - right);
  }

  return {
    size: items.length,
    indicesAt,
    /** The items near a page point (see indicesAt). */
    at(x, y, radius = 0) {
      return indicesAt(x, y, radius).map(index => items[index]);
    },
  };
}
