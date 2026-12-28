// Umbau U2b (docs/pdf/UMBAU-2026-11.md, "U2"): one read view of a text object. Properties and the mini toolbar read a
// text object's look (font, size, Bold/Italic, colour, opacity, decoration, alignment), its text and its place only
// through this function, instead of stacking four merges of the Layers item, a capability descriptor, the confirmed
// edit and the live PDFium descriptor.
//
// Rule per field: the value PDFium confirms (the inspected object, or the PDFium line of the page behind
// `textSource=pdfium`), overlaid by the user's own open change (the edit, which holds what the user chose until PDFium
// confirms it). The PDF.js row of the page fills in only what it reads from the same PDF (text, place, font name and
// size); nothing is invented. A field nobody knows is `null`, and the controls show it as unknown (empty, "Mixed"),
// never as 0, black or Helvetica.
//
// Colour is always defined (Rückmeldung 16.11.): a text object without a colour operator paints in the PDF's initial
// colour, black (ISO 32000-1, 8.4.1). PDFium's parser starts every page with that state (CPDF_ContentParser::Parse,
// CPDF_ColorState::ColorData::SetDefault, fill_color_ref_ = 0), so FPDFPageObj_GetFillColor reads #000000 for it; it
// fails only for an object without any colour state (CPDF_ColorState::HasRef false), which a parsed page object never
// is. Should the worker still report no colour for an inspected text object, the view says black with
// `colorDefault: true`. Without a descriptor (the inspection has not reached the object yet) the colour is unknown and
// `waiting` is true: an action that needs it waits for the data.

export const TEXT_VIEW_ORIGIN = Object.freeze({
  /** Read from PDFium: the inspected object or the PDFium line. */
  CONFIRMED: 'pdfium',
  /** The user's own change, not yet confirmed by PDFium. */
  DRAFT: 'draft',
  /** Read from the same PDF by PDF.js (the page's text row): text, place, font name and size only. */
  PAGE: 'pdfjs',
  UNKNOWN: 'unknown',
});

const HEX6 = /^#[0-9a-f]{6}$/iu;
const HEX8 = /^#[0-9a-f]{8}$/iu;

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positive(value) {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
}

/** `#rrggbb` from a PDFium colour `{r, g, b}` or a `#rrggbb[aa]` string; null when there is none. */
export function textViewHex(value) {
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (HEX6.test(text)) return text;
    if (HEX8.test(text)) return text.slice(0, 7);
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const channels = [value.r, value.g, value.b].map(finite);
  if (channels.some(channel => channel === null)) return null;
  return `#${channels.map(channel => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0')).join('')}`;
}

function richStyle(document) {
  if (!document || typeof document !== 'object') return null;
  const runs = Array.isArray(document.runs) ? document.runs.map(run => run?.style).filter(Boolean) : [];
  const base = document.defaultCharacterStyle || null;
  if (!base && !runs.length) return null;
  // A uniform frame: its first run is what the page shows; a mixed frame gives null for what differs.
  const first = { ...(base || {}), ...(runs[0] || {}) };
  const same = key => runs.every(style => style[key] === undefined || String(style[key]) === String(runs[0][key]));
  const decoration = key => {
    const values = runs.map(style => style.decoration?.[key] === true);
    if (!values.length) return first.decoration?.[key] === true;
    return values.every(Boolean) ? true : values.some(Boolean) ? null : false;
  };
  return {
    family: same('family') ? String(first.family || '') || null : null,
    fontSize: same('fontSize') ? positive(first.fontSize) : null,
    bold: same('weight') && first.weight !== undefined ? Number(first.weight) >= 600 : null,
    italic: same('style') && first.style !== undefined ? /italic|oblique/iu.test(String(first.style)) : null,
    color: same('color') ? textViewHex(first.color) : null,
    underline: decoration('underline'),
    strike: decoration('strike'),
  };
}

function isTextDescriptor(descriptor) {
  return String(descriptor?.nativeTypeName || descriptor?.typeName || '').toLowerCase() === 'text';
}

function weightIsBold(weight) {
  const text = String(weight ?? '').trim().toLowerCase();
  if (!text) return null;
  if (text === 'bold' || text === 'bolder') return true;
  if (text === 'normal' || text === 'lighter') return false;
  const number = finite(text);
  return number === null ? null : number >= 600;
}

function styleIsItalic(style) {
  const text = String(style ?? '').trim().toLowerCase();
  if (!text) return null;
  return text === 'italic' || text === 'oblique';
}

/**
 * The read view of one text object.
 * @param {{edit?: object|null, descriptor?: object|null, line?: object|null, item?: object|null}} input
 *   edit: the object's entry in doc.textEdits (the user's changes); descriptor: the PDFium inspection of the bound
 *   object (or text frame); line: the PDFium line item behind `textSource=pdfium`; item: the PDF.js row of the page.
 * @returns {{fields: object, origin: object, colorDefault: boolean, waiting: boolean}} every field a value or null.
 */
export function textObjectView({ edit = null, descriptor = null, line = null, item = null } = {}) {
  const fields = {};
  const origin = {};
  const set = (key, candidates) => {
    for (const [value, from] of candidates) {
      if (value === null || value === undefined) continue;
      fields[key] = value;
      origin[key] = from;
      return;
    }
    fields[key] = null;
    origin[key] = TEXT_VIEW_ORIGIN.UNKNOWN;
  };
  const { CONFIRMED, DRAFT, PAGE } = TEXT_VIEW_ORIGIN;
  const e = edit && typeof edit === 'object' && edit.deleted !== true ? edit : {};
  const d = descriptor && typeof descriptor === 'object' ? descriptor : null;
  const l = line && typeof line === 'object' ? line : null;
  const i = item && typeof item === 'object' ? item : {};
  const editRich = richStyle(e.richTextDocument);
  const liveRich = richStyle(d?.richTextDocument);
  const textObject = d && isTextDescriptor(d) ? d : null;
  const font = textObject?.font || null;

  // Place and text: the user's move or typing, then the line PDFium reads, then the page row.
  for (const key of ['x', 'y', 'w', 'h']) set(key, [[finite(e[key]), DRAFT], [finite(l?.[key]), CONFIRMED], [finite(i[key]), PAGE]]);
  set('text', [
    [typeof e.text === 'string' ? e.text : null, DRAFT],
    [typeof d?.richTextDocument?.text === 'string' ? d.richTextDocument.text : null, CONFIRMED],
    [typeof l?.text === 'string' ? l.text : null, CONFIRMED],
    [typeof i.text === 'string' ? i.text : typeof i.str === 'string' ? i.str : null, PAGE],
  ]);

  // Font: a face the user chose (fontOverride), the frame's recorded family, the PDF font PDFium loaded, the name the
  // page row read from the same font dictionary.
  const chosenFamily = e.fontOverride === true ? String(e.fontFamily || e.embeddedFontFamily || '') || null : null;
  set('fontFamily', [
    [chosenFamily, DRAFT],
    [editRich?.family || null, DRAFT],
    [liveRich?.family || null, CONFIRMED],
    [font ? String(font.family || font.substituteFamily || '') || null : null, CONFIRMED],
    [String(i.embeddedFontFamily || i.fontFamily || '') || null, PAGE],
  ]);
  set('fontName', [
    [chosenFamily, DRAFT],
    [font ? String(font.name || '').replace(/^[A-Z]{6}\+/u, '') || null : null, CONFIRMED],
    [String(i.pdfFontName || i.sourceFontName || '').replace(/^[A-Z]{6}\+/u, '') || null, PAGE],
  ]);
  set('fontSize', [
    [positive(e.fontSize), DRAFT],
    [editRich?.fontSize ?? null, DRAFT],
    [liveRich?.fontSize ?? null, CONFIRMED],
    [positive(d?.fontSize), CONFIRMED],
    [positive(l?.fontSize), CONFIRMED],
    [positive(i.fontSize), PAGE],
  ]);
  set('bold', [
    [weightIsBold(e.fontWeight), DRAFT],
    [editRich?.bold ?? null, DRAFT],
    [liveRich?.bold ?? null, CONFIRMED],
    [font && typeof font.bold === 'boolean' ? font.bold : null, CONFIRMED],
    [weightIsBold(i.fontWeight), PAGE],
  ]);
  set('italic', [
    [styleIsItalic(e.fontStyle), DRAFT],
    [editRich?.italic ?? null, DRAFT],
    [liveRich?.italic ?? null, CONFIRMED],
    [font && typeof font.italic === 'boolean' ? font.italic : null, CONFIRMED],
    [styleIsItalic(i.fontStyle), PAGE],
  ]);

  // Colour: only one the user chose overlays PDFium's; a colour in the edit nobody chose (a pixel probe, an old seed)
  // is not a value. The page row (PDF.js) has no paint at all.
  let colorDefault = false;
  const chosenColor = e.colorOverride === true ? textViewHex(e.color) : null;
  let liveColor = liveRich?.color || textViewHex(d?.color) || textViewHex(d?.fillColor);
  if (!liveColor && textObject) {
    liveColor = '#000000';
    colorDefault = true;
  }
  set('color', [[chosenColor, DRAFT], [editRich?.color ?? null, DRAFT], [liveColor || null, CONFIRMED]]);
  // Opacity: an object without a graphics state paints opaque (ISO 32000-1, 11.3.7.2 initial alpha 1).
  set('opacity', [
    [finite(e.opacity), DRAFT],
    // A text frame is a Form: `fillOpacity` is the Form's own (always 1), `opacity` its letters' (the worker projects it).
    [(d?.textFrame === true ? finite(d.opacity) : null) ?? finite(d?.fillOpacity) ?? finite(d?.opacity) ?? (d ? 1 : null), CONFIRMED],
  ]);
  // Decoration: a plain PDF text object has none; a frame records its runs.
  set('underline', [[editRich?.underline ?? null, DRAFT], [liveRich ? liveRich.underline : textObject ? false : null, CONFIRMED]]);
  set('strike', [[editRich?.strike ?? null, DRAFT], [liveRich ? liveRich.strike : textObject ? false : null, CONFIRMED]]);
  set('align', [
    [e.textBlock === true && e.textAlign ? String(e.textAlign) : null, DRAFT],
    [d?.textBlock === true || d?.block ? String(d.textAlign || d.block?.align || 'left') : null, CONFIRMED],
    [d && !d.textBlock && !d.block ? 'left' : null, CONFIRMED],
  ]);

  return Object.freeze({
    fields: Object.freeze(fields),
    origin: Object.freeze(origin),
    colorDefault,
    // The object's data from PDFium are not there yet (inspection running), or what is there carries no colour (a
    // capability record before the object's own descriptor): an action needing them waits.
    waiting: !d || fields.color === null,
  });
}

/**
 * The Inspector's item for a text layer with the view's look applied: the fields the controls show come from the view
 * only, unknown ones are empty ('' / absent) rather than a stand-in. Other fields (capabilities, rich text, binding)
 * stay the item's.
 */
export function itemWithTextObjectView(item = {}, view) {
  if (!view) return item;
  const f = view.fields;
  return {
    ...item,
    fontSize: f.fontSize ?? '',
    color: f.color ?? '',
    opacity: f.opacity ?? item.opacity,
    fontWeight: f.bold === null ? '' : f.bold ? '700' : '400',
    fontStyle: f.italic === null ? '' : f.italic ? 'italic' : 'normal',
  };
}
