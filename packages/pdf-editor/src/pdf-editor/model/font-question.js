// The question "Choose a font to continue": which face its button offers, and what becomes of the typed text it holds.
// 2026-12-25: behind a Thai line the button offered Helvetica Bold, which has no Thai letter. The second refusal put up the
// question again without the text; Save was free, and the typed word was in no file.
import { libraryFontById } from '../interaction/bundled-font-library.js';
import { charactersOutsideWinAnsi } from '../text/base14-range-encoding.js';
import { standardFontFallback } from '../text/standard-font-fallback.js';
import { fontOption } from '../text/font-preview.js';
import { isTypedTextCommit } from './live-source-committer.js';
import { supplementFamily } from './text-font-supplement.js';

// Letters beyond Western European that every face of the family has (font-question.test.mjs reads the fonts).
const LATIN_GREEK_CYRILLIC = '\\u0100-\\u0236\\u0250-\\u02af\\u0384-\\u038a\\u038c\\u038e-\\u03a1\\u03a3-\\u03ce\\u0400-\\u0513\\u1e00-\\u1e9b\\u1ea0-\\u1ef9';
const LIBERATION = new RegExp(`^[${LATIN_GREEK_CYRILLIC}\\u0300-\\u036f\\u05d0-\\u05ea\\u2190-\\u2195\\u2202\\u2206\\u220f\\u2211\\u2212\\u221a\\u221e\\u2248\\u2260\\u2264\\u2265]$`, 'u');
const DEJAVU = new RegExp(`^[${LATIN_GREEK_CYRILLIC}\\u0531-\\u0556\\u0561-\\u0587\\u10d0-\\u10fc\\u2070\\u2071\\u2074-\\u208e\\u2190-\\u22ff\\u2500-\\u269c\\u2701-\\u2704\\u2706-\\u2709\\u270c-\\u2727\\u2729-\\u274b]$`, 'u');

const textAsked = question => String(question.draftText ?? question.previousForCommit?.currentText ?? question.previousForCommit?.text ?? '');

/**
 * The face the question offers: { id, label, standard } or { id, label, entry, weight, style }. Only one that has every letter of the
 * text, and none that was tried for it already (`refusedOffers`). null: there is none, the person picks or uploads a font.
 */
export function offeredFace(question) {
  const { fontName, fontTraits = null, previousForCommit = {}, refusedOffers = [] } = question;
  const standard = standardFontFallback(fontName, fontTraits, previousForCommit || {});
  const beyond = charactersOutsideWinAnsi(textAsked(question).replace(/[\r\n]/gu, ''));
  const bundled = entry => ({ id: entry.id, label: entry.label, entry, weight: standard.fontWeight, style: standard.fontStyle });
  const general = supplementFamily('', { measured: { fixedPitch: /^courier/u.test(standard.fontKey), serif: /^times/u.test(standard.fontKey) } }).entry;
  return [
    beyond.length ? null : { id: standard.fontKey, label: fontOption(standard.fontKey).label, standard },
    beyond.every(letter => LIBERATION.test(letter)) ? bundled(general) : null,
    beyond.every(letter => DEJAVU.test(letter)) ? bundled(libraryFontById('dejavu-sans')) : null,
  ].find(offer => offer && !refusedOffers.includes(offer.id)) || null;
}

/**
 * The question after a refusal. `open`: the question that stood before; of the same text it hands on what was typed, and which
 * faces failed for it.
 */
export function nextFontQuestion(open, failure, { documentId, sourceId, pageId, previousForCommit, text, options }) {
  const same = open?.documentId === documentId && open.sourceId === sourceId ? open : null;
  // Another step that is refused (a font picked in Properties, Bold) carries the text of before.
  const typed = (isTypedTextCommit(options) || Boolean(options.offeredFont)) && typeof text === 'string';
  const offered = options.offeredFont && same ? options.offeredFont : '';
  return {
    ...failure,
    // The name in a refused offer is the offered font's, not the one of the line.
    ...(offered ? { fontName: same.fontName, fontTraits: same.fontTraits } : {}),
    documentId, sourceId, pageId, previousForCommit,
    draftText: typed ? text : same?.draftText,
    refusedOffers: offered ? [...(same.refusedOffers || []), offered] : isTypedTextCommit(options) ? [] : same?.refusedOffers || [],
  };
}

export const holdsTypedText = question => typeof question?.draftText === 'string';
