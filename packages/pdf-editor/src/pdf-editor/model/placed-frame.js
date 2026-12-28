// Where a new object goes on the page: an image placed with Insert › Image, pasted or dropped lands centred on the
// point, but always whole on the page (PDF-XChange and Acrobat keep a placed image on the page), with room for its
// resize handles inside the page surface, which clips everything beyond the sheet.

/**
 * The frame `{x, y, w, h}` (page units, origin top left) for an object of size `w × h` centred on `at`, moved and if
 * need be shrunk (proportions kept) so it lies whole on a `pageWidth × pageHeight` page, `inset` away from every edge.
 * The inset gives way on a page too small for it; the frame never leaves the page.
 */
export function placedFrameOnPage({ at, w, h, pageWidth, pageHeight, inset = 0 }) {
  const width = Math.max(1, Number(w) || 1);
  const height = Math.max(1, Number(h) || 1);
  const pw = Math.max(1, Number(pageWidth) || 1);
  const ph = Math.max(1, Number(pageHeight) || 1);
  const room = Math.max(0, Math.min(Number(inset) || 0, pw / 4, ph / 4));
  const fit = Math.min(1, (pw - 2 * room) / width, (ph - 2 * room) / height);
  const fw = width * fit;
  const fh = height * fit;
  const cx = Number(at?.x) || 0;
  const cy = Number(at?.y) || 0;
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  return {
    x: clamp(cx - fw / 2, room, pw - room - fw),
    y: clamp(cy - fh / 2, room, ph - room - fh),
    w: fw,
    h: fh,
  };
}

/**
 * Where a text box clicked with the Text tool starts `{x, y}` (its top left corner, page units): at the click, but moved
 * left (or up) so its first `width` of text and its first line of height `h` lie on the page, `inset` inside the edges.
 * An auto-width box grows to the right with its text and wraps at the page edge; clicked close to the right edge it
 * used to start a box narrower than a word that hung over the edge, its right handles clipped.
 */
export function textBoxStartOnPage({ at, width, h, pageWidth, pageHeight, inset = 0 }) {
  const pw = Math.max(1, Number(pageWidth) || 1);
  const ph = Math.max(1, Number(pageHeight) || 1);
  const room = Math.max(0, Math.min(Number(inset) || 0, pw / 4, ph / 4));
  const fw = Math.min(Math.max(1, Number(width) || 1), pw - 2 * room);
  const fh = Math.min(Math.max(1, Number(h) || 1), ph - 2 * room);
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  return { x: clamp(Number(at?.x) || 0, room, pw - room - fw), y: clamp(Number(at?.y) || 0, room, ph - room - fh) };
}

/**
 * Where a drawn shape, line or arrow ends `{x, y}` (page units): at the pointer, but on the page, `inset` inside its
 * edges (Acrobat stops a drawn shape at the page edge; a placed image and a new text box already stay on the page).
 * Drawn past the edge, a rectangle or an arrow used to hang over it: its far grips were pulled in to the edge, away
 * from their corners, and the page cut the arrowhead off. Moving an object past the edge stays free (2026-10-30).
 */
export function drawnEndOnPage({ end, pageWidth, pageHeight, inset = 0 }) {
  const pw = Math.max(1, Number(pageWidth) || 1);
  const ph = Math.max(1, Number(pageHeight) || 1);
  const room = Math.max(0, Math.min(Number(inset) || 0, pw / 4, ph / 4));
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  return { x: clamp(Number(end?.x) || 0, room, pw - room), y: clamp(Number(end?.y) || 0, room, ph - room) };
}
