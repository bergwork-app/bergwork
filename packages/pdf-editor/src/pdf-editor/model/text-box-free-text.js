// @ts-check
// Way A of new-text-box-lands-behind-drawn-shapes (piece 1): a text box that meets a drawn shape when it is created
// becomes a FreeText annotation whose /AP the normal text writer draws (op text-appearance in the worker), so it lies
// over the shape on screen, in print and in other programs. Pieces 2 (reopening) and 3 (editor paths) are in: the
// switch is on by default.

/**
 * localStorage key of the switch. On by default since pieces 2 and 3 (reopening, editor paths); the value `off` turns
 * it off (a text box on a shape is then page text behind the shape, as before way A).
 */
export const TEXT_BOX_FREE_TEXT_SWITCH = 'oo-pdf-text-over-shape';

/** @param {{ getItem(key: string): string | null } | null | undefined} [storage] */
export function textBoxFreeTextEnabled(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(TEXT_BOX_FREE_TEXT_SWITCH) !== 'off';
  } catch {
    return true;
  }
}

/** Drawn shapes are annotations of these subtypes (Rect, Ellipse, Arrow/Line, Draw, Polygon, Polyline). */
export const TEXT_BOX_FREE_TEXT_HOST_SHAPES = new Set(['square', 'circle', 'line', 'ink', 'polygon', 'polyline']);

/**
 * Whether a text box's frame meets a drawn shape of its page (any shape, filled or not; its box, the editor's own
 * test for what lies under what). `subtypeOf` gives an annotation's PDF subtype.
 * @param {Array<Record<string, any>>} annotations
 * @param {Record<string, any>} textBox
 * @param {(annotation: Record<string, any>) => string | null | undefined} subtypeOf
 */
export function textBoxMeetsDrawnShape(annotations, textBox, subtypeOf) {
  const x = Number(textBox?.x || 0);
  const y = Number(textBox?.y || 0);
  const w = Math.max(1, Number(textBox?.w || 0));
  const h = Math.max(1, Number(textBox?.h || 0));
  return (annotations || []).some(item => item && item.id !== textBox.id && item.pageId === textBox.pageId &&
    item.deleted !== true &&
    TEXT_BOX_FREE_TEXT_HOST_SHAPES.has(String(subtypeOf(item) || '').toLowerCase()) &&
    Number(item.x) < x + w && Number(item.x) + Math.max(1, Number(item.w || 0)) > x &&
    Number(item.y) < y + h && Number(item.y) + Math.max(1, Number(item.h || 0)) > y);
}

const NAME_PREFIX = 'fwtb-';

/** /NM of a text box's FreeText: the same for all its generations (one of them is on the page at a time). */
export function textBoxFreeTextName(annotationId) {
  return `${NAME_PREFIX}${String(annotationId || '').replace(/[^A-Za-z0-9_.-]/gu, '_')}`;
}

/** @param {unknown} name */
export function isTextBoxFreeTextName(name) {
  return typeof name === 'string' && name.startsWith(NAME_PREFIX) && name.length > NAME_PREFIX.length;
}

/** The Stable ID of one generation of a text box's FreeText (each generation is its own logical object). */
export function textBoxFreeTextGenerationTarget(annotationId, generation) {
  return `pdf-annotation-${annotationId}:freetext:${generation}`;
}

/**
 * A FreeText command of a text box (its own appearance): the browser's FreeText repair on Save must not touch it.
 * @param {{ payload?: Record<string, any> } | null | undefined} command
 */
export function isTextBoxFreeTextCommand(command) {
  return command?.payload?.textBoxAppearance === true || Boolean(command?.payload?.textOverlay);
}

/**
 * Removes from a pdf-lib document the generations of text box FreeTexts that are no longer on a page (an earlier
 * style, an undone insert, a deleted box) and everything only they use (/AP streams, font subsets): FPDFPage_RemoveAnnot
 * only detaches, and PDFium's save writes unreachable objects too. Only objects reachable from such a detached
 * FreeText (by its /NM) and not from the trailer are removed. Returns how many objects went.
 * @param {any} pdf a pdf-lib PDFDocument
 * @param {any} PDFLib the pdf-lib namespace
 */
export function dropDetachedTextBoxFreeTexts(pdf, PDFLib) {
  const { PDFRef, PDFDict, PDFArray, PDFName, PDFString, PDFHexString } = PDFLib;
  const context = pdf.context;
  const childrenOf = object => {
    if (object instanceof PDFDict) return [...object.values()];
    if (object instanceof PDFArray) return object.asArray();
    if (object?.dict instanceof PDFDict) return [...object.dict.values()];
    return [];
  };
  const reach = (roots, seen) => {
    const stack = [...roots];
    while (stack.length) {
      const value = stack.pop();
      if (value instanceof PDFRef) {
        if (seen.has(value.tag)) continue;
        seen.add(value.tag);
        const target = context.lookup(value);
        if (target) stack.push(target);
        continue;
      }
      stack.push(...childrenOf(value));
    }
    return seen;
  };
  const trailer = context.trailerInfo || {};
  const live = reach([trailer.Root, trailer.Info, trailer.Encrypt].filter(Boolean), new Set());
  const detached = [];
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (live.has(ref.tag) || !(object instanceof PDFDict)) continue;
    if (String(object.get(PDFName.of('Subtype')) || '') !== '/FreeText') continue;
    const name = object.get(PDFName.of('NM'));
    const text = name instanceof PDFString || name instanceof PDFHexString ? name.decodeText() : '';
    if (isTextBoxFreeTextName(text)) detached.push(ref);
  }
  if (!detached.length) return 0;
  // Through /P a detached FreeText reaches its page and the whole document: only its own subtree counts.
  const own = new Set();
  const stack = [...detached];
  while (stack.length) {
    const value = stack.pop();
    if (value instanceof PDFRef) {
      if (own.has(value.tag) || live.has(value.tag)) continue;
      own.add(value.tag);
      const target = context.lookup(value);
      if (target) stack.push(target);
      continue;
    }
    stack.push(...childrenOf(value));
  }
  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!own.has(ref.tag)) continue;
    context.delete(ref);
    removed += 1;
  }
  return removed;
}

// ---- Piece 2: reopening a saved text box FreeText as our text box -------------------------------------------------
// The FreeText carries, besides its /AP, a private entry /FWTextBox (a PDF text string holding JSON): what the editor
// needs to give the text box back (frame, rich text, style). Only a FreeText whose /NM is ours (`fwtb-…`) and whose
// /FWTextBox is a valid record for its /Contents and /Rect is taken as ours; any other stays a foreign FreeText.

export const TEXT_BOX_FREE_TEXT_RECORD_KEY = 'FWTextBox';
const RECORD_VERSION = 1;
const STYLE_KEYS = ['fontKey', 'fontWeight', 'fontStyle', 'fontSize', 'color', 'opacity', 'lineHeight', 'textAlign',
  'verticalAlign', 'textOverflow', 'fontResourceHash', 'fontResourceHashes',
  // A Text box (Markup, kind textbox): its face's names and its frame.
  'fontFamily', 'embeddedFontFamily', 'createdFreeText', 'textTurn', 'backgroundColor', 'borderColor', 'borderWidth'];
const boundsOf = value => {
  const bounds = value && ['left', 'bottom', 'right', 'top'].map(key => Number(value[key]));
  return bounds && bounds.every(Number.isFinite) && bounds[2] > bounds[0] && bounds[3] > bounds[1]
    ? { left: bounds[0], bottom: bounds[1], right: bounds[2], top: bounds[3] } : null;
};

/**
 * The record a generation writes into /FWTextBox: the frame and the appearance box in PDF user space, the text, its
 * rich text document (as the commit sent it) and the text box's style.
 * @param {{ frame: any, apBounds: any, textBox: Record<string, any>, richTextDocument?: any }} input
 */
export function textBoxFreeTextRecord({ frame, apBounds, textBox, richTextDocument = null }) {
  const style = {};
  for (const key of STYLE_KEYS) if (textBox?.[key] !== undefined) style[key] = textBox[key];
  return {
    v: RECORD_VERSION,
    frame: boundsOf(frame),
    ap: boundsOf(apBounds),
    text: String(textBox?.text || ''),
    style,
    ...(richTextDocument ? { richTextDocument } : {}),
  };
}

/**
 * Our record of a FreeText read back from a file, or null when it is not ours: the name must be ours, the record a
 * version-1 record for the same text, and its appearance box the size of the annotation's /Rect (another program may
 * have moved it: the frame moves along).
 * @param {{ name?: unknown, record?: unknown, contents?: unknown, rect?: any }} input rect in PDF user space
 */
export function parseTextBoxFreeTextRecord({ name, record, contents, rect }) {
  if (!isTextBoxFreeTextName(name) || typeof record !== 'string' || record.length > 4_000_000) return null;
  let value;
  try { value = JSON.parse(record); } catch { return null; }
  const frame = boundsOf(value?.frame);
  const ap = boundsOf(value?.ap);
  const actual = boundsOf(rect);
  if (value?.v !== RECORD_VERSION || !frame || !ap || !actual || typeof value.text !== 'string' ||
      value.text !== String(contents ?? '') || !value.style || typeof value.style !== 'object') return null;
  const close = (left, right) => Math.abs(left - right) <= 0.75;
  if (!close(ap.right - ap.left, actual.right - actual.left) || !close(ap.top - ap.bottom, actual.top - actual.bottom)) {
    return null;
  }
  const dx = actual.left - ap.left;
  const dy = actual.bottom - ap.bottom;
  const style = {};
  for (const key of STYLE_KEYS) if (value.style[key] !== undefined) style[key] = value.style[key];
  return {
    name: /** @type {string} */ (name),
    kind: value.kind === 'textbox' ? 'textbox' : 'text',
    text: value.text,
    frame: { left: frame.left + dx, bottom: frame.bottom + dy, right: frame.right + dx, top: frame.top + dy },
    ap: actual,
    style,
    richTextDocument: value.richTextDocument && typeof value.richTextDocument === 'object' ? value.richTextDocument : null,
  };
}

const escapeXml = value => String(value).replace(/[&<>"']/gu, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[char]);
const cssFamily = family => {
  const name = String(family || 'Helvetica').replace(/["\\;]/gu, '');
  return /^[A-Za-z0-9-]+$/u.test(name) ? name : `'${name.replace(/'/gu, '')}'`;
};
const cssColor = color => {
  const match = String(color || '').toLowerCase().match(/^#([0-9a-f]{6})/u);
  return match ? `#${match[1]}` : '#000000';
};
const cssNumber = value => String(Math.round(Number(value) * 100) / 100);
const ALIGN = { start: 'left', center: 'center', end: 'right', justify: 'justify', left: 'left', right: 'right' };

function spanCss(style) {
  const decoration = [style.decoration?.underline ? 'underline' : '', style.decoration?.strike ? 'line-through' : '']
    .filter(Boolean).join(' ');
  return [
    `font-family:${cssFamily(style.family)}`,
    `font-size:${cssNumber(style.fontSize)}pt`,
    `font-weight:${Number(style.weight) >= 600 ? 'bold' : 'normal'}`,
    `font-style:${['italic', 'oblique'].includes(style.style) ? 'italic' : 'normal'}`,
    `color:${cssColor(style.color)}`,
    ...(decoration ? [`text-decoration:${decoration}`] : []),
  ].join(';');
}

/**
 * /RC (rich text string, ISO 32000-1 12.7.3.4) and /DS (default style) of a text box: what a program that edits the
 * FreeText (Acrobat) starts from instead of /DA alone. Without a rich text document one style covers the text.
 * @param {{ text: string, richTextDocument?: any, fallback: { family: string, fontSize: number, weight?: string, style?: string, color: string, align?: string } }} input
 */
export function textBoxRichTextEntries({ text, richTextDocument = null, fallback }) {
  const body = String(text ?? '');
  const base = richTextDocument?.defaultCharacterStyle || {
    family: fallback.family, fontSize: fallback.fontSize, weight: fallback.weight || '400',
    style: fallback.style || 'normal', color: fallback.color,
  };
  const runs = Array.isArray(richTextDocument?.runs) && richTextDocument.text === body && richTextDocument.runs.length
    ? richTextDocument.runs : [{ start: 0, end: body.length, style: base }];
  const paragraphs = [];
  let start = 0;
  for (let index = 0; index <= body.length; index += 1) {
    if (index === body.length || body[index] === '\n') { paragraphs.push({ start, end: index }); start = index + 1; }
  }
  const paragraphAlign = index => ALIGN[richTextDocument?.paragraphs?.[index]?.style?.alignment ||
    richTextDocument?.defaultParagraphStyle?.alignment || fallback.align || 'start'] || 'left';
  const html = paragraphs.map((paragraph, index) => {
    const spans = runs.filter(run => run.end > paragraph.start && run.start < paragraph.end).map(run => {
      const piece = body.slice(Math.max(run.start, paragraph.start), Math.min(run.end, paragraph.end));
      return `<span style="${spanCss(run.style || base)}">${escapeXml(piece)}</span>`;
    }).join('');
    return `<p dir="ltr" style="text-align:${paragraphAlign(index)}">${spans}</p>`;
  }).join('');
  const rc = '<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" ' +
    'xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:APIVersion="Acrobat:11.0.0" xfa:spec="2.0.2" ' +
    `style="${spanCss(base)};text-align:${paragraphAlign(0)}">${html}</body>`;
  const ds = `font: ${Number(base.weight) >= 600 ? 'bold ' : ''}${['italic', 'oblique'].includes(base.style) ? 'italic ' : ''}` +
    `${cssNumber(base.fontSize)}pt ${cssFamily(base.family)}; text-align:${paragraphAlign(0)}; color:${cssColor(base.color)}`;
  return { rc, ds };
}
