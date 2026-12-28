// The faces offered for letters the font of a line lacks (command field `fontSupplement`). An embedded subset holds only
// the letters its document needed. The worker keeps every letter that is there in its own font and takes the missing
// ones from the face whose strokes fit best (lineFontPlan in pdfium-worker.js), so both weights go along: the weight in
// a font's name is no help, an instance of a variable font is called Regular at any weight.
import { fetchLibraryFontFile, libraryFontById, resolveLibraryFontSubstitution } from '../interaction/bundled-font-library.js';
import { classifySourceFont } from '../text/standard-font-fallback.js';

const GENERAL_FACES = Object.freeze({ courier: 'liberation-mono', times: 'liberation-serif', helvetica: 'liberation-sans' });

/** The bundled family nearest to a PDF font, always one: its own family, a known equivalent, else serif, sans or mono. */
export function supplementFamily(fontName, traits = null) {
  const match = resolveLibraryFontSubstitution(fontName);
  const source = classifySourceFont(fontName, traits);
  const entry = match?.entry || libraryFontById(GENERAL_FACES[source.family]);
  const style = match?.style === 'italic' || source.italic ? 'italic' : 'normal';
  const faces = entry.faces.filter(face => face.style === style);
  return { entry, faces: faces.length ? faces : entry.faces, sameFamily: match?.tier === 'same-family' };
}

/**
 * The family nearest to the font of a line. Print drivers call every font CIDFont+F1, CIDFont+F2 …: then the family the font program itself
 * names counts ("Courier New"). By the name alone a word of a bold typewriter line, made plain, turned to Times.
 */
export function familyOfLineFont(font) {
  const told = !resolveLibraryFontSubstitution(font.name) && resolveLibraryFontSubstitution(font.family);
  return supplementFamily(told ? font.family : font.name, font).entry;
}

/** What the notice after such a commit names (librarySubstitutionNotice), null for the font's own family. */
export function supplementSubstitute(fontName, traits = null) {
  const match = resolveLibraryFontSubstitution(fontName);
  if (match) return match.tier === 'same-family' ? null : match;
  const sourceLabel = String(fontName || '').replace(/^[A-Z]{6}\+/u, '') || 'the font';
  return { entry: supplementFamily(fontName, traits).entry, tier: 'general', sourceLabel };
}

// Fonts whose characters are signs: pictures, notes, bars, TeX's mathematics. In a text face each would turn into some letter.
const SIGN_FONT = new RegExp(['symbol', 'dingbat', '(?:wing|web)dings', 'marlett', 'mtextra', 'emoji', 'awesome', '^icon|icons(?=$|[-_])', 'pictogram|piktogramm',
  'bar-?code', '^(?:free|libre)?code-?(?:39|93|128)', '(?:^|[-_])(?:ean|upc|itf|qr)', 'sonata|petrucci|maestro|bravura|leland|emmentaler|musi[ck]|^opus|^feta', 'chess',
  '^(?:cm|lm|ec)(?:sy|mi|mib|bsy|ex|math)', '^ms[ab]m', '^(?:esint|stmary|wasy|rsfs|eufm|euex)', 'math(?=$|[-_])'].join('|'), 'u');
export const isSignFont = fontName => SIGN_FONT.test(String(fontName || '').replace(/^[A-Z]{6}\+/u, '').toLowerCase().replace(/\s+/gu, ''));

/**
 * The face a whole line is written in when its own font lacks letters and the writer cannot add single ones (a text inside a Form,
 * a turned page): the font's known relative, else the general face of its kind (serif, typewriter, sans). null for a font of
 * signs without a known relative: there the person chooses.
 */
export function lineSubstitute(fontName, traits = null) {
  const known = resolveLibraryFontSubstitution(fontName);
  if (known) return known;
  if (isSignFont(fontName)) return null;
  const { bold, italic } = classifySourceFont(fontName, traits);
  return { ...supplementSubstitute(fontName, traits), tier: 'general-line', weight: bold ? '700' : '400', style: italic ? 'italic' : 'normal' };
}

const registered = new WeakMap();

/**
 * Registers the faces with the document's session once and returns the command field { hashes, sameFamily }, or
 * { unavailable: family } when no face could be loaded.
 */
export function registerFontSupplement(runtime, fontName, traits, registerTextFontFile) {
  if (!runtime?.kernel) return Promise.resolve(null);
  if (!registered.has(runtime.kernel)) registered.set(runtime.kernel, new Map());
  const known = registered.get(runtime.kernel);
  const family = supplementFamily(fontName, traits);
  const key = `${family.entry.id}|${family.faces.map(face => face.file).join('|')}`;
  if (!known.has(key)) {
    const load = Promise.all(family.faces.map(face => fetchLibraryFontFile(family.entry, face)
      .then(file => registerTextFontFile(runtime, file)).then(result => result.hash, () => '')))
      .then(hashes => hashes.filter(Boolean));
    known.set(key, load);
    // A face that did not load (offline) is asked for again next time.
    load.then(hashes => { if (hashes.length < family.faces.length) known.delete(key); }, () => known.delete(key));
  }
  return known.get(key).then(hashes => (hashes.length ? { hashes, sameFamily: family.sameFamily } : { unavailable: family.entry.label }),
    () => ({ unavailable: family.entry.label }));
}
