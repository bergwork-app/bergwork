/**
 * Pure text transformations shared by the Text Tools UI and unit tests.
 * This module deliberately has no DOM dependencies.
 */

class LosslessJsonParser {
  constructor(text) {
    this.text = text;
    this.pos = 0;
  }

  parse() {
    this.skipWhitespace();
    if (this.pos === this.text.length) this.fail('Expected a JSON value');
    const value = this.parseValue();
    this.skipWhitespace();
    if (this.pos !== this.text.length) this.fail('Unexpected character');
    return value;
  }

  parseValue() {
    const ch = this.text[this.pos];
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === '"') return { type: 'string', value: this.parseString() };
    if (ch === '-' || /[0-9]/.test(ch || '')) return this.parseNumber();
    if (this.text.startsWith('true', this.pos)) return this.parseLiteral('true', true);
    if (this.text.startsWith('false', this.pos)) return this.parseLiteral('false', false);
    if (this.text.startsWith('null', this.pos)) return this.parseLiteral('null', null);
    this.fail('Expected a JSON value');
  }

  parseObject() {
    this.pos++;
    const entries = [];
    this.skipWhitespace();
    if (this.consume('}')) return { type: 'object', entries };
    while (this.pos < this.text.length) {
      if (this.text[this.pos] !== '"') this.fail('Expected a quoted property name');
      const key = this.parseString();
      this.skipWhitespace();
      if (!this.consume(':')) this.fail('Expected ":" after property name');
      this.skipWhitespace();
      entries.push({ key, value: this.parseValue() });
      this.skipWhitespace();
      if (this.consume('}')) return { type: 'object', entries };
      if (!this.consume(',')) this.fail('Expected "," or "}"');
      this.skipWhitespace();
    }
    this.fail('Unterminated object');
  }

  parseArray() {
    this.pos++;
    const items = [];
    this.skipWhitespace();
    if (this.consume(']')) return { type: 'array', items };
    while (this.pos < this.text.length) {
      items.push(this.parseValue());
      this.skipWhitespace();
      if (this.consume(']')) return { type: 'array', items };
      if (!this.consume(',')) this.fail('Expected "," or "]"');
      this.skipWhitespace();
    }
    this.fail('Unterminated array');
  }

  parseString() {
    const start = this.pos++;
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos++];
      if (ch === '\\') {
        this.pos++;
      } else if (ch === '"') {
        const raw = this.text.slice(start, this.pos);
        try { return JSON.parse(raw); } catch { this.fail('Invalid string escape', start); }
      } else if (ch.charCodeAt(0) < 0x20) {
        this.fail('Unescaped control character in string', this.pos - 1);
      }
    }
    this.fail('Unterminated string', start);
  }

  parseNumber() {
    const raw = this.text.slice(this.pos).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)?.[0];
    if (!raw) this.fail('Invalid number');
    this.pos += raw.length;
    return { type: 'number', raw };
  }

  parseLiteral(raw, value) {
    this.pos += raw.length;
    return { type: 'literal', value };
  }

  skipWhitespace() {
    while (/[\t\n\r ]/.test(this.text[this.pos] || '')) this.pos++;
  }

  consume(ch) {
    if (this.text[this.pos] !== ch) return false;
    this.pos++;
    return true;
  }

  fail(message, pos = this.pos) {
    const before = this.text.slice(0, pos);
    const line = before.split('\n').length;
    const lastBreak = before.lastIndexOf('\n');
    const column = pos - lastBreak;
    throw new SyntaxError(`${message} at line ${line}, column ${column}`);
  }
}

export function parseLosslessJson(text) {
  return new LosslessJsonParser(text).parse();
}

export function stringifyLosslessJson(root, { indent = 2, sortKeys = false } = {}) {
  const unit = indent === '\t' ? '\t' : ' '.repeat(Math.max(0, Number(indent) || 0));

  function render(node, depth) {
    if (node.type === 'number') return node.raw;
    if (node.type === 'string' || node.type === 'literal') return JSON.stringify(node.value);
    if (node.type === 'array') {
      if (!node.items.length) return '[]';
      if (!unit) return `[${node.items.map(item => render(item, depth + 1)).join(',')}]`;
      const pad = unit.repeat(depth + 1);
      return `[\n${pad}${node.items.map(item => render(item, depth + 1)).join(`,\n${pad}`)}\n${unit.repeat(depth)}]`;
    }
    const entries = sortKeys
      ? [...node.entries].sort((a, b) => a.key.localeCompare(b.key))
      : node.entries;
    if (!entries.length) return '{}';
    if (!unit) return `{${entries.map(entry => `${JSON.stringify(entry.key)}:${render(entry.value, depth + 1)}`).join(',')}}`;
    const pad = unit.repeat(depth + 1);
    return `{\n${pad}${entries.map(entry => `${JSON.stringify(entry.key)}: ${render(entry.value, depth + 1)}`).join(`,\n${pad}`)}\n${unit.repeat(depth)}}`;
  }

  return render(root, 0);
}

export function formatLosslessJson(text, options = {}) {
  return stringifyLosslessJson(parseLosslessJson(text), options);
}

function segments(text, granularity, locale) {
  if (typeof Intl?.Segmenter === 'function') {
    return [...new Intl.Segmenter(locale, { granularity }).segment(text)];
  }
  if (granularity === 'grapheme') return [...text].map(segment => ({ segment }));
  if (granularity === 'sentence') {
    return (text.match(/[^.!?。！？]+[.!?。！？]*/gu) || []).map(segment => ({ segment }));
  }
  return (text.match(/[\p{L}\p{M}\p{N}]+/gu) || []).map(segment => ({ segment, isWordLike: true }));
}

export function analyzeText(text, locale) {
  const graphemes = segments(text, 'grapheme', locale).map(item => item.segment);
  // Hyphenated compounds ("well-known", "e-mail") count as one word, as in word processors.
  const wordSegments = segments(text, 'word', locale);
  let wordCount = 0;
  wordSegments.forEach((item, index) => {
    if (!item.isWordLike) return;
    const joined = index >= 2 && /^[-‐‑]$/.test(wordSegments[index - 1].segment) && wordSegments[index - 2].isWordLike;
    if (!joined) wordCount++;
  });
  const sentenceParts = segments(text, 'sentence', locale).map(item => item.segment).filter(part => part.trim());
  const abbreviation = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc)|\b[ei]\.g)\.$/iu;
  let sentences = 0;
  let pending = '';
  sentenceParts.forEach(part => {
    pending += part;
    if (abbreviation.test(pending.trim())) return;
    sentences++;
    pending = '';
  });
  if (pending.trim()) sentences++;
  const paragraphs = text.trim() ? text.split(/\r?\n\s*\r?\n/).filter(part => part.trim()).length : 0;
  return {
    words: wordCount,
    characters: graphemes.length,
    charactersNoSpaces: graphemes.filter(segment => !/^\s+$/u.test(segment)).length,
    sentences,
    paragraphs,
    readingMinutes: Math.ceil(wordCount / 200),
  };
}

// A word for Title/Sentence case: letters, marks and digits, with inner apostrophes ("don't", "O’Neil").
const PROSE_WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;
// English minor words (the page is English) that Title Case leaves lower case unless they start or end a title or follow a colon/sentence end.
const TITLE_MINOR_WORDS = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'for', 'so', 'yet', 'as', 'at', 'by', 'in', 'of',
  'on', 'per', 'to', 'via', 'vs', 'from', 'into', 'onto', 'with']);

// Identifier words: split at everything that is not a letter, mark or digit (spaces, _, -, ., /, punctuation), at
// lower→Upper ("userName", "utf8String") and before the last capital of an acronym ("HTTPServer" → HTTP Server).
// Digits stay with their word ("utf8", "v2"); apostrophes vanish inside words ("don't" → dont).
export function identifierWords(text) {
  return text
    .replace(/([\p{L}\p{N}])['’](?=[\p{L}\p{N}])/gu, '$1')
    .replace(/([\p{Ll}\p{M}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}[\p{Ll}\p{M}])/gu, '$1 $2')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

function capitalize(word, locale) {
  const first = segments(word, 'grapheme', locale)[0]?.segment || '';
  return first.toLocaleUpperCase(locale) + word.slice(first.length).toLocaleLowerCase(locale);
}

function upperFirst(word, locale) {
  const first = segments(word, 'grapheme', locale)[0]?.segment || '';
  return first.toLocaleUpperCase(locale) + word.slice(first.length);
}

// Words whose capitals are meant: acronyms ("NASA", "PDFs") and inner capitals ("iPhone", "McDonald", "eBay").
// "hALLO" (caps lock) is not one. In text without any lower-case letter nothing is kept: it is all caps.
function keepsCapitals(word, textHasLower) {
  if (!textHasLower || [...word].length < 2) return false;
  const tail = word.slice(1);
  const stem = word.replace(/s$/u, '');
  if ([...stem].length >= 2 && !/\p{Ll}/u.test(stem)) return true;
  return /\p{Lu}/u.test(tail) && /\p{Ll}/u.test(tail);
}

function titleCase(text, locale) {
  const hasLower = /\p{Ll}/u.test(text);
  return text.split('\n').map(line => {
    const count = line.match(PROSE_WORD)?.length || 0;
    let index = -1;
    return line.replace(PROSE_WORD, (word, offset) => {
      index++;
      if (keepsCapitals(word, hasLower)) return word;
      const before = line.slice(Math.max(0, offset - 12), offset);
      const opensPhrase = index === 0 || /[:.!?;—–]\s*['"“‘(]?$/u.test(before);
      const lower = word.toLocaleLowerCase(locale);
      if (!opensPhrase && index < count - 1 && TITLE_MINOR_WORDS.has(lower)) return lower;
      return upperFirst(lower, locale);
    });
  }).join('\n');
}

function sentenceCase(text, locale) {
  const hasLower = /\p{Ll}/u.test(text);
  const words = text.replace(PROSE_WORD, word => {
    if (keepsCapitals(word, hasLower) || /^I(?:['’]\p{L}+)?$/u.test(word)) return word;
    return word.toLocaleLowerCase(locale);
  });
  return words.replace(/(^|[.!?。！？]\s+|\n\s*\n\s*)(['"“‘(]?)(\p{L})/gu, (_, prefix, quote, letter) => prefix + quote + letter.toLocaleUpperCase(locale));
}

export function convertTextCase(text, type, locale) {
  const perLine = join => text.split('\n').map(line => join(identifierWords(line))).join('\n');
  switch (type) {
    case 'upper': return text.toLocaleUpperCase(locale);
    case 'lower': return text.toLocaleLowerCase(locale);
    case 'title': return titleCase(text, locale);
    case 'sentence': return sentenceCase(text, locale);
    case 'camel': return perLine(words => words.map((word, i) => i === 0 ? word.toLocaleLowerCase(locale) : capitalize(word, locale)).join(''));
    case 'pascal': return perLine(words => words.map(word => capitalize(word, locale)).join(''));
    case 'snake': return perLine(words => words.map(word => word.toLocaleLowerCase(locale)).join('_'));
    case 'kebab': return perLine(words => words.map(word => word.toLocaleLowerCase(locale)).join('-'));
    default: return text;
  }
}

export function diffSequences(left, right, equals = (a, b) => a === b) {
  const n = left.length;
  const m = right.length;
  const max = n + m;
  const frontier = new Map([[1, 0]]);
  const trace = [];

  for (let distance = 0; distance <= max; distance++) {
    trace.push(new Map(frontier));
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const down = frontier.get(diagonal + 1) ?? -1;
      const rightward = frontier.get(diagonal - 1) ?? -1;
      let x = diagonal === -distance || (diagonal !== distance && rightward < down)
        ? Math.max(0, down)
        : rightward + 1;
      let y = x - diagonal;
      while (x < n && y < m && equals(left[x], right[y])) { x++; y++; }
      frontier.set(diagonal, x);
      if (x >= n && y >= m) return backtrackDiff(trace, left, right);
    }
  }
  return [];
}

function backtrackDiff(trace, left, right) {
  let x = left.length;
  let y = right.length;
  const result = [];

  for (let distance = trace.length - 1; distance >= 0; distance--) {
    const frontier = trace[distance];
    const diagonal = x - y;
    const down = frontier.get(diagonal + 1) ?? -1;
    const rightward = frontier.get(diagonal - 1) ?? -1;
    const previousDiagonal = diagonal === -distance || (diagonal !== distance && rightward < down)
      ? diagonal + 1
      : diagonal - 1;
    const previousX = Math.max(0, frontier.get(previousDiagonal) ?? 0);
    const previousY = previousX - previousDiagonal;

    while (x > previousX && y > previousY) {
      result.push({ type: 'same', value: left[x - 1] });
      x--; y--;
    }
    if (distance === 0) break;
    if (x === previousX) {
      result.push({ type: 'add', value: right[y - 1] });
      y--;
    } else {
      result.push({ type: 'remove', value: left[x - 1] });
      x--;
    }
  }
  return result.reverse();
}

function comparisonKey(line, { ignoreWhitespace = false, ignoreCase = false } = {}) {
  let key = line;
  if (ignoreWhitespace) key = key.trim().replace(/\s+/gu, ' ');
  if (ignoreCase) key = key.toLocaleLowerCase();
  return key;
}

function inlineDiff(left, right) {
  const tokenize = value => value.match(/\s+|[\p{L}\p{M}\p{N}_]+|[^\s]/gu) || [];
  const operations = diffSequences(tokenize(left), tokenize(right));
  return {
    left: operations.filter(operation => operation.type !== 'add'),
    right: operations.filter(operation => operation.type !== 'remove'),
  };
}

export function diffTextLines(leftText, rightText, options = {}) {
  const toLines = text => text.replace(/\r\n?/g, '\n').split('\n').map(text => ({
    text,
    key: comparisonKey(text, options),
  }));
  const operations = diffSequences(toLines(leftText), toLines(rightText), (a, b) => a.key === b.key);
  const rows = [];
  let leftLine = 1;
  let rightLine = 1;

  for (let index = 0; index < operations.length;) {
    const operation = operations[index];
    if (operation.type === 'same') {
      rows.push({ type: 'same', left: operation.value.text, right: operation.value.text, leftLine: leftLine++, rightLine: rightLine++ });
      index++;
      continue;
    }
    const removed = [];
    const added = [];
    while (index < operations.length && operations[index].type !== 'same') {
      const current = operations[index++];
      (current.type === 'remove' ? removed : added).push(current.value.text);
    }
    const count = Math.max(removed.length, added.length);
    for (let offset = 0; offset < count; offset++) {
      const left = removed[offset];
      const right = added[offset];
      if (left !== undefined && right !== undefined) {
        const parts = inlineDiff(left, right);
        rows.push({ type: 'change', left, right, leftParts: parts.left, rightParts: parts.right, leftLine: leftLine++, rightLine: rightLine++ });
      } else if (left !== undefined) {
        rows.push({ type: 'remove', left, right: '', leftLine: leftLine++, rightLine: null });
      } else {
        rows.push({ type: 'add', left: '', right, leftLine: null, rightLine: rightLine++ });
      }
    }
  }
  return rows;
}

export function collapseUnchangedRows(rows, context = 3) {
  const result = [];
  for (let index = 0; index < rows.length;) {
    if (rows[index].type !== 'same') {
      result.push(rows[index++]);
      continue;
    }
    let end = index;
    while (end < rows.length && rows[end].type === 'same') end++;
    const length = end - index;
    const keepStart = index === 0 ? 0 : Math.min(context, length);
    const keepEnd = end === rows.length ? 0 : Math.min(context, length - keepStart);
    if (length > keepStart + keepEnd + 1) {
      result.push(...rows.slice(index, index + keepStart));
      result.push({ type: 'skip', count: length - keepStart - keepEnd });
      result.push(...rows.slice(end - keepEnd, end));
    } else {
      result.push(...rows.slice(index, end));
    }
    index = end;
  }
  return result;
}

function advanceRegexIndex(text, index, unicode) {
  if (!unicode) return index + 1;
  const point = text.codePointAt(index);
  return index + (point !== undefined && point > 0xFFFF ? 2 : 1);
}

export function executeRegex(pattern, text, flags, { limit = 1000, replacement = '' } = {}) {
  const expression = new RegExp(pattern, flags);
  const matches = [];
  let truncated = false;

  if (flags.includes('g')) {
    let match;
    while ((match = expression.exec(text)) !== null) {
      if (matches.length === limit) {
        truncated = true;
        break;
      }
      matches.push(match);
      if (match[0].length === 0) {
        expression.lastIndex = advanceRegexIndex(text, expression.lastIndex, flags.includes('u') || flags.includes('v'));
      }
    }
  } else {
    const match = expression.exec(text);
    if (match) matches.push(match);
  }

  return {
    matches,
    truncated,
    replacement: text.replace(new RegExp(pattern, flags), replacement),
    extracted: matches.map(match => match[0]).join('\n'),
  };
}

export function findAndReplace(text, search, replacement, {
  useRegex = false,
  caseSensitive = false,
  replaceAll = true,
} = {}) {
  if (!search) return text;
  const source = useRegex ? search : search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flags = `${replaceAll ? 'g' : ''}${caseSensitive ? '' : 'i'}u`;
  return text.replace(new RegExp(source, flags), replacement);
}

export function sortTextLines(text, { descending = false, natural = true, caseSensitive = false } = {}) {
  const collator = new Intl.Collator(undefined, { numeric: natural, sensitivity: caseSensitive ? 'variant' : 'base' });
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  lines.sort((a, b) => collator.compare(a, b) * (descending ? -1 : 1));
  return lines.join('\n');
}

export function deduplicateTextLines(text, { caseSensitive = false, trim = false, removeEmpty = false } = {}) {
  const seen = new Set();
  return text.replace(/\r\n?/g, '\n').split('\n').filter(line => {
    const comparable = trim ? line.trim() : line;
    if (removeEmpty && !comparable) return false;
    const key = caseSensitive ? comparable : comparable.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(line => trim ? line.trim() : line).join('\n');
}

export function cleanTextWhitespace(text, {
  trimLines = true,
  collapseSpaces = true,
  removeEmpty = false,
} = {}) {
  let lines = text.replace(/\r\n?/g, '\n').split('\n').map(line => {
    let cleaned = line;
    if (collapseSpaces) cleaned = cleaned.replace(/[\t ]+/g, ' ');
    if (trimLines) cleaned = cleaned.trim();
    return cleaned;
  });
  if (removeEmpty) lines = lines.filter(Boolean);
  return lines.join('\n');
}

export function numberTextLines(text, { start = 1, separator = '. ' } = {}) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const first = Number.isFinite(Number(start)) ? Number(start) : 1;
  const width = String(first + Math.max(0, lines.length - 1)).length;
  return lines.map((line, index) => `${String(first + index).padStart(width, '0')}${separator}${line}`).join('\n');
}
