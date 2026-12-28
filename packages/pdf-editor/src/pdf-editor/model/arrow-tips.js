// The tips Fernwork offers for a line, and the /LE numbers PDFium knows (None, Square, Circle, Diamond, OpenArrow,
// ClosedArrow, Butt, ROpenArrow, RClosedArrow, Slash). An end of another program that Fernwork does not offer shows as
// the closest tip and keeps its own /LE until another tip is chosen.
const TIP_OF_ENDING = ['none', 'circle', 'circle', 'circle', 'open', 'filled', 'none', 'open', 'filled', 'none'];
const ENDING_OF_TIP = { none: 0, circle: 2, open: 4, filled: 5 };

export function arrowTipOfLineEnding(ending) {
  return TIP_OF_ENDING[ending] || 'none';
}

/** [start, end] for PDFium: the file's own endings where the tip is still theirs. */
export function lineEndingsForTips(startTip, endTip, fileEndings = null) {
  return [startTip, endTip].map((tip, index) => {
    const own = fileEndings?.[index];
    return Number.isInteger(own) && TIP_OF_ENDING[own] === tip ? own : ENDING_OF_TIP[tip] ?? ENDING_OF_TIP.filled;
  });
}

// How far PDFium paints each ending beyond the end of its line, in stroke widths, at any angle (measured, see
// foreign-shape-frame.test.mjs). A frame that ends before cuts it off: the frame is the picture's box as well.
const REACH = { None: 0.5, Square: 5, Circle: 3, Diamond: 4, OpenArrow: 5.5, ClosedArrow: 5.5, Butt: 3, ROpenArrow: 9, RClosedArrow: 10, Slash: 9 };
const NAMES = Object.keys(REACH);

/** The reach of the farther of two endings (PDFium's numbers or the names of /LE), in stroke widths. */
export function lineEndingsReach(endings) {
  return Math.max(REACH.None, ...(Array.isArray(endings) ? endings : []).map(ending => REACH[typeof ending === 'number' ? NAMES[ending] : ending] || 0));
}
