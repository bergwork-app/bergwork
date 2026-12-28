// U1b (Umbau "eine Identität, ein Zustand"): the page's clickable texts from the PDFium inspection instead of PDF.js.
// The only source of the page's clickable texts since U1d2 (the PDF.js rows only show a page without its line list).
//
// Input: the whole-page inspection's `textLines` (pdfium-worker.js inspectionTextLines, U1a): one entry per visible
// line with its carrier `stableId`, its `members` (stableId + locator), text, page quad/bounds, baseline, angle, size
// and font. Output: the text items PdfPageContent hands to TextItem, shaped like textItemFromPdf / insertedNativeTextItems
// (pdf-tools-shell.jsx), keyed `<page>:txt:native:<stableId>` (item.id `native:<stableId>`).
//
// Identity: the item carries the line's stableId as `stableId` and `liveStableId` (nativeLayerTarget), so binding takes
// the explicit-id branch and never searches by text; a line of several objects carries its member ids
// (`textLineMemberStableIds`) for the worker's group binding. A line whose binding is not certain (a member without
// stableId, a status other than BOUND) stays visible but is locked (`identityLocked`, with the reason for the hint).
//
// Old keys (`<page>:txt:<pdf.js index>`) are not read (U1d4): a workspace written with them is refused when it opens
// (persistence/workspace-version.js).
//
// Pure: the shell's font and rotation helpers come in as `helpers` (closestFontKey, fontTraits, fontFamilyForKey,
// displayRectForSourceRect), so this module does not depend on the shell.

// RebindStatus.BOUND in the worker ('bound'); compared without case.
const BOUND = 'bound';

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

// A size keeps its real value when it is positive: a 0.5 pt text is 0.5 pt high in the item, the Properties fields
// and the frame (pdf-precision-properties "sub-point text frame"; U1b clamped it to 1 pt). Only a missing, zero or
// degenerate size falls back to 1 pt, so the item keeps a box to hit.
function positiveSize(value, fallback = 1) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function normalizedRightAngles(degrees = 0) {
  return ((Math.round(finite(degrees) / 90) * 90) % 360 + 360) % 360;
}

/** The page box the inspection's PDF user space is measured against (top-left origin for the shell's source space). */
function inspectionPageBox(inspection = {}, page = {}) {
  const box = inspection.pageBox || inspection.mediaBox || null;
  const left = Number.isFinite(Number(box?.left)) ? Number(box.left) : 0;
  const top = Number.isFinite(Number(box?.top))
    ? Number(box.top)
    : finite(inspection.unrotatedHeight, finite(page.height, finite(inspection.height)));
  return { left, top };
}

/** Why a line cannot be edited safely (null: it can). */
export function textLineIdentityProblem(line = {}) {
  if (!line.stableId) return 'This text has no unique PDF object identity yet, so it cannot be edited safely.';
  if (line.bindingStatus && String(line.bindingStatus).toLowerCase() !== BOUND) {
    return 'This text could not be matched to exactly one PDF object (it has a twin), so it is locked to keep the other unchanged.';
  }
  const members = Array.isArray(line.members) ? line.members : [];
  if (members.some(member => !member?.stableId)) {
    return 'Part of this text line has no unique PDF object identity, so the line is locked to keep other text unchanged.';
  }
  return null;
}

function fontStyleFromInspection(font = null) {
  if (!font) return {};
  // PDF.js's text styles give a generic family from the font flags (serif, monospace, sans-serif); closestFontKey
  // reads it beside the name.
  const generic = font.fixedPitch === true ? 'monospace' : font.serif === true ? 'serif' : 'sans-serif';
  return {
    name: String(font.name || ''),
    fontFamily: generic,
    loadedName: String(font.family || ''),
    fallbackName: String(font.substituteFamily || ''),
    bold: font.bold === true,
    italic: font.italic === true,
    black: font.black === true,
    ...(Number.isFinite(Number(font.weight)) && Number(font.weight) > 0 ? { weight: Number(font.weight) } : {}),
  };
}

function lineQuadInSource(line, box) {
  const quad = Array.isArray(line.pageQuad) && line.pageQuad.length === 4 ? line.pageQuad : null;
  if (quad) return quad.map(point => ({ x: finite(point?.x) - box.left, y: box.top - finite(point?.y) }));
  const bounds = line.pageBounds || {};
  return [
    { x: finite(bounds.left), y: finite(bounds.bottom) }, { x: finite(bounds.right), y: finite(bounds.bottom) },
    { x: finite(bounds.right), y: finite(bounds.top) }, { x: finite(bounds.left), y: finite(bounds.top) },
  ].map(point => ({ x: point.x - box.left, y: box.top - point.y }));
}

// The box PDF.js gives a run (textGeometryFromPdfItem): from the origin along the baseline to the run's end, 0.74 of
// the size above the baseline and 0.16 below. Editing, underline and drag measure from this box; PDFium's glyph-tight
// quad would move a committed line by a point.
function pdfJsLikeQuad(origin, angle, fontSize, inkQuad) {
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const px = -Math.sin(angle);
  const py = Math.cos(angle);
  const end = Math.max(...inkQuad.map(point => (point.x - origin.x) * ux + (point.y - origin.y) * uy));
  const width = Math.max(2, end);
  const ascent = fontSize * 0.74;
  const descent = fontSize * 0.16;
  return {
    quad: [
      { x: origin.x + px * -ascent, y: origin.y + py * -ascent },
      { x: origin.x + ux * width + px * -ascent, y: origin.y + uy * width + py * -ascent },
      { x: origin.x + ux * width + px * descent, y: origin.y + uy * width + py * descent },
      { x: origin.x + px * descent, y: origin.y + py * descent },
    ],
    inlineSize: width,
    blockSize: ascent + descent,
  };
}

function rectForQuad(quad) {
  const xs = quad.map(point => point.x);
  const ys = quad.map(point => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: positiveSize(Math.max(...xs) - x), h: positiveSize(Math.max(...ys) - y) };
}

// U1c: a line whose ink lies in pieces (a label over two table cells, one object or several): the worker's ink spans
// (pdfium-worker.js inspectionLineInkSpans, PDF x of an upright line, gaps of at least one em) as spans of the item's
// box (display units from its left edge), so the click surface follows the ink and not the empty run between them,
// where another object may lie. Each piece reaches a quarter em past its ink. Null without spans or on a turned line.
const INK_PIECE_PAD_EM = 0.25;
function inkPiecesForLine(line, box, toDisplayRect, source, display, fontSize) {
  const spans = Array.isArray(line?.inkSpans) ? line.inkSpans : null;
  if (!spans || spans.length < 2) return null;
  const pad = INK_PIECE_PAD_EM * fontSize;
  const pieces = [];
  for (const span of spans) {
    const left = finite(span?.left, NaN) - box.left;
    const right = finite(span?.right, NaN) - box.left;
    if (!Number.isFinite(left) || !Number.isFinite(right) || right <= left) return null;
    const rect = toDisplayRect({ x: left, y: source.y, w: right - left, h: source.h });
    const start = Math.max(0, rect.x - display.x - pad);
    const end = Math.min(display.w, rect.x + rect.w - display.x + pad);
    if (end > start) pieces.push({ x: start, w: end - start });
  }
  return pieces.length > 1 ? pieces : null;
}

// How far the lines around a line stand apart, in its own font sizes: to the next baseline below it in the same column, else
// above, of text of the same size. What Enter adds takes this distance. Upright lines only; undefined for a line that stands
// alone. Asked for when Enter needs it and no field of the item: a moved line would change its neighbours' items, and they
// were drawn anew with it.
const NEAREST_LINE = 0.8;
const FARTHEST_LINE = 2.2;
const LINES_KEPT_PAGES = 48;
const linesOfPage = new Map();
/** Keeps a page's whole line list for lineSpacingAround, lineCharacterStyles and lineFontInFile. */
export function rememberPageLines(pageId, lines) {
  linesOfPage.delete(pageId);
  linesOfPage.set(pageId, lines);
  if (linesOfPage.size > LINES_KEPT_PAGES) linesOfPage.delete(linesOfPage.keys().next().value);
}

export function lineSpacingAround(pageId, stableId) {
  const lines = linesOfPage.get(pageId) || [];
  const line = stableId ? lines.find(item => item?.stableId === stableId) : null;
  const size = finite(line?.fontSize);
  const upright = item => item?.baseline && item.pageBounds && item.kind !== 'frame' && finite(item.angle) === 0 && Number.isFinite(Number(item.baseline.y));
  if (!upright(line) || !(size > 0)) return undefined;
  const away = lines.filter(other => other !== line && upright(other) && Math.abs(finite(other.fontSize) / size - 1) < 0.1 &&
    other.pageBounds.left < line.pageBounds.right && other.pageBounds.right > line.pageBounds.left)
    .map(other => (line.baseline.y - other.baseline.y) / size)
    .filter(distance => Math.abs(distance) >= NEAREST_LINE && Math.abs(distance) <= FARTHEST_LINE);
  const below = away.filter(distance => distance > 0);
  const nearest = below.length ? Math.min(...below) : away.length ? -Math.max(...away) : 0;
  return nearest > 0 ? Math.round(nearest * 1000) / 1000 : undefined;
}

/** The font of a line as the inspection describes it: { name, embedded, serif, fixedPitch, bold, italic }, null when it is not known. */
export function lineFont(pageId, stableId) {
  return (stableId && linesOfPage.get(pageId)?.find(item => item?.stableId === stableId)?.font) || null;
}

/** Whether the font of a line is in the file: only then its own letters can be made bold or italic. */
export const lineFontInFile = (pageId, stableId) => lineFont(pageId, stableId)?.embedded === true;

/**
 * The words of a line made bold or italic in their own letters: [{ start, end, bold, italic }]. `text`: the text they are asked for,
 * which can be newer than the list (a style pressed right after typing): what was typed has the style of the letter before it, as
 * the kernel writes it.
 */
export function lineCharacterStyles(pageId, stableId, text = null) {
  const line = stableId ? linesOfPage.get(pageId)?.find(item => item?.stableId === stableId) : null;
  return stylesOnText(line?.characterStyles || [], String(line?.text ?? ''), text);
}

/**
 * Marked letters on the same text with other spaces around it: a PDF line can begin with a space, the line list and the field show it
 * without, the object and a frame made of it have it. Another text gives the range as it is.
 */
export function rangeOnSpacedText(range, whole) {
  const [text, target] = [String(range.text ?? ''), String(whole ?? '')];
  if (text === target || text.trim() !== target.trim()) return range;
  const leading = value => value.length - value.trimStart().length;
  const place = index => Math.min(target.length, Math.max(0, index + leading(target) - leading(text)));
  return { ...range, text: target, start: place(range.start), end: place(range.end) };
}

/**
 * The styles of a line's letters once those from `start` to `end` (whole characters, as the command counts, on the command's `text`)
 * have been made bold, italic or neither.
 */
function stylesWith(line, { start, end, text: commandText, bold, italic }) {
  const own = { bold: line.font?.bold === true, italic: line.font?.italic === true };
  const text = String(line.text ?? '');
  const written = typeof commandText === 'string' ? commandText : text;
  const place = count => Array.from(written).slice(0, count).join('').length;
  const { start: first, end: last } = rangeOnSpacedText({ start: place(start), end: place(end), text: written }, text);
  const letters = Array.from({ length: text.length }, (_, at) => {
    const now = (line.characterStyles || []).find(style => style.start <= at && at < style.end) || own;
    return at < first || at >= last ? now : { bold: bold ?? now.bold, italic: italic ?? now.italic };
  });
  const styles = [];
  for (const [at, now] of letters.entries()) {
    // A line made bold as a whole has a bold font itself: its letters are said to be bold all the same.
    if (!now.bold && !now.italic && !own.bold && !own.italic) continue;
    const before = styles.at(-1);
    if (before?.end === at && before.bold === now.bold && before.italic === now.italic) before.end = at + 1;
    else styles.push({ start: at, end: at + 1, bold: now.bold, italic: now.italic });
  }
  return styles;
}

function stylesOnText(styles, before, text) {
  if (!styles.length || text === null || text === before) return styles;
  let head = 0;
  while (head < before.length && head < text.length && before[head] === text[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < text.length - head && before[before.length - 1 - tail] === text[text.length - 1 - tail]) tail += 1;
  const more = text.length - before.length;
  const typed = more > -(before.length - tail - head) || text.length > head + tail;
  const last = before.length - tail;
  return styles.flatMap(style => {
    // What stands before the typed letters, or behind them when they begin the line.
    const continued = typed && (head > 0 ? style.start < head && style.end >= head : style.start <= last && style.end > last);
    const start = style.start < head || continued && head === 0 ? Math.min(style.start, head) : Math.max(style.start, last) + more;
    const end = continued ? Math.max(text.length - tail, style.end > last ? style.end + more : 0) : style.end <= head ? style.end : style.end > last ? style.end + more : head;
    return end > start ? [{ ...style, start, end }] : [];
  });
}

/**
 * The page's text items from its whole-page inspection, or null when the inspection carries no line list (a hit
 * inspection, a progressive batch, an older worker): the caller then keeps its PDF.js items.
 * @param {{id: string, rotation?: number, width?: number, height?: number}} page
 * @param {{textLines?: object[], pageBox?: object}} inspection
 * Umbau U5e S3: with `itemCache` (a WeakMap the caller keeps with its helpers), a line object read before under the
 * same page geometry, page box, id and carrier colour gives the same item object; the line list keeps its line objects
 * while they are unchanged (session-orchestrator.js textLinesWithPreservedIdentity, textLinesAfterObjectChange), so
 * one changed line builds one item. The items are what a whole build gives (the item is a function of these inputs).
 * @param {{excludedStableIds?: Set<string>, helpers?: object, itemCache?: WeakMap<object, object>}} options
 */
export function textItemsFromInspection(page, inspection, options = {}) {
  const lines = inspection?.textLines;
  if (!page?.id || !Array.isArray(lines)) return null;
  const {
    excludedStableIds = new Set(),
    helpers = {},
    itemCache = null,
  } = options;
  const fontKeyFor = helpers.closestFontKey || (() => 'helvetica');
  const traitsFor = helpers.fontTraits || (() => ({ fontWeight: '400', fontStyle: 'normal' }));
  const familyFor = helpers.fontFamilyForKey || (key => key);
  const toDisplayRect = helpers.displayRectForSourceRect || (rect => rect);
  const colorToHex = helpers.pdfiumColorToHex || (() => '#000000');
  const objectByStableId = new Map((inspection.objects || [])
    .filter(object => object?.stableId && object.typeName === 'text').map(object => [object.stableId, object]));
  const box = inspectionPageBox(inspection, page);
  const rotation = normalizedRightAngles(page.rotation || 0);
  const contextKey = itemCache
    ? [page.id, finite(page.width), finite(page.height), rotation, box.left, box.top].join('|')
    : '';
  const items = [];
  const usedIds = new Set();
  for (const line of lines) {
    // Validated Fernwork frames come from the shell's frame items (insertedNativeTextItems), with their rich text.
    if (!line || line.kind === 'frame') continue;
    const members = Array.isArray(line.members) ? line.members : [];
    const memberIds = members.map(member => member?.stableId || null);
    if ([line.stableId, ...memberIds].some(id => id && excludedStableIds.has(id))) continue;
    const text = String(line.text || '');
    if (!text.trim()) continue;
    const identityProblem = textLineIdentityProblem(line);
    const nativeToken = line.stableId
      ? `native:${line.stableId}`
      : `native:unbound:${line.carrierObjectId || members[0]?.locator?.objectId || items.length}`;
    let id = nativeToken;
    if (usedIds.has(id)) id = `${nativeToken}:${items.length}`;
    usedIds.add(id);
    const carrierObject = line.stableId ? objectByStableId.get(line.stableId) : null;
    // The item reads only its carrier's fill (`color`); callers pass the worker's descriptions or the scene objects.
    const carrierColor = carrierObject?.fillColor ? colorToHex(carrierObject.fillColor, '#000000') : null;
    const reusable = itemCache?.get(line);
    if (reusable && reusable.contextKey === contextKey && reusable.id === id && reusable.color === carrierColor) {
      items.push(reusable.item);
      continue;
    }
    const inkQuad = lineQuadInSource(line, box);
    const pdfAngle = finite(line.angle) * Math.PI / 180;
    const sourceAngle = Math.abs(pdfAngle) < 1e-6 ? 0 : -pdfAngle;
    const angle = sourceAngle + rotation * Math.PI / 180;
    const baseline = line.baseline && Number.isFinite(Number(line.baseline.x)) && Number.isFinite(Number(line.baseline.y))
      ? { x: Number(line.baseline.x) - box.left, y: box.top - Number(line.baseline.y) }
      : null;
    const inkBlock = positiveSize(Math.hypot(inkQuad[3].x - inkQuad[0].x, inkQuad[3].y - inkQuad[0].y));
    const fontSize = positiveSize(line.fontSize, inkBlock);
    const runBox = baseline ? pdfJsLikeQuad(baseline, sourceAngle, fontSize, inkQuad) : null;
    const quad = runBox ? runBox.quad : inkQuad;
    const source = rectForQuad(quad);
    const display = toDisplayRect(source);
    const inlineSize = runBox ? runBox.inlineSize
      : positiveSize(Math.hypot(inkQuad[1].x - inkQuad[0].x, inkQuad[1].y - inkQuad[0].y));
    const blockSize = runBox ? runBox.blockSize : inkBlock;
    // U2a/U1c: without PDFium font data the face stays unknown (no Helvetica, no 400/normal invented).
    const fontMeta = line.font ? fontStyleFromInspection(line.font) : null;
    const fontKey = fontMeta ? fontKeyFor(fontMeta, fontMeta.name || '') : undefined;
    const traits = fontMeta ? traitsFor(fontMeta, fontMeta.name || '') : null;
    const sourceFontName = String(line.font?.name || '');
    const memberStableIds = memberIds.length > 1 && !identityProblem ? memberIds : null;
    const inkPieces = Math.abs(angle) < 1e-6
      ? inkPiecesForLine(line, box, toDisplayRect, source, display, fontSize)
      : null;
    // A native line keeps its baseline box for editing and has its own outline, just like a line frame.
    const ink = runBox && !inkPieces && Math.abs(angle) < 1e-6 ? toDisplayRect(rectForQuad(inkQuad)) : null;
    items.push({
      id,
      ...(ink?.w > 0 && ink.h > 0 ? { sourceInkBox: { x: ink.x - display.x, y: ink.y - display.y,
        w: ink.w, h: ink.h, forW: display.w, forH: display.h } } : {}),
      textSource: 'pdfium',
      // A break inside a line is a space of its font (withoutBreaksOfTheLine): the text field would show two lines.
      str: text.replace(/\s*[\r\n]\s*/gu, ' '),
      text,
      originalText: text,
      currentText: text,
      sourceText: text,
      stableId: line.stableId || null,
      liveStableId: identityProblem ? null : line.stableId,
      objectId: line.carrierObjectId || members[0]?.locator?.objectId || null,
      objectIndex: Number.isInteger(Number(members[0]?.locator?.objectIndex)) ? Number(members[0].locator.objectIndex) : null,
      nativeLayerTarget: !identityProblem,
      textLineMemberStableIds: memberStableIds,
      logicalObjectCount: Math.max(1, members.length),
      ...(inkPieces ? { inkPieces } : {}),
      ...(identityProblem ? { identityLocked: true, identityLockedReason: identityProblem } : {}),
      x: display.x, y: display.y, w: display.w, h: display.h,
      sourceX: source.x, sourceY: source.y, sourceW: source.w, sourceH: source.h,
      targetSourceX: source.x, targetSourceY: source.y, targetSourceW: source.w, targetSourceH: source.h,
      sourceBaselineX: baseline?.x, sourceBaselineY: baseline?.y,
      targetSourceBaselineX: baseline?.x, targetSourceBaselineY: baseline?.y,
      inlineSize, blockSize, sourceInlineSize: inlineSize, sourceBlockSize: blockSize,
      fontSize, sourceFontSize: fontSize,
      primitives: { fontSize },
      angle, sourceAngle,
      ...(fontMeta ? {
        fontKey,
        fontFamily: familyFor(fontKey),
        fontWeight: traits.fontWeight,
        fontStyle: traits.fontStyle,
      } : {}),
      sourceFontName,
      embeddedFontFamily: sourceFontName,
      pdfFontName: sourceFontName,
      renderMode: Number.isFinite(Number(line.renderMode)) ? Number(line.renderMode) : null,
      ...(carrierColor != null ? { color: carrierColor } : {}),
    });
    itemCache?.set(line, { contextKey, id, color: carrierColor, item: items.at(-1) });
  }
  return items;
}

/**
 * U1c: the page's line list after one of its objects changed in a commit, without waiting for the next whole-page
 * inspection (pdf-tools-shell.jsx inspectionAfterCommittedEffects). `before`/`after` are the object's descriptors before
 * and after (after null: deleted or gone to another page). A line keyed by the object (its carrier) moves by the
 * object's move (same a–d, other e/f); a line of the object alone takes its new text and, when its matrix turned or
 * scaled, its new quad. A deleted member leaves its line; a line without members goes. Other lines stay as they are
 * (the same array when nothing changed). `characterStyle`: the bold or italic the commit gave to letters of the line. A step that comes
 * right after it asks for the line's styles: Underline made a frame of a bold line then, and the bold was gone (2026-12-26).
 */
export function textLinesAfterObjectChange(textLines, stableId, before, after, memberIds = null, characterStyle = null) {
  if (!Array.isArray(textLines) || !stableId) return textLines;
  const matrixOf = object => object?.pageMatrix || object?.matrix || null;
  const from = matrixOf(before);
  const to = matrixOf(after);
  const sameLinear = from && to && ['a', 'b', 'c', 'd'].every(key => Math.abs(finite(from[key]) - finite(to[key])) < 1e-6);
  const dx = sameLinear ? finite(to.e) - finite(from.e) : 0;
  const dy = sameLinear ? finite(to.f) - finite(from.f) : 0;
  const shift = point => point && { ...point, x: finite(point.x) + dx, y: finite(point.y) + dy };
  const shiftBounds = bounds => bounds && { ...bounds, left: finite(bounds.left) + dx, right: finite(bounds.right) + dx,
    bottom: finite(bounds.bottom) + dy, top: finite(bounds.top) + dy };
  let changed = false;
  const next = [];
  for (const line of textLines) {
    const members = Array.isArray(line?.members) ? line.members : [];
    const memberAt = members.findIndex(member => member?.stableId === stableId);
    if (line?.stableId !== stableId && memberAt < 0) {
      next.push(line);
      continue;
    }
    changed = true;
    if (!after) {
      const rest = members.filter(member => member?.stableId !== stableId);
      if (!rest.length) continue;
      next.push({ ...line, members: rest, ...(line.stableId === stableId ? { stableId: rest[0].stableId || null } : {}) });
      continue;
    }
    // The line was written anew: it is made of these objects now. Its old pieces are gone, and a next step that named them was refused.
    const kept = memberIds && line.stableId === stableId ? memberIds.map(id => members.find(member => member?.stableId === id) || { stableId: id }) : members;
    const alone = kept.length <= 1;
    // The object stands for the whole line, also for one of several pieces: then its size, box and quad are the line's.
    const whole = line.stableId === stableId && (alone || Number(after.logicalObjectCount) === kept.length);
    let moved = kept === members ? line : { ...line, members: kept };
    // The next step goes on from the line's size: with the old one a move sent it along and the smaller line was large again.
    if (whole && finite(after.fontSize) > 0 && after.fontSize !== line.fontSize) moved = { ...moved, fontSize: after.fontSize };
    if (sameLinear && (dx || dy) && (line.stableId === stableId || alone)) {
      moved = { ...moved, pageQuad: Array.isArray(line.pageQuad) ? line.pageQuad.map(shift) : line.pageQuad,
        pageBounds: shiftBounds(line.pageBounds), baseline: shift(line.baseline),
        ...(Array.isArray(line.inkSpans) ? { inkSpans: line.inkSpans.map(span => ({
          left: finite(span.left) + dx, right: finite(span.right) + dx })) } : {}) };
    } else if (!sameLinear && whole && Array.isArray(after.pageQuad)) {
      moved = { ...moved, pageQuad: after.pageQuad, pageBounds: after.pageBounds || line.pageBounds,
        baseline: to ? { x: finite(to.e), y: finite(to.f) } : line.baseline, inkSpans: undefined };
    }
    if (alone && typeof after.text === 'string' && after.text.trim() && after.text.trim() !== line.text) {
      const text = after.text.trim();
      moved = { ...moved, text, inkSpans: undefined, ...(line.characterStyles ? { characterStyles: stylesOnText(line.characterStyles, line.text, text) } : {}) };
    }
    if (characterStyle && line.stableId === stableId) moved = { ...moved, characterStyles: stylesWith(moved, characterStyle) };
    next.push(moved);
  }
  return changed ? next : textLines;
}

export const __test = { fontStyleFromInspection, lineQuadInSource, inspectionPageBox, inkPiecesForLine };
