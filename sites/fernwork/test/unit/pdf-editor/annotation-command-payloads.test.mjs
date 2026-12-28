import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { annotationRotationPayload } from '../../../../../packages/pdf-editor/src/pdf-editor/model/freetext-appearance-policy.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const commit = shell.indexOf('async function commitLiveAnnotation(');
const start = shell.indexOf('  if (nativeAnnotation) {', commit);
// The command builder ends where the square/circle move shortcut begins (it sends its own translate commands).
const end = shell.indexOf('    // A pure move of an upright square/circle keeps its /AP', start);
assert.ok(commit > 0 && start > commit && end > start);
const subtype = annotation => annotation?.sourceSubtype || 'freetext';
const geometry = () => ({});
// Text markup helpers of the shell, as the sliced command builder sees them.
const LINEAR_SUBTYPES = ['line', 'ink', 'highlight', 'underline', 'strikeout'];
const MARKUP_TYPES = new Set(['highlight', 'underline', 'strikeout']);
const markupColor = annotation => annotation.fill || annotation.stroke || '#fff176';
const payloads = new Function('annotation', 'previous', 'options', 'action', 'page', 'bounds', 'previousBounds',
  'semanticPdfAnnotationSubtype', 'semanticPdfAnnotationGeometry', 'pdfiumStandardFontForTextLike', 'annotationRotationPayload',
  'LINEAR_ANNOTATION_SUBTYPES', 'TEXT_MARKUP_TYPES', 'textMarkupColor',
  `${shell.slice(start + '  if (nativeAnnotation) {'.length, end)}; return { payload, inverse };`);

const before = { left: 72, bottom: 600, right: 312, top: 660 };
const after = { left: 86, bottom: 621, right: 326, top: 681 };
function commands(reason, angle = Math.PI / 2, previousAngle = angle) {
  const previous = { id: 'annotation', pageId: 'page', sourceSubtype: 'freetext',
    annotationIndex: 0, annotationObjectNumber: 5, text: 'Original', angle: previousAngle };
  return payloads({ ...previous, angle }, previous, { gestureReason: reason }, 'update',
    { sourceIndex: 0 }, after, before, subtype, geometry, () => 'helvetica', annotationRotationPayload, LINEAR_SUBTYPES, MARKUP_TYPES, markupColor);
}

test('real native annotation-drop forward and inverse contain translation, never page-derived rotation', () => {
  for (const degrees of [90, 135.5, 270]) {
    const { payload, inverse } = commands('annotation-drop', degrees * Math.PI / 180);
    assert.equal(Object.hasOwn(payload, 'rotation'), false);
    assert.equal(Object.hasOwn(inverse, 'rotation'), false);
    assert.deepEqual(payload.bounds, after);
    assert.deepEqual(inverse.bounds, before);
    assert.equal(payload.annotationObjectNumber, 5);
    assert.equal(inverse.annotationObjectNumber, 5);
    assert.equal(Object.hasOwn(payload, 'fontFamily'), false, 'Moving must not reconstruct the original appearance');
  }
});

test('real explicit rotation commands and undo preserve fractional angles', () => {
  const { payload, inverse } = commands('annotation-rotate-handle', Math.PI / 2, 45.5 * Math.PI / 180);
  assert.equal(payload.rotation, 90);
  assert.equal(inverse.rotation, 45.5);
});

test('verified imported FreeText text-only edits omit destructive appearance fields in both directions', () => {
  const previous = { id: 'annotation', pageId: 'page', sourceSubtype: 'freetext',
    annotationIndex: 0, annotationObjectNumber: 5, text: 'ABÄé', appearanceTextPreservable: true,
    color: '#123456', fontSize: 18, fontKey: 'embedded', backgroundColor: 'transparent',
    borderColor: 'transparent', borderWidth: 0 };
  const annotation = { ...previous, text: 'BABA' };
  const { payload, inverse } = payloads(annotation, previous, {}, 'update',
    { sourceIndex: 0 }, before, before, subtype, geometry, () => 'helvetica', annotationRotationPayload, LINEAR_SUBTYPES, MARKUP_TYPES, markupColor);
  assert.equal(payload.contents, 'BABA');
  assert.equal(inverse.contents, 'ABÄé');
  for (const field of ['fontColor', 'fontSize', 'fontFamily', 'backgroundColor', 'borderColor', 'borderWidth']) {
    assert.equal(Object.hasOwn(payload, field), false, `forward ${field} must remain absent`);
    assert.equal(Object.hasOwn(inverse, field), false, `inverse ${field} must remain absent`);
  }

  const styled = payloads({ ...annotation, fontSize: 19 }, previous, {}, 'update',
    { sourceIndex: 0 }, before, before, subtype, geometry, () => 'helvetica', annotationRotationPayload, LINEAR_SUBTYPES, MARKUP_TYPES, markupColor);
  assert.equal(styled.payload.fontSize, 19, 'an actual style change must retain reconstructive fields');
  assert.equal(styled.inverse.fontSize, 18, 'undo must retain the previous reconstructive style');
});

test('real deletion inverse is independent of update options and retains its angle', () => {
  const begin = shell.indexOf('function nativeAnnotationDeletionPayloads(');
  const finish = shell.indexOf('async function commitLiveDeletion(', begin);
  const deletion = new Function('semanticPdfAnnotationSubtype', 'topLeftEditToPdfBounds',
    'semanticPdfAnnotationGeometry', 'pdfiumStandardFontForTextLike',
    'LINEAR_ANNOTATION_SUBTYPES', 'TEXT_MARKUP_TYPES', 'textMarkupColor',
    `${shell.slice(begin, finish)}; return nativeAnnotationDeletionPayloads;`)(subtype, () => before, geometry, () => 'helvetica',
    LINEAR_SUBTYPES, MARKUP_TYPES, markupColor);
  const result = deletion({ pages: [{ id: 'page', sourceIndex: 0 }] },
    { id: 'annotation', pageId: 'page', sourceSubtype: 'freetext', angle: 45.5 * Math.PI / 180 });
  assert.equal(result.forward.deleted, true);
  assert.equal(result.inverse.rotation, 45.5);
});

test('actual native ExtendedRotation setter receives the non-rounded angle', () => {
  const worker = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8').replace(/\r\n/gu, '\n');
  const begin = worker.indexOf('    if (\n      edit.rotation != null &&');
  const finish = worker.indexOf('    // PDFium does not translate an existing FreeText', begin);
  assert.ok(begin > 0 && finish > begin);
  const apply = new Function('edit', 'pdfium', 'annotationHandle', 'pdfEngineError', 'EngineErrorCode', worker.slice(begin, finish));
  const values = [];
  for (const rotation of [45.5, -14.25, 360.125]) {
    apply({ rotation }, { EPDFAnnot_SetExtendedRotation: (_handle, value) => { values.push(value); return true; } }, 1,
      (_code, message) => new Error(message), { PDFIUM_FAILURE: 'failure' });
  }
  assert.deepEqual(values, [45.5, 345.75, 0.125]);
});
