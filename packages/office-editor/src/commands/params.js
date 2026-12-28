/**
 * Reads the parameter schema text the Craft engines publish per command, e.g.
 *   {"text": string, "raw"?: bool} | {"page": n} (note …)
 * A key without `?` is required. A schema can list alternatives joined by `|`; the command needs input only when every
 * alternative has a required key (`{"pos": Pos} | {"page": n}` needs one of them, `{"value"?: bool}` needs nothing).
 * The text after the object blocks (notes, return values) is ignored. Unparseable text counts as "no required keys"
 * and is reported as `unparsed`, so the model never blocks a command on a schema it could not read.
 */

/** Index after the balanced `open…close` block starting at `start` (strings skipped), or -1. */
function blockEnd(text, start, open, close) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      i += 1;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    } else if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Top-level keys of one `{…}` block: [{ name, optional }]. Word writes keys quoted (`{"text": string}`), Sheets and Slides bare
 * (`{rows, cols, rect?}`, `{path? | data: base64}`). A key after a `|` inside the block is an alternative of the key before
 * it, so it never counts as required.
 */
function blockKeys(block) {
  const keys = [];
  let depth = 0;
  let expectKey = false;
  let alternative = false;
  const push = (name, optional) => { keys.push({ name, optional: optional || alternative }); alternative = false; expectKey = false; };
  for (let i = 0; i < block.length; i += 1) {
    const char = block[i];
    if (char === '"') {
      let end = i + 1;
      while (end < block.length && block[end] !== '"') end += block[end] === '\\' ? 2 : 1;
      if (depth === 1 && expectKey) {
        let after = end + 1;
        const optional = block[after] === '?';
        if (optional) after += 1;
        if (block[after] === ':') push(block.slice(i + 1, end), optional);
        else expectKey = false;
      }
      i = end;
    } else if (depth === 1 && expectKey && /[A-Za-z_]/u.test(char)) {
      let end = i;
      while (end < block.length && /[\w.]/u.test(block[end])) end += 1;
      let after = end;
      const optional = block[after] === '?';
      if (optional) after += 1;
      const rest = block.slice(after).trimStart();
      if (/^[:,}|]/u.test(rest)) push(block.slice(i, end), optional); else expectKey = false;
      i = end - 1;
    } else if ('{[('.includes(char)) {
      depth += 1;
      expectKey = char === '{' && depth === 1;
    } else if ('}])'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 1) { expectKey = true; alternative = false; }
    else if (char === '|' && depth === 1) { expectKey = true; alternative = true; }
  }
  return keys;
}

export function parseParams(schema) {
  const text = String(schema ?? '').trim();
  const empty = { alternatives: [], required: [], optional: [], needsParams: false, unparsed: false };
  if (!text || text === '-' || text === '—') return empty;
  const alternatives = [];
  let position = 0;
  for (;;) {
    while (text[position] === ' ') position += 1;
    if (text[position] !== '{') break;
    const end = blockEnd(text, position, '{', '}');
    if (end < 0) return { ...empty, unparsed: true };
    const keys = blockKeys(text.slice(position, end));
    alternatives.push({ required: keys.filter(key => !key.optional).map(key => key.name), optional: keys.filter(key => key.optional).map(key => key.name) });
    position = end;
    while (text[position] === ' ') position += 1;
    if (text[position] === '(') { const close = blockEnd(text, position, '(', ')'); if (close > 0) position = close; }
    while (text[position] === ' ') position += 1;
    if (text[position] !== '|') break;
    position += 1;
  }
  if (!alternatives.length) return { ...empty, unparsed: true };
  const unique = names => [...new Set(names)];
  return {
    alternatives,
    required: unique(alternatives.flatMap(alternative => alternative.required)),
    optional: unique(alternatives.flatMap(alternative => alternative.optional)),
    needsParams: alternatives.every(alternative => alternative.required.length > 0),
    unparsed: false,
  };
}
