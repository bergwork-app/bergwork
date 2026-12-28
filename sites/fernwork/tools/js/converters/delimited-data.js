const DELIMITERS = [',', ';', '\t', '|'];
const SAMPLE_CHARS = 64 * 1024;
const PROGRESS_STEP = 1 << 20;

/** `onProgress(fraction)` is called about every megabyte of text (the worker reports it). */
export function parseDelimited(text, delimiter, onProgress) {
  const rows = [];
  let cur = '', row = [], inQuotes = false;
  const push = () => { row.push(cur); cur = ''; };
  const endRow = () => { push(); rows.push(row); row = []; };
  let nextReport = PROGRESS_STEP;
  for (let i = 0; i < text.length; i++) {
    if (onProgress && i >= nextReport) { onProgress(i / text.length); nextReport += PROGRESS_STEP; }
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) push();
    else if (ch === '\n') endRow();
    else if (ch === '\r') { if (text[i + 1] === '\n') i++; endRow(); }
    else cur += ch;
  }
  if (cur !== '' || row.length) endRow();
  while (rows.length && rows.at(-1).length === 1 && rows.at(-1)[0] === '') rows.pop();
  return rows;
}

/** Lines of a text without splitting it (a split of 26 MB took a second on the page). */
export function countLines(text) {
  let lines = 1;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines += 1;
  return lines;
}

/** The head of a long text, ending on a whole line: enough to recognise a delimiter or a format. */
export function textSample(text, length = SAMPLE_CHARS) {
  if (text.length <= length) return text;
  const end = text.lastIndexOf('\n', length);
  return text.slice(0, end > 0 ? end + 1 : length);
}

export function detectDelimiter(text) {
  let best = { delimiter: '', score: 0 };
  // The first 50 rows decide, so only the head of the text is parsed (a 7 MB file took 2 s per delimiter before).
  const sample = textSample(text);
  for (const delimiter of DELIMITERS) {
    const rows = parseDelimited(sample, delimiter).slice(0, 50);
    if (!rows.length) continue;
    const counts = new Map();
    for (const row of rows) {
      if (row.length > 1) counts.set(row.length, (counts.get(row.length) || 0) + 1);
    }
    const [columns = 0, matches = 0] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] || [];
    const score = matches * 100 + columns;
    if (matches && score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

export function delimiterForOption(option, text = '') {
  const map = { comma: ',', semicolon: ';', tab: '\t', pipe: '|' };
  return map[option] || detectDelimiter(text) || ',';
}

export function toDelimited(rows, delimiter) {
  const esc = (value) => {
    const string = value == null ? '' : String(value);
    return string.includes('"') || string.includes(delimiter) || /[\r\n]/.test(string)
      ? `"${string.replace(/"/g, '""')}"`
      : string;
  };
  return rows.map((row) => row.map(esc).join(delimiter)).join('\n');
}

export function coerceDelimitedValue(value, inferTypes = false) {
  if (!inferTypes) return value ?? '';
  if (value === undefined || value === null || value === '') return value === '' ? '' : null;
  if (/^-?\d+$/.test(value)) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value;
  }
  if (/^-?(?:(?:\d+\.\d*|\d*\.\d+)(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)$/.test(value)) {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  return value;
}

export function decodeTextBuffer(buffer, encoding = 'auto') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (encoding !== 'auto') return new TextDecoder(encoding).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
