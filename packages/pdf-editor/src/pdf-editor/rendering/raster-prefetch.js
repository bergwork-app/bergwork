// @ts-check

/**
 * Rasters asked for before the view that shows them exists (XC-5): while a zoom gesture runs, the page stack is only
 * scaled by a CSS transform and React lays the pages out at the new zoom once the gesture settles. The tiles of the
 * gesture's final scale render meanwhile; a tile that mounts while its raster is still being drawn joins that render
 * instead of asking the workers a second time.
 */
export class RasterPrefetches {
  /** @type {Map<string, Promise<any>>} */
  #jobs = new Map();

  /**
   * @param {string} key serialized raster key
   * @param {Promise<any>} job
   */
  track(key, job) {
    this.#jobs.set(key, job);
    const forget = () => { if (this.#jobs.get(key) === job) this.#jobs.delete(key); };
    job.then(forget, forget);
    return job;
  }

  /**
   * The raster being drawn for `key`, or null.
   * @param {string} key
   */
  pending(key) {
    return this.#jobs.get(key) || null;
  }

  get size() {
    return this.#jobs.size;
  }
}

/**
 * The part of a page that the viewport shows, in page units, from the page's client rectangle. During a zoom gesture
 * that rectangle includes the stack's transform, so it already is where the settled layout puts the page.
 * @param {{ left: number, top: number, right: number, bottom: number }} viewportRect
 * @param {{ left: number, top: number, width: number, height: number }} pageRect
 * @param {{ width: number, height: number }} pageSize page units (the page's size at zoom 1)
 * @returns {{ x: number, y: number, w: number, h: number, zoom: number } | null}
 */
export function pageViewInViewport(viewportRect, pageRect, pageSize) {
  if (!(pageRect.width > 0) || !(pageRect.height > 0) || !(pageSize.width > 0) || !(pageSize.height > 0)) return null;
  const zoom = pageRect.width / pageSize.width;
  const left = Math.max(viewportRect.left, pageRect.left);
  const top = Math.max(viewportRect.top, pageRect.top);
  const right = Math.min(viewportRect.right, pageRect.left + pageRect.width);
  const bottom = Math.min(viewportRect.bottom, pageRect.top + pageRect.height);
  if (right <= left || bottom <= top) return null;
  return {
    x: (left - pageRect.left) / zoom,
    y: (top - pageRect.top) / zoom,
    w: (right - left) / zoom,
    h: (bottom - top) / zoom,
    zoom,
  };
}

