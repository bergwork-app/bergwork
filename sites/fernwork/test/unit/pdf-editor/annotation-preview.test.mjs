import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  annotationDisplayPreviewTransform,
  annotationPreviewDimensions,
  annotationPreviewVersion,
  committedAnnotationAppearanceGeneration,
  committedAnnotationAppearanceGenerations,
  copyBgraBitmapToRgba,
  normalizeAnnotationRotation,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/annotation-preview.js';

test('keys annotation previews to the published page epoch rather than an eager document revision', () => {
  const initial = annotationPreviewVersion({ sessionId: 'session-a', publishedPageEpoch: 4, rotation: 90, zoom: 1.5 });
  assert.equal(initial, 'session-a:4:90');
  assert.equal(
    annotationPreviewVersion({ sessionId: 'session-a', publishedPageEpoch: 4, rotation: 90, zoom: 3 }),
    initial,
    'zooming CSS-scales the verified bitmap instead of changing its identity',
  );
  assert.equal(
    annotationPreviewVersion({ sessionId: 'session-a', publishedPageEpoch: 5, rotation: 90, zoom: 1.5 }),
    'session-a:5:90',
    'publishing the new page epoch triggers the replacement render',
  );
  assert.equal(annotationPreviewVersion({ sessionId: 'session-a', publishedPageEpoch: NaN, rotation: 0, zoom: 1 }), null);
});

test('advances only the annotation Stable IDs named by authoritative committed effects', () => {
  const initial = new Map([
    ['pdf-annotation-imported-freetext', 3],
    ['pdf-annotation-signature', 4],
  ]);
  const unrelated = committedAnnotationAppearanceGenerations(initial, [
    { action: 'object.update', stableId: 'pdf-object-text' },
    { action: 'annotation.update', stableId: '' },
    { action: 'annotation.update', stableId: 42 },
    { action: 'annotation.unknown', stableId: 'pdf-annotation-imported-freetext' },
  ], 5);
  assert.equal(unrelated, initial, 'non-annotation and malformed effects retain the verified generations');

  const targetOnly = committedAnnotationAppearanceGenerations(initial, [
    { action: 'annotation.update', stableId: 'pdf-annotation-imported-freetext' },
  ], 5);
  assert.equal(targetOnly.get('pdf-annotation-imported-freetext'), 5);
  assert.equal(targetOnly.get('pdf-annotation-signature'), 4, 'an unrelated annotation retains its bitmap generation');

  const next = committedAnnotationAppearanceGenerations(initial, [
    { action: 'annotation.update', stableId: 'pdf-annotation-imported-freetext' },
    { action: 'annotation.insert', stableId: 'pdf-annotation-created' },
    { action: 'annotation.delete', stableId: 'pdf-annotation-signature' },
  ], 6);
  assert.notEqual(next, initial);
  assert.equal(next.get('pdf-annotation-imported-freetext'), 6);
  assert.equal(next.get('pdf-annotation-created'), 6);
  assert.equal(next.get('pdf-annotation-signature'), 6);
  assert.equal(initial.get('pdf-annotation-imported-freetext'), 3, 'input remains immutable');
  assert.equal(committedAnnotationAppearanceGeneration(next, 'pdf-annotation-signature'), 6);
  assert.equal(committedAnnotationAppearanceGeneration(next, 'unknown'), 0);
});

test('rejects invalid revisions without inventing an appearance generation', () => {
  const initial = new Map([['pdf-annotation-a', 8]]);
  for (const revision of [undefined, NaN, 0, -1, 2.5]) {
    assert.equal(committedAnnotationAppearanceGenerations(initial, [
      { action: 'annotation.update', stableId: 'pdf-annotation-a' },
    ], revision), initial);
  }
});

test('the Shell renders with the authoritative engine epoch while publication owns cache invalidation', () => {
  const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const start = shell.indexOf('const annotationPreviewEngine = pdfiumRuntime?.engine;');
  const end = shell.indexOf('\n  const sampleTextAppearance', start);
  assert.ok(start >= 0 && end > start);
  const previewSource = shell.slice(start, end);
  assert.match(previewSource, /annotationPreviewEngine\.pageEpoch\(page\.id\)/u);
  assert.match(previewSource, /publishedPageEpoch: publishedAnnotationPreviewEpoch/u);
  assert.doesNotMatch(previewSource, /pdfiumRevision/u,
    'an eager global revision must neither evict the verified bitmap nor trigger a stale request');
});

const project = (matrix, point) => ({
  x: matrix.a * point.x + matrix.c * point.y + matrix.e,
  y: matrix.b * point.x + matrix.d * point.y + matrix.f,
});
const multiply = (left, right) => ({
  a: left.a * right.a + left.c * right.b, b: left.b * right.a + left.d * right.b,
  c: left.a * right.c + left.c * right.d, d: left.b * right.c + left.d * right.d,
  e: left.a * right.e + left.c * right.f + left.e,
  f: left.b * right.e + left.d * right.f + left.f,
});

test('bounds native annotation preview dimensions and pixel budget', () => {
  assert.deepEqual(annotationPreviewDimensions({ left: 0, bottom: 0, right: 200, top: 100 }, 512, 512 * 512), {
    sourceWidth: 200, sourceHeight: 100, width: 512, height: 256,
  });
  assert.equal(annotationPreviewDimensions({ left: 0, bottom: 0, right: 0, top: 10 }, 512, 512 * 512), null);
  assert.equal(annotationPreviewDimensions({ left: 0, bottom: 0, right: 200, top: 100 }, 512, 100), null);
});

test('copies padded PDFium BGRA rows to compact RGBA without overread', () => {
  const heap = new Uint8Array([3, 2, 1, 4, 0, 0, 0, 0]);
  assert.deepEqual([...copyBgraBitmapToRgba(heap, 0, 8, 1, 1)], [1, 2, 3, 4]);
  assert.equal(copyBgraBitmapToRgba(heap, 4, 8, 1, 1), null);
});

test('preserves fractional annotation rotations', () => {
  assert.equal(normalizeAnnotationRotation(0), 0);
  assert.equal(normalizeAnnotationRotation(90), 90);
  assert.equal(normalizeAnnotationRotation(45.5), 45.5);
  assert.equal(normalizeAnnotationRotation(-90), 270);
});

test('maps cropped page display matrices at 0 and 90 degrees into the complete local bitmap', () => {
  const bounds = { left: 72, bottom: 600, right: 312, top: 660 };
  for (const { display, width, height } of [
    { display: { a: 1, b: 0, c: 0, d: -1, e: -36, f: 756 }, width: 480, height: 120 },
    { display: { a: 0, b: 1, c: 1, d: 0, e: -24, f: -36 }, width: 120, height: 480 },
  ]) {
    const result = annotationDisplayPreviewTransform(bounds, display, width, height);
    assert.ok(result);
    const combined = multiply(result.matrix, display);
    const corners = [
      project(combined, { x: bounds.left, y: bounds.bottom }),
      project(combined, { x: bounds.right, y: bounds.bottom }),
      project(combined, { x: bounds.right, y: bounds.top }),
      project(combined, { x: bounds.left, y: bounds.top }),
    ];
    assert.deepEqual(
      [Math.min(...corners.map(p => p.x)), Math.min(...corners.map(p => p.y)), Math.max(...corners.map(p => p.x)), Math.max(...corners.map(p => p.y))],
      [0, 0, width, height],
    );
  }
});

const rotateRect = (rect, width, height, degrees) => {
  const rotation = ((degrees % 360) + 360) % 360;
  if (rotation === 90) return { x: height - rect.y - rect.h, y: rect.x, w: rect.h, h: rect.w };
  if (rotation === 180) return { x: width - rect.x - rect.w, y: height - rect.y - rect.h, w: rect.w, h: rect.h };
  if (rotation === 270) return { x: rect.y, y: width - rect.x - rect.w, w: rect.h, h: rect.w };
  return { ...rect };
};

const pdfBounds = (page, edit, allowCanonical = true) => {
  const canonical = allowCanonical && [edit.targetSourceX, edit.targetSourceY, edit.targetSourceW, edit.targetSourceH]
    .every(Number.isFinite);
  const source = canonical
    ? { x: edit.targetSourceX, y: edit.targetSourceY, w: edit.targetSourceW, h: edit.targetSourceH }
    : rotateRect(
        { x: edit.x, y: edit.y, w: edit.w, h: edit.h },
        page.rotation % 180 === 0 ? page.width : page.height,
        page.rotation % 180 === 0 ? page.height : page.width,
        -page.rotation,
      );
  return {
    left: source.x,
    bottom: page.height - source.y - source.h,
    right: source.x + source.w,
    top: page.height - source.y,
  };
};

test('annotation drop ignores stale canonical coordinates and remains translation-only at 0, 90 and 270 degrees', () => {
  for (const rotation of [0, 90, 270]) {
    const page = { width: 540, height: 732, rotation };
    const source = { x: 60, y: 96, w: 240, h: 60 };
    const display = rotateRect(source, page.width, page.height, rotation);
    const previous = {
      ...display,
      targetSourceX: source.x,
      targetSourceY: source.y,
      targetSourceW: source.w,
      targetSourceH: source.h,
    };
    const moved = { ...previous, x: previous.x + 24, y: previous.y + 16 };
    const oldBounds = pdfBounds(page, previous);
    const translated = pdfBounds(page, moved, false);
    const result = {
      left: translated.left,
      bottom: translated.bottom,
      right: translated.left + oldBounds.right - oldBounds.left,
      top: translated.bottom + oldBounds.top - oldBounds.bottom,
    };
    assert.equal(result.right - result.left, oldBounds.right - oldBounds.left, `width at ${rotation}`);
    assert.equal(result.top - result.bottom, oldBounds.top - oldBounds.bottom, `height at ${rotation}`);
    assert.notDeepEqual(result, oldBounds, `translation at ${rotation}`);
    assert.deepEqual(
      [result.right - oldBounds.right, result.top - oldBounds.top],
      [result.left - oldBounds.left, result.bottom - oldBounds.bottom],
      `both PDF corners translate equally at ${rotation}`,
    );
  }
});

test('a requested annotation object number fails closed instead of rendering a stale index', () => {
  const workerSource = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
  const start = workerSource.indexOf('function renderSessionAnnotationPreview(');
  const end = workerSource.indexOf('\nfunction renderSessionPage(', start);
  assert.ok(start >= 0 && end > start);
  const definition = workerSource.slice(start, end);
  let getAnnotCalls = 0;
  const load = new Function(
    'pdfEngineError', 'EngineErrorCode', 'annotationIndexByObjectNumber',
    'isSimpleReconstructibleFreeTextAppearance', 'readAnnotationPdfBounds',
    'sampledDefaultPageDisplayMatrix', 'transformPdfPoint', 'annotationPreviewDimensions',
    'annotationDisplayPreviewTransform', 'writeFloatMatrix', 'copyBgraBitmapToRgba',
    `${definition}; return renderSessionAnnotationPreview;`,
  );
  const render = load(
    (_code, message) => new Error(message),
    { INVALID_REQUEST: 'invalid', RESOURCE_LIMIT: 'limit', UNSUPPORTED_OPERATION: 'unsupported', REVISION_CONFLICT: 'revision', PDFIUM_FAILURE: 'pdfium' },
    () => null,
    () => false, () => null, () => null, () => ({}), () => null, () => null, () => 0, () => null,
  );
  const pdfium = {
    EPDF_RenderAnnotBitmap() {},
    FPDF_LoadPage: () => 1,
    FPDFPage_GetAnnot: () => { getAnnotCalls += 1; return 2; },
    FPDF_ClosePage() {},
  };
  const session = {
    annotationBindings: new Map([['stable-a', { pageIndex: 0, annotationIndex: 0 }]]),
    pageCount: 1,
    pageEpochs: new Map([[0, 4]]),
    limits: { maxImagePreviewEdge: 512, maxImagePreviewPixels: 512 * 512 },
  };
  assert.throws(
    () => render(pdfium, session, { stableId: 'stable-a', pageIndex: 0, pageEpoch: 4, annotationObjectNumber: 999, annotationIndex: 0 }),
    /identity is unavailable/i,
  );
  assert.equal(getAnnotCalls, 0, 'must not render the annotation currently occupying the stale index');
});
