// @ts-check
// Whether the page is fitted to the width of the page area, so that it can be fitted again when that width changes
// (turning the phone, a panel beside the page). phone-turn-sometimes-keeps-old-zoom.
//
// "Fitted" was the zoom compared with the fit for the width of this moment, on every change of the document. A change that
// landed after the phone had turned and before the resize was handled (the page being read right after it opened) compared
// the upright zoom with the sideways width: not fitted, and the page kept its old size at the left edge for good. The zoom is
// now judged only while the page area has the width the view was laid out for; a turn in between leaves the answer as it was.

const CLOSE = 0.01;
const SAME_WIDTH = 2;

export function createWidthFit() {
  let width = 0;
  let fitted = false;
  /** The zoom a refit goes to; it still counts as fitted when the phone has turned again before the refit landed. */
  let aim = /** @type {number | null} */ (null);
  return {
    get fitted() { return fitted; },
    /** The view is laid out for this width from here on. */
    laidOut(/** @type {number} */ next) { width = next; },
    /** @param {{ zoom: number, fit: number, width: number }} now the zoom, the fit and the width of the page area */
    judge(now) {
      const fits = Math.abs(now.zoom - now.fit) < CLOSE;
      if (aim != null && Math.abs(now.zoom - aim) < CLOSE) {
        fitted = true;
        if (fits) aim = null;
        return;
      }
      if (width && Math.abs(now.width - width) >= SAME_WIDTH) return;
      aim = null;
      fitted = fits;
    },
    refit(/** @type {number} */ zoom) { aim = zoom; fitted = true; },
  };
}
