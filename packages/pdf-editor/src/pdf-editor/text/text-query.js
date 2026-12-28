// One spelling for a searched text and for what a page, a field or a comment holds. Find and redact must find at least what Find finds
// (search-index.js), and everything a reader takes for the same word: an umlaut written as two characters (as Macs do) or as a letter with a
// dot sign over it (old LaTeX), a soft hyphen, a word broken over two lines, curly quotes and long dashes.
import { foldCluster } from './search-index.js';

const MARK = /\p{M}/u, LETTER = /[\p{L}\p{N}]/u, SPACE = /\s/u, LINE_BREAK = /[\r\n\u2028\u2029]/u;
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/u;
const HYPHEN = /[-\u00ad\u2010\u2011\u0002\ufffe]/u;
// PDFium's own signs for a hyphen at the end of a line that belongs to a broken word.
const BREAK_SIGN = /[\u0002\ufffe]/u;
// In the folded text: a hyphen at the end of a line. It may belong to the word or not.
const BREAK = '\u0002';

const foldKeepingCase = cluster => cluster.normalize('NFKC').normalize('NFC').replace(/[\u2010-\u2014\u2212]/gu, '-').replace(/[\u2018-\u201b\u2032]/gu, "'").replace(/[\u201c-\u201f\u00ab\u00bb]/gu, '"');

/** `parts`: [{ char, at }] in reading order. Returns { text, from, to }: the folded text, and for each of its units the first and last `at`. */
function foldParts(parts, caseSensitive) {
  const fold = caseSensitive ? foldKeepingCase : foldCluster;
  let text = '';
  const from = [], to = [];
  const push = (folded, first, last) => { text += folded; for (let unit = 0; unit < folded.length; unit += 1) { from.push(first); to.push(last); } };
  for (let index = 0; index < parts.length; index += 1) {
    const { char, at } = parts[index];
    if (!char || INVISIBLE.test(char)) continue;
    if (HYPHEN.test(char)) {
      // A line end behind it, then a letter: the word may go on there.
      let next = index + 1, broken = BREAK_SIGN.test(char);
      while (next < parts.length && (!parts[next].char || SPACE.test(parts[next].char))) { broken ||= LINE_BREAK.test(parts[next].char); next += 1; }
      if (broken && next < parts.length && LETTER.test(parts[next].char)) { push(BREAK, at, at); index = next - 1; continue; }
      if (char === '\u00ad') continue;
      push('-', at, at);
      continue;
    }
    if (SPACE.test(char)) { if (text && !text.endsWith(' ')) push(' ', at, at); continue; }
    let cluster = char, last = at;
    while (index + 1 < parts.length && MARK.test(parts[index + 1].char)) { index += 1; cluster += parts[index].char; last = parts[index].at; }
    push(fold(cluster), at, last);
  }
  return { text, from, to };
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const partsOf = value => { const parts = []; let at = 0; for (const char of String(value ?? '')) { parts.push({ char, at }); at += char.length; } return parts; };

/** The places of `query` in `parts`: [{ first, last }], the `at` of the first and of the last part of each. */
export function findQueryInParts(parts, query, { caseSensitive = false, wholeWord = false, flagPartial = false } = {}) {
  const needle = foldParts(partsOf(String(query || '').trim()), caseSensitive).text.trim();
  if (!needle) return [];
  // A hyphen in the query may stand at the end of a line, and a line may end in the middle of a word.
  const body = [...needle].map(char => (char === '-' || char === BREAK ? `[-${BREAK}]` : escapeRegExp(char))).join(`${BREAK}?`);
  const pattern = new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, 'gu');
  const { text, from, to } = foldParts(parts, caseSensitive);
  return [...text.matchAll(pattern)].map(match => {
    const start = match.index, end = start + match[0].length;
    // A ligature or sharp s can fold to several letters. A partial match is searchable but cannot be cut out.
    const partial = flagPartial && (from[start] === from[start - 1] || to[end - 1] === to[end]);
    return { first: from[start], last: to[end - 1], ...(partial ? { partial } : {}) };
  });
}

/** The places of `query` in a text: [{ start, end }]. */
export function findQueryInText(value, query, options) {
  const source = String(value ?? ''), parts = partsOf(source);
  const ends = new Map(parts.map(({ char, at }) => [at, at + char.length]));
  return findQueryInParts(parts, query, options).map(({ first, last, partial }) => ({ start: first, end: ends.get(last), ...(partial ? { partial } : {}) }));
}
