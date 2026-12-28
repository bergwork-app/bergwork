// Picks the standard (always embeddable) face that looks closest to a source
// font which cannot take the typed characters. Descriptor flags are unreliable
// on subset fonts (many producers write only Symbolic/Nonsymbolic), so the
// PostScript name is read as well; either signal is enough. What was measured
// on the letters (`traits.measured`, readFontLook in the worker) outranks both.

const SERIF_NAME = new RegExp([
  'times', 'tinos', '(?<!sans)serif', 'nimbusrom', 'georgia', 'garamond', 'palatino', 'palladio', 'pagella',
  'bookman', 'bookantiqua', 'schoolbook', 'schlbk', 'cambria', 'caladea', 'constantia', 'charter', 'utopia',
  'libertine', 'libertinus', 'baskerville', 'caslon', 'didot', 'bodoni', 'minion', 'sabon', 'merriweather',
  'playfair', 'crimson', 'lora', 'ptserif', 'notoserif', 'dejavuserif', 'liberationserif', 'sourceserif',
  'slab', 'rockwell', 'clarendon', 'antiqua', 'mincho', 'termes', 'lmroman', 'sfrm', 'ecrm',
  // Computer Modern text faces: cmr10, cmbx12, cmti10, cmsl10, cmcsc10 …
  '^cm(?:r|bx|b|ti|sl|csc|u|dunh|bxti|bxsl)\\d',
].join('|'), 'u');

// Serif only when nothing in the name says sans: "Century Gothic", "Source Sans 3 Roman" (there Roman means upright).
const SERIF_HINT = /roman|century/u;

const SANS_NAME = /sans|grotesk|gothic|helvet|arial|arimo|verdana|tahoma|calibri|carlito|segoe|roboto|lato|futura|frutiger|univers|avenir|^cmss|lmsans|sfss/u;

const MONO_NAME = new RegExp([
  'courier', 'cousine', 'mono(?!type)', 'typewriter', 'consolas', 'menlo', 'monaco', 'inconsolata', 'fixed', 'terminal',
  'nimbusmon', 'lucidaconsole', 'sourcecode', 'firacode', 'jetbrains',
  // Computer Modern / Latin Modern / EC typewriter: cmtt10, lmtt, sftt1000, ectt
  '^(?:cm|lm|sf|ec)(?:tt|tl|vtt|itt|sltt|tcsc)',
].join('|'), 'u');

// TeX says it in its own way: CMBX12, CMTI10, and in the fonts of T1 (CM-Super, EC) SFBX1095, SFTI1440, SFBI1000 (both).
const TEX_BOLD = /^cm(?:bx|b|bxti|bxsl)\d|^(?:sf|ec)(?:bx|rb|sx|bi|bl)(?=\d|$)/u;
const TEX_ITALIC = /^cm(?:ti|sl|bxti|bxsl|u)\d|^(?:sf|ec)(?:ti|sl|bi|bl)(?=\d|$)/u;

const BOLD_NAME = new RegExp(`bold|black|heavy|demi|semibold|extrabold|ultrabold|(?:^|[-_ ,])(?:medi|medium|bd|blk)(?=$|[-_ ,\\d])|${TEX_BOLD.source}`, 'u');

const ITALIC_NAME = new RegExp(`italic|oblique|kursiv|slanted|(?:^|[-_ ,])(?:it|ital|obl)(?=$|[-_ ,\\d])|${TEX_ITALIC.source}`, 'u');

function normalizedFontName(fontName) {
  return String(fontName || '')
    .replace(/^[A-Z]{6}\+/u, '')
    .toLowerCase()
    .replace(/\s+/gu, '')
    // The plain cut of a family, not a serif face: Frutiger-Roman, HelveticaNeueLTStd-Roman. Times-Roman stays Times.
    .replace(/[-_,]roman(?=$|[-_,~])/u, '');
}

/** Whether the name of a font says that it is bold, italic: "Arial-BoldMT", and TeX's own: CMBX12, SFBX1095, ECTI. */
export const boldFontName = fontName => BOLD_NAME.test(normalizedFontName(fontName));
export const italicFontName = fontName => ITALIC_NAME.test(normalizedFontName(fontName));

/** What a TeX font name says of its cut, for whoever reads the other names in his own way (parsePdfFontName). */
export function texFontCut(fontName) {
  const name = normalizedFontName(fontName);
  return { bold: TEX_BOLD.test(name), italic: TEX_ITALIC.test(name) };
}

export function classifySourceFont(fontName, traits = null) {
  const name = normalizedFontName(fontName);
  const measured = traits?.measured || {};
  const sansName = SANS_NAME.test(name);
  const italic = traits?.italic === true || ITALIC_NAME.test(name);
  // Helvetica, Arial and Times with a stray FixedPitch flag are no typewriter faces.
  const mono = measured.fixedPitch ??
    (MONO_NAME.test(name) || (traits?.fixedPitch === true && !/^(?:helvetica|arial|times)/u.test(name)));
  // An explicit sans name wins over a stray Serif flag ("MiloSlab" keeps serif). An italic serif face has no feet to
  // measure, so there "no feet" proves nothing.
  const footed = measured.serif === false && italic ? null : measured.serif;
  const serif = !mono && (footed ??
    (SERIF_NAME.test(name) || (!sansName && (SERIF_HINT.test(name) || traits?.serif === true))));
  return {
    family: mono ? 'courier' : serif ? 'times' : 'helvetica',
    bold: traits?.bold === true || BOLD_NAME.test(name),
    italic,
  };
}

export function standardFontFallback(fontName, traits = null, declared = {}) {
  const source = classifySourceFont(fontName, traits);
  const declaredWeight = String(declared.fontWeight ?? '');
  const declaredStyle = String(declared.fontStyle ?? '').toLowerCase();
  const bold = source.bold || declaredWeight === 'bold' || Number(declaredWeight) >= 600;
  const italic = source.italic || declaredStyle === 'italic' || declaredStyle === 'oblique';
  const suffix = bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : '';
  return {
    fontKey: `${source.family}${suffix}`,
    fontWeight: bold ? '700' : '400',
    fontStyle: italic ? 'italic' : 'normal',
  };
}
