// @ts-check
import { alignRunEdit } from './positioned-run-layout.js';

// A native line that becomes a text frame (Bold on a word, Enter) keeps every letter where it stood. A writer sets a line
// letter by letter as it likes: justified, kerned, words apart by an offset and no space glyph at all. No pair of Tc and Tw
// says that, so the frame remembers the line itself: its text and where each letter began, in the Block as `keptLine`.
// The writers, the layout and the cold verifier take the advances of the letters that are still the line's from it.

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;
const MAX_LETTERS = 4000;
const isSpace = character => /^\s$/u.test(character);
const rounded = value => Math.round(value * 1000) / 1000;
const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * @typedef {{ text: string, along: number[], widths: number[], size: number, space: number, gap?: number, letter: number, bold?: boolean,
 *   italic?: boolean }} KeptLine
 *   `along`: where each letter begins, and behind the last one where the line ends; `widths`: the advances the line's own
 *   font has; `size`: the visible font size they belong to; `space`: how wide a typed space is; `gap`: how
 *   wide one is between the letters of the line, where its own gaps are wider; `letter`: the uniform letter
 *   spacing (Tc) typed letters take over. All in points before the horizontal scale of the frame.
 */

/**
 * The line of a positioned run (readPositionedTextRun), or null when its letters do not follow each other to the right.
 * @param {{ text: string, along: number[], widths: number[], fontSize: number, characterSpacing?: number } | null | undefined} run
 * @param {{ horizontalScale?: number, pageScale?: number, spaceWidth?: number, bold?: boolean, italic?: boolean }} [options]
 *   `pageScale`: from the units of the run to page points (text inside a Form); `spaceWidth`: the space of the line's font, 0
 *   when it has none
 * @returns {KeptLine | null}
 */
export function keptLineOf(run, { horizontalScale = 1, pageScale = 1, spaceWidth = 0, bold = false, italic = false } = {}) {
  const letters = Array.from(String(run?.text ?? ''));
  if (!run || !letters.length || letters.length > MAX_LETTERS || run.along?.length !== letters.length ||
      run.widths?.length !== letters.length || !(run.fontSize > 0) || !(horizontalScale > 0) || !(pageScale > 0) || RIGHT_TO_LEFT.test(run.text) || /[\r\n\t]/u.test(run.text)) return null;
  const local = value => rounded(value * pageScale / horizontalScale);
  const along = [...run.along, run.along[letters.length - 1] + run.widths[letters.length - 1]].map(value => local(value - run.along[0]));
  const size = rounded(run.fontSize * pageScale);
  const em = size / horizontalScale;
  const told = run.widths.map(local);
  // A file that places every letter itself can name wrong widths for its font, or none (issue7878.pdf: 12 pt for letters 7 pt
  // apart). Carried over as what the line added to them, the letters of another face were written over each other.
  const added = median(letters.flatMap((character, index) => (isSpace(character) || index + 1 === letters.length ? [] : [along[index + 1] - along[index] - told[index]])));
  const wrong = added !== null && (added < -0.15 * em || told.every(width => width === 0));
  const widths = wrong ? told.map((width, index) => (index + 1 === letters.length ? width : Math.max(0, rounded(along[index + 1] - along[index])))) : told;
  const letter = wrong ? 0 : local(Number(run.characterSpacing) || 0);
  const gaps = letters.flatMap((character, index) => {
    const gap = along[index + 1] - along[index];
    return isSpace(character) && index > 0 && index + 1 < letters.length && !isSpace(letters[index - 1]) && !isSpace(letters[index + 1]) &&
      gap > 0.05 * em && gap < em ? [gap] : [];
  });
  const own = local(spaceWidth) > 0.05 * em ? local(spaceWidth) + letter : 0;
  // The gaps of a justified or spaced line are stretched. What is typed into it has the same ones; a line added below it (Enter)
  // is not stretched and takes no more than a usual gap.
  const usual = gaps.length ? Number(median(gaps)) : own || 0.25 * em;
  const space = rounded(gaps.length ? Math.min(usual, Math.max(own, 0.35 * em)) : usual);
  const line = { text: run.text, along, widths, size, space, ...(rounded(usual) > space ? { gap: rounded(usual) } : {}), letter, ...(bold ? { bold } : {}), ...(italic ? { italic } : {}) };
  return validKeptLine(line) ? line : null;
}

/** Whether `line` can be laid out: a Block read from a file may hold anything. @param {any} line */
export function validKeptLine(line) {
  const count = typeof line?.text === 'string' ? Array.from(line.text).length : 0;
  return count > 0 && count <= MAX_LETTERS && Number.isFinite(line.size) && line.size > 0 &&
    Number.isFinite(line.space) && line.space > 0 && (line.gap === undefined || Number.isFinite(line.gap) && line.gap > 0 && line.gap < 1000) && Number.isFinite(line.letter) && Math.abs(line.letter) < 1000 &&
    Array.isArray(line.along) && line.along.length === count + 1 && Array.isArray(line.widths) && line.widths.length === count &&
    line.along.every(value => Number.isFinite(value) && Math.abs(value) < 1e6) &&
    line.widths.every(value => Number.isFinite(value) && value >= 0 && value < 1e5) &&
    // A letter may stand a little before the one it follows (an accent, a tight pair), but the line runs to the right.
    line.along.every((value, index) => index === 0 || value - line.along[index - 1] > -2 * line.size);
}

/**
 * What the letters of `text` advance by, given the line some of them come from, by UTF-16 offset in `text` and for the size
 * of the line.
 *
 * - A letter of the line in its style: exactly what it did (`exact`).
 * - One in another style (the word made bold): its new advance and what the line added to the old one (`extra`).
 * - A space, of the line or typed: its gap, whatever its style (`space`). In a line added below, a usual one.
 * - A typed letter: as its font has it, and the letter spacing of the line (`extra`).
 *
 * @param {KeptLine} line
 * @param {string} text
 * @returns {Map<number, { exact?: number, extra: number, space?: boolean, own?: number }>} `own`: the advance the line's font has
 */
export function keptAdvances(line, text) {
  const letters = Array.from(String(text ?? ''));
  const source = Array.from(line.text);
  /** @type {Map<number, { exact?: number, extra: number, space?: boolean, own?: number }>} */
  const byOffset = new Map();
  const offsets = [];
  let offset = 0;
  for (const letter of letters) { offsets.push(offset); offset += letter.length; }
  const operations = alignRunEdit(source, letters);
  // The lines of the text that hold letters of the line itself.
  const lineAt = [];
  for (let index = 0, number = 0; index < letters.length; index += 1) { lineAt.push(number); if (letters[index] === '\n') number += 1; }
  const kept = new Set(operations.flatMap(operation => (operation.kind === 'keep' && operation.target !== undefined && !isSpace(letters[operation.target]) ? [lineAt[operation.target]] : [])));
  for (const operation of operations) {
    if (operation.target === undefined) continue;
    const letter = letters[operation.target];
    const at = offsets[operation.target];
    if (operation.kind !== 'keep') {
      byOffset.set(at, letter === ' ' ? { exact: kept.has(lineAt[operation.target]) ? line.gap ?? line.space : line.space, extra: 0, space: true } : { extra: line.letter });
      continue;
    }
    const index = Number(operation.source);
    const advance = line.along[index + 1] - line.along[index];
    // The line ends with this letter: what is typed behind it follows it like its other letters.
    const last = index + 1 === source.length;
    byOffset.set(at, { exact: advance + (last ? line.letter : 0), extra: advance + (last ? line.letter : 0) - line.widths[index],
      own: line.widths[index], ...(isSpace(letter) ? { space: true } : {}) });
  }
  return byOffset;
}

// How far the letters of two faces are apart, on average, as a share of their width. Faces made for each other (Arial and
// Liberation Sans) have none; the next are at 5 % (Calibri and Source Sans). Letters of a face apart would stand unevenly on the
// places of the line's own: there each word begins and ends where it did, its letters evenly apart. A face that sets the
// line this much longer or shorter (Arial and Times: 9 %) is another one, chosen for its looks: it has its own widths.
const SAME_WIDTHS = 0.03;
const OTHER_FACE = 0.075;

/**
 * How much each letter of a set line moves on beyond its own advance so that the letters of the kept line stand where they
 * stood. `glyphs` in visual order, each { cluster, advance, fontSize, sameStyle }: `sameStyle` tells the style of the line
 * (weight and slant) from that of a word made bold.
 *
 * @param {KeptLine} line
 * @param {ReturnType<typeof keptAdvances>} advances
 * @param {{ cluster: number, advance: number, fontSize: number, sameStyle: boolean }[]} glyphs
 * @param {string} text the text of the set line @param {number} start its offset in the whole text
 * @returns {number[]} one per glyph
 */
export function keptIncrements(line, advances, glyphs, text, start = 0) {
  const clusters = [...new Set(glyphs.map(glyph => glyph.cluster))].sort((left, right) => left - right);
  const groups = clusters.map((cluster, index) => {
    const own = glyphs.flatMap((glyph, at) => (glyph.cluster === cluster ? [at] : []));
    const entries = [];
    for (let offset = cluster; offset < (clusters[index + 1] ?? text.length);) {
      entries.push(advances.get(start + offset) || { extra: 0 });
      offset += String.fromCodePoint(text.codePointAt(offset) || 0).length;
    }
    const first = glyphs[own[0]];
    return { own, entries, advance: own.reduce((sum, at) => sum + glyphs[at].advance, 0), ratio: (first.fontSize || line.size) / line.size, sameStyle: first.sameStyle };
  });
  let off = 0;
  let sum = 0;
  let all = 0;
  for (const { entries, advance, ratio, sameStyle } of groups) {
    if (!sameStyle || !entries.length || entries.some(entry => entry.own === undefined || entry.space)) continue;
    const own = entries.reduce((sum, entry) => sum + Number(entry.own), 0) * ratio;
    off += Math.abs(advance - own);
    sum += advance - own;
    all += own;
  }
  const sameWidths = !(all > 0) || off / all <= SAME_WIDTHS;
  const byWord = !sameWidths && Math.abs(sum / all) <= OTHER_FACE;
  const increments = glyphs.map(() => 0);
  for (const { own, entries, advance, ratio, sameStyle } of groups) {
    const exact = entries.length > 0 && entries.every(entry => entry.exact !== undefined && (entry.space || (sameStyle && sameWidths)));
    increments[own[own.length - 1]] = exact
      ? entries.reduce((sum, entry) => sum + Number(entry.exact), 0) * ratio - advance
      : entries.reduce((sum, entry) => sum + entry.extra, 0) * ratio;
  }
  for (let from = 0; byWord && from < groups.length;) {
    const inWord = group => group && group.sameStyle && group.entries.length > 0 && group.entries.every(entry => entry.own !== undefined && !entry.space);
    let to = from;
    while (inWord(groups[to])) to += 1;
    const word = groups.slice(from, to);
    const missing = word.reduce((sum, { entries, advance, ratio }) => sum + entries.reduce((own, entry) => own + Number(entry.exact), 0) * ratio - advance, 0);
    for (const { own } of word) increments[own[own.length - 1]] = missing / word.length;
    from = to + 1;
  }
  return increments;
}
