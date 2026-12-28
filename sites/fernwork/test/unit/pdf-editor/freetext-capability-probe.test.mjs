import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFreeTextCapabilityProbe,
  freeTextCapabilityProbeRequest,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/freetext-capability-probe.js';

const annotation = Object.freeze({
  id: 'pdf-comment:page-1:26', imported: true, sourceSubtype: 'freetext',
  liveStableId: 'pdf-annotation-pdf-comment:page-1:26',
  appearanceReconstructible: false, annotationIndex: 26, annotationObjectNumber: 91,
});
const context = Object.freeze({ documentId: 'doc-a', revision: 4, pageIndex: 0, pageEpoch: 7 });

test('builds an exact on-selection request only for unresolved imported FreeText', () => {
  assert.deepEqual(freeTextCapabilityProbeRequest(annotation, context), {
    documentId: 'doc-a', annotationId: annotation.id, stableId: annotation.liveStableId,
    annotationIndex: 26, annotationObjectNumber: 91, pageIndex: 0, pageEpoch: 7, revision: 4,
  });
  assert.equal(freeTextCapabilityProbeRequest({ ...annotation, appearanceReconstructible: true }, context), null);
  assert.equal(freeTextCapabilityProbeRequest({ ...annotation, annotationObjectNumber: undefined }, context), null);
});

test('publishes verified style only when document, revision, epoch, stable id and object number still match', () => {
  const request = freeTextCapabilityProbeRequest(annotation, context);
  const result = {
    stableId: annotation.liveStableId, pageIndex: 0, pageEpoch: 7, revision: 4,
    annotationObjectNumber: 91, appearanceReconstructible: true,
    fontFamily: 9, backgroundColor: 'transparent', borderColor: '#112233',
    fontSize: 23, fontColor: '#223344', borderWidth: 2, opacity: 0.4,
    appearanceTextOverflow: false,
  };
  const accepted = applyFreeTextCapabilityProbe(annotation, request, result, context);
  assert.equal(accepted.appearanceReconstructible, true);
  assert.equal(accepted.fontFamily, 9);
  assert.equal(accepted.fontKey, 'timesBold');
  assert.equal(accepted.fontWeight, '700');
  assert.equal(accepted.fontStyle, 'normal');
  assert.equal(accepted.fontSize, 23);
  assert.equal(accepted.color, '#223344');
  assert.equal(accepted.opacity, 0.4);
  for (const stale of [
    [{ ...context, revision: 5 }, result],
    [{ ...context, pageEpoch: 8 }, result],
    [context, { ...result, pageEpoch: 8 }],
    [context, { ...result, annotationObjectNumber: 92 }],
    [context, { ...result, stableId: 'other' }],
  ]) assert.equal(applyFreeTextCapabilityProbe(annotation, request, stale[1], stale[0]), annotation);
  assert.equal(applyFreeTextCapabilityProbe(
    { ...annotation, annotationObjectNumber: 92 }, request, result, context,
  ).appearanceReconstructible, false);
  assert.equal(applyFreeTextCapabilityProbe(
    { ...annotation, liveStableId: 'pdf-annotation-other' }, request, result, context,
  ).appearanceReconstructible, false);
});
