// A highlight whose lines overlap, drawn as one area. PDFium fills each line of a mark on its own; the mark multiplies with what lies
// under it, so where two lines overlap it came out twice as strong: a light green mark of another program turned into a strong one, also
// on lines nobody had touched, once one line of its text was changed (interne Notiz overlapping-highlight-gets-stronger).

import { appearanceFragmentPdf } from './pdf-syntax.js';
import { pdfNumber } from '../model/pdf-number.js';

const NEAR = 0.01;
const PAINT = { 1: 'g', 3: 'rg', 4: 'k' };

/** The lines of /QuadPoints as upright boxes; null when one of them is turned. Empty ones (a line taken out) are left out. */
export function uprightQuads(values = []) {
  const boxes = [];
  for (let at = 0; at + 7 < values.length; at += 8) {
    const xs = [0, 2, 4, 6].map(step => values[at + step]);
    const ys = [1, 3, 5, 7].map(step => values[at + step]);
    const box = { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
    if (!(box.right - box.left > NEAR && box.top - box.bottom > NEAR)) continue;
    if (!xs.every(x => x - box.left < NEAR || box.right - x < NEAR) || !ys.every(y => y - box.bottom < NEAR || box.top - y < NEAR)) return null;
    boxes.push(box);
  }
  return boxes;
}

export function quadsOverlap(boxes) {
  const sorted = [...boxes].sort((a, b) => a.bottom - b.bottom);
  for (let at = 0; at < sorted.length; at += 1) {
    for (let next = at + 1; next < sorted.length && sorted[next].bottom < sorted[at].top - NEAR; next += 1) {
      if (Math.min(sorted[at].right, sorted[next].right) - Math.max(sorted[at].left, sorted[next].left) > NEAR) return true;
    }
  }
  return false;
}

/**
 * @param {object} mark
 * @param {number[]} mark.quadPoints @param {number[]} mark.color its /C @param {number} mark.opacity
 * @param {string} mark.blendMode @param {number[]} mark.rect its /Rect
 * @returns {Uint8Array | null} a one-page PDF with the picture; null: PDFium's own one is right (no overlap, turned lines, no colour)
 */
export function overlappingHighlightPicture({ quadPoints, color, opacity = 1, blendMode = 'Multiply', rect }) {
  const boxes = uprightQuads(quadPoints);
  const paint = PAINT[color?.length];
  if (!boxes || !paint || !quadsOverlap(boxes)) return null;
  // All in one direction and one `f` (nonzero winding): what several lines cover is filled once.
  const path = boxes.map(({ left, right, bottom, top }) =>
    `${pdfNumber(left)} ${pdfNumber(bottom)} m ${pdfNumber(right)} ${pdfNumber(bottom)} l ${pdfNumber(right)} ${pdfNumber(top)} l ${pdfNumber(left)} ${pdfNumber(top)} l h`);
  const alpha = pdfNumber(opacity);
  return appearanceFragmentPdf({
    rect,
    content: `/GS gs ${color.map(pdfNumber).join(' ')} ${paint}\n${path.join('\n')}\nf`,
    resources: `<< /ExtGState << /GS << /Type /ExtGState /AIS false /BM /${blendMode} /CA ${alpha} /ca ${alpha} >> >> >>`,
  });
}
