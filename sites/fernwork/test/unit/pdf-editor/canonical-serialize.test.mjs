import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalSerialize } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';

// The former definition: journal hashes and binding fingerprints persist across
// sessions, so the direct serializer must reproduce its output byte for byte.
const collator = new Intl.Collator();
function reference(value) {
  const clone = item => {
    if (Array.isArray(item)) return item.map(clone);
    if (item && typeof item === 'object') {
      const result = {};
      for (const [key, nested] of Object.entries(item).sort(([a], [b]) => collator.compare(a, b))) {
        Object.defineProperty(result, key, { value: clone(nested), enumerable: true, writable: true, configurable: true });
      }
      return result;
    }
    return item;
  };
  return JSON.stringify(clone(value));
}

function pseudoRandom(seed) {
  let state = seed;
  return () => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x12345;
    return (state >>> 0) / 4294967296;
  };
}

const KEYS = ['b', 'a', 'Z', 'z', '10', '9', '0', '01', 'ä', 'é', '__proto__', 'x y', '"quote"', '', 'stableId', 'Ab', 'aB'];

function randomValue(random, depth) {
  const pick = random();
  if (depth > 4 || pick < 0.35) {
    return [null, undefined, true, false, 0, -0, 1.5, -2e-7, 1e21, 123456789012, 'text', 'ü"\n ', ''][Math.floor(random() * 13)];
  }
  if (pick < 0.6) return Array.from({ length: Math.floor(random() * 4) }, () => randomValue(random, depth + 1));
  const result = {};
  const count = Math.floor(random() * 5);
  for (let index = 0; index < count; index += 1) {
    Object.defineProperty(result, KEYS[Math.floor(random() * KEYS.length)], {
      value: randomValue(random, depth + 1), enumerable: true, writable: true, configurable: true,
    });
  }
  return result;
}

test('the direct serializer matches the clone-based output on random structures', () => {
  const random = pseudoRandom(20261030);
  for (let round = 0; round < 3000; round += 1) {
    const value = randomValue(random, 0);
    assert.equal(canonicalSerialize(value), reference(value));
  }
});

test('shapes with the same first key do not share an order', () => {
  assert.equal(canonicalSerialize({ m: 1, b: 2 }), '{"b":2,"m":1}');
  assert.equal(canonicalSerialize({ m: 1, c: 2, a: 3 }), '{"a":3,"c":2,"m":1}');
  assert.equal(canonicalSerialize({ m: 1, b: 2 }), '{"b":2,"m":1}');
});

test('non-finite numbers and functions keep their path in the refusal', () => {
  assert.throws(() => canonicalSerialize({ a: [{ b: Number.NaN }] }), /payload\.a\[0\]\.b: number/u);
  assert.throws(() => canonicalSerialize({ a: () => 1 }), /payload\.a: function/u);
  assert.throws(() => canonicalSerialize([Symbol('x')]), /payload\[0\]: symbol/u);
});
