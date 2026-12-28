import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isLegacyTextAutofitFrame, materializeLegacyTextAutofitForResize } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-autofit-materialization.js';
import { firstFinite } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/object-handle-styles.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/text-item.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = source.indexOf('function textEditClaimForRun(');
const end = source.indexOf('function pdfjsRowsUntilLineList(', start);
assert.ok(start >= 0 && end > start);
const { textEditClaimForRun, currentTextRunDisplayRect, textRunIsNotDeleted } = new Function('nativeLayerDisplayRect',
  `${source.slice(start, end)}; return { textEditClaimForRun, currentTextRunDisplayRect, textRunIsNotDeleted };`)(value => value);
const aliasStart = source.indexOf('function nativeTextFrameEditClaims(');
const aliasEnd = source.indexOf('function insertedNativeTextItems(', aliasStart);
assert.ok(aliasStart >= 0 && aliasEnd > aliasStart);
const { existingSourceIdForNativeTextFrame, nativeTextFrameIsNotDeleted } = new Function(
  `${source.slice(aliasStart, aliasEnd)}; return { existingSourceIdForNativeTextFrame, nativeTextFrameIsNotDeleted };`)();
const rectangleStart = source.indexOf('function targetSourceRectForPatch(');
// Umbau U5b3: the rectangle helpers moved into model/text-frame-geometry.js (read above); targetSourceRectForPatch ends
// before textTargetSourceRectForPatch there.
const rectangleEnd = source.indexOf('function textTargetSourceRectForPatch(', rectangleStart);
assert.ok(rectangleStart >= 0 && rectangleEnd > rectangleStart);
const rotationStart = source.indexOf('function normalizedDelta(');
const rotationEnd = source.indexOf('function firstFinite(', rotationStart);
assert.ok(rotationStart >= 0 && rotationEnd > rotationStart);
// Umbau U5a1: normalizedDelta and transformRectForRotation moved into model/live-commit-runtime.js (read above);
// the display/source rectangle helpers that followed them stay in the shell.
const displayRectStart = source.indexOf('function displayRectForSourceRect(');
const displayRectEnd = source.indexOf('function textSourceBaselineFallback(', displayRectStart);
assert.ok(displayRectStart >= 0 && displayRectEnd > displayRectStart);
const rotationHelpers = `${source.slice(rotationStart, rotationEnd)}\n${source.slice(displayRectStart, displayRectEnd)}`;
const { targetSourceRectForPatch, displayRectForSourceRect } = new Function(
  `${rotationHelpers}
   ${source.slice(rectangleStart, rectangleEnd)};
   return { targetSourceRectForPatch, displayRectForSourceRect };`)();
const overflowHitStart = source.indexOf('function nativeRotatedDisplayQuad(');
const overflowHitEnd = source.indexOf('function sourcePointForDisplayPoint(', overflowHitStart);
assert.ok(overflowHitStart >= 0 && overflowHitEnd > overflowHitStart);
const { textFrameOverflowHitQuad } = new Function('quadBounds', 'normalizedDelta', 'textDisplayAngleRadians',
  `${source.slice(overflowHitStart, overflowHitEnd)}; return { textFrameOverflowHitQuad };`)(points => {
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}, value => ((value % 360) + 360) % 360, value => Number(value.angle || 0));
// Umbau U5a2: textDisplayAngleRadians and textAxisMetrics moved into model/source-edit-commands.js (read above); the
// text geometry helpers that followed them stay in the shell, from pdfiumFrameDraft on.
const axisStart = source.indexOf('function textDisplayAngleRadians(');
const axisEnd = source.indexOf('function textFramePreviewCommandFor(', axisStart);
assert.ok(axisStart >= 0 && axisEnd > axisStart);
const axisRestStart = source.indexOf('function pdfiumFrameDraft(');
const axisRestEnd = source.indexOf('function quadBounds(', axisRestStart);
assert.ok(axisRestStart >= 0 && axisRestEnd > axisRestStart);
// Umbau U5b3: pdfiumFrameDraft .. textQuadForDisplayRect and positiveTextFrameDimension .. physicalTextAabbForAxis moved
// into model/text-frame-geometry.js, orientedTextContentStyle into interaction/object-handle-styles.js;
// textGeometryDimensions and textLocalDimensionPatch stay in the shell.
const orientedStyleStart = source.indexOf('function orientedTextContentStyle(');
const orientedStyleEnd = source.indexOf('function quadRotateZoneStyles(', orientedStyleStart);
assert.ok(orientedStyleStart >= 0 && orientedStyleEnd > orientedStyleStart);
const localDimensionStart = source.indexOf('function positiveTextFrameDimension(');
const localDimensionEnd = source.indexOf('function textLineOverflowWarning(', localDimensionStart);
assert.ok(localDimensionStart >= 0 && localDimensionEnd > localDimensionStart);
const shellDimensionStart = source.indexOf('function textGeometryDimensions(');
const shellDimensionEnd = source.indexOf('function sourceAngleForDisplayAngle(', shellDimensionStart);
assert.ok(shellDimensionStart >= 0 && shellDimensionEnd > shellDimensionStart);
// PDF-D1: textLocalSizePatch moved into model/text-frame-geometry.js.
const localSizeStart = source.indexOf('function textLocalSizePatch(');
const localSizeEnd = source.indexOf('\n}\n', localSizeStart) + 3;
assert.ok(localSizeStart >= 0 && localSizeEnd > localSizeStart);
const { textAabbForAxis, physicalTextAabbForAxis, physicalTextAxisMetrics, textQuadAxisMetrics, textGeometryDimensions, textLocalDimensionPatch, orientedTextContentStyle } = new Function(
  'firstFinite',
  `${source.slice(axisStart, axisEnd)};
   ${source.slice(axisRestStart, axisRestEnd)};
   ${source.slice(orientedStyleStart, orientedStyleEnd)};
   ${source.slice(localDimensionStart, localDimensionEnd)};
   ${source.slice(shellDimensionStart, shellDimensionEnd)};
   ${source.slice(localSizeStart, localSizeEnd)};
   return { textAabbForAxis, physicalTextAabbForAxis, physicalTextAxisMetrics, textQuadAxisMetrics, textGeometryDimensions, textLocalDimensionPatch, orientedTextContentStyle };`,
)((...values) => values.find(Number.isFinite));
// Umbau U5a1: firstFinite moved into model/live-commit-runtime.js and comes in as a parameter.
const baselineStart = source.indexOf('function textSourceBaselineFallback(');
const baselineEnd = source.indexOf('\nfunction targetSourceRectForPatch(', baselineStart);
assert.ok(baselineStart >= 0 && baselineEnd > baselineStart);
const { textSourceBaselineFallback, textTargetSourceBaselineForPatch } = new Function(
  'physicalTextAxisMetrics', 'physicalTextAabbForAxis', 'firstFinite',
  `${rotationHelpers}
   ${source.slice(baselineStart, baselineEnd)};
   return { textSourceBaselineFallback, textTargetSourceBaselineForPatch };`,
)(physicalTextAxisMetrics, physicalTextAabbForAxis, firstFinite);
const pointerResizeStart = source.indexOf('function textEditResizePatch(');
// Umbau U5b3: textEditResizePatch ends model/text-frame-geometry.js; the slice ends with it.
const pointerResizeEnd = source.indexOf('\n}\n', pointerResizeStart) + 2;
assert.ok(pointerResizeStart >= 0 && pointerResizeEnd > pointerResizeStart);
const { textEditResizePatch } = new Function('physicalTextAxisMetrics', 'physicalTextAabbForAxis', 'firstFinite',
  'isLegacyTextAutofitFrame', 'materializeLegacyTextAutofitForResize', 'textFrameMinimumSize',
  `${source.slice(pointerResizeStart, pointerResizeEnd)}; return { textEditResizePatch };`,
)(
  physicalTextAxisMetrics,
  physicalTextAabbForAxis,
  (...values) => values.find(Number.isFinite),
  isLegacyTextAutofitFrame,
  materializeLegacyTextAutofitForResize,
  item => item.testMinimum || { inline: 8, block: 8 },
);

test('frame projection resolves exact and canonical run edit provenance without crossing pages', () => {
  const page = { id: 'page-a' };
  const exact = { pageId: 'page-a', x: 11 };
  const canonical = { pageId: 'page-a', x: 22 };
  const legacyOtherPage = { pageId: 'page-b', x: 33 };
  const doc = { textEdits: {
    'explicit-source': exact,
    'page-a:txt:0': canonical,
    0: legacyOtherPage,
  } };
  assert.equal(textEditClaimForRun(doc, page, { id: 0, sourceId: 'explicit-source' }), exact);
  assert.equal(textEditClaimForRun(doc, page, { id: 0 }), canonical);
  assert.equal(textEditClaimForRun({ textEdits: { 0: legacyOtherPage } }, page, { id: 0 }), null);
  // U1d4: an edit under the bare run id (an older key) is not read, on this page either.
  const legacySamePage = { pageId: 'page-a', x: 44 };
  assert.equal(textEditClaimForRun({ textEdits: { 0: legacySamePage } }, page, { id: 0 }), null);
});

test('created annotation-backed Text has one handle while unclaimed and imported frames remain selectable', () => {
  const bindingStart = source.indexOf('function exactCreatedPageContentBinding(');
  const bindingEnd = source.indexOf('function layersWithCreatedPageContentBindings(', bindingStart);
  const insertedEnd = source.indexOf('function textEditClaimForRun(', aliasEnd);
  const glyphStart = source.indexOf('function lineFrameGlyphBounds(');
  const glyphEnd = source.indexOf('function lineGlyphBoxForInspection(', glyphStart);
  const [lineFrameGlyphBounds, lineGlyphBoxIn] = new Function(
    `${source.slice(glyphStart, glyphEnd)}; return [lineFrameGlyphBounds, lineGlyphBoxIn];`)();
  const project = new Function('existingSourceIdForNativeTextFrame', 'nativeTextFrameIsNotDeleted',
    'displayRectForSourceRect', 'normalizedDelta', 'firstFinite', 'pdfiumColorToHex', 'lineFrameGlyphBounds', 'lineGlyphBoxIn',
    `${source.slice(bindingStart, bindingEnd)}; ${source.slice(aliasEnd, insertedEnd)}; return insertedNativeTextItems;`,
  )(existingSourceIdForNativeTextFrame, nativeTextFrameIsNotDeleted, (_page, box) => box,
    value => value, (...values) => values.find(Number.isFinite), (_color, fallback) => fallback,
    lineFrameGlyphBounds, lineGlyphBoxIn);
  const page = { id: 'page-a', rotation: 0 };
  const paintedPageQuad = [{ x: 1, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 4 }, { x: 1, y: 4 }];
  const frame = stableId => ({ stableId, typeName: 'text', nested: false, textFrame: true,
    sourceBBox: { x: 1, y: 2, w: 40, h: 20 }, text: stableId, fontSize: 18,
    paintedPageQuad, paintedPageBounds: { left: 1, bottom: 2, right: 3, top: 4 },
    paintedLocalBounds: { left: 0, bottom: -10, right: 40, top: 20 },
    form: { childCount: 1, sampledChildren: [] } });
  const objects = [frame('owned'), frame('unclaimed')];
  const annotation = { id: 'created', pageId: page.id, type: 'text', liveStableId: 'owned', liveCommitted: true };
  assert.deepEqual(project({ annotations: [annotation] }, page, objects).map(item => item.stableId), ['unclaimed']);
  const projected = project({ annotations: [] }, page, objects)[0];
  assert.equal(projected.form.childCount, 1);
  // Umbau U4a1: a line turned into a frame (auto width, one line) carries its glyph box inside the frame rectangle,
  // read from PDFium's page bounds; a frame without auto width carries none.
  assert.equal(projected.lineGlyphBox, null);
  const line = { ...frame('line'), block: { autoWidth: true }, pageBounds: { left: 0, bottom: 0, right: 40, top: 20 },
    paintedPageBounds: { left: 1, bottom: 2, right: 39, top: 15 } };
  assert.deepEqual(project({ annotations: [] }, page, [line])[0].lineGlyphBox, { x: 1, y: 5, w: 38, h: 13, forW: 40, forH: 20 });
  // u4a1-leftovers-suspected-and-session: a frame that names no text is not known to be one line, and one whose
  // rich-text document holds two lines is none: both keep their frame.
  assert.equal(lineFrameGlyphBounds({ ...line, text: undefined }), null);
  assert.equal(lineFrameGlyphBounds({ ...line, text: 'line', richTextDocument: { text: 'line\nnext' } }), null);
  assert.deepEqual(lineFrameGlyphBounds({ ...line, text: undefined, richTextDocument: { text: 'line' } }), line.paintedPageBounds);
  assert.equal(projected.paintedPageQuad, paintedPageQuad);
  assert.deepEqual(projected.paintedLocalBounds, { left: 0, bottom: -10, right: 40, top: 20 });
  // A line moved onto this page from another (its key from there) and resized into a frame is drawn by TextEditObject;
  // the page's frames leave it out (note moved-line-second-object-after-resize). A key of this page keeps it.
  const movedHere = { pageId: page.id, liveStableId: 'owned' };
  assert.deepEqual(project({ annotations: [], textEdits: { 'page-b:txt:native:owned': movedHere } }, page, objects)
    .map(item => item.stableId), ['unclaimed']);
  for (const edit of [{ ...movedHere, deleted: true }, { ...movedHere, pageId: 'page-b' }]) {
    assert.deepEqual(project({ annotations: [], textEdits: { 'page-b:txt:native:owned': edit } }, page, objects)
      .map(item => item.stableId), ['owned', 'unclaimed']);
  }
  assert.deepEqual(project({ annotations: [], textEdits: { 'page-a:txt:native:owned': movedHere } }, page, objects)
    .map(item => item.stableId), ['owned', 'unclaimed']);
  for (const patch of [{ liveCommitted: false }, { imported: true, annotationIndex: 0 }, { pageId: 'page-b' }]) {
    assert.deepEqual(project({ annotations: [{ ...annotation, ...patch }] }, page, objects).map(item => item.stableId),
      ['owned', 'unclaimed']);
  }
});

test('frame projection applies current geometry only for the matched nondeleted run edit', () => {
  const run = { x: 1, y: 2, w: 30, h: 10 };
  assert.deepEqual(currentTextRunDisplayRect(run, { x: 5, y: 6, w: 40, h: 12 }),
    { x: 5, y: 6, w: 40, h: 12 });
  assert.equal(currentTextRunDisplayRect(run, { deleted: true, x: 99 }), run);
  assert.equal(textRunIsNotDeleted({ deleted: true }), false);
  assert.equal(textRunIsNotDeleted({ deleted: false }), true);
  assert.equal(textRunIsNotDeleted(null), true);
});

test('visible frame overflow uses only the authoritative painted quad and keeps frame geometry local', () => {
  const page = { width: 200, height: 300, viewBox: [0, 0, 200, 300], rotation: 0 };
  const item = {
    textFrame: true, x: 20, y: 30, w: 80, h: 20,
    block: { overflow: 'visible' },
    paintedPageQuad: [
      { x: 20, y: 230 }, { x: 100, y: 230 }, { x: 100, y: 270 }, { x: 20, y: 270 },
    ],
  };
  assert.deepEqual(textFrameOverflowHitQuad(page, item, item), [
    { x: 0, y: 40 }, { x: 80, y: 40 }, { x: 80, y: 0 }, { x: 0, y: 0 },
  ]);
  assert.equal(textFrameOverflowHitQuad(page, item, { ...item, textOverflow: 'clip' }), null);
  assert.equal(textFrameOverflowHitQuad(page, item, { ...item, x: 21 }), null,
    'an optimistic frame move must not leave a stale painted hit target');
  assert.equal(textFrameOverflowHitQuad(page, item, { ...item, angle: Math.PI / 6 }), null,
    'an optimistic rotation must not leave a stale painted hit target');
  assert.equal(textFrameOverflowHitQuad(page, { ...item, paintedPageQuad: null }, item), null);
});

test('paint wholly inside a frame adds no second hit surface and rotated page quads remain oriented', () => {
  const page = { width: 200, height: 300, viewBox: [0, 0, 200, 300], rotation: 90 };
  const item = {
    textFrame: true, x: 240, y: 10, w: 40, h: 80,
    block: { overflow: 'visible' },
    paintedPageQuad: [
      { x: 10, y: 220 }, { x: 90, y: 220 }, { x: 90, y: 280 }, { x: 10, y: 280 },
    ],
  };
  assert.deepEqual(textFrameOverflowHitQuad(page, item, item), [
    { x: -20, y: 0 }, { x: -20, y: 80 }, { x: 40, y: 80 }, { x: 40, y: 0 },
  ]);
  const inside = {
    ...item, x: 220, y: 10, w: 60, h: 80,
    paintedPageQuad: [
      { x: 10, y: 240 }, { x: 90, y: 240 }, { x: 90, y: 280 }, { x: 10, y: 280 },
    ],
  };
  assert.equal(textFrameOverflowHitQuad(page, inside, inside), null);
});

test('inline editing cannot retain the painted overflow pointer surface above its textarea', () => {
  assert.match(source, /const overflowHitQuad = !editing \? textFrameOverflowHitQuad\([\s\S]*?\{!editing && overflowHitQuad && \(/u);
  assert.match(source, /\$\{!editing && overflowHitQuad \? 'has-painted-overflow-hit' : ''\}/u);
  // The textarea may share a fragment with the positioned-run paint layer.
  assert.match(source, /\{editing \? \(\s*(?:<>\s*)?<textarea/u);
});

test('a second pointer-down edits a rich frame on the page like any text', () => {
  // Umbau U5b2: TextItem's drag lives in interaction/text-item-drag.js.
  const drag = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-item-drag.js', import.meta.url), 'utf8');
  const start = drag.indexOf('const startDrag = (event) => {');
  const end = drag.indexOf('const startResize = (event, handle) => {', start);
  assert.ok(start >= 0 && end > start);
  const startDrag = drag.slice(start, end);
  assert.doesNotMatch(startDrag, /onOpenInspector/u);
  assert.match(startDrag, /onStartEdit\(\{ type: 'sourceText'/u);
});

test('a converted native frame retains its unique live edit key for selection and Layers', () => {
  const page = { id: 'page-a' };
  const frame = { textFrame: true, stableId: 'native-bound-1' };
  const edit = { sourceId: 'page-a:txt:native:line-0', pageId: 'page-a', liveStableId: frame.stableId };
  const doc = { textEdits: { [edit.sourceId]: edit } };
  assert.equal(existingSourceIdForNativeTextFrame(doc, page, frame), edit.sourceId);
  // U1d4: an old PDF.js index key is not read.
  assert.equal(existingSourceIdForNativeTextFrame({ textEdits: {
    'page-a:txt:0': { ...edit, sourceId: 'page-a:txt:0' },
  } }, page, frame), null);
  assert.equal(existingSourceIdForNativeTextFrame(doc, page, { ...frame, textFrame: false }), null);
  assert.equal(existingSourceIdForNativeTextFrame(doc, { id: 'page-b' }, frame), null);
  assert.equal(existingSourceIdForNativeTextFrame({ textEdits: {
    [edit.sourceId]: { ...edit, deleted: true },
  } }, page, frame), null);
  assert.equal(nativeTextFrameIsNotDeleted({ textEdits: {
    [edit.sourceId]: { ...edit, deleted: true },
  } }, page, frame), false);
  assert.equal(nativeTextFrameIsNotDeleted(doc, page, frame), true);
});

test('frame source-key reuse never guesses between aliases or from a matching raw object id', () => {
  const page = { id: 'page-a' };
  const frame = { textFrame: true, stableId: 'native-bound-1' };
  const first = { sourceId: 'page-a:txt:native:line-0', pageId: page.id, liveStableId: frame.stableId };
  const second = { ...first, sourceId: 'page-a:txt:native:line-2' };
  assert.equal(existingSourceIdForNativeTextFrame({ textEdits: {
    [first.sourceId]: first, [second.sourceId]: second,
  } }, page, frame), null);
  assert.equal(nativeTextFrameIsNotDeleted({ textEdits: {
    [first.sourceId]: { ...first, deleted: true }, [second.sourceId]: second,
  } }, page, frame), true);
  assert.equal(existingSourceIdForNativeTextFrame({ textEdits: {
    [first.sourceId]: { ...first, liveStableId: '', objectId: frame.stableId },
  } }, page, frame), null);
  // The map key is canonical. A projected edit can briefly retain the source
  // field from the pre-promotion descriptor without changing its ownership.
  assert.equal(existingSourceIdForNativeTextFrame({ textEdits: {
    [first.sourceId]: { ...first, sourceId: second.sourceId },
  } }, page, frame), first.sourceId);
});

test('canonical geometry preserves existing positive sub-point dimensions on move and resize', () => {
  const current = { x: 10, y: 20, w: 0.25, h: 0.5, sourceW: 0.25, sourceH: 0.5 };
  assert.deepEqual(targetSourceRectForPatch({}, current, { x: 12 }),
    { x: 12, y: 20, w: 0.25, h: 0.5 });
  assert.deepEqual(targetSourceRectForPatch({}, current, { h: 0.75 }),
    { x: 10, y: 20, w: 0.25, h: 0.75 });
  assert.deepEqual(targetSourceRectForPatch({ rotation: 90 }, { ...current, w: 0.5, h: 0.25 }, { w: 0.75 }),
    { x: 10, y: 19.75, w: 0.25, h: 0.75 });
  // The worker must still reject an unrepresentable magnitude, not receive an
  // unrelated default dimension after the source-rectangle conversion.
  assert.equal(targetSourceRectForPatch({}, current, { h: Infinity }).h, Infinity);
});

test('sub-point text baseline fallback scales with the actual font and box at page rotations', () => {
  const current = {
    x: 10, y: 20, sourceX: 3, sourceY: 4, sourceW: 8, sourceH: 0.4,
    w: 8, h: 0.4, fontSize: 0.5, sourceFontSize: 0.5,
    primitives: { fontSize: 0.5 },
  };
  assert.deepEqual(textSourceBaselineFallback(current), { x: 3, y: 4.37 });
  assert.deepEqual(textTargetSourceBaselineForPatch({ rotation: 0 }, current, { x: 12, y: 23 }), {
    x: 5,
    y: 7.37,
  });
  assert.deepEqual(textTargetSourceBaselineForPatch({ width: 612, rotation: 90 }, current, { x: 12, y: 23 }), {
    x: 6,
    y: 2.37,
  });
  const missingMetrics = textSourceBaselineFallback({ sourceX: 3, sourceY: 4, sourceH: 0, fontSize: NaN });
  assert.equal(missingMetrics.x, 3);
  assert.ok(Math.abs(missingMetrics.y - 12.88) < 1e-12);
  const explicit = {
    ...current,
    sourceBaselineX: 30,
    sourceBaselineY: 40,
    targetSourceBaselineX: 50,
    targetSourceBaselineY: 60,
  };
  assert.deepEqual(textSourceBaselineFallback(explicit), { x: 30, y: 4.37 });
  assert.deepEqual(textTargetSourceBaselineForPatch({ rotation: 0 }, explicit, { x: 12, y: 23 }), {
    x: 52,
    y: 63,
  });
  assert.deepEqual(textTargetSourceBaselineForPatch({ width: 612, rotation: 90 }, explicit, { x: 12, y: 23 }), {
    x: 53,
    y: 58,
  });
});

test('resizing preserves the requested display anchor at every page rotation and handle', () => {
  const native = { x: 10, y: 20, w: 30, h: 40 };
  for (const rotation of [0, 90, 180, 270]) {
    const page = { width: 612, height: 792, rotation };
    const display = displayRectForSourceRect(page, native);
    const current = { ...display, targetSourceX: native.x, targetSourceY: native.y,
      targetSourceW: native.w, targetSourceH: native.h };
    for (const change of [
      { w: display.w + 20 }, { h: display.h + 20 },
      { x: display.x - 20, w: display.w + 20 },
      { y: display.y - 20, h: display.h + 20 },
      { x: display.x - 20, y: display.y - 20, w: display.w + 20, h: display.h + 20 },
      { x: display.x + 7, y: display.y - 9 },
    ]) {
      assert.deepEqual(displayRectForSourceRect(page, targetSourceRectForPatch(page, current, change)),
        { ...display, ...change }, `rotation ${rotation}: ${JSON.stringify(change)}`);
    }
  }
});

test('numeric text dimensions remain local frame axes at arbitrary angles', () => {
  for (const degrees of [30, 45, 135]) {
    const angle = degrees * Math.PI / 180;
    const initialAabb = textAabbForAxis(100, 20, angle);
    const item = { x: 12, y: 34, ...initialAabb, angle, inlineSize: 100, blockSize: 20 };
    const displayed = textGeometryDimensions(item);
    assert.equal(displayed.w, 100);
    assert.equal(displayed.h, 20);
    assert.equal(displayed.x, 12);
    assert.equal(displayed.y, 34);

    const widthPatch = textLocalDimensionPatch(item, 'w', 130);
    assert.equal(widthPatch.inlineSize, 130);
    assert.equal(widthPatch.blockSize, 20);
    assert.deepEqual(
      { w: widthPatch.w, h: widthPatch.h },
      textAabbForAxis(130, 20, angle),
    );
    const priorGeometry = physicalTextAabbForAxis(100, 20, angle);
    const widthGeometry = physicalTextAabbForAxis(130, 20, angle);
    assert.equal(widthPatch.x, item.x - priorGeometry.minX + widthGeometry.minX);
    assert.equal(widthPatch.y, item.y - priorGeometry.minY + widthGeometry.minY);
    const heightPatch = textLocalDimensionPatch({ ...item, ...widthPatch }, 'h', 35);
    assert.equal(heightPatch.inlineSize, 130);
    assert.equal(heightPatch.blockSize, 35);
    assert.deepEqual(
      { w: heightPatch.w, h: heightPatch.h },
      textAabbForAxis(130, 35, angle),
    );
  }
});

test('a second dimension edit preserves the first committed frame axis over stale block metadata', () => {
  const item = {
    x: 72,
    y: 120,
    w: 240,
    h: 60,
    angle: 0,
    textFrame: true,
    textBlock: true,
    inlineSize: 240,
    blockSize: 60,
    // The optimistic layer may briefly retain the prior native block while
    // the exact committed local axes already own the user's first edit.
    block: { width: 76, height: 22 },
  };
  assert.deepEqual(textGeometryDimensions(item), { ...item, w: 240, h: 60 });
  const heightPatch = textLocalDimensionPatch(item, 'h', 22);
  assert.equal(heightPatch.inlineSize, 240);
  assert.equal(heightPatch.blockSize, 22);
  assert.equal(heightPatch.x, 72);
  assert.equal(heightPatch.y, 120);
  assert.equal(heightPatch.w, 240);
  assert.equal(heightPatch.h, 22);
});

test('a rotated native text quad supplies local dimensions when frame metadata is absent', () => {
  for (const degrees of [30, 45, 135]) {
    const angle = degrees * Math.PI / 180;
    const cos = Math.cos(angle); const sin = Math.sin(angle);
    const quad = [[0, 0], [164.7, 0], [164.7, 15.1], [0, 15.1]].map(([x, y]) => ({
      x: 80 + cos * x - sin * y,
      y: 120 + sin * x + cos * y,
    }));
    const axis = textQuadAxisMetrics(quad, angle);
    assert.ok(Math.abs(axis.inlineSize - 164.7) < 1e-9);
    assert.ok(Math.abs(axis.blockSize - 15.1) < 1e-9);
    const bounds = physicalTextAabbForAxis(164.7, 15.1, angle);
    // Legacy post-rotation projections stored the AABB itself in these axis
    // fields. A verified native quad must outrank those stale values.
    const item = { x: 80 + bounds.minX, y: 120 + bounds.minY, w: bounds.w, h: bounds.h,
      angle: 0, orientationDegrees: degrees, quad, inlineSize: bounds.w, blockSize: bounds.h };
    const displayed = textGeometryDimensions(item);
    assert.ok(Math.abs(displayed.w - 164.7) < 1e-9);
    assert.ok(Math.abs(displayed.h - 15.1) < 1e-9);
    const style = orientedTextContentStyle({ ...item, inlineSize: 164.7, blockSize: 15.1 }, 1);
    assert.match(style.transform, /^matrix\(/);
    assert.ok(Math.abs(style.width - 164.7) < 1e-9);
    assert.ok(Math.abs(style.height - 15.1) < 1e-9);
    const widthPatch = textLocalDimensionPatch(item, 'w', 180);
    assert.ok(Math.abs(widthPatch.blockSize - 15.1) < 1e-9);
  }
});

test('numeric text dimensions preserve existing positive sub-point frame axes', () => {
  const item = { x: 4, y: 5, w: 0.5, h: 0.75, angle: 0, inlineSize: 0.5, blockSize: 0.75 };
  const displayed = textGeometryDimensions(item);
  assert.equal(displayed.w, 0.5);
  assert.equal(displayed.h, 0.75);
  const widthPatch = textLocalDimensionPatch(item, 'w', 0.625);
  assert.equal(widthPatch.inlineSize, 0.625);
  assert.equal(widthPatch.blockSize, 0.75);
  assert.equal(widthPatch.w, 0.625);
  assert.equal(widthPatch.h, 0.75);
});

test('oriented text corner drags use local deltas and preserve the opposite corner', () => {
  for (const degrees of [30, 45, 135]) {
    const angle = degrees * Math.PI / 180;
    const initial = physicalTextAabbForAxis(120, 24, angle);
    const item = { x: 50 + initial.minX, y: 70 + initial.minY, w: initial.w, h: initial.h,
      inlineSize: 120, blockSize: 24, orientationDegrees: degrees, textFrame: true };
    const corner = (state, handle) => {
      const axis = { inlineSize: state.inlineSize, blockSize: state.blockSize };
      const cos = Math.cos(angle); const sin = Math.sin(angle);
      const bounds = physicalTextAabbForAxis(axis.inlineSize, axis.blockSize, angle);
      const origin = { x: state.x - bounds.minX, y: state.y - bounds.minY };
      const local = { nw: [0, 0], ne: [axis.inlineSize, 0], se: [axis.inlineSize, axis.blockSize], sw: [0, axis.blockSize] }[handle];
      return { x: origin.x + cos * local[0] - sin * local[1], y: origin.y + sin * local[0] + cos * local[1] };
    };
    for (const [handle, opposite] of [['nw', 'se'], ['ne', 'sw'], ['se', 'nw'], ['sw', 'ne']]) {
      const fixed = corner(item, opposite);
      const patch = textEditResizePatch(item, handle, 19, -11);
      const after = corner({ ...item, ...patch }, opposite);
      assert.ok(Math.abs(after.x - fixed.x) < 1e-9, `${degrees} ${handle} opposite x`);
      assert.ok(Math.abs(after.y - fixed.y) < 1e-9, `${degrees} ${handle} opposite y`);
      assert.equal(patch.fontSize, undefined);
      assert.equal(patch.textBlock, true);
    }
  }
});

test('locked text corner drags preserve the local frame ratio without scaling glyphs', () => {
  const angle = 30 * Math.PI / 180;
  const initial = physicalTextAabbForAxis(120, 24, angle);
  const item = {
    x: 50 + initial.minX, y: 70 + initial.minY, w: initial.w, h: initial.h,
    inlineSize: 120, blockSize: 24, orientationDegrees: 30, textFrame: true,
    keepAspectRatio: true, primitives: { fontSize: 20 },
  };
  const patch = textEditResizePatch(item, 'se', 24, 12);
  assert.ok(Math.abs(patch.inlineSize / patch.blockSize - 5) < 1e-9);
  assert.equal(patch.fontSize, 20);
  assert.equal('resizeScale' in patch, false);
});

test('a pure-width frame resize does not expand a tight native line', () => {
  const item = {
    x: 40, y: 60, w: 120, h: 20,
    inlineSize: 120, blockSize: 20, orientationDegrees: 0, textFrame: true,
    testMinimum: { inline: 30, block: 30 },
  };
  const widthOnly = textEditResizePatch(item, 'se', -20, 0);
  assert.equal(widthOnly.inlineSize, 100);
  assert.equal(widthOnly.blockSize, 20);
  assert.equal(widthOnly.h, 20);

  const bothAxes = textEditResizePatch(item, 'se', -20, 5);
  assert.equal(bothAxes.inlineSize, 100);
  assert.equal(bothAxes.blockSize, 30);
});

test('source and edited text renderers share the canonical native display angle', () => {
  assert.match(source, /const textAngle = textDisplayAngleRadians\(current\);[\s\S]{0,120}const hasOrientedHit = !editing && Math\.abs\(textAngle\) >= 0\.01;/);
  assert.match(source, /const hasOrientedHit = !editing && Math\.abs\(textDisplayAngleRadians\(edit\)\) >= 0\.01;/);
});
