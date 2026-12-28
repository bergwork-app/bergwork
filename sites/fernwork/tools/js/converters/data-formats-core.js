/**
 * Fernwork — Data Converter formats: detection, parsing and writing of JSON, JSON5, YAML, TOML, XML, CSV, TSV and
 * NDJSON. Pure functions without the DOM: the Data tab runs them in data-convert-worker.js, so a large file never
 * freezes the page.
 */

import {
  coerceDelimitedValue,
  delimiterForOption,
  detectDelimiter,
  parseDelimited,
  textSample,
  toDelimited,
} from './delimited-data.js';
import { parseJsonData, parseNdjsonData, stringifyJsonData, withBigInts } from './json-data.js';

// ─── Lazy loaders ────────────────────────────────────────────────────
let _formats;
async function getFormats() {
  if (_formats) return _formats;
  _formats = await import('./vendor/data-formats.js');
  return _formats;
}
async function getYaml() {
  return (await getFormats()).yaml;
}
async function getToml() {
  return (await getFormats()).toml;
}
async function getXml() {
  return getFormats();
}
async function getJson5() {
  return (await getFormats()).json5;
}

// ─── Format detection ────────────────────────────────────────────────
export function detectFormat(text) {
  const t = text.trim();
  if (!t) return null;
  if (t.startsWith('<')) return 'xml';
  if (/^\s*\{/.test(t) || /^\s*\[/.test(t)) {
    try { JSON.parse(t); return 'json'; } catch {}
    // NDJSON: multiple JSON objects, one per line
    if (/\n/.test(t) && t.split(/\r?\n/).filter(Boolean).every((l) => {
      try { JSON.parse(l); return true; } catch { return false; }
    })) return 'ndjson';
    return 'json5';
  }
  // The text heuristics below look at the head only (a large CSV is recognised from its first lines).
  const head = textSample(t);
  // TOML heuristic: [section] headers OR key = value
  if (/^\s*\[[a-zA-Z0-9_.-]+\]\s*$/m.test(head) && /=\s*/.test(head)) return 'toml';
  // YAML heuristic: `key: value` or `- ` lines
  if (/^[a-zA-Z0-9_]+\s*:\s/.test(head) || /^-\s/m.test(head)) return 'yaml';
  // CSV / TSV
  const firstLine = head.split(/\r?\n/)[0];
  const delimiter = detectDelimiter(head);
  if (delimiter === '\t') return 'tsv';
  if (delimiter || firstLine.includes(',')) return 'csv';
  if (head.split(/\r?\n/).filter(Boolean).length > 1) return 'csv';
  return 'json5';
}
function rowsToObjects(rows, inferTypes = false) {
  if (!rows.length) return [];
  const [headerRow, ...body] = rows;
  const width = body.reduce((max, row) => Math.max(max, row.length), headerRow.length);
  const header = uniqueHeaders(Array.from({ length: width }, (_, index) => headerRow[index]));
  return body.map((r) => Object.fromEntries(
    header.map((h, i) => [h, coerceDelimitedValue(r[i], inferTypes)]),
  ));
}
function uniqueHeaders(values) {
  const counts = new Map();
  return values.map((value, index) => {
    const base = String(value ?? '').trim() || `Column ${index + 1}`;
    const count = (counts.get(base) || 0) + 1;
    counts.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}
function objectsToRows(arr) {
  if (!Array.isArray(arr) || !arr.length) return [];
  if (arr.every((value) => !value || typeof value !== 'object' || Array.isArray(value))) {
    return [['value'], ...arr.map((value) => [value ?? ''])];
  }
  const keys = [];
  const seen = new Set();
  for (const o of arr) {
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      for (const k of Object.keys(o)) if (!seen.has(k)) { seen.add(k); keys.push(k); }
    }
  }
  return [keys, ...arr.map((o) => keys.map((k) => {
    const v = o?.[k];
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return stringifyJsonData(v);
    return v;
  }))];
}

// ─── Parse any format → JS object ────────────────────────────────────
export async function parseFormat(text, format, options = {}) {
  switch (format) {
    case 'json':   return parseJsonData(text);
    case 'json5':  return (await getJson5()).parse(text);
    case 'yaml':   return (await getYaml()).load(text);
    case 'toml':   return (await getToml()).parse(text);
    case 'xml': {
      const { XMLParser } = await getXml();
      const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: '@_',
        parseTagValue: Boolean(options.inferTypes),
        parseAttributeValue: Boolean(options.inferTypes),
        trimValues: true
      });
      return parser.parse(text);
    }
    case 'csv':    return rowsToObjects(parseDelimited(text, delimiterForOption(options.delimiter, text), options.onProgress), options.inferTypes);
    case 'tsv':    return rowsToObjects(parseDelimited(text, '\t', options.onProgress), options.inferTypes);
    case 'ndjson': return parseNdjsonData(text);
    default: throw new Error(`Unsupported source format: ${format}`);
  }
}

// ─── Serialize JS object → format ────────────────────────────────────
export async function serializeFormat(value, format, options = {}) {
  switch (format) {
    case 'json':   return stringifyJsonData(value, 2);
    case 'json5': {
      const json5 = await getJson5();
      return withBigInts((replacer) => json5.stringify(value, replacer, 2));
    }
    case 'yaml': {
      const yaml = await getYaml();
      return withBigInts((replacer) => yaml.dump(value, { indent: 2, lineWidth: 120, replacer }));
    }
    case 'toml': {
      // smol-toml requires an object at root
      if (value == null || typeof value !== 'object' || Array.isArray(value)) {
        return (await getToml()).stringify({ value });
      }
      return (await getToml()).stringify(value);
    }
    case 'xml': {
      const { XMLBuilder } = await getXml();
      const builder = new XMLBuilder({
        ignoreAttributes: false,
        attributeNamePrefix: '@_',
        format: true,
        indentBy: '  ',
        suppressEmptyNode: true
      });
      const wrapped = (typeof value === 'object' && value !== null && !Array.isArray(value))
        ? value
        : { root: value };
      return '<?xml version="1.0" encoding="UTF-8"?>\n' + builder.build(wrapped);
    }
    case 'csv':
    case 'tsv': {
      const delim = format === 'tsv' ? '\t' : delimiterForOption(options.delimiter);
      // Accept array of objects, array of arrays, or a single object (→ single row)
      let rows;
      if (Array.isArray(value)) {
        if (value.length && Array.isArray(value[0])) rows = value;
        else rows = objectsToRows(value);
      } else if (value && typeof value === 'object') {
        rows = objectsToRows([value]);
      } else {
        rows = [['value'], [value]];
      }
      return toDelimited(rows, delim);
    }
    case 'ndjson': {
      const arr = Array.isArray(value) ? value : [value];
      return arr.map((v) => stringifyJsonData(v)).join('\n');
    }
    default: throw new Error(`Unsupported target format: ${format}`);
  }
}
