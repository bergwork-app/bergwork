// @ts-check
// Caret stops of a line PDFium drew as a preview (route `substitute`): one per text offset. PDFium reads the characters
// back from the page; they are not one to one what was typed. A neighbouring row stands in the same box, PDFium makes up
// spaces between objects and leaves the ones at the end of a line out. Counting them gave no caret at all when the
// numbers differed (interne Notiz caret-missing-substitute-font); here the typed text is matched against them.

const SPACE = /\s/u;
const same = (left, right) => left === right || (SPACE.test(left) && SPACE.test(right)) ||
  left.normalize('NFKC') === right.normalize('NFKC');

/**
 * @param {string} text the typed line
 * @param {Array<{ character: string, x: number, y: number, right?: number, advance?: number }>} glyphs what PDFium drew, in its order, without
 *   what belongs to other objects; a character PDFium cannot name is ''
 * @param {number} fontSize points, for the width of a space PDFium left out
 * @param {{ x: number, y: number }} [along] the direction of the line on the page, one long; a glyph then says its `advance`
 * @returns {Array<{ x: number, y: number }> | null} text length + 1 points, or null when the line is not all there
 */
export function previewCaretStops(text, glyphs, fontSize, along = { x: 1, y: 0 }) {
  const typed = Array.from(text);
  if (!glyphs.length) return null;
  const placed = [];
  let next = 0;
  for (const character of typed) {
    const glyph = glyphs[next];
    if (glyph && (glyph.character === '' || same(character, glyph.character))) {
      placed.push(glyph);
      next += 1;
    } else if (SPACE.test(character)) placed.push(null); // not drawn, so not read back: placed below
    else return null;
  }
  if (next !== glyphs.length) return null;
  const width = Math.max(0.01, Number(fontSize) || 0) * 0.25;
  const stops = [];
  let at = { x: glyphs[0].x, y: glyphs[0].y };
  for (let index = 0; index < placed.length; index += 1) {
    const glyph = placed[index];
    if (glyph) {
      stops.push({ x: glyph.x, y: glyph.y });
      const advance = Math.max(0, glyph.advance ?? (glyph.right ?? glyph.x) - glyph.x);
      at = { x: glyph.x + along.x * advance, y: glyph.y + along.y * advance };
      continue;
    }
    // A run of left-out spaces shares the gap to the next glyph; at the end of the line each has a space's width.
    let end = index;
    while (end < placed.length && !placed[end]) end += 1;
    const following = placed[end];
    const step = following ? Math.max(0, (following.x - at.x) * along.x + (following.y - at.y) * along.y) / (end - index) : width;
    stops.push({ ...at });
    at = { x: at.x + along.x * step, y: at.y + along.y * step };
  }
  stops.push(at);
  return stops;
}
