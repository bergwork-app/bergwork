// The journal's sidecar of a checkpoint's binding records: exactly the bytes of
// `new TextEncoder().encode(JSON.stringify(records))`, but encoded in blocks
// that are kept between checkpoints of one session. A checkpoint precedes every
// text and style commit; on a plan with 43 641 bindings encoding them all took
// 180-210 ms of the 0.55 s commit (PDF-A15 step 4), while a commit changes a
// handful of records.
//
// Block boundaries depend on the records' Stable IDs (content-defined), so
// deleting or appending a record re-encodes one block instead of shifting every
// block after it. A block is reused only when each of its records has the same
// keys in the same order and the same values as at the last encoding: primitives
// equal, arrays of primitives equal element by element, objects identical and
// deeply frozen plain data (which cannot have changed since). Anything else is
// encoded again, so reuse never changes the output.
//
// Each block has an ID that is never given to other bytes (a random prefix per
// encoder and a counter), so the journal can store a block once and share it
// between the sidecars of later checkpoints (`blocks`: ID and byte length of
// each block in order; the sidecar is `[` + the blocks joined by `,` + `]`).
//
// `warm(records)` encodes the blocks ahead in slices (the worker does it while
// idle), so the first checkpoint after opening a plan does not pay for all of them.

const BOUNDARY_MASK = 0x1ff; // ~512 records per block
const MAX_BLOCK_RECORDS = 2048;

const encoder = new TextEncoder();
const COMMA = 0x2c;

function stableIdHash(value) {
  // FNV-1a over the last code units (where Stable IDs differ); only decides block boundaries.
  let hash = 0x811c9dc5;
  const text = String(value ?? '');
  for (let index = Math.max(0, text.length - 24); index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function isPlainData(value) {
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Calls visit(start, end) for each block of records, in order.
function forEachBlock(records, visit) {
  let start = 0;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const boundary = index === records.length - 1 || index + 1 - start >= MAX_BLOCK_RECORDS ||
      (stableIdHash(record?.stableId) & BOUNDARY_MASK) === 0 ||
      records[index + 1]?.pageId !== record?.pageId;
    if (!boundary) continue;
    if (visit(start, index + 1) === false) return false;
    start = index + 1;
  }
  return true;
}

export function createBindingsSidecarEncoder() {
  // Objects verified as deeply frozen plain data (immutable from then on).
  const immutable = new WeakSet();
  let blocks = new Map();
  const prefix = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let blockCount = 0;
  const blockId = () => `${prefix}-${(blockCount += 1).toString(36)}`;

  // Only the record's own values are added to the set (fewer entries: a record holds a handful of nested objects).
  const deeplyFrozen = (value, depth = 0) => {
    if (value === null || typeof value !== 'object') return typeof value !== 'function';
    if (immutable.has(value)) return true;
    if (depth > 32 || !Object.isFrozen(value) || !isPlainData(value)) return false;
    for (const key in value) {
      if (!deeplyFrozen(value[key], depth + 1)) return false;
    }
    if (depth === 0) immutable.add(value);
    return true;
  };

  // An object counts as unchanged only if it was found deeply frozen when its block was encoded.
  const sameValue = (next, previous) => {
    if (next === previous) return next === null || typeof next !== 'object' || immutable.has(next);
    if (!Array.isArray(next) || !Array.isArray(previous) || next.length !== previous.length) return false;
    for (let index = 0; index < next.length; index += 1) {
      const item = next[index];
      if (item !== previous[index] || (item !== null && typeof item === 'object')) return false;
    }
    return true;
  };

  // `previous` is what a block remembers of a record: its keys in order and own copies of the values (arrays
  // copied), so a later change to an array shared with the caller cannot make a stale block look current.
  const sameRecord = (next, previous) => {
    if (next === null || typeof next !== 'object' || !previous) return false;
    const { keys, values } = previous;
    let count = 0;
    for (const key in next) {
      if (keys[count] !== key || !sameValue(next[key], values[count])) return false;
      count += 1;
    }
    return count === keys.length;
  };

  const remember = record => {
    const keys = [];
    const values = [];
    for (const key in record) {
      const value = record[key];
      keys.push(key);
      if (Array.isArray(value)) values.push([...value]);
      else {
        if (value !== null && typeof value === 'object') deeplyFrozen(value);
        values.push(value);
      }
    }
    return { keys, values };
  };

  // Returns the block and whether it was reused; a block is kept only when its first record has a Stable ID.
  const encodeBlock = (records, start, end) => {
    const first = records[start];
    const cached = typeof first?.stableId === 'string' ? blocks.get(first.stableId) : null;
    if (cached && cached.records.length === end - start) {
      let reusable = true;
      for (let index = start; index < end && reusable; index += 1) {
        reusable = sameRecord(records[index], cached.records[index - start]);
      }
      if (reusable) return [cached, true];
    }
    const parts = new Array(end - start);
    const remembered = new Array(end - start);
    for (let index = start; index < end; index += 1) {
      const record = records[index];
      parts[index - start] = JSON.stringify(record);
      remembered[index - start] = record !== null && typeof record === 'object' ? remember(record) : null;
    }
    return [{ id: blockId(), records: remembered, bytes: encoder.encode(parts.join(',')) }, false];
  };

  return {
    encode(records) {
      if (!Array.isArray(records)) throw new TypeError('Binding records must be an array.');
      const nextBlocks = new Map();
      const chunks = [];
      let reusedRecords = 0;
      forEachBlock(records, (start, end) => {
        const firstId = records[start]?.stableId;
        // A Stable ID starts at most one kept block.
        const [block, reused] = nextBlocks.has(firstId)
          ? [{ id: blockId(), bytes: encoder.encode(records.slice(start, end).map(item => JSON.stringify(item)).join(',')) }, false]
          : encodeBlock(records, start, end);
        if (typeof firstId === 'string' && !nextBlocks.has(firstId)) nextBlocks.set(firstId, block);
        if (reused) reusedRecords += end - start;
        chunks.push(block);
      });
      blocks = nextBlocks;
      let length = 2 + Math.max(0, chunks.length - 1);
      for (const chunk of chunks) length += chunk.bytes.byteLength;
      const bytes = new Uint8Array(length);
      bytes[0] = 0x5b; // [
      let offset = 1;
      chunks.forEach((chunk, index) => {
        if (index) bytes[offset++] = COMMA;
        bytes.set(chunk.bytes, offset);
        offset += chunk.bytes.byteLength;
      });
      bytes[offset] = 0x5d; // ]
      return { bytes, blocks: chunks.map(chunk => ({ id: chunk.id, length: chunk.bytes.byteLength })), reusedRecords };
    },

    // Encodes the blocks of `records` ahead; `step(budgetMs)` works for about that long and returns true when done.
    // Blocks are added to the kept ones; the next encode() keeps only those it uses.
    warm(records) {
      const ranges = [];
      forEachBlock(records, (start, end) => { ranges.push([start, end]); });
      let next = 0;
      return {
        step(budgetMs = 8) {
          const until = performance.now() + budgetMs;
          while (next < ranges.length && performance.now() < until) {
            const [start, end] = ranges[next];
            next += 1;
            const firstId = records[start]?.stableId;
            if (typeof firstId !== 'string') continue;
            const [block, reused] = encodeBlock(records, start, end);
            if (!reused) blocks.set(firstId, block);
          }
          return next >= ranges.length;
        },
      };
    },
  };
}
