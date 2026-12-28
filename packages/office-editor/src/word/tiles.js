/**
 * The page image cache of the Word view.
 *
 * A tile is one page drawn at one scale (zoom x devicePixelRatio) and one paper colour, kept on its own canvas. The page
 * on screen shows its canvas; an edit that stays inside a few lines paints only that band onto the canvas (paintBand),
 * a zoom level seen before comes back from the cache without a render. `rev` is the document revision the picture shows;
 * `exact` is false after a band repaint (a later full render settles anything the band could not know about).
 * The cache is bounded by pixels, the least recently used tiles go first (never the ones asked to be kept).
 */
export class TileStore {
  constructor({ budget = 96e6, onPaint } = {}) {
    this.budget = budget;
    this.onPaint = onPaint;
    this.tiles = new Map();
    this.clock = 0;
  }

  static keyOf(page, scale, dark) {
    return `${page}|${scale.toFixed(3)}|${dark ? 1 : 0}`;
  }

  get(page, scale, dark) {
    const tile = this.tiles.get(TileStore.keyOf(page, scale, dark));
    if (tile) tile.used = ++this.clock;
    return tile || null;
  }

  /** Any picture of the page (the newest), to show stretched while the right one is being drawn. */
  best(page) {
    let found = null;
    for (const tile of this.tiles.values()) {
      if (tile.page === page && (!found || tile.rev > found.rev || (tile.rev === found.rev && tile.used > found.used))) found = tile;
    }
    return found;
  }

  /** Paints a full render. Returns the tile. */
  paintFull(page, scale, dark, bitmap, w, h, rev) {
    const key = TileStore.keyOf(page, scale, dark);
    let tile = this.tiles.get(key);
    if (!tile) {
      tile = { key, page, scale, dark, canvas: document.createElement('canvas'), rev, exact: true, used: 0, w, h };
      tile.canvas.className = 'oo-office-page-canvas';
      tile.canvas.dataset.ready = 'true';
      this.tiles.set(key, tile);
    }
    if (tile.canvas.width !== w) tile.canvas.width = w;
    if (tile.canvas.height !== h) tile.canvas.height = h;
    tile.canvas.getContext('2d').drawImage(bitmap, 0, 0);
    Object.assign(tile, { rev, exact: true, w, h, used: ++this.clock });
    this.painted();
    return tile;
  }

  /** Paints a band (a few pixel rows from `py`) onto an existing tile. */
  paintBand(tile, bitmap, py, rev) {
    tile.canvas.getContext('2d').drawImage(bitmap, 0, py);
    Object.assign(tile, { rev, exact: false, used: ++this.clock });
    this.painted();
  }

  painted() {
    if (typeof window !== 'undefined' && window.__fernworkOffice) window.__fernworkOffice.paintCount += 1;
    this.onPaint?.();
  }

  /** The document changed in a way no band can follow: every picture is out of date (still shown until replaced). */
  invalidate() {
    for (const tile of this.tiles.values()) { tile.rev = -1; tile.exact = false; }
  }

  /** The layout did not move: the pictures of the other pages are as current as the document. */
  carry(rev) {
    for (const tile of this.tiles.values()) if (tile.rev >= 0) tile.rev = rev;
  }

  /** Drops tiles that are not near `keep` (page numbers) until the pixel budget holds; `protect` tiles stay. */
  trim(keep, protect = new Set()) {
    let total = 0;
    for (const tile of this.tiles.values()) total += tile.w * tile.h;
    if (total <= this.budget) return;
    const order = [...this.tiles.values()].sort((a, b) => a.used - b.used);
    for (const tile of order) {
      if (total <= this.budget) break;
      if (protect.has(tile.key) || keep.has(tile.page)) continue;
      total -= tile.w * tile.h;
      this.tiles.delete(tile.key);
    }
  }

  /** Forget everything (a new document). */
  clear() {
    this.tiles.clear();
  }
}
