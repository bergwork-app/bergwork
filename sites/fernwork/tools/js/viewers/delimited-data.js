const DELIMITERS = [',', ';', '\t', '|'];

export function decodeDelimitedBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16LE', bom: true };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = new Uint8Array(bytes.length - 2);
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      swapped[i - 2] = bytes[i + 1];
      swapped[i - 1] = bytes[i];
    }
    return { text: new TextDecoder('utf-16le').decode(swapped), encoding: 'UTF-16BE', bom: true };
  }
  const offset = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset)), encoding: 'UTF-8', bom: offset === 3 };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'Windows-1252', bom: false };
  }
}

export function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((cell) => cell === '')) rows.pop();
  return rows;
}

export function detectDelimiter(text, preferred = '') {
  if (preferred) return preferred;
  const sample = text.slice(0, 256 * 1024);
  let best = { delimiter: ',', score: -Infinity };
  for (const delimiter of DELIMITERS) {
    const rows = parseDelimited(sample, delimiter).filter((row) => row.some((cell) => cell !== '')).slice(0, 80);
    if (!rows.length) continue;
    const frequencies = new Map();
    rows.forEach((row) => frequencies.set(row.length, (frequencies.get(row.length) || 0) + 1));
    const [width, matching] = [...frequencies.entries()].sort((a, b) => b[1] - a[1])[0];
    const consistency = matching / rows.length;
    const score = width > 1 ? (consistency * 100) + Math.min(width, 20) : consistency;
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

export function parseDelimitedBytes(input, preferredDelimiter = '') {
  const decoded = decodeDelimitedBytes(input);
  const delimiter = detectDelimiter(decoded.text, preferredDelimiter);
  // The line ending of the first line, so saving writes the file's own (Excel's CSV uses CRLF).
  const firstBreak = decoded.text.search(/[\r\n]/);
  const eol = firstBreak >= 0 && decoded.text[firstBreak] === '\r' && decoded.text[firstBreak + 1] === '\n' ? '\r\n' : '\n';
  return { ...decoded, delimiter, eol, rows: parseDelimited(decoded.text, delimiter) };
}

export function maxRowWidth(rows, minimum = 1) {
  let width = minimum;
  for (const row of rows || []) width = Math.max(width, row?.length || 0);
  return width;
}
