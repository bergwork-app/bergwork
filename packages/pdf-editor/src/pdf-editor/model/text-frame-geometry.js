// Umbau U5b3: geometry of a text frame between display and PDF space: source rect and baseline of a patch, axis
// metrics of a rotated frame, quads, the resize patch with its minimum size, the width an edit needs, the overflow
// warning's area, and where a gesture starts. Moved verbatim out of pdf-tools-shell.jsx for the text line
// (ui/text-item.jsx); the shell imports what it still uses.
import { lineSpacingAround } from './text-items-from-inspection.js';
import { frameHeightToPageEdge, narrowsTextFrame, pageDimensions, sourceRectForDisplayRect, textAxisMetrics, textDisplayAngleRadians } from './source-edit-commands.js';
import { layoutTextBlock } from './text-layout.js';
import { firstFinite, normalizedDelta, transformRectForRotation } from './live-commit-runtime.js';
import { richTextDocumentForVerifiedFrame } from './rich-text-frame-projection.js';
import { fontFamilyForText, measuredTextMetrics } from '../text/font-preview.js';
import { lineOverflowIntoNeighbours } from '../text/line-overflow.js';
import { isLegacyTextAutofitFrame, materializeLegacyTextAutofitForResize } from './text-autofit-materialization.js';

export function objectAspectRatioForItem(doc, sourceId, item = {}, defaultValue = false) {
  const preference = doc.objectAspectRatios?.[sourceId] ||
    (item.legacySourceId ? doc.objectAspectRatios?.[item.legacySourceId] : undefined);
  return typeof preference?.keepAspectRatio === 'boolean' ? preference.keepAspectRatio : defaultValue;
}

export function coversMostOfPage(item, page, threshold = 0.9) {
  const size = pageDimensions(page || {});
  const pageArea = Math.max(1, Number(size.width || 0) * Number(size.height || 0));
  return Math.max(0, Number(item?.w || 0) * Number(item?.h || 0)) / pageArea >= threshold;
}

// Umbau U2d2: where a gesture on a text starts, from the text-object store instead of the DOM: the line's newest
// geometry draft (a drop the page has not rendered yet, U2d1), else its value in the store, else `current` (a line
// never edited). The store holds page units, so neither `style.left/top` nor the zoom is read. Other kinds keep
// predictedSourceEditFromElement.
export function predictedTextEditFromStore(current = {}, store, key, page) {
  const value = store?.latestDraft(key) || store?.getVisible(key) || current;
  const geometry = { x: Number(value.x), y: Number(value.y), w: Number(value.w), h: Number(value.h) };
  if (!Object.values(geometry).every(Number.isFinite)) return { ...current };
  return predictedSourceEditFromGeometry(current, geometry, page);
}

export function predictedSourceEditFromGeometry(current, geometry, page) {
  // React can still hold the last acknowledged local text-frame dimensions
  // while the compositor already shows a newer predicted AABB. Seed the next
  // gesture from both parts of the visible geometry; retaining stale
  // inlineSize/blockSize makes a rapid resize jump back to an older height.
  if (
    current.textBlock === true || current.textFrame === true ||
    Number.isFinite(Number(current.inlineSize)) || Number.isFinite(Number(current.blockSize))
  ) {
    const angle = textDisplayAngleRadians(current);
    const cos = Math.abs(Math.cos(angle));
    const sin = Math.abs(Math.sin(angle));
    const determinant = cos * cos - sin * sin;
    if (Math.abs(determinant) > 0.01) {
      const inlineSize = (cos * geometry.w - sin * geometry.h) / determinant;
      const blockSize = (cos * geometry.h - sin * geometry.w) / determinant;
      if (inlineSize > 0 && blockSize > 0) {
        geometry.inlineSize = inlineSize;
        geometry.blockSize = blockSize;
      }
    }
  }
  const target = targetSourceRectForPatch(page, current, geometry);
  const firstPlainTextGesture = current.textFrame !== true && !current.liveCommitted &&
    typeof current.sourceText === 'string';
  return {
    ...current,
    ...geometry,
    // A PDF.js semantic text item can span adjacent native objects beyond the
    // carrier's painted DOM box. Its first native commit must retain that
    // complete source locator; only predicted/owned frames derive a new
    // locator from compositor geometry.
    targetSourceX: firstPlainTextGesture
      ? firstFinite(current.targetSourceX, current.sourceX, target.x)
      : target.x,
    targetSourceY: firstPlainTextGesture
      ? firstFinite(current.targetSourceY, current.sourceY, target.y)
      : target.y,
    targetSourceW: firstPlainTextGesture
      ? firstFinite(current.targetSourceW, current.sourceW, target.w)
      : target.w,
    targetSourceH: firstPlainTextGesture
      ? firstFinite(current.targetSourceH, current.sourceH, target.h)
      : target.h,
  };
}

// The outline TextItem draws: the glyph box of a line frame (lineGlyphBox) moved with the frame, as long as the frame
// has the size the box was measured in and is upright; the frame itself otherwise.
// Returns `geometry` itself when the frame is shown (TextItem tells the two cases apart by identity).
// u4a1-review-leftovers: a box that follows its frame (`followsFrame`, set by a grip resize) keeps its distances to the
// frame's four edges at any frame size, so the frame a resize leaves stays the one shown while the grip was held.
export function textOutlineRect(geometry, glyphBox, angle = 0) {
  const box = glyphBox?.followsFrame ? glyphBoxFollowingFrame(glyphBox, geometry) : glyphBox;
  if (!box || Math.abs(Math.sin(angle)) > 1e-6 || Math.cos(angle) < 0 ||
      Math.abs(Number(geometry?.w) - box.forW) > 0.01 || Math.abs(Number(geometry?.h) - box.forH) > 0.01) {
    return geometry;
  }
  return { x: Number(geometry.x) + box.x, y: Number(geometry.y) + box.y, w: box.w, h: box.h };
}

// u4a1-review-leftovers (Florian: a jump is a blocker): the glyph box of a line carried to another size of its frame
// with the same distance to each edge, as the frame shows it while a grip resizes it, while it is edited (typing
// widens it) and after the resize. Null when the frame got smaller than those distances.
export function glyphBoxFollowingFrame(glyphBox, geometry) {
  const w = Number(geometry?.w), h = Number(geometry?.h);
  if (!glyphBox || !(w > 0) || !(h > 0)) return null;
  const right = glyphBox.forW - glyphBox.x - glyphBox.w, bottom = glyphBox.forH - glyphBox.y - glyphBox.h;
  const nextW = w - glyphBox.x - right, nextH = h - glyphBox.y - bottom;
  if (![glyphBox.x, glyphBox.y, right, bottom].every(Number.isFinite) || !(nextW > 0.5) || !(nextH > 0.5)) return null;
  return { x: glyphBox.x, y: glyphBox.y, w: nextW, h: nextH, forW: w, forH: h, followsFrame: true };
}

// selection-frame-through-neighbour-lines: the room (page units) between a line's box and the nearest other text above and
// below it that shares some of its width (Infinity without one). In a tight Writer paragraph (10.9 pt pitch, 2.1 pt
// between the glyph boxes) the selection frame drawn 4 px outside the glyphs ran through the neighbour lines; TextItem
// draws it inside this room. Text of the same line (beside it) and empty runs (no height) do not count.
// u4a1-leftovers-suspected-and-session: text the box covers over its middle (a frame a grip pulled over the next line)
// leaves the room as it is but sets `covers`: such a frame is as tight as one beside a near line (TextItem tints it).
export function textFrameNeighbourRoom(page, line, readNeighbourObjects = null, ownStableId = '') {
  const room = { top: Infinity, bottom: Infinity, covers: false };
  const left = Number(line?.x), top = Number(line?.y), w = Number(line?.w), h = Number(line?.h);
  if (typeof readNeighbourObjects !== 'function' || ![left, top].every(Number.isFinite) || !(w > 0) || !(h > 0)) return room;
  const objects = readNeighbourObjects() || [];
  const visit = (r, stableId) => {
    if (ownStableId && stableId === String(ownStableId)) return;
    if (!(r.w > 0.5) || !(r.h > 0.5) || r.x >= left + w || r.x + r.w <= left) return;
    if (r.y + r.h <= top + h * 0.25) room.top = Math.min(room.top, Math.max(0, top - (r.y + r.h)));
    else if (r.y >= top + h * 0.75) room.bottom = Math.min(room.bottom, Math.max(0, r.y - (top + h)));
    // Covered: its middle in the box's upper or lower third (text beside the line, in the same row, has it in the middle).
    else if (Math.abs(r.y + r.h / 2 - (top + h / 2)) > h / 6) room.covers = true;
  };
  // PDF-F47: Ctrl+A on a labelled plan asked this for 3000 lines against a 6000-object scene (18 million visits, about 1 s).
  // A scene above a few dozen objects is looked up through a column index of its text rectangles: only objects that share
  // the line's horizontal range are visited, with the same tests in the same aggregation (order does not matter).
  const index = Array.isArray(objects) && objects.length > NEIGHBOUR_INDEX_MIN ? textNeighbourIndex(page, objects) : null;
  if (!index) {
    for (const object of objects) {
      if (!object?.bbox || !/^text$/i.test(String(object.typeName || object.nativeTypeName || object.type || ''))) continue;
      visit(displayRectForSourceRect(page, object.bbox), String(object.stableId));
    }
    return room;
  }
  const first = Math.floor(left / NEIGHBOUR_INDEX_COLUMN);
  const last = Math.floor((left + w) / NEIGHBOUR_INDEX_COLUMN);
  for (let column = first; column <= last; column += 1) {
    for (const entry of index.columns.get(column) || []) {
      // Each entry once: in its own first column, or in the line's first column when it starts further left.
      if (entry.column !== column && !(column === first && entry.column < first)) continue;
      visit(entry.rect, entry.stableId);
    }
  }
  return room;
}

const NEIGHBOUR_INDEX_MIN = 64;
const NEIGHBOUR_INDEX_COLUMN = 64;
// Scene arrays are replaced, not changed, when the page's objects change (useMemo); the index lives as long as its array.
const neighbourIndexCache = new WeakMap();

function textNeighbourIndex(page, objects) {
  const key = `${Number(page?.width) || 0}|${Number(page?.height) || 0}|${Number(page?.rotation) || 0}`;
  let byPage = neighbourIndexCache.get(objects);
  if (!byPage) {
    byPage = new Map();
    neighbourIndexCache.set(objects, byPage);
  }
  const cached = byPage.get(key);
  if (cached && cached.size === objects.length) return cached;
  const columns = new Map();
  for (const object of objects) {
    if (!object?.bbox || !/^text$/i.test(String(object.typeName || object.nativeTypeName || object.type || ''))) continue;
    const rect = displayRectForSourceRect(page, object.bbox);
    // Entries the visit would drop anyway (no width or height, not a number) are left out.
    if (!(rect.w > 0.5) || !(rect.h > 0.5) || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) continue;
    const column = Math.floor(rect.x / NEIGHBOUR_INDEX_COLUMN);
    const end = Math.floor((rect.x + rect.w) / NEIGHBOUR_INDEX_COLUMN);
    const entry = { rect, stableId: String(object.stableId), column };
    for (let at = column; at <= end; at += 1) {
      const list = columns.get(at);
      if (list) list.push(entry);
      else columns.set(at, [entry]);
    }
  }
  const index = { columns, size: objects.length };
  byPage.set(key, index);
  return index;
}

// Rückmeldung 2026-12-01 (toenung): a tight line's tint follows the ground under the line, not the theme, like the frame.
// The 16 % selection blue barely shows on a dark fill (#1f2933: 1.26:1 against the fill), so a dark ground takes a light
// tint instead. Dark is a relative luminance under 0.18 (white text there stands ≥ 4.5:1, black text does not). The colour
// is the sampled ground beside the line (`rgb(…)`/`rgba(…)` or `#rrggbb`); anything unreadable counts as paper.
export const TINT_DARK_GROUND_LUMINANCE = 0.18;
export function tintGroundIsDark(color) {
  const text = String(color || '').trim();
  let rgb = null;
  const fn = text.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i);
  if (fn) {
    const alpha = fn[4] == null ? 1 : fn[4].endsWith('%') ? Number.parseFloat(fn[4]) / 100 : Number(fn[4]);
    if (!(alpha >= 0.5)) return false;
    rgb = [fn[1], fn[2], fn[3]].map(Number);
  } else {
    const hex = text.match(/^#([0-9a-f]{6})$/i);
    if (hex) rgb = [0, 2, 4].map(at => Number.parseInt(hex[1].slice(at, at + 2), 16));
  }
  if (!rgb || !rgb.every(Number.isFinite)) return false;
  const lin = (v) => { const c = Math.max(0, Math.min(255, v)) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]) < TINT_DARK_GROUND_LUMINANCE;
}

export function displayRectForSourceRect(page, rect) {
  return transformRectForRotation(
    rect,
    page?.width || rect.w || 0,
    page?.height || rect.h || 0,
    page?.rotation || 0,
  );
}

function sourceDeltaForDisplayDelta(page, dx = 0, dy = 0) {
  const d = normalizedDelta(-(page?.rotation || 0));
  if (d === 90) return { x: (page?.width || 0) - dy - (page?.width || 0), y: dx };
  if (d === 180) return { x: -dx, y: -dy };
  if (d === 270) return { x: dy, y: -dx };
  return { x: dx, y: dy };
}

function sourceSizeForDisplaySize(page, w = 0, h = 0) {
  return normalizedDelta(page?.rotation || 0) % 180 === 90
    ? { w: h, h: w }
    : { w, h };
}

function textSourceBaselineFallback(textLike = {}) {
  const x = firstFinite(textLike.sourceBaselineX, textLike.targetSourceBaselineX, textLike.sourceX, textLike.x, 0);
  const y = firstFinite(textLike.sourceY, textLike.y, 0);
  const candidateFontSize = firstFinite(
    textLike.primitives?.fontSize,
    textLike.sourceFontSize,
    textLike.fontSize,
  );
  const fontSize = Number.isFinite(candidateFontSize) && candidateFontSize > 0
    ? candidateFontSize
    : 12;
  const candidateBoxH = firstFinite(textLike.sourceH, textLike.h);
  const boxH = Number.isFinite(candidateBoxH) && candidateBoxH > 0
    ? candidateBoxH
    : fontSize;
  return {
    x,
    y: y + Math.min(boxH, fontSize * 0.74),
  };
}

export function textTargetSourceBaselineForPatch(page, current = {}, patch = {}) {
  const fallback = textSourceBaselineFallback(current);
  const baseX = firstFinite(current.targetSourceBaselineX, current.sourceBaselineX, fallback.x, 0);
  const baseY = firstFinite(current.targetSourceBaselineY, current.sourceBaselineY, fallback.y, 0);
  const nextX = patch.x ?? current.x ?? 0;
  const nextY = patch.y ?? current.y ?? 0;
  let dx = Number.isFinite(patch.x) ? nextX - (current.x ?? nextX) : 0;
  let dy = Number.isFinite(patch.y) ? nextY - (current.y ?? nextY) : 0;
  if (Object.prototype.hasOwnProperty.call(patch, 'inlineSize') ||
      Object.prototype.hasOwnProperty.call(patch, 'blockSize')) {
    const beforeAxis = physicalTextAxisMetrics(current);
    const afterAxis = physicalTextAxisMetrics({ ...current, ...patch });
    const beforeAabb = physicalTextAabbForAxis(beforeAxis.inlineSize, beforeAxis.blockSize, beforeAxis.angle);
    const afterAabb = physicalTextAabbForAxis(afterAxis.inlineSize, afterAxis.blockSize, afterAxis.angle);
    // Baselines follow the oriented local frame origin, not the minimum corner
    // of its page-aligned bounding box.
    dx -= afterAabb.minX - beforeAabb.minX;
    dy -= afterAabb.minY - beforeAabb.minY;
  }
  const delta = sourceDeltaForDisplayDelta(page, dx, dy);
  return {
    x: baseX + delta.x,
    y: baseY + delta.y,
  };
}

export function targetSourceRectForPatch(page, current = {}, patch = {}) {
  const baseX = Number.isFinite(current.targetSourceX) ? current.targetSourceX : (current.sourceX ?? current.x ?? 0);
  const baseY = Number.isFinite(current.targetSourceY) ? current.targetSourceY : (current.sourceY ?? current.y ?? 0);
  const nextX = patch.x ?? current.x ?? 0;
  const nextY = patch.y ?? current.y ?? 0;
  const dx = Number.isFinite(patch.x) ? nextX - (current.x ?? nextX) : 0;
  const dy = Number.isFinite(patch.y) ? nextY - (current.y ?? nextY) : 0;
  const delta = sourceDeltaForDisplayDelta(page, dx, dy);
  const changesSize = patch.transient !== true && (
    Object.prototype.hasOwnProperty.call(patch, 'w') ||
    Object.prototype.hasOwnProperty.call(patch, 'h')
  );
  const size = changesSize
    ? sourceSizeForDisplaySize(page, patch.w ?? current.w ?? 0, patch.h ?? current.h ?? 0)
    : null;
  const sourceW = current.targetSourceW || current.sourceW || current.w || 1;
  const sourceH = current.targetSourceH || current.sourceH || current.h || 1;
  const nextW = changesSize ? (size?.w || sourceW) : sourceW;
  const nextH = changesSize ? (size?.h || sourceH) : sourceH;
  // Inverse rotation of a rectangle depends on its size as well as its
  // position. Keep the requested display-space anchor fixed when resizing;
  // e.g. at 90 degrees display X = pageHeight - sourceY - sourceHeight.
  const rotation = normalizedDelta(page?.rotation || 0);
  const resizeOffsetX = changesSize && (rotation === 180 || rotation === 270) ? sourceW - nextW : 0;
  const resizeOffsetY = changesSize && (rotation === 90 || rotation === 180) ? sourceH - nextH : 0;
  return {
    x: baseX + delta.x + resizeOffsetX,
    y: baseY + delta.y + resizeOffsetY,
    // Pure movement must not re-derive the native dimensions from a PDF.js
    // display AABB. Even tiny extractor differences would otherwise become an
    // unintended horizontal/vertical scale in the PDFium commit.
    w: nextW,
    h: nextH,
  };
}

export function textTargetSourceRectForPatch(page, current = {}, patch = {}) {
  return targetSourceRectForPatch(page, current, patch);
}

// A draft the inline editor's commit writes as a text frame (text-block.replace or a styled frame): a paragraph in
// the text, a frame, or rich text (PDF-A15 step 2b).
export function pdfiumFrameDraft(current = {}, nextText = '') {
  return /[\r\n]/u.test(String(nextText ?? '')) || current.textBlock === true || current.textFrame === true ||
    !!current.richTextDocument || !!richTextDocumentForVerifiedFrame(current);
}

export function textAabbForAxis(inlineSize = 1, blockSize = 1, angle = 0) {
  const cos = Math.cos(angle || 0);
  const sin = Math.sin(angle || 0);
  return {
    w: Math.max(1, Math.abs(cos) * inlineSize + Math.abs(sin) * blockSize),
    h: Math.max(1, Math.abs(sin) * inlineSize + Math.abs(cos) * blockSize),
  };
}

export function textQuadForDisplayRect(textLike = {}, rect = textLike) {
  const axis = textAxisMetrics({ ...textLike, ...rect });
  if (Math.abs(axis.angle) < 0.01) return null;
  const cos = Math.cos(axis.angle);
  const sin = Math.sin(axis.angle);
  const local = [
    { x: 0, y: 0 },
    { x: cos * axis.inlineSize, y: sin * axis.inlineSize },
    {
      x: cos * axis.inlineSize - sin * axis.blockSize,
      y: sin * axis.inlineSize + cos * axis.blockSize,
    },
    { x: -sin * axis.blockSize, y: cos * axis.blockSize },
  ];
  const minX = Math.min(...local.map(point => point.x));
  const minY = Math.min(...local.map(point => point.y));
  return local.map(point => ({
    x: Number(rect.x || 0) + point.x - minX,
    y: Number(rect.y || 0) + point.y - minY,
  }));
}

export function quadBounds(points = []) {
  const valid = points.filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y));
  if (valid.length < 3) return null;
  const xs = valid.map(point => Number(point.x));
  const ys = valid.map(point => Number(point.y));
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    w: Math.max(0.000001, Math.max(...xs) - x),
    h: Math.max(0.000001, Math.max(...ys) - y),
  };
}

export function quadIsAxisAligned(points = [], epsilon = 0.35) {
  if (points.length !== 4) return true;
  return points.every((point, index) => {
    const next = points[(index + 1) % points.length];
    return Math.abs(Number(point.x) - Number(next.x)) <= epsilon ||
      Math.abs(Number(point.y) - Number(next.y)) <= epsilon;
  });
}

export function svgQuadPoints(points = []) {
  return points.map(point => `${Number(point.x).toFixed(3)},${Number(point.y).toFixed(3)}`).join(' ');
}

export function nativeRotatedDisplayQuad(page, object = {}) {
  const points = object?.pageQuad || object?.rotatedBounds;
  if (!Array.isArray(points) || points.length !== 4) return null;
  const viewBox = Array.isArray(page?.viewBox) && page.viewBox.length === 4
    ? page.viewBox.map(Number)
    : [0, 0, Number(page?.width || 0), Number(page?.height || 0)];
  return points.map(point => transformPointForRotation({
    x: Number(point.x) - (Number.isFinite(viewBox[0]) ? viewBox[0] : 0),
    y: (Number.isFinite(viewBox[3]) ? viewBox[3] : Number(page?.height || 0)) - Number(point.y),
  }, Number(page?.width || 0), Number(page?.height || 0), page?.rotation || 0));
}

export function textFrameOverflowHitQuad(page, item = {}, current = {}) {
  const overflow = current.textOverflow || current.block?.overflow || item.block?.overflow || 'visible';
  if (item.textFrame !== true || overflow !== 'visible') return null;
  // The painted quad belongs to the latest authoritative native inspection.
  // Never project it through an optimistic frame transform: during that gap a
  // missing overflow target is safer than a stale target over another object.
  const sameProjectedFrame = ['x', 'y', 'w', 'h'].every(key =>
    Number.isFinite(Number(item[key])) && Number.isFinite(Number(current[key])) &&
    Math.abs(Number(item[key]) - Number(current[key])) <= 0.001);
  const itemAngle = textDisplayAngleRadians(item);
  const currentAngle = textDisplayAngleRadians(current);
  const sameProjectedAngle = Math.abs(Math.sin(itemAngle - currentAngle)) <= 0.000001 &&
    Math.abs(Math.cos(itemAngle - currentAngle) - 1) <= 0.000001;
  if (!sameProjectedFrame || !sameProjectedAngle) return null;
  const displayQuad = nativeRotatedDisplayQuad(page, { pageQuad: item.paintedPageQuad });
  if (!displayQuad) return null;
  const bounds = quadBounds(displayQuad);
  if (!bounds || bounds.w <= 0 || bounds.h <= 0) return null;
  const frame = { x: Number(current.x), y: Number(current.y), w: Number(current.w), h: Number(current.h) };
  const epsilon = 0.001;
  const extendsOutsideFrame = bounds.x < frame.x - epsilon || bounds.y < frame.y - epsilon ||
    bounds.x + bounds.w > frame.x + frame.w + epsilon ||
    bounds.y + bounds.h > frame.y + frame.h + epsilon;
  if (!extendsOutsideFrame) return null;
  return displayQuad.map(point => ({ x: point.x - frame.x, y: point.y - frame.y }));
}

export function transformPointForRotation(point, width, height, delta) {
  const d = normalizedDelta(delta);
  if (d === 90) return { x: height - point.y, y: point.x };
  if (d === 180) return { x: width - point.x, y: height - point.y };
  if (d === 270) return { x: point.y, y: width - point.x };
  return { x: point.x, y: point.y };
}

export function sourcePointForDisplayPoint(page, point) {
  const display = pageDimensions(page || { rotation: 0, width: 0, height: 0 });
  return transformPointForRotation(point, display.width, display.height, -(page?.rotation || 0));
}

export function pdfPointForDisplayPoint(page, point) {
  const source = sourcePointForDisplayPoint(page, point);
  const viewBox = Array.isArray(page?.viewBox) && page.viewBox.length === 4
    ? page.viewBox.map(Number)
    : [0, 0, Number(page?.width || 0), Number(page?.height || 0)];
  return {
    x: (Number.isFinite(viewBox[0]) ? viewBox[0] : 0) + Number(source.x || 0),
    y: (Number.isFinite(viewBox[3]) ? viewBox[3] : Number(page?.height || 0)) - Number(source.y || 0),
  };
}

export function positiveTextFrameDimension(...values) {
  const value = values.find(candidate => Number.isFinite(Number(candidate)) && Number(candidate) > 0);
  return value == null ? 1 : Number(value);
}

export function textQuadAxisMetrics(points, angle = 0) {
  if (!Array.isArray(points) || points.length !== 4 || points.some(point =>
    !Number.isFinite(Number(point?.x)) || !Number.isFinite(Number(point?.y)))) return null;
  const cos = Math.cos(angle || 0);
  const sin = Math.sin(angle || 0);
  const inline = points.map(point => Number(point.x) * cos + Number(point.y) * sin);
  const block = points.map(point => Number(point.x) * -sin + Number(point.y) * cos);
  const inlineSize = Math.max(...inline) - Math.min(...inline);
  const blockSize = Math.max(...block) - Math.min(...block);
  return inlineSize > 0 && blockSize > 0 ? { inlineSize, blockSize } : null;
}

export function physicalTextAxisMetrics(textLike = {}) {
  // Native transform commits project their canonical displayed orientation in
  // degrees. `angle` remains the immutable PDF.js run angle and can therefore
  // still be zero after rotating the physical object.
  const angle = textDisplayAngleRadians(textLike);
  const rotatedInline = Math.abs(Math.sin(angle)) > 0.7;
  const unframed = textLike.textFrame !== true && textLike.textBlock !== true;
  const unframedAxisAligned = unframed && Math.abs(Math.sin(angle)) < 0.0005;
  const quadAxis = textQuadAxisMetrics(textLike.quad, angle);
  const rotatedNativeQuad = unframed && !unframedAxisAligned ? quadAxis : null;
  return {
    angle,
    inlineSize: positiveTextFrameDimension(
      unframedAxisAligned ? textLike.w : rotatedNativeQuad?.inlineSize,
      textLike.inlineSize,
      textLike.block?.width,
      quadAxis?.inlineSize,
      rotatedInline ? textLike.h : textLike.w,
      textLike.w,
    ),
    blockSize: positiveTextFrameDimension(
      unframedAxisAligned ? textLike.h : rotatedNativeQuad?.blockSize,
      textLike.blockSize,
      textLike.block?.height,
      quadAxis?.blockSize,
      rotatedInline ? textLike.w : textLike.h,
      textLike.h,
    ),
  };
}

export function physicalTextAabbForAxis(inlineSize, blockSize, angle = 0) {
  const cos = Math.cos(angle || 0);
  const sin = Math.sin(angle || 0);
  const corners = [
    { x: 0, y: 0 },
    { x: cos * inlineSize, y: sin * inlineSize },
    { x: cos * inlineSize - sin * blockSize, y: sin * inlineSize + cos * blockSize },
    { x: -sin * blockSize, y: cos * blockSize },
  ];
  const minX = Math.min(...corners.map(point => point.x));
  const minY = Math.min(...corners.map(point => point.y));
  const maxX = Math.max(...corners.map(point => point.x));
  const maxY = Math.max(...corners.map(point => point.y));
  return {
    minX,
    minY,
    w: positiveTextFrameDimension(maxX - minX),
    h: positiveTextFrameDimension(maxY - minY),
  };
}

// Warn while typing when an upright single line grows over neighbouring page
// content (the next column, a table cell) or off the page. Line editing does
// not reflow paragraphs, so this is the user's only signal before commit.
export function textLineOverflowWarning(page, current = {}, nextText = '', sourceText = '', readNeighbourObjects = null) {
  if (typeof readNeighbourObjects !== 'function' || current.textBlock === true || current.textFrame === true) return null;
  const next = String(nextText ?? '');
  const source = String(sourceText ?? '');
  if (/[\r\n]/u.test(next) || next === source || Math.abs(Number(current.angle || 0)) > 0.01) return null;
  // The browser preview font only approximates the PDF font; its width ratio
  // scales the measured PDF line instead of replacing it.
  const before = measuredTextMetrics(source, current)?.width;
  const after = measuredTextMetrics(next, current)?.width;
  if (!(before > 0) || !(after > 0)) return null;
  const line = { x: Number(current.x), y: Number(current.y), w: Number(current.w), h: Number(current.h) };
  const neighbours = [];
  for (const object of readNeighbourObjects() || []) {
    if (object?.nested || !object?.bbox) continue;
    neighbours.push({ ...displayRectForSourceRect(page, object.bbox), text: object.typeName === 'text' });
  }
  return lineOverflowIntoNeighbours({
    line, width: line.w * after / before, neighbours, pageWidth: pageDimensions(page).width, fontSize: Number(current.fontSize) || 0,
  });
}

/** The edit of a line with the distance of the lines around it, for the line Enter adds. */
export function withLineSpacing(page, current = {}) {
  if (current.lineSpacing || current.textFrame === true) return current;
  const lineSpacing = lineSpacingAround(page?.id, current.liveStableId || current.stableId);
  return lineSpacing ? { ...current, lineSpacing } : current;
}

// The largest and the smallest size of a text box's letters.
function letterSizes(value) {
  const sizes = (value?.richTextDocument?.runs || []).map(run => Number(run.style?.fontSize)).filter(size => size > 0);
  const own = sizes.length ? sizes : [Number(value?.fontSize) || 0];
  return { largest: Math.max(...own), smallest: Math.min(...own) };
}

/**
 * A text box that grows with what is typed (autoWidth) grows with its letters, too: at its old width a larger text broke in the middle of a
 * word. `room`: how wide it can be on its page. Null where nothing changes; a box with words of several sizes does not shrink.
 */
export function autoWidthFrameForSize(previous, next, room) {
  if (previous?.type !== 'text' || previous.autoWidth !== true || next?.autoWidth !== true || String(previous.text ?? '') !== String(next.text ?? '') ||
      ['w', 'h'].some(key => Number(previous[key]) !== Number(next[key]))) return null;
  const before = letterSizes(previous), after = letterSizes(next), ratio = after.largest / before.largest;
  if (!(before.largest > 0) || !(after.largest > 0) || Math.abs(ratio - 1) < 0.001 ||
      (ratio < 1 && (before.largest !== before.smallest || after.largest !== after.smallest))) return null;
  // As the box measures itself while it is typed in: the text, a letter's width of room, 8 pt; 2 pt below the lines.
  const wanted = Math.max(1, previous.w - 8) * ratio, width = Math.max(24, Math.min(Number(room) || Infinity, wanted + 8));
  const height = Math.max(1, previous.h - 2) * ratio * Math.max(1, Math.ceil(wanted / Math.max(1, width - 8) - 0.001)) + 2;
  return { w: width, h: height, ...(Number(previous.inlineSize) > 0 && Math.abs(Math.sin(textDisplayAngleRadians(previous))) < 0.0005 ? { inlineSize: width, blockSize: height } : {}) };
}

export function textWidthPatchForEdit(nextText, current, sourceText) {
  // A text frame owns its dimensions independently from its contents. Typing
  // reflows inside it; only explicit geometry controls may resize the frame.
  if (current.textBlock === true || current.textFrame === true) return {};
  // A PDF text object has no paragraph semantics. Sending a newline through
  // TEXT_REPLACE can paint a control-code glyph on the same baseline. Promote
  // explicit paragraphs to a real frame, retaining its physical axes/font size.
  if (/[\r\n]/.test(String(nextText))) {
    const axis = physicalTextAxisMetrics(current);
    // The new line stands as far below as the lines around it stand apart (withLineSpacing).
    return { textBlock: true, inlineSize: axis.inlineSize, blockSize: axis.blockSize,
      ...(Number(current.lineSpacing) > 0 && !(Number(current.lineHeight) > 0) ? { lineHeight: Number(current.lineSpacing) } : {}) };
  }
  if (nextText === sourceText) return {};
  const metrics = measuredTextMetrics(nextText, current);
  if (!metrics) return {};
  const paddingX = Math.max(4, (current.fontSize || current.h || 12) * 0.16);
  const paddingY = Math.max(2, (current.fontSize || current.h || 12) * 0.10);
  const angle = Number(current.angle || 0);
  const inlineSize = Math.max(8, metrics.width + paddingX);
  const blockSize = Math.max(8, metrics.height + paddingY);
  const aabb = textAabbForAxis(inlineSize, blockSize, angle);
  return {
    inlineSize,
    blockSize,
    w: Math.max(8, aabb.w),
    h: Math.max(8, aabb.h),
  };
}

// True when an edit makes an upright single line extend beyond the page that
// still held it before. Frames wrap, rotated text has its own geometry.
export function textLineLeavesPage(current = {}, widthPatch = {}, pageSize = {}) {
  if (current.textBlock === true || current.textFrame === true || widthPatch.textBlock === true) return false;
  if (Math.abs(Number(current.angle || 0)) > 0.01) return false;
  const pageWidth = Number(pageSize.width);
  const x = Number(current.x);
  const before = Number(current.w);
  const after = Number(widthPatch.w);
  if (![pageWidth, x, before, after].every(Number.isFinite) || !(pageWidth > 0)) return false;
  return x + after > pageWidth + 0.5 && x + before <= pageWidth + 0.5;
}

// A text frame never gets smaller than one line of its text is high and its
// widest character is wide. Below that the reflow has nowhere to put a glyph:
// every character overflows, and repeated resizing from such a degenerate
// frame is where text used to end up outside its box.
const textFrameMinimumCache = new Map();

function textFrameMinimumSize(edit = {}) {
  const runSizes = (edit.richTextDocument?.runs || [])
    .map(run => Number(run?.style?.fontSize)).filter(size => size > 0);
  const fontSize = Math.max(1, runSizes.length
    ? Math.max(...runSizes)
    : firstFinite(edit.primitives?.fontSize, edit.sourceFontSize, edit.fontSize, 12));
  const lineHeight = Number(edit.richTextDocument?.defaultParagraphStyle?.lineHeight) > 0
    ? Number(edit.richTextDocument.defaultParagraphStyle.lineHeight)
    : Number(edit.lineHeight) > 0 ? Number(edit.lineHeight) : 1.2;
  const text = String(edit.text ?? edit.currentText ?? edit.str ?? '');
  const family = typeof fontFamilyForText === 'function' ? fontFamilyForText(edit) : 'sans-serif';
  const weight = String(edit.fontWeight || '400');
  const style = edit.fontStyle === 'italic' ? 'italic' : 'normal';
  const characters = [...new Set([...text].filter(char => char.trim()))].slice(0, 96).join('');
  const key = `${family}|${weight}|${style}|${characters}`;
  let widestEm = textFrameMinimumCache.get(key);
  if (widestEm == null) {
    widestEm = 0.6;
    const context = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    if (context && characters) {
      // Measured large: at text sizes the canvas rounds advances to pixels.
      context.font = `${style} ${weight} 200px ${family}`;
      widestEm = Math.max(...[...characters].map(char => context.measureText(char).width)) / 200 || 0.6;
    }
    if (textFrameMinimumCache.size > 256) textFrameMinimumCache.clear();
    textFrameMinimumCache.set(key, widestEm);
  }
  return {
    inline: Math.max(8, fontSize * Math.min(1.6, Math.max(0.3, widestEm)) + 2),
    block: Math.max(8, fontSize * lineHeight),
  };
}

export function textEditResizePatch(edit, handle, dx, dy, nativeFrame = edit, pageBounds = null) {
  // A text handle changes the frame, never the glyph transform. Native PDF
  // text is promoted to the bounded reflow model on the first frame resize;
  // shrinking the font remains an explicit overflow choice in Properties.
  const axis = physicalTextAxisMetrics(edit);
  const cos = Math.cos(axis.angle);
  const sin = Math.sin(axis.angle);
  const inlineDelta = Number(dx || 0) * cos + Number(dy || 0) * sin;
  const blockDelta = Number(dx || 0) * -sin + Number(dy || 0) * cos;
  // typeof guard: unit harnesses evaluate this function in isolation.
  const minimum = typeof textFrameMinimumSize === 'function' ? textFrameMinimumSize(edit) : { inline: 8, block: 8 };
  // Once the user changes an axis it must have room for at least one glyph or
  // line. Do not expand the perpendicular axis of an already-tight native
  // frame: a pure-width reflow keeps its height and flat-handle placement.
  // A small epsilon absorbs rotated-coordinate roundoff.
  const changesInline = Math.abs(inlineDelta) > 0.000001;
  const changesBlock = Math.abs(blockDelta) > 0.000001;
  const minInline = changesInline
    ? minimum.inline
    : Math.min(minimum.inline, Math.max(8, axis.inlineSize));
  const minBlock = changesBlock
    ? minimum.block
    : Math.min(minimum.block, Math.max(8, axis.blockSize));
  let inlineSize = Math.max(minInline, axis.inlineSize + (handle.includes('w') ? -inlineDelta : inlineDelta));
  let blockSize = Math.max(minBlock, axis.blockSize + (handle.includes('n') ? -blockDelta : blockDelta));
  // The dragged edges stop at the page. Beyond it the page clips the frame's
  // handles, so the user could no longer grab them, and shrinking from the
  // opposite side then left the whole text outside the page. A frame that
  // already reaches past the page may shrink back but not grow further out.
  if (pageBounds && Math.abs(axis.angle) < 0.01 && pageBounds.width > 0 && pageBounds.height > 0) {
    const left = Number(edit.x || 0);
    const top = Number(edit.y || 0);
    const inlineRoom = handle.includes('w') ? left + axis.inlineSize : pageBounds.width - left;
    const blockRoom = handle.includes('n') ? top + axis.blockSize : pageBounds.height - top;
    inlineSize = Math.max(minInline, Math.min(inlineSize, Math.max(axis.inlineSize, inlineRoom)));
    blockSize = Math.max(minBlock, Math.min(blockSize, Math.max(axis.blockSize, blockRoom)));
  }
  if (edit.keepAspectRatio === true) {
    const inlineScale = inlineSize / Math.max(0.001, axis.inlineSize);
    const blockScale = blockSize / Math.max(0.001, axis.blockSize);
    const requestedScale = Math.abs(inlineScale - 1) >= Math.abs(blockScale - 1) ? inlineScale : blockScale;
    const scale = Math.max(requestedScale, minInline / Math.max(0.001, axis.inlineSize), minBlock / Math.max(0.001, axis.blockSize));
    inlineSize = axis.inlineSize * scale;
    blockSize = axis.blockSize * scale;
  }
  const appliedInlineDelta = handle.includes('w') ? axis.inlineSize - inlineSize : inlineSize - axis.inlineSize;
  const appliedBlockDelta = handle.includes('n') ? axis.blockSize - blockSize : blockSize - axis.blockSize;
  const originDx = (handle.includes('w') ? cos * appliedInlineDelta : 0) +
    (handle.includes('n') ? -sin * appliedBlockDelta : 0);
  const originDy = (handle.includes('w') ? sin * appliedInlineDelta : 0) +
    (handle.includes('n') ? cos * appliedBlockDelta : 0);
  const previousAabb = physicalTextAabbForAxis(axis.inlineSize, axis.blockSize, axis.angle);
  const nextAabb = physicalTextAabbForAxis(inlineSize, blockSize, axis.angle);
  const originX = Number(edit.x || 0) - previousAabb.minX;
  const originY = Number(edit.y || 0) - previousAabb.minY;
  const patch = {
    x: originX + originDx + nextAabb.minX,
    y: originY + originDy + nextAabb.minY,
    w: nextAabb.w,
    h: nextAabb.h,
    inlineSize,
    blockSize,
  };
  const materialized = materializeLegacyTextAutofitForResize(nativeFrame, edit) || {};
  if (isLegacyTextAutofitFrame(nativeFrame) && !Object.keys(materialized).length) return null;
  return {
    ...patch,
    ...materialized,
    fontSize: firstFinite(materialized.fontSize, edit.primitives?.fontSize, edit.sourceFontSize, edit.fontSize),
    textBlock: true,
    textFrame: true,
    textOverflow: materialized.textOverflow || edit.textOverflow || 'visible',
    preserveSourceAppearance: false,
  };
}

// The frame at another size along its text, its top left corner kept.
export function textLocalSizePatch(textLike = {}, axis = physicalTextAxisMetrics(textLike), inlineSize, blockSize) {
  const previousAabb = physicalTextAabbForAxis(axis.inlineSize, axis.blockSize, axis.angle);
  const nextAabb = physicalTextAabbForAxis(inlineSize, blockSize, axis.angle);
  return {
    inlineSize,
    blockSize,
    x: Number(textLike.x || 0) - previousAabb.minX + nextAabb.minX,
    y: Number(textLike.y || 0) - previousAabb.minY + nextAabb.minY,
    w: nextAabb.w,
    h: nextAabb.h,
  };
}

/**
 * PDF-D1: what the worker made of a frame that was made narrower (`growHeight`): its display box at the height it was
 * written with. Null when it kept the height that was asked for.
 */
export function grownTextFramePatch(asked, commands, descriptor) {
  const block = commands.find(command => command.payload?.block?.growHeight > 0)?.payload.block;
  const height = Number(descriptor?.block?.height);
  return block && height > Number(block.height) + 0.01
    ? textLocalSizePatch(asked, physicalTextAxisMetrics(asked), physicalTextAxisMetrics(asked).inlineSize, height) : null;
}

/**
 * PDF-D1: how the frame is shown from the moment the grip is let go until the worker has written it: as high as the browser
 * expects the wrapped lines to be. Without it the frame grew a moment later and its grips jumped away from the pointer.
 * The worker still gets the height that was asked for and finds the exact one. Null: it keeps its height.
 */
export function expectedGrownFrame(page, previous, next, measure = (value, size) => measuredTextMetrics(value, { ...next, primitives: null, fontSize: size })?.width) {
  if (!page || next?.textBlock !== true || (next.textOverflow || 'visible') !== 'visible' || !narrowsTextFrame(next, previous)) return null;
  const text = [next.currentText, next.text, next.sourceText, next.str].find(value => typeof value === 'string');
  const axis = physicalTextAxisMetrics(next);
  const fontSize = Number(firstFinite(next.primitives?.fontSize, next.fontSize, next.sourceFontSize));
  if (!text || !(fontSize > 0) || !Number.isFinite(measure('n', fontSize))) return null;
  let lines;
  try {
    ({ lines } = layoutTextBlock({ text, width: axis.inlineSize, height: axis.blockSize, fontSize,
      lineHeight: Number(next.lineHeight) > 0 ? Number(next.lineHeight) : 1.2, measureText: measure }));
  } catch { return null; }
  const height = Math.min(lines.at(-1).baselineY + fontSize * 0.35, frameHeightToPageEdge(page, next));
  if (lines.length < 2 || !(height > axis.blockSize + 0.01)) return null;
  const grown = textLocalSizePatch(next, axis, axis.inlineSize, height);
  if (!Number.isFinite(next.targetSourceH)) return grown;
  const source = sourceRectForDisplayRect(page, grown);
  return { ...grown, targetSourceX: source.x, targetSourceY: source.y, targetSourceW: source.w, targetSourceH: source.h };
}

/** The frame's box and its size along the text, as an edit names them. */
export const textFrameSizeOf = value => Object.fromEntries(['x', 'y', 'w', 'h', 'inlineSize', 'blockSize']
  .filter(key => Number.isFinite(value?.[key])).map(key => [key, value[key]]));

/** What the frame is after a change that let it grow: grown, or the size that was asked for. Null for any other change. */
export function writtenTextFramePatch(asked, commands, descriptor) {
  if (!commands.some(command => command.payload?.block?.growHeight > 0)) return null;
  return grownTextFramePatch(asked, commands, descriptor) || textFrameSizeOf(asked);
}
