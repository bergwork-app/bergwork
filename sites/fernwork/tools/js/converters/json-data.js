/**
 * JSON and NDJSON for the converters without losing integers beyond 2^53. Text Tools' lossless parser reads every
 * number as written; integers outside Number's safe range become BigInt, everything else matches JSON.parse (last
 * duplicate key wins, `__proto__` is an own property). The writers put the BigInts back digit for digit.
 */

import { parseLosslessJson } from '../text-tools-core.js';

function toValue(node) {
  if (node.type === 'object') return Object.fromEntries(node.entries.map(({ key, value }) => [key, toValue(value)]));
  if (node.type === 'array') return node.items.map(toValue);
  if (node.type === 'number') {
    const number = Number(node.raw);
    return /^-?\d+$/.test(node.raw) && !Number.isSafeInteger(number) ? BigInt(node.raw) : number;
  }
  return node.value;
}

export function parseJsonData(text) {
  // An unsafe integer has at least 16 digits; without such a run JSON.parse gives the same value ~10× faster.
  return /\d{16}/.test(text) ? toValue(parseLosslessJson(text)) : JSON.parse(text);
}

export function parseNdjsonData(text, label = 'NDJSON line') {
  return text.split(/\r?\n/).filter(Boolean).map((line, i) => {
    try { return parseJsonData(line); } catch (e) { throw new Error(`${label} ${i + 1}: ${e.message}`); }
  });
}

/**
 * Runs `serialize(replacer)` (a JSON.stringify-style replacer, as JSON5 and js-yaml take it) with every BigInt
 * written as a marker string, then turns the markers, quoted or not, back into bare digits.
 */
export function withBigInts(serialize) {
  const marker = `fwbigint${Math.random().toString(36).slice(2)}n`;
  const text = serialize((key, value) => (typeof value === 'bigint' ? marker + value : value));
  return typeof text === 'string' ? text.replace(new RegExp(`(["']?)${marker}(-?\\d+)\\1`, 'g'), '$2') : text;
}

export function stringifyJsonData(value, indent) {
  return withBigInts(replacer => JSON.stringify(value, replacer, indent));
}
