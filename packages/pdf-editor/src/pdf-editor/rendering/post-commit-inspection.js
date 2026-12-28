// @ts-check

/**
 * The worker emits this proof only after a one-for-one replacement retained
 * every untouched native object handle at the same top-level index.
 *
 * @param {object} result
 * @param {number} pageIndex
 */
export function hasTopologyPreservingReplacementProof(result, pageIndex) {
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 0) return false;
  const pages = result?.diagnostics?.timing?.topologyPreservingTextReplacementPages;
  return Array.isArray(pages) && pages.some(value => value === pageIndex);
}

/**
 * Cross-page and nested edits always need a canonical readback. A changed
 * Page Epoch normally does too, except when the worker proved that the sole
 * structural replacement preserved every untouched top-level binding.
 *
 * @param {object} input
 * @param {boolean} input.crossesPages
 * @param {boolean} input.nested
 * @param {number} input.committedPageEpoch
 * @param {number} input.inspectedPageEpoch
 * @param {object} input.result
 * @param {number} input.pageIndex
 */
export function requiresImmediateCommittedPageInspection({
  crossesPages,
  nested,
  committedPageEpoch,
  inspectedPageEpoch,
  result,
  pageIndex,
}) {
  if (crossesPages || nested) return true;
  if (committedPageEpoch === inspectedPageEpoch) return false;
  return !hasTopologyPreservingReplacementProof(result, pageIndex);
}

/**
 * Canonical refinement must not enter the single PDFium FIFO ahead of the
 * visible rasters for the current revision.
 *
 * @param {object} input
 * @param {number} input.currentRevision
 * @param {{ revision: number, required: boolean, covered: boolean } | null | undefined} input.coverage
 * @param {number} input.schedulerRunning
 * @param {number} input.schedulerQueued
 * @param {number} input.pendingCommitCount
 */
// Rückmeldung 21.11.: a lone commit's page readback starts after a short quiet time (Seite 1: 640 -> ~200 ms to the
// paint). Commits on the same page within about a second form a series; it keeps the earlier, longer debounce (with
// its extensions) until the page is quiet again, so a series costs at most one early readback at its start.
export const QUIET_PAGE_REINSPECTION_DELAY_MS = 150;
export const PAGE_COMMIT_SERIES_WINDOW_MS = 1_000;
export const SERIES_PAGE_REINSPECTION_DELAYS_MS = Object.freeze([600, 1_200, 2_400]);

/**
 * The debounce before a committed page is read back again.
 *
 * @param {object} input
 * @param {number} input.now
 * @param {number | null | undefined} input.previousCommitAt the previous commit's answer on this page
 * @param {boolean} input.previousReadbackPending this page's previous readback has not settled yet
 * @param {number} [input.attempt]
 */
export function pageReinspectionDelay({ now, previousCommitAt, previousReadbackPending, attempt = 0 }) {
  const series = attempt > 0 || previousReadbackPending === true ||
    (Number.isFinite(previousCommitAt) && now - Number(previousCommitAt) <= PAGE_COMMIT_SERIES_WINDOW_MS);
  const delay = series
    ? SERIES_PAGE_REINSPECTION_DELAYS_MS[attempt] ?? SERIES_PAGE_REINSPECTION_DELAYS_MS.at(-1)
    : QUIET_PAGE_REINSPECTION_DELAY_MS;
  return { series, delay };
}

/**
 * A readback that a commit overtook is not published: a newer commit on the page superseded it, a commit is still
 * in flight, or the native revision moved since it started. The page is read back once more after that commit.
 *
 * @param {object} input
 * @param {boolean} input.superseded
 * @param {number} input.startedRevision
 * @param {number} input.currentRevision
 * @param {number} input.pendingCommitCount
 */
export function isStalePageReinspection({ superseded, startedRevision, currentRevision, pendingCommitCount }) {
  if (superseded || pendingCommitCount > 0) return true;
  return Number(startedRevision) !== Number(currentRevision);
}

export function canStartDeferredPageInspection({
  currentRevision,
  coverage,
  schedulerRunning,
  schedulerQueued,
  pendingCommitCount,
}) {
  if (pendingCommitCount > 0 || schedulerRunning > 0 || schedulerQueued > 0) return false;
  if (!coverage?.required) return true;
  return coverage.revision === currentRevision && coverage.covered === true;
}
