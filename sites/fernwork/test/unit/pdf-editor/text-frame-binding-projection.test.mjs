import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function annotateRegisteredTextFrameDescriptor');
const end = source.indexOf('\nfunction refreshMutatedObjectBinding', start);
assert.ok(start >= 0 && end > start, 'text-frame binding projection helpers must exist');
const helpers = new Function(
  `${source.slice(start, end)}; return { annotateRegisteredTextFrameDescriptor, registeredTextFrameBindingFields };`,
)();

test('registered complex and standard Forms retain logical text identity with physical Form locator type', () => {
  for (const [standardTextFrame, complexText] of [[false, true], [true, false]]) {
    const descriptor = { typeName: 'form', text: 'raw' };
    const state = {
      text: standardTextFrame ? 'STANDARD' : 'COMPLEX',
      standardTextFrame,
      block: { width: 160, height: 48, fontSize: 12 },
      fontResourceHashes: standardTextFrame ? [] : ['a'.repeat(64)],
    };
    assert.equal(helpers.annotateRegisteredTextFrameDescriptor(descriptor, state), descriptor);
    assert.equal(descriptor.typeName, 'text');
    assert.equal(descriptor.nativeTypeName, 'form');
    assert.equal(descriptor.textFrame, true);
    assert.equal(descriptor.textBlock, true);
    assert.equal(descriptor.complexText, complexText);
    assert.equal(descriptor.text, state.text);
    assert.deepEqual(helpers.registeredTextFrameBindingFields(state), { frameText: state.text });
  }
});

test('unregistered and non-Form descriptors are not promoted', () => {
  const unregistered = { typeName: 'form', text: 'raw' };
  assert.equal(helpers.annotateRegisteredTextFrameDescriptor(unregistered, null), unregistered);
  assert.deepEqual(unregistered, { typeName: 'form', text: 'raw' });
  assert.deepEqual(helpers.registeredTextFrameBindingFields(null), {});

  const path = { typeName: 'path' };
  assert.equal(helpers.annotateRegisteredTextFrameDescriptor(path, { text: 'forged' }), path);
  assert.deepEqual(path, { typeName: 'path' });
});
