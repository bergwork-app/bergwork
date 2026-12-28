import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectBase14RichQdf } from '../../helpers/base14-rich-qdf-inspector.mjs';

const id = '0123456789abcdef0123456789abcdef';
const qdf = (glyph = '/Code 65/Ordinal 0/ResourceId(base14:Helvetica)/SourceStart 0', paint = '/FXF1 18 Tf <41> Tj', owner = id, font = '/Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding') => `
1 0 obj
<< /Resources << /Font << /FXF1 2 0 R >> >> /Subtype /Form >>
stream
/FWTextFrameBounds <</FrameResourceId(${id})>> BDC EMC
/FWBase14GlyphV1 <<${glyph}>> BDC
${paint}
EMC
endstream
endobj
2 0 obj
<< ${font} >>
endobj
3 0 obj
<<>>
stream
/FWTextFrameOwner_${owner} BMC /FXX1 Do EMC
endstream
endobj
`;
const child = { baseFont: 'Helvetica', fontSize: 18, color: [0,0,0,255], origin: [72,640] };

test('accepts an exact owned physical Base14 Tj code and font resource', () => {
  assert.deepEqual(inspectBase14RichQdf(qdf(), 'A', [child]), [{ ...child, text:'A', baseFont:'Helvetica', sourceStart:0, fontSize:18 }]);
});

test('multiline text preserves semantic source offsets while line breaks paint no glyph', () => {
  const multiline = qdf().replace('\nEMC\nendstream', `
EMC
/FWBase14GlyphV1 <</Code 66/Ordinal 1/ResourceId(base14:Helvetica)/SourceStart 2>> BDC
/FXF1 18 Tf <42> Tj
EMC
/FWBase14GlyphV1 <</Code 67/Ordinal 2/ResourceId(base14:Helvetica)/SourceStart 3>> BDC
/FXF1 18 Tf <43> Tj
EMC
endstream`);
  const children = [child, { ...child, origin:[72,610] }, { ...child, origin:[84,610] }];
  const glyphs = inspectBase14RichQdf(multiline, 'A\nBC', children);
  assert.deepEqual(glyphs.map(glyph => [glyph.text, glyph.sourceStart]), [['A',0],['B',2],['C',3]]);
  assert.throws(() => inspectBase14RichQdf(multiline, 'AB\nC', children), /physical WinAnsi|sequence/u);
});

test('CRLF consumes both semantic offsets and still has no physical glyph', () => {
  const second = qdf().replace('/Code 65/Ordinal 0/ResourceId(base14:Helvetica)/SourceStart 0',
    '/Code 66/Ordinal 0/ResourceId(base14:Helvetica)/SourceStart 3').replace('<41>', '<42>');
  assert.deepEqual(inspectBase14RichQdf(second, '\r\n\nB', [child]).map(glyph => glyph.sourceStart), [3]);
});

test('rejects metadata that disagrees with the physical Tj byte', () => {
  assert.throws(() => inspectBase14RichQdf(qdf(undefined, '/FXF1 18 Tf <42> Tj'), 'A', [child]), /physical WinAnsi/u);
});

test('rejects swapped ordinal or source offsets', () => {
  assert.throws(() => inspectBase14RichQdf(qdf('/Code 65/Ordinal 1/ResourceId(base14:Helvetica)/SourceStart 0'), 'A', [child]), /Malformed/u);
  assert.throws(() => inspectBase14RichQdf(qdf('/Code 65/Ordinal 0/ResourceId(base14:Helvetica)/SourceStart 1'), 'A', [child]), /physical WinAnsi|sequence/u);
});

test('rejects a physical font dictionary that disagrees with the claimed resource', () => {
  assert.throws(() => inspectBase14RichQdf(qdf(undefined, undefined, undefined, '/Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding'), 'A', [child]), /exact Type1/u);
});

test('rejects extra text-show operators and native face or size disagreement', () => {
  assert.throws(() => inspectBase14RichQdf(qdf(undefined, '/FXF1 18 Tf <41> Tj <41> Tj'), 'A', [child]), /Malformed/u);
  assert.throws(() => inspectBase14RichQdf(qdf(), 'A', [{ ...child, baseFont:'Courier' }]), /Native glyph face/u);
  assert.throws(() => inspectBase14RichQdf(qdf(), 'A', [{ ...child, fontSize:20 }]), /Native glyph face/u);
});

test('rejects missing, malformed, or unrelated owner scopes', () => {
  assert.throws(() => inspectBase14RichQdf(qdf(undefined, undefined, 'fedcba9876543210fedcba9876543210'), 'A', [child]), /does not resolve/u);
  assert.throws(() => inspectBase14RichQdf(qdf().replace(`/FWTextFrameOwner_${id} BMC`, '/Artifact BMC'), 'A', [child]), /exactly one owned/u);
});
