// @ts-check
// Enter gave a line another one, and it stood on the text below. A PDF has no paragraphs: what stands right below in the same column moves
// down by the new line, up to the first gap that takes it. Nothing is wrapped anew. Where something stands in the way that does not
// go along (a table, a picture, a line, a field, a mark, the foot of the page), nothing moves and the user is told.
//
// Boxes are measured along the line: left and right in its direction, top and bottom down the page as the user reads it.

/** @typedef {{ left: number, right: number, top: number, bottom: number }} Box */

/**
 * @param {object} input
 * @param {Box} input.line the changed line, or frame, as it was
 * @param {number} input.right how far the new lines reach
 * @param {number} input.step the height of what is new
 * @param {number} input.size its font size
 * @param {Array<Box & { id: number }>} input.texts the other texts of the page
 * @param {Box[]} input.others pictures, drawn lines, fields, links, marks, comments
 * @param {{ top: number, bottom: number }} input.page
 * @returns {{ moves: number[], blocked: boolean }}
 */
export function roomBelow({ line, right, step, size, texts, others, page }) {
  const none = { moves: [], blocked: false }, refused = { moves: [], blocked: true };
  if (!(step > 0) || !(size > 0)) return none;
  const rows = textRows(texts.filter(text => text.bottom > line.bottom + size * 0.2), size);
  const column = { left: line.left, right: Math.max(line.right, right) };
  const moved = [];
  let bottom = line.bottom;
  for (const row of rows) {
    if (row.right <= column.left + 0.5 || row.left >= column.right - 0.5) continue;
    // Room for the new line above this row: a fifth of a letter may touch, as the lines of a text do.
    if (row.top - bottom >= step - size * 0.2) break;
    moved.push(row);
    column.left = Math.min(column.left, row.left);
    column.right = Math.max(column.right, row.right);
    bottom = Math.max(bottom, row.bottom);
  }
  const height = page.bottom - page.top;
  if (moved.length) {
    // Text beside a row that would move, left or right of the column: a table, or another column. Never half of it.
    const beside = rows.some(row => !moved.includes(row) && moved.some(other =>
      Math.min(row.bottom, other.bottom) - Math.max(row.top, other.top) > 0.3 * Math.min(row.bottom - row.top, other.bottom - other.top)));
    const foot = moved.some(row => row.top > page.top + height * 0.9) || bottom + step > page.top + height * 0.95;
    if (beside || foot) return refused;
  }
  const area = { left: column.left, right: column.right, top: line.bottom + size * 0.1, bottom: bottom + step - size * 0.2 };
  const inTheWay = others.some(other => {
    if (other.right <= area.left + 0.5 || other.left >= area.right - 0.5 || other.bottom <= area.top || other.top >= area.bottom) return false;
    // The ground of the page or a box around all of it stays where it is and still holds the text.
    return !(other.left <= area.left + 1 && other.right >= area.right - 1 && other.top <= area.top + 0.5 && other.bottom >= area.bottom - 0.5);
  });
  if (inTheWay) return refused;
  return { moves: moved.flatMap(row => row.ids), blocked: false };
}

/** Texts on one height that follow each other closely, from the top: the pieces of a line are one row, the cells of a table are not. */
function textRows(texts, size) {
  const rows = [];
  for (const text of [...texts].sort((a, b) => a.left - b.left)) {
    const row = rows.find(item => Math.min(item.bottom, text.bottom) - Math.max(item.top, text.top) > 0.5 * Math.min(item.bottom - item.top, text.bottom - text.top) &&
      text.left - item.right < Math.max(size, text.bottom - text.top) * 1.5);
    if (!row) { rows.push({ ids: [text.id], left: text.left, right: text.right, top: text.top, bottom: text.bottom }); continue; }
    row.ids.push(text.id);
    row.right = Math.max(row.right, text.right);
    row.top = Math.min(row.top, text.top);
    row.bottom = Math.max(row.bottom, text.bottom);
  }
  return rows.sort((a, b) => a.top - b.top);
}
