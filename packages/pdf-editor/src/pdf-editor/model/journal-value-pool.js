// @ts-check

// Equal parts of the kernel journal are kept once (journal fix, 2026-11-23). Every journal entry's UI transition holds
// two or three editable snapshots of the document (`before`, `after`, `optimisticAfter`), and each Undo and Redo
// writes another entry with the same states swapped. Stored as independent copies, the page's layer order (a list of
// every object key on an edited page) and the edited line's text edit were kept again with every step: three
// page-sized string lists and about five text edits per edit+Undo pair, without bound
// (interne Notiz journal-layer-order-copies-per-step). The pool hands out one frozen instance per distinct value,
// so a state the journal already holds is referenced, not copied; structured clone (IndexedDB) keeps that sharing.
//
// Values are plain data (objects, arrays, strings, finite numbers, booleans, null, undefined). A value is interned
// exactly as given: key order, `undefined` and -0 count, so a command payload keeps its precise shape. An interned
// value is deeply frozen and must never be changed; to change it, copy it.
//
// Identity is exact. A node is looked up by a hash of its own level (keys, scalars, the pool IDs of its children) and
// then compared shallowly with the candidate; equal children are the same instance, so a shallow comparison is a deep
// one. A hash collision only costs a comparison. The pool holds its nodes strongly in two generations of at most
// `generationSize` nodes each (a node used again moves to the newer one), so it stays bounded however long the
// journal grows; a value that fell out of both is simply stored once more.

const OBJECT = 0x6f;
const ARRAY = 0x61;

function isPlainObject(value) {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sameScalar(left, right) {
  return Object.is(left, right);
}

// Nodes whose hashes collide (rare); a plain array would be mistaken for an interned array node.
class Collisions {
  constructor(nodes) {
    this.nodes = nodes;
  }
}

export class JournalValuePool {
  /** @type {WeakMap<object, number>} */
  #ids = new WeakMap();
  #nextId = 1;
  /** @type {Map<number, object>} */
  #current = new Map();
  /** @type {Map<number, object>} */
  #previous = new Map();
  #generationSize;

  constructor({ generationSize = 100_000 } = {}) {
    this.#generationSize = Math.max(1, Number(generationSize) || 1);
  }

  /** True when `value` is a node this pool handed out (deeply frozen, shared). */
  owns(value) {
    return value !== null && typeof value === 'object' && this.#ids.has(value);
  }

  /**
   * The pool's instance of `value`: deeply frozen, the same object for every equal value still in the pool.
   * @template T
   * @param {T} value
   * @returns {T}
   */
  intern(value) {
    return /** @type {T} */ (this.#intern(value));
  }

  #intern(value) {
    if (value === null || typeof value !== 'object') {
      this.#checkScalar(value);
      return value;
    }
    if (this.#ids.has(value)) return value;
    if (Array.isArray(value)) {
      const items = new Array(value.length);
      let h1 = 0x811c9dc5 ^ ARRAY;
      let h2 = 0x9e3779b9 ^ value.length;
      for (let index = 0; index < value.length; index += 1) {
        const item = this.#intern(value[index]);
        items[index] = item;
        [h1, h2] = this.#hashValue(h1, h2, item);
      }
      return this.#node(items, null, h1, h2);
    }
    if (!isPlainObject(value)) {
      throw new TypeError(`Journal values must be plain data, not ${Object.prototype.toString.call(value)}.`);
    }
    const keys = Object.keys(value);
    const items = new Array(keys.length);
    let h1 = 0x811c9dc5 ^ OBJECT;
    let h2 = 0x9e3779b9 ^ keys.length;
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      [h1, h2] = this.#hashString(h1, h2, key);
      const item = this.#intern(/** @type {Record<string, unknown>} */ (value)[key]);
      items[index] = item;
      [h1, h2] = this.#hashValue(h1, h2, item);
    }
    return this.#node(items, keys, h1, h2);
  }

  #checkScalar(value) {
    if (
      value === null || value === undefined ||
      typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) return;
    throw new TypeError(`Journal values must be plain data, not ${typeof value}.`);
  }

  #hashString(h1, h2, text) {
    h1 = Math.imul(h1 ^ 0x22, 0x01000193);
    h2 = Math.imul(h2 ^ text.length, 0x5bd1e995);
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      h1 = Math.imul(h1 ^ code, 0x01000193);
      h2 = Math.imul(h2 ^ code, 0x5bd1e995);
      h2 ^= h2 >>> 15;
    }
    return [h1, h2];
  }

  #hashValue(h1, h2, item) {
    if (item !== null && typeof item === 'object') {
      const id = /** @type {number} */ (this.#ids.get(item));
      h1 = Math.imul(h1 ^ 0x23, 0x01000193);
      h1 = Math.imul(h1 ^ (id & 0xffff), 0x01000193);
      h1 = Math.imul(h1 ^ (id >>> 16), 0x01000193);
      h2 = Math.imul(h2 ^ id, 0x5bd1e995);
      h2 ^= h2 >>> 13;
      return [h1, h2];
    }
    if (typeof item === 'string') return this.#hashString(h1, h2, item);
    const tag = item === undefined ? 'u' : item === null ? 'n'
      : typeof item === 'boolean' ? (item ? 't' : 'f')
        : Object.is(item, -0) ? '-0' : `#${item}`;
    return this.#hashString(h1 ^ 0x5f, h2, tag);
  }

  #matches(candidate, items, keys) {
    if (keys == null) {
      if (!Array.isArray(candidate) || candidate.length !== items.length) return false;
      for (let index = 0; index < items.length; index += 1) {
        if (!sameScalar(candidate[index], items[index])) return false;
      }
      return true;
    }
    if (Array.isArray(candidate)) return false;
    const candidateKeys = Object.keys(candidate);
    if (candidateKeys.length !== keys.length) return false;
    for (let index = 0; index < keys.length; index += 1) {
      if (candidateKeys[index] !== keys[index]) return false;
      if (!sameScalar(candidate[keys[index]], items[index])) return false;
    }
    return true;
  }

  #find(generation, hash, items, keys) {
    const held = generation.get(hash);
    if (!held) return null;
    if (!(held instanceof Collisions)) return this.#matches(held, items, keys) ? held : null;
    for (const candidate of held.nodes) if (this.#matches(candidate, items, keys)) return candidate;
    return null;
  }

  #remember(generation, hash, node) {
    const held = generation.get(hash);
    if (!held) {
      generation.set(hash, node);
      return;
    }
    if (held instanceof Collisions) held.nodes.push(node);
    else generation.set(hash, new Collisions([held, node]));
  }

  #node(items, keys, h1, h2) {
    const hash = ((h1 >>> 0) * 0x200000) + ((h2 >>> 0) & 0x1fffff);
    const current = this.#find(this.#current, hash, items, keys);
    if (current) return current;
    let node = this.#find(this.#previous, hash, items, keys);
    if (!node) {
      if (keys == null) {
        node = items;
      } else {
        node = {};
        for (let index = 0; index < keys.length; index += 1) {
          // Same semantics as Object.fromEntries (a "__proto__" key stays data).
          Object.defineProperty(node, keys[index], {
            value: items[index], enumerable: true, writable: true, configurable: true,
          });
        }
      }
      Object.freeze(node);
      this.#ids.set(node, this.#nextId);
      this.#nextId += 1;
    }
    if (this.#current.size >= this.#generationSize) {
      this.#previous = this.#current;
      this.#current = new Map();
    }
    this.#remember(this.#current, hash, node);
    return node;
  }
}
