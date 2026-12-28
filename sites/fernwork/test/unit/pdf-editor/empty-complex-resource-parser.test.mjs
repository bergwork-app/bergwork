import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const tokenizerStart = source.indexOf('const PDF_CONTENT_CHAR_WHITESPACE');
const tokenizerEnd = source.indexOf('function pageContentStreams', tokenizerStart);
const markedStart = source.indexOf('function markedComplexFrameXObjectNames');
const markedEnd = source.indexOf('function fontProgramStreamFromPdfLib', markedStart);
assert.ok(tokenizerStart >= 0 && tokenizerEnd > tokenizerStart && markedStart >= 0 && markedEnd > markedStart);
const { names, hasId } = new Function('pdfEngineError', 'EngineErrorCode', `
  ${source.slice(tokenizerStart, tokenizerEnd)}
  ${source.slice(markedStart, markedEnd)}
  return { names: markedComplexFrameXObjectNames, hasId: hasExactMarkedContentResourceId };
`)((_code, message) => new Error(message), { UNSUPPORTED_OPERATION: 'unsupported' });

const id = '0123456789abcdef0123456789abcdef';

test('owned empty-frame parser binds only the exact marked BDC to its Do resource', () => {
  const content = `
    ( /EVIL Do /FrameResourceId(${id}) ) Tj
    % /COMMENTED Do
    /FWTextFrame BMC
    /FWTextFrameV1BoundsAlpha0 <</FrameResourceId(${id})>> BDC
      /Artifact BMC /FX#31 Do EMC
    EMC EMC
    /FOREIGN Do
  `;
  assert.deepEqual(names(content, id), ['FX1']);
  assert.deepEqual(names(content, 'fedcba9876543210fedcba9876543210'), []);
});

test('owned empty-frame parser rejects malformed scopes and requires the bounds mark inside the Form', () => {
  assert.deepEqual(names(`/FWTextFrameV1BoundsAlpha0 <</FrameResourceId(${id})>> BDC /F1 Do`, id), []);
  assert.equal(hasId(`/Other <</FrameResourceId(${id})>> BDC EMC`, 'FWTextFrameBounds', id), false);
  assert.equal(hasId(`/FWTextFrameBounds <</FrameResourceId(${id})>> BDC EMC`, 'FWTextFrameBounds', id), true);
});

test('same-id duplicate invocations remain individually enumerable', () => {
  const content = `/FWTextFrameV1BoundsAlpha0 <</FrameResourceId(${id})>> BDC /F1 Do /F1 Do EMC`;
  assert.deepEqual(names(content, id), ['F1', 'F1']);
});
