// Umbau U5b3: the browser's picture of a text before PDFium's: CSS font family of a PDF font (standard, library,
// uploaded), the preview's letter spacing and glyph measurer, and canvas text metrics. Moved verbatim out of
// pdf-tools-shell.jsx for the text line (ui/text-item.jsx).
import { PDF_STANDARD_FONT_OPTIONS } from '../interaction/font-selector-options.js';
import { libraryFace, libraryFaceUrl, resolveLibraryFontSubstitution } from '../interaction/bundled-font-library.js';
import { textAxisMetrics, textDisplayAngleRadians } from '../model/source-edit-commands.js';
import { firstFinite } from '../model/live-commit-runtime.js';

export const FONT_OPTIONS = PDF_STANDARD_FONT_OPTIONS;

export function fontOption(fontKey) {
  return FONT_OPTIONS.find(option => option.id === fontKey) || FONT_OPTIONS[0];
}

export function fontFamilyForKey(fontKey) {
  return fontOption(fontKey).family;
}

// Browser preview faces follow the same tiered decision as native edits: the
// shipped full face, a verified metric fit, or a disclosed visual equivalent.
// They load lazily once per face the first time a matching run is styled.
const libraryPreviewFaces = new Map();

export function libraryPreviewFamilyFor(textLike = {}) {
  if (typeof document === 'undefined' || typeof FontFace !== 'function' || !document.fonts?.add) return '';
  const name = [textLike.pdfFontName, textLike.sourceFontName, textLike.embeddedFontFamily]
    .find(candidate => candidate && !isPdfJsInternalFontName(candidate) && !isGenericPdfFontFamily(candidate));
  if (!name) return '';
  const match = resolveLibraryFontSubstitution(name);
  if (!match) return '';
  const family = `FernworkLibrary_${match.entry.id}`;
  const face = libraryFace(match.entry, textLike.fontWeight || match.weight, textLike.fontStyle || match.style);
  const key = `${match.entry.id}:${face.weight}:${face.style}`;
  if (!libraryPreviewFaces.has(key)) {
    try {
      const fontFace = new FontFace(family, `url(${libraryFaceUrl(face)})`, { weight: face.weight, style: face.style });
      libraryPreviewFaces.set(key, fontFace.load().then(loaded => { document.fonts.add(loaded); return loaded; }).catch(() => null));
    } catch {
      libraryPreviewFaces.set(key, Promise.resolve(null));
    }
  }
  return family;
}

export function uploadedFontPreviewStatus(textLike = {}, statuses = null, families = null) {
  const hash = textLike.fontResourceHash || textLike.fontResourceHashes?.[0] || '';
  if (!hash || families?.has?.(hash)) return '';
  return statuses?.get?.(hash) === 'loading'
    ? 'Loading exact embedded font preview…'
    : 'Browser preview unavailable. The exported PDF still uses the embedded font.';
}

export function fontFamilyForText(textLike = {}) {
  const fallbackFamily = fontFamilyForKey(textLike.fontKey);
  // Source runs carry the base-14 fallback family (Arial, ...) as
  // `fontFamily`; only a family that differs from that fallback is an explicit
  // choice (uploaded/bundled/user-picked) and wins over the preview twin.
  const explicitFamily = textLike.fontFamily && textLike.fontFamily !== fallbackFamily ? textLike.fontFamily : '';
  // After Bold or Italic the family is a bundled face's name ("Liberation Sans Bold Italic"), which the browser
  // does not know: the on-page editor fell back to a serif. The library's own preview face stands behind it.
  const libraryTwin = explicitFamily && !explicitFamily.includes(',') && typeof libraryPreviewFamilyFor === 'function'
    ? libraryPreviewFamilyFor({ pdfFontName: explicitFamily, fontWeight: textLike.fontWeight, fontStyle: textLike.fontStyle })
    : '';
  if (libraryTwin && libraryTwin !== explicitFamily) return `"${explicitFamily}", ${libraryTwin}`;
  return explicitFamily ||
    (textLike.fontOverride !== true && typeof libraryPreviewFamilyFor === 'function' ? libraryPreviewFamilyFor(textLike) : '') ||
    textLike.fontFamily ||
    fallbackFamily;
}

// A rich-text frame keeps its character styles in `richTextDocument`; the flat fontWeight/fontStyle/
// fontFamily fields keep the source run's values. The on-page editor reads the document's style when every run
// shares one, so a frame made regular is not edited in the old bold face (or in the source subset preview font).
const BASE14_CSS_FAMILIES = {
  Helvetica: 'Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif',
  Times: '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif',
  Courier: '"Courier New", Courier, "Liberation Mono", "Nimbus Mono PS", monospace',
};

export function uniformRichTextStyle(textLike = {}) {
  const document = textLike.richTextDocument;
  if (!document || !Array.isArray(document.runs)) return null;
  const styles = document.runs.length ? document.runs.map(run => run.style) : [document.defaultCharacterStyle];
  const first = styles[0];
  if (!first || styles.some(style => style?.resourceId !== first.resourceId)) return null;
  const resource = (document.fontResources || []).find(item => item.resourceId === first.resourceId);
  return {
    family: resource?.kind === 'base14' ? BASE14_CSS_FAMILIES[first.family] || first.family : first.family,
    weight: String(first.weight || '400'),
    style: ['italic', 'oblique'].includes(first.style) ? 'italic' : 'normal',
  };
}

// How a line looks, per run: family, weight, style, size, colour, underline, strike; from the rich-text document when
// there is one (a B/I/U/S on a source line promotes it to one), else from the flat fields (`colour`: the colour the
// line shows, sampled from the page while the model has none). Unknown values are ''.
export function textLookOf(textLike = {}, shownColour = '') {
  const colour = value => String(value || '').toLowerCase().replace(/^(#[0-9a-f]{6})ff$/u, '$1');
  const document = textLike.richTextDocument;
  if (document && Array.isArray(document.runs)) {
    const styles = document.runs.length ? document.runs.map(run => run.style) : [document.defaultCharacterStyle];
    return styles.map(style => [String(style?.family || '').toLowerCase(), String(style?.weight || '400'),
      ['italic', 'oblique'].includes(style?.style) ? 'italic' : 'normal', Number(style?.fontSize) || 0,
      colour(style?.color), style?.decoration?.underline === true, style?.decoration?.strike === true, '']);
  }
  return [[String(textLike.fontResourceHash || textLike.fontKey || '').toLowerCase(), String(textLike.fontWeight || '400'),
    ['italic', 'oblique'].includes(textLike.fontStyle) ? 'italic' : 'normal',
    Number(textLike.primitives?.fontSize ?? textLike.fontSize) || 0, colour(textLike.color || shownColour), false, false,
    // Bold and italic in the line's own letters change none of these fields, only the count of such steps. Without it the browser's
    // text stood on the page until the commit was painted, some 0.7 s on a dense plan.
    `own${Number(textLike.ownStyleSteps) || 0}`]];
}

// Whether two looks differ in what the user changed; a value one side does not know yet ('' or 0) is no difference.
export function textLooksDiffer(a, b) {
  if (!a || !b) return false;
  if (a.length !== b.length) return true;
  return a.some((run, index) => run.some((value, field) => {
    const other = b[index][field];
    if (value === '' || other === '' || value === 0 || other === 0) return false;
    return field === 3 ? Math.abs(value - other) > 0.01 : value !== other;
  }));
}

// For a PDF font with no metric-compatible preview face (e.g. Aptos, Gill
// Sans) the browser fallback runs wider or narrower than the native run, so
// the editor text spilled out of its frame. Measure the run in the preview
// font and spread the difference as letter-spacing: glyph shapes stay, the
// caret stays consistent with what is drawn, and the preview ends where the
// native text ends. Single-line runs only; frames wrap on their own.
let previewMeasureCanvas = null;

const previewWidthCache = new Map();

// document.fonts.check() answers true as soon as ANY face of the family can
// render the text (the regular face with synthetic bold, for example). Width
// compensation has to measure the exact face that will be painted.
// Every text box asks this on every page render; scanning document.fonts each
// time cost ~15 % of re-rendering a page with hundreds of runs. Preview faces
// are only ever added, so a face once seen loaded stays answered.
const loadedPreviewFaceKeys = new Set();

function previewFaceLoaded(fontFamily, weight, style) {
  const family = String(fontFamily).split(',')[0].trim().replace(/^["']|["']$/gu, '');
  const key = `${family}|${weight}|${style}`;
  if (loadedPreviewFaceKeys.has(key)) return true;
  try {
    for (const face of document.fonts) {
      if (face.status !== 'loaded') continue;
      if (String(face.family).replace(/^["']|["']$/gu, '') !== family) continue;
      const faceWeight = face.weight === 'bold' ? '700' : face.weight === 'normal' ? '400' : String(face.weight);
      const faceStyle = face.style === 'oblique' ? 'italic' : String(face.style || 'normal');
      if (faceWeight === weight && faceStyle === style) {
        loadedPreviewFaceKeys.add(key);
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function previewLetterSpacing(textLike = {}, fontFamily = '', zoom = 1) {
  if (typeof document === 'undefined' || !fontFamily) return undefined;
  // A text box (also one just made from a paragraph, before its frame metadata arrives) wraps; squeezing its
  // whole text into one line's width would condense the glyphs.
  if (textLike.textFrame === true || textLike.textBlock === true || textLike.block || textLike.richTextDocument) return undefined;
  const text = String(textLike.text ?? textLike.sourceText ?? '');
  const size = Number(textLike.fontSize || 0);
  // The length of the line along its baseline. For turned text `w` is the page-aligned box around it: a label at
  // 301° got squeezed into roughly half its length (PDF-F1, "Neubau Rampe").
  const turned = typeof textAxisMetrics === 'function' && typeof textDisplayAngleRadians === 'function' &&
    Math.abs(textDisplayAngleRadians(textLike)) >= 0.01;
  const target = turned ? Number(textAxisMetrics(textLike).inlineSize || 0) : Number(textLike.w || 0);
  // The browser rounds (hints) the advances of a small face per CSS pixel size: Liberation Sans set at 6 px runs
  // 8 % narrower than at 100 px, at 12 px 3 % wider. Measure at the size the editor actually draws.
  const renderScale = Number(zoom) > 0 ? Number(zoom) : 1;
  if (text.length < 2 || !text.trim() || /\n/u.test(text) || !(size > 0) || !(target > 0)) return undefined;
  // fontWeight arrives as '700', 700 or 'bold' depending on the source.
  const weight = (String(textLike.fontWeight).toLowerCase() === 'bold' || Number(textLike.fontWeight) >= 600) ? '700' : '400';
  const style = ['italic', 'oblique'].includes(String(textLike.fontStyle).toLowerCase()) ? 'italic' : 'normal';
  // Bundled/imported faces load asynchronously. Measuring before they are
  // available would measure the fallback and produce a wrong spacing, so they
  // only take part once the browser reports the face as loaded. Even a
  // metric-compatible face ends up 1-2 % off the PDF's ink-tight box.
  if (/^"?Fernwork(?:Library|Preview)_/u.test(fontFamily) && !previewFaceLoaded(fontFamily, weight, style)) {
    return undefined;
  }
  const renderSize = size * renderScale;
  const key = `${fontFamily}|${weight}|${style}|${renderSize}|${text}`;
  let measured = previewWidthCache.get(key);
  if (measured == null) {
    try {
      previewMeasureCanvas = previewMeasureCanvas || document.createElement('canvas');
      const context = previewMeasureCanvas.getContext('2d');
      if (!context) return undefined;
      context.font = `${style} ${weight} ${renderSize}px ${fontFamily}`;
      measured = context.measureText(text).width / renderScale;
    } catch {
      return undefined;
    }
    if (previewWidthCache.size > 2000) previewWidthCache.clear();
    previewWidthCache.set(key, measured);
  }
  const spacing = (target - measured) / (text.length - 1);
  if (!Number.isFinite(spacing) || Math.abs(spacing) < 0.01) return undefined;
  // Never squeeze glyphs into each other or spread them absurdly.
  return Math.max(-size * 0.12, Math.min(size * 0.6, spacing));
}

// Advance of one character in the inline editor's preview face, in page
// points at `fontSize`. NaN while that face is still loading (then the
// measurement would describe a fallback face).
export function previewGlyphMeasurer(textLike = {}, fontSize = 12) {
  const family = fontFamilyForText(textLike);
  const weight = (String(textLike.fontWeight).toLowerCase() === 'bold' || Number(textLike.fontWeight) >= 600) ? '700' : '400';
  const style = ['italic', 'oblique'].includes(String(textLike.fontStyle).toLowerCase()) ? 'italic' : 'normal';
  const unavailable = /^"?Fernwork(?:Library|Preview)_/u.test(family) && !previewFaceLoaded(family, weight, style);
  return character => {
    if (unavailable || typeof document === 'undefined') return NaN;
    try {
      previewMeasureCanvas = previewMeasureCanvas || document.createElement('canvas');
      const context = previewMeasureCanvas.getContext('2d');
      if (!context) return NaN;
      context.font = `${style} ${weight} 100px ${family}`;
      return context.measureText(character).width * Number(fontSize) / 100;
    } catch {
      return NaN;
    }
  };
}

export function isGenericPdfFontFamily(name = '') {
  return /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test(String(name || '').trim());
}

export function isPdfJsInternalFontName(name = '') {
  return /^g_d\d+_f\d+$/i.test(String(name || '').trim());
}

let textMeasureCanvas = null;

export function measuredTextWidth(text, textLike = {}) {
  if (typeof document === 'undefined') return 0;
  if (!textMeasureCanvas) textMeasureCanvas = document.createElement('canvas');
  const ctx = textMeasureCanvas.getContext('2d');
  if (!ctx) return 0;
  const style = textLike.fontStyle || 'normal';
  const weight = textLike.fontWeight || '400';
  const size = Math.max(1, Number(firstFinite(textLike.primitives?.fontSize, textLike.sourceFontSize, textLike.fontSize, 12)));
  const family = fontFamilyForText(textLike) || 'Arial, Helvetica, sans-serif';
  ctx.font = `${style} ${weight} ${size}px ${family}`;
  return ctx.measureText(String(text || '')).width;
}

export function measuredTextMetrics(text, textLike = {}) {
  if (typeof document === 'undefined') return null;
  if (!textMeasureCanvas) textMeasureCanvas = document.createElement('canvas');
  const ctx = textMeasureCanvas.getContext('2d');
  if (!ctx) return null;
  const style = textLike.fontStyle || 'normal';
  const weight = textLike.fontWeight || '400';
  const size = Math.max(1, Number(firstFinite(
    textLike.primitives?.fontSize,
    textLike.fontSize,
    textLike.sourceFontSize,
    12,
  )));
  const family = fontFamilyForText(textLike) || 'Arial, Helvetica, sans-serif';
  ctx.font = `${style} ${weight} ${size}px ${family}`;
  const metrics = ctx.measureText(String(text || ''));
  const width = Math.max(
    metrics.width || 0,
    (metrics.actualBoundingBoxLeft || 0) + (metrics.actualBoundingBoxRight || 0),
  );
  const ascent = metrics.actualBoundingBoxAscent || size * 0.82;
  const descent = metrics.actualBoundingBoxDescent || size * 0.22;
  return {
    width,
    height: ascent + descent,
    ascent,
    descent,
  };
}
