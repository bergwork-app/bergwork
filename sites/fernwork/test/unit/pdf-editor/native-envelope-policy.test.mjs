import test from 'node:test';
import assert from 'node:assert/strict';
import { isNativeEnvelopeTextReplacementRequest } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-envelope-policy.js';

const plainPayload = () => ({
  text: 'Bridge inspection 2026',
  sourceText: 'Bridge inspection',
  allowNaturalWidth: true,
  fontOverride: false,
  fontSizeOverride: false,
  colorOverride: false,
  fontKey: 'source-face',
  fontSize: 12,
  fontWeight: 400,
  fontStyle: 'normal',
  color: '#224466',
  sourceX: 10,
  sourceY: 20,
  sourceW: 80,
  sourceH: 14,
  targetX: 10,
  targetY: 20,
  targetW: 96,
  targetH: 14,
});

const command = payload => ({ commandId: 'replace-1', targetId: 'stable-text-1', type: 'text.replace', payload });

test('admits the plain singleton BP payload while preserving derived non-override metadata', () => {
  const payload = plainPayload();
  assert.equal(isNativeEnvelopeTextReplacementRequest(command(payload), 1), true);
  assert.equal(payload.fontKey, 'source-face');
  assert.equal(payload.fontSize, 12);
  assert.equal(payload.targetW, 96);
});

test('rejects style, resource, layout, transform and transparency intent', () => {
  const variants = [
    { fontOverride: true },
    { fontSizeOverride: true },
    { colorOverride: true },
    { textBlock: true },
    { textFrame: true },
    { complexText: true },
    { richTextDocument: null },
    { fontResourceHash: '' },
    { fontResourceHashes: ['sha256'] },
    { matrix: undefined },
    { transform: [1, 0, 0, 1, 0, 0] },
    { opacity: 1 },
    { opacityChannels: { fill: 1, stroke: 1 } },
    { layout: null },
    { layoutChange: false },
  ];
  for (const variant of variants) {
    assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), ...variant }), 1), false,
      `unexpected admission for ${Object.keys(variant)[0]}`);
  }
});

test('rejects multicommand, wrong command type and invalid flag types', () => {
  assert.equal(isNativeEnvelopeTextReplacementRequest(command(plainPayload()), 2), false);
  assert.equal(isNativeEnvelopeTextReplacementRequest({ ...command(plainPayload()), type: 'text-block.replace' }, 1), false);
  for (const flag of ['fontOverride', 'fontSizeOverride', 'colorOverride', 'textBlock', 'textFrame', 'complexText']) {
    for (const value of [0, null, '', 'false']) {
      assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), [flag]: value }), 1), false);
    }
  }
});

test('rejects empty, oversized, NUL, newline and unpaired UTF-16 text', () => {
  for (const text of ['', 'x'.repeat(4097), 'a\0b', 'a\nb', 'a\rb', '\ud800', '\udc00', `a\ud800b`]) {
    assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), text }), 1), false);
  }
  assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), text: 'x'.repeat(4096) }), 1), true);
  assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), text: 'A😀B' }), 1), true);
});

test('requires a strict raw payload and an explicitly true natural-width intent', () => {
  assert.equal(isNativeEnvelopeTextReplacementRequest(null, 1), false);
  assert.equal(isNativeEnvelopeTextReplacementRequest({ type: 'text.replace', payload: [] }, 1), false);
  assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), allowNaturalWidth: false }), 1), false);
  assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), allowNaturalWidth: 1 }), 1), false);
  assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), fontResourceHashes: [] }), 1), true);
  assert.equal(isNativeEnvelopeTextReplacementRequest(command({ ...plainPayload(), fontResourceHashes: null }), 1), false);
});

