// @ts-check
// The bundled fonts for letters the PDF's standard faces lack: 12 MB together, 10 of them for Chinese. Loading all of them for
// every text made "Eingang West" in a shape wait for a minute on a slow line (fernwork.net, 2026-12-23). Only what a text
// needs is loaded. A character outside these ranges asks for all: too much is slow, too little would refuse a letter.

const LATIN_GREEK_CYRILLIC = 'Noto Sans', ARABIC = 'Noto Naskh Arabic', HEBREW = 'Noto Sans Hebrew', DEVANAGARI = 'Noto Sans Devanagari';

/** In the order the worker holds them (DEFAULT_FONT_RESOURCES). */
export const FALLBACK_FAMILIES = Object.freeze([LATIN_GREEK_CYRILLIC, ARABIC, HEBREW, DEVANAGARI, 'Noto Sans SC Regular']);

/** What WinAnsi, the encoding of the standard faces, has beside ASCII and Latin-1. */
const WIN_ANSI = new Set([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'].map(letter => letter.codePointAt(0)));
/** @type {[number, number, string[]][]} */
const RANGES = [
  [0x0100, 0x024f, [LATIN_GREEK_CYRILLIC]], [0x0300, 0x036f, [LATIN_GREEK_CYRILLIC]], [0x0370, 0x03ff, [LATIN_GREEK_CYRILLIC]],
  [0x0400, 0x04ff, [LATIN_GREEK_CYRILLIC]], [0x1e00, 0x1eff, [LATIN_GREEK_CYRILLIC]], [0x2010, 0x2027, [LATIN_GREEK_CYRILLIC]],
  [0x0590, 0x05ff, [LATIN_GREEK_CYRILLIC, HEBREW]], [0x0600, 0x06ff, [LATIN_GREEK_CYRILLIC, ARABIC]],
  [0x0900, 0x097f, [LATIN_GREEK_CYRILLIC, DEVANAGARI]],
];

/** The families of `all` a text needs beside the standard faces, in their order; without a text, all of them. */
export function fallbackFamiliesFor(/** @type {string | null | undefined} */ text, /** @type {readonly string[]} */ all) {
  if (text == null) return [...all];
  const needed = new Set();
  for (const letter of String(text)) {
    const code = /** @type {number} */ (letter.codePointAt(0));
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff) || WIN_ANSI.has(code)) continue;
    const range = RANGES.find(([from, to]) => code >= from && code <= to);
    if (!range) return [...all];
    for (const family of range[2]) needed.add(family);
  }
  return all.filter(family => needed.has(family));
}
