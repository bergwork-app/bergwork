// @ts-check
//
// Lines, marks and frames that belong to a line of text follow it when the text changes: an underline grows with the
// word above it and moves with the words behind it. This module says what belongs to a line and where it goes; it
// changes nothing itself. The worker's preview and its commit both take their answer from here.
//
// Coordinates are those of positioned-run-layout.js: `along` the baseline from the first glyph's origin, `across`
// perpendicular to it (up is positive), in page points. Letters come from the line's own layout, so a column behind a
// wide gap that stays in place keeps its underline in place too.
//
// Taking a line that is no underline does more harm than leaving one behind: in doubt a drawn path stays.

import { POSITIONED_RUN_WIDE_GAP_EM, alignRunEdit } from './positioned-run-layout.js';

// A drawn line ends where letters end, give or take a space (em).
const PATH_END_TOLERANCE_EM = 0.35;
// Pieces of one underline (Word draws one per run of text) touch each other (em).
const PIECE_GAP_EM = 0.06;
// An italic word leans over the letter behind it: a part may begin a little before the one before it ends (em).
const PART_OVERLAP_EM = 0.3;
// Between parts that go behind the new text (em).
const PART_GAP_EM = 0.1;

/**
 * Which letters of the new text take the place of which old ones, as a text program does it: a kept letter is itself,
 * typed text continues the first letter it replaces, else the letter before it, else the one behind it.
 *
 * @param {string} oldText
 * @param {string} newText
 * @returns {number[]} index in the old text per character of the new text (-1 when the old text was empty)
 */
export function inheritedCharacters(oldText, newText) {
  const source = Array.from(String(oldText ?? ''));
  const target = Array.from(String(newText ?? ''));
  const operations = alignRunEdit(source, target);
  const inherited = new Array(target.length).fill(-1);
  let previous = -1;
  for (let index = 0; index < operations.length;) {
    const operation = operations[index];
    if (operation.kind === 'keep') {
      inherited[operation.target] = operation.source;
      previous = operation.source;
      index += 1;
      continue;
    }
    let removed = -1;
    const inserted = [];
    while (index < operations.length && operations[index].kind !== 'keep') {
      if (operations[index].kind === 'remove') removed = removed < 0 ? operations[index].source : removed;
      else inserted.push(operations[index].target);
      index += 1;
    }
    const next = operations[index]?.source ?? -1;
    const from = removed >= 0 ? removed : previous >= 0 ? previous : next;
    for (const at of inserted) inherited[at] = from;
  }
  return inherited;
}

/**
 * The letters of a line before and after a change.
 *
 * @param {{ text: string, along: number[], widths: number[], fontSize: number }} run the line as it is in the file
 * @param {{ text: string, along: number[], advances: number[] }} layout layoutPositionedRun of the new text
 */
export function lineChange(run, layout) {
  const inherited = inheritedCharacters(run.text, layout.text);
  return {
    fontSize: Math.abs(Number(run.fontSize) || 0),
    characters: Array.from(run.text),
    before: run.along.map((along, index) => ({ start: along, end: along + run.widths[index] })),
    after: layout.along.map((along, index) => ({ start: along, end: along + layout.advances[index] })),
    blank: Array.from(layout.text, character => !/\S/u.test(character)),
    typed: Array.from(layout.text),
    inherited,
  };
}

// First and last letter whose middle lies in the span; null when there is none.
function lettersIn(change, start, end) {
  let first = -1;
  let last = -1;
  change.before.forEach((letter, index) => {
    const middle = (letter.start + letter.end) / 2;
    if (middle < start || middle > end) return;
    if (first < 0) first = index;
    last = index;
  });
  return first < 0 ? null : { first, last };
}

/**
 * Where a span over the line goes: `{ start, end }`, `{ removed: true }` when none of its text is left, null when it
 * covers no letter. What it reaches beyond its letters stays; an end beyond the whole line does not move, there it
 * belongs to something else.
 */
export function mapLineSpan(change, start, end) {
  const letters = lettersIn(change, start, end);
  if (!letters) return null;
  const { first, last } = letters;
  let from = -1;
  let to = -1;
  change.inherited.forEach((source, index) => {
    if (source < first || source > last) return;
    if (from < 0) from = index;
    to = index;
  });
  if (from < 0) return { removed: true };
  const slack = PATH_END_TOLERANCE_EM * change.fontSize;
  const before = change.before;
  const startsOutside = first === 0 && start < before[0].start - slack;
  const endsOutside = last === before.length - 1 && end > before[last].end + slack;
  const newStart = change.after[from].start + (start - before[first].start);
  const newEnd = change.after[to].end + (end - before[last].end);
  return {
    start: startsOutside ? Math.min(start, newStart) : newStart,
    end: endsOutside ? Math.max(end, change.after[to].end) : newEnd,
  };
}

const height = box => box.top - box.bottom;

// What a flat box is to a line of this size, by its place at the baseline: '' when it is nothing of the text.
function decorationKind(box, fontSize) {
  const middle = (box.top + box.bottom) / 2;
  if (height(box) <= Math.max(0.8, fontSize * 0.14)) {
    if (middle <= fontSize * 0.03 && middle >= -fontSize * 0.32) return 'underline';
    if (middle >= fontSize * 0.16 && middle <= fontSize * 0.45) return 'strikeout';
    return '';
  }
  const covers = box.bottom <= fontSize * 0.06 && box.top >= fontSize * 0.62;
  return covers && box.bottom >= -fontSize * 0.6 && box.top <= fontSize * 1.35 ? 'marker' : '';
}

/**
 * The drawn paths that underline, strike or mark letters of this line, with their new spans.
 *
 * @param {ReturnType<typeof lineChange>} change
 * @param {{ id: any, start: number, end: number, bottom: number, top: number, filled?: boolean, behind?: boolean }[]} paths
 *   straight boxes and lines near the text, `behind` when painted before it
 * @returns {{ id: any, kind: string, start?: number, end?: number, removed?: boolean }[]}
 */
export function followingPaths(change, paths) {
  const em = change.fontSize;
  if (!(em > 0) || !change.before.length) return [];
  const near = PATH_END_TOLERANCE_EM * em;
  const touch = Math.max(0.3, PIECE_GAP_EM * em);
  const flat = paths.map(path => ({ ...path, kind: decorationKind(path, em) }));
  // Something that stands on the end of a line makes it part of a table or a frame.
  const uprights = paths.filter(path => path.end - path.start <= Math.max(2.5, em * 0.25) && height(path) > em * 0.5);
  const candidates = flat.filter(path => path.kind && (path.kind !== 'marker' || (path.filled && path.behind)))
    .sort((left, right) => left.start - right.start);
  const taken = new Set();
  const result = [];
  for (const path of candidates) {
    if (taken.has(path)) continue;
    // Pieces drawn one behind the other are one line, and as one line they have to fit the text.
    const chain = [path];
    taken.add(path);
    for (const next of candidates) {
      const end = chain.at(-1).end;
      if (taken.has(next) || next.kind !== path.kind || next.start < end - touch || next.start > end + touch ||
          Math.abs(next.bottom - path.bottom) > touch || Math.abs(next.top - path.top) > touch) continue;
      chain.push(next);
      taken.add(next);
    }
    const start = chain[0].start;
    const end = chain.at(-1).end;
    const letters = lettersIn(change, start, end);
    if (!letters || !change.characters.slice(letters.first, letters.last + 1).some(isLetter)) continue;
    const fits = Math.abs(start - change.before[letters.first].start) <= near &&
      Math.abs(end - change.before[letters.last].end) <= near;
    const framed = uprights.some(upright => upright.bottom <= path.top + touch && upright.top >= path.bottom - touch &&
      [start, end].some(edge => edge >= upright.start - touch && edge <= upright.end + touch));
    if (!fits || framed) continue;
    for (const piece of chain) {
      const span = mapLineSpan(change, piece.start, piece.end);
      if (span) result.push({ id: piece.id, kind: piece.kind, ...span });
    }
  }
  return result;
}

// A line under blanks, dots or underscores is there to be written on.
const isLetter = character => /[^\s._\u2026]/u.test(character);

/**
 * The span of an annotation's area on this line (a mark's quad, a link, a button around a word), or null when it is
 * not on it. `tight`: it has to end where letters end (a form field: only one drawn around a word).
 *
 * @param {ReturnType<typeof lineChange>} change
 * @param {{ start: number, end: number, bottom: number, top: number }} area
 * @param {{ tight?: boolean }} [options]
 */
export function followingArea(change, area, { tight = false } = {}) {
  const em = change.fontSize;
  if (!(em > 0) || !(height(area) > 0) || height(area) > em * 2.4) return null;
  // The letters' body has to lie in the area: the line above or below only touches it.
  const shared = Math.min(area.top, em * 0.5) - Math.max(area.bottom, 0);
  if (shared < em * 0.3) return null;
  const letters = lettersIn(change, area.start, area.end);
  if (!letters) return null;
  if (tight) {
    const near = PATH_END_TOLERANCE_EM * em;
    if (Math.abs(area.start - change.before[letters.first].start) > near ||
        Math.abs(area.end - change.before[letters.last].end) > near) return null;
  }
  return mapLineSpan(change, area.start, area.end);
}

/**
 * Whether a text belongs to a line of `em`: on its baseline, or raised or lowered and then smaller (a digit of a footnote,
 * or the larger text beside one). Small print beside a title does not.
 */
export function onSameLine(em, { across, size }) {
  const ratio = Math.min(em, size) / Math.max(em, size);
  return ratio >= 0.5 && (Math.abs(across) <= em * 0.1 || (Math.abs(across) <= Math.max(em, size) * 0.55 && ratio <= 0.85));
}

/** @typedef {{ id: any, start: number, end: number, across: number, size: number, text: string }} LinePart */

/**
 * The parts of the same line in another font, a field each in the editor: an italic or bold word, a raised digit, the text
 * after it. Typed longer, the line ran over them. A part between its letters goes with the letter right behind it, or with
 * the one right before it when that is gone. When both are (the whole line typed anew), it has no place between them any
 * more and goes behind the new text. What stands behind the line keeps its distance to its end, up to the first wide gap:
 * there a column begins, and it stays in place (as within a line, layoutPositionedRun).
 *
 * @param {ReturnType<typeof lineChange>} change
 * @param {LinePart[]} parts text in the line's
 *   direction, `across` its baseline and `size` its letters
 * @returns {{ part: LinePart, shift: number }[]} those that move, from the first to the last
 */
export function movingParts(change, parts) {
  const { before, after, fontSize: em, characters, inherited } = change;
  if (!(em > 0) || !before.length || !after.length || characters.some(isRightToLeft)) return [];
  // The end is that of the last letter to be seen: the space before the next part belongs to some lines and is gone once they are
  // retyped. A space typed on beyond those there were moves the parts as well.
  const ended = (letters, isBlank) => {
    let last = letters.length - 1;
    while (last > 0 && isBlank(last)) last -= 1;
    return { end: letters[last].end, blanks: letters.length - 1 - last, blankWidth: letters.at(-1).end - letters[last].end };
  };
  const was = ended(before, index => !/\S/u.test(characters[index]));
  const now = ended(after, index => change.blank?.[index] === true);
  const lineEnd = was.end;
  const seen = index => /\S/u.test(characters[index]);
  // The first new letter that is an old one; typed letters inherit the first they replace and stand in its place.
  const keptAt = new Map();
  inherited.forEach((source, index) => { if (source >= 0 && !keptAt.has(source)) keptAt.set(source, index); });
  const onNewLetter = (start, end) => after.some((letter, index) => change.blank?.[index] !== true &&
    (start + end) / 2 > letter.start && (start + end) / 2 < letter.end);
  // Null: neither neighbour is left, or it would stand on a letter.
  const shiftBetween = part => {
    const behind = before.findIndex((letter, index) => letter.start >= part.start - em * 0.05 && seen(index));
    let ahead = (behind < 0 ? before.length : behind) - 1;
    while (ahead >= 0 && !seen(ahead)) ahead -= 1;
    const shift = keptAt.has(behind) ? after[keptAt.get(behind)].start - before[behind].start
      : keptAt.has(ahead) ? after[keptAt.get(ahead)].end - before[ahead].end : null;
    return shift === null || onNewLetter(part.start + shift, part.end + shift) ? null : shift;
  };
  const between = [];
  const behindLine = [];
  let end = lineEnd;
  let size = em;
  for (const part of [...parts].sort((left, right) => left.start - right.start)) {
    const larger = Math.max(size, part.size);
    if (!onSameLine(em, part)) continue;
    if (part.start < lineEnd - PART_OVERLAP_EM * larger) {
      // Between the letters, not under or over them (a letter drawn twice stays with nobody).
      const middle = (part.start + part.end) / 2;
      const covered = before.some((letter, index) => seen(index) && middle > letter.start && middle < letter.end);
      if (part.start > before[0].start && !covered) between.push({ part, shift: shiftBetween(part) });
      continue;
    }
    if (part.start - end >= POSITIONED_RUN_WIDE_GAP_EM * larger) break;
    behindLine.push(part);
    end = Math.max(end, part.end);
    size = part.size;
  }
  // Where the line ends now, with the parts that stand behind its last letter.
  let newEnd = now.end;
  for (const { part, shift } of between) if (shift !== null) newEnd = Math.max(newEnd, part.end + shift);
  for (const item of between) {
    if (item.shift !== null) continue;
    // A space with nothing left beside it is nothing to be seen.
    if (!/\S/u.test(item.part.text)) { item.shift = 0; continue; }
    item.shift = newEnd + PART_GAP_EM * em - item.part.start;
    newEnd = item.part.end + item.shift;
  }
  // Tightly set letters reach into the part behind them; another last letter does not.
  const lastIsOld = characters[before.length - 1 - was.blanks] === change.typed?.[after.length - 1 - now.blanks];
  const from = lastIsOld ? lineEnd : Math.min(lineEnd, behindLine[0]?.start ?? lineEnd);
  const endShift = newEnd + (newEnd > now.end ? PART_GAP_EM * em : 0) - from +
    (now.blanks > was.blanks ? now.blankWidth * (now.blanks - was.blanks) / now.blanks : 0);
  const found = [...between, ...behindLine.map(part => ({ part, shift: endShift }))];
  if (found.some(({ part }) => Array.from(part.text).some(isRightToLeft))) return [];
  return found.filter(({ shift }) => Math.abs(shift) >= 1e-4);
}

const isRightToLeft = character => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(character);

/**
 * The change with the letters of its moving parts, so what is drawn at them follows as well.
 *
 * @param {ReturnType<typeof lineChange>} change
 * @param {{ start: number, end: number, character: string, shift: number }[]} letters
 */
export function withPartLetters(change, letters) {
  if (!letters.length) return change;
  // In the order of the line: a mark over several letters goes from the first of them to the last.
  const all = [...change.before.map((letter, index) => ({ ...letter, character: change.characters[index], old: index })), ...letters]
    .sort((left, right) => left.start - right.start || (left.old ?? Infinity) - (right.old ?? Infinity));
  const place = new Map(all.map((letter, index) => [letter.old ?? letter, index]));
  const next = [...change.after.map((letter, index) => ({ ...letter, source: place.get(change.inherited[index]) ?? -1 })),
    ...letters.map(letter => ({ start: letter.start + letter.shift, end: letter.end + letter.shift, source: place.get(letter) }))]
    .sort((left, right) => left.start - right.start);
  return { ...change, characters: all.map(letter => letter.character), before: all.map(({ start, end }) => ({ start, end })),
    after: next.map(({ start, end }) => ({ start, end })), inherited: next.map(letter => letter.source) };
}
