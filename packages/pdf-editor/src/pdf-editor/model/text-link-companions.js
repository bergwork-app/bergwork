// A link annotation (/Subtype /Link) whose clickable area lies on a line of text belongs to that line: when the line
// moves, the area moves with it, in the same transaction and Undo step (pdf note moved-text-leaves-link-behind).
// Everything here is in PDF page space: rects are [left, bottom, right, top], bounds { left, bottom, right, top }.

export const LINK_ANNOTATION_SUBTYPE = 2;

// How much of a link's area has to lie on the line (grown a little, link areas are usually taller than the glyphs).
const MIN_SHARE_ON_TEXT = 0.6;

function area(left, bottom, right, top) {
  return Math.max(0, right - left) * Math.max(0, top - bottom);
}

/** True when most of the link's /Rect lies on the text's box. */
export function linkLiesOnText(rect, bounds) {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) return false;
  const values = ['left', 'bottom', 'right', 'top'].map(key => Number(bounds?.[key]));
  if (!values.every(Number.isFinite)) return false;
  const [left, bottom, right, top] = values;
  const height = Math.max(0, top - bottom);
  const growX = 2;
  const growY = Math.max(2, height * 0.3);
  const linkArea = area(rect[0], rect[1], rect[2], rect[3]);
  if (!(linkArea > 0)) return false;
  const shared = area(
    Math.max(rect[0], left - growX), Math.max(rect[1], bottom - growY),
    Math.min(rect[2], right + growX), Math.min(rect[3], top + growY),
  );
  return shared / linkArea >= MIN_SHARE_ON_TEXT;
}

/**
 * The page-space shift of a pure move from matrix `before` to `after` ([a, b, c, d, e, f]), or null when the
 * gesture also turned or scaled the object (then a link area is not simply shifted).
 */
export function pureTranslation(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length < 6 || after.length < 6) return null;
  const b = before.map(Number);
  const a = after.map(Number);
  if (![...a, ...b].every(Number.isFinite)) return null;
  for (let index = 0; index < 4; index += 1) if (Math.abs(a[index] - b[index]) > 1e-6) return null;
  const dx = a[4] - b[4];
  const dy = a[5] - b[5];
  return Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6 ? { dx, dy } : null;
}

/** The link annotations of one page read by readAnnotations ({ pages: [{ annotations }] }) that lie on `bounds`. */
export function linksOnText(readPage, bounds) {
  return (readPage?.annotations || []).filter(annotation =>
    Number(annotation?.subtype) === LINK_ANNOTATION_SUBTYPE && linkLiesOnText(annotation.rect, bounds));
}

// The target a link's writes go to, like every other annotation the editor did not create.
export function linkAnnotationTarget(link, pageIndex) {
  return Number(link?.objectNumber) > 0
    ? `annotation-object-${Number(link.objectNumber)}`
    : `annotation-page-${pageIndex}-index-${Number(link?.index)}`;
}

function linkLocator(link, pageIndex) {
  return Number(link?.objectNumber) > 0
    ? { pageIndex, annotationObjectNumber: Number(link.objectNumber) }
    : { pageIndex, annotationIndex: Number(link.index) };
}

/**
 * annotation.set commands that shift these links by (dx, dy), and their inverses (shift back), in the shape of
 * createPdfCommand's input. The caller wraps them; nothing else of a link (action, border, appearance) is touched.
 */
export function linkMoveCommandInputs(links, pageIndex, { dx, dy }, prefix) {
  const commands = [];
  const inverseCommands = [];
  for (const [index, link] of links.entries()) {
    const targetId = linkAnnotationTarget(link, pageIndex);
    const locator = linkLocator(link, pageIndex);
    commands.push({
      commandId: `${prefix}:link-${index + 1}`,
      targetId,
      payload: { ...locator, translate: { dx, dy } },
    });
    inverseCommands.unshift({
      commandId: `${prefix}:link-${index + 1}-inverse`,
      targetId,
      payload: { ...locator, translate: { dx: -dx, dy: -dy } },
    });
  }
  return { commands, inverseCommands };
}

// Pages known to have no link annotation at all, from the file the page came from (its PDF.js document → page index →
// count). The text move asks the engine for the page's links only when this does not say 0, so a move on a page
// without links stays as fast as before (no engine round trip). The editor's link layer fills it when it reads a page.
const linkCountsBySourcePdf = new WeakMap();

function sourcePdfOf(doc, page) {
  const source = doc?.sources?.find(item => item.id === page?.sourceId) || doc?.sources?.[0] || doc;
  return source?.pdf && typeof source.pdf === 'object' ? source.pdf : null;
}

function sourcePageIndexOf(page) {
  const index = Number.isSafeInteger(page?.pdfSourceIndex) ? page.pdfSourceIndex : page?.sourceIndex;
  return Number.isSafeInteger(index) ? index : null;
}

export function rememberSourcePageLinkCount(doc, page, count) {
  const pdf = sourcePdfOf(doc, page);
  const index = sourcePageIndexOf(page);
  if (!pdf || index == null) return;
  let counts = linkCountsBySourcePdf.get(pdf);
  if (!counts) linkCountsBySourcePdf.set(pdf, counts = new Map());
  counts.set(index, Math.max(0, Number(count) || 0));
}

/** 0 when the page certainly has no link annotation, a count when it has some, undefined when not known yet. */
export function sourcePageLinkCount(doc, page) {
  const pdf = sourcePdfOf(doc, page);
  const index = sourcePageIndexOf(page);
  return pdf && index != null ? linkCountsBySourcePdf.get(pdf)?.get(index) : undefined;
}
