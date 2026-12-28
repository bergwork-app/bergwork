// @ts-check

export const RebindStatus = Object.freeze({
  BOUND: 'bound',
  MISSING: 'missing',
  AMBIGUOUS: 'ambiguous',
});

/**
 * @typedef {object} ObjectFingerprint
 * @property {string} kind
 * @property {readonly number[]} matrix
 * @property {readonly number[]} bounds
 * @property {string | null} contentHash
 * @property {readonly string[]} resourceHashes
 * @property {readonly number[]} formPath
 */

/**
 * @param {unknown} values
 * @param {number} length
 * @param {string} name
 * @returns {readonly number[]}
 */
function finiteTuple(values, length, name) {
  if (!Array.isArray(values) || values.length !== length || values.some((value) => !Number.isFinite(value))) {
    throw new TypeError(`${name} must contain ${length} finite values.`);
  }
  return Object.freeze(values.map(Number));
}

/**
 * @param {object} input
 * @param {string} input.kind
 * @param {number[]} input.matrix
 * @param {number[]} input.bounds
 * @param {string | null} [input.contentHash]
 * @param {string[]} [input.resourceHashes]
 * @param {number[]} [input.formPath]
 * @returns {ObjectFingerprint}
 */
export function createObjectFingerprint({
  kind,
  matrix,
  bounds,
  contentHash = null,
  resourceHashes = [],
  formPath = [],
}) {
  if (typeof kind !== 'string' || !kind) throw new TypeError('Fingerprint kind is required.');
  if (contentHash != null && (typeof contentHash !== 'string' || !contentHash)) {
    throw new TypeError('contentHash must be null or a non-empty string.');
  }
  if (!Array.isArray(resourceHashes) || resourceHashes.some((hash) => typeof hash !== 'string' || !hash)) {
    throw new TypeError('resourceHashes must contain non-empty strings.');
  }
  if (!Array.isArray(formPath) || formPath.some((index) => !Number.isSafeInteger(index) || index < 0)) {
    throw new TypeError('formPath must contain non-negative integer indexes.');
  }
  return Object.freeze({
    kind,
    matrix: finiteTuple(matrix, 6, 'matrix'),
    bounds: finiteTuple(bounds, 4, 'bounds'),
    contentHash,
    resourceHashes: Object.freeze([...new Set(resourceHashes)].sort()),
    formPath: Object.freeze([...formPath]),
  });
}

/**
 * @param {readonly number[]} left
 * @param {readonly number[]} right
 * @returns {number}
 */
function numericDistance(left, right) {
  return left.reduce((sum, value, index) => sum + Math.abs(value - right[index]), 0);
}

/**
 * Lower scores are better. Infinity means structurally incompatible.
 *
 * @param {ObjectFingerprint} expected
 * @param {ObjectFingerprint} candidate
 * @returns {number}
 */
export function fingerprintDistance(expected, candidate) {
  if (expected.kind !== candidate.kind) return Number.POSITIVE_INFINITY;
  if (expected.formPath.join('/') !== candidate.formPath.join('/')) return Number.POSITIVE_INFINITY;
  if (
    expected.contentHash != null &&
    candidate.contentHash != null &&
    expected.contentHash !== candidate.contentHash
  ) {
    return Number.POSITIVE_INFINITY;
  }
  if (
    expected.resourceHashes.length &&
    candidate.resourceHashes.length &&
    expected.resourceHashes.join('|') !== candidate.resourceHashes.join('|')
  ) {
    return Number.POSITIVE_INFINITY;
  }
  return numericDistance(expected.matrix, candidate.matrix) +
    numericDistance(expected.bounds, candidate.bounds);
}

/**
 * @typedef {object} RebindCandidate
 * @property {string} locator
 * @property {ObjectFingerprint} fingerprint
 */

/**
 * Never silently chooses between equivalent candidates.
 *
 * @param {ObjectFingerprint} expected
 * @param {readonly RebindCandidate[]} candidates
 * @param {{ maxDistance?: number, ambiguityEpsilon?: number }} [options]
 * @returns {{ status: string, locator: string | null, candidates: readonly string[], distance: number | null }}
 */
export function rebindStableObject(
  expected,
  candidates,
  { maxDistance = 0.25, ambiguityEpsilon = 1e-9 } = {},
) {
  const ranked = candidates
    .map((candidate) => ({
      locator: candidate.locator,
      distance: fingerprintDistance(expected, candidate.fingerprint),
    }))
    .filter((candidate) => Number.isFinite(candidate.distance) && candidate.distance <= maxDistance)
    .sort((left, right) => left.distance - right.distance || left.locator.localeCompare(right.locator));

  if (!ranked.length) {
    return Object.freeze({
      status: RebindStatus.MISSING,
      locator: null,
      candidates: Object.freeze([]),
      distance: null,
    });
  }
  const bestDistance = ranked[0].distance;
  const equivalent = ranked.filter(
    (candidate) => Math.abs(candidate.distance - bestDistance) <= ambiguityEpsilon,
  );
  if (equivalent.length !== 1) {
    return Object.freeze({
      status: RebindStatus.AMBIGUOUS,
      locator: null,
      candidates: Object.freeze(equivalent.map((candidate) => candidate.locator)),
      distance: bestDistance,
    });
  }
  return Object.freeze({
    status: RebindStatus.BOUND,
    locator: equivalent[0].locator,
    candidates: Object.freeze([equivalent[0].locator]),
    distance: bestDistance,
  });
}

export class PageEpochRegistry {
  #epochs = new Map();

  /**
   * @param {string} pageId
   * @returns {number}
   */
  current(pageId) {
    if (typeof pageId !== 'string' || !pageId) throw new TypeError('pageId is required.');
    return this.#epochs.get(pageId) || 0;
  }

  /**
   * @param {string} pageId
   * @returns {number}
   */
  invalidate(pageId) {
    const next = this.current(pageId) + 1;
    this.#epochs.set(pageId, next);
    return next;
  }

  /**
   * @param {string} pageId
   * @param {number} epoch
   * @returns {boolean}
   */
  isCurrent(pageId, epoch) {
    return Number.isSafeInteger(epoch) && epoch >= 0 && this.current(pageId) === epoch;
  }
}
