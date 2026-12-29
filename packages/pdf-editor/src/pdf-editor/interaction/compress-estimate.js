import { t as tr } from '../i18n.js';
// The Optimize panel's expected size (C1): the chosen mode runs once in the background on the current document and
// the panel shows the result before anything is downloaded; "Optimize" then hands out that same file when the document
// has not changed since. Raster copies are not estimated (a page render each), they keep their confirmation card.
import { useEffect, useRef, useState } from 'react';

export const ESTIMATED_PROFILES = new Set(['vector', 'images']);

// A number per document state object (documents are replaced, not changed), for cache and estimate keys.
const stateNumbers = new WeakMap();
let nextStateNumber = 1;
export function documentStateKey(doc) {
  if (!doc) return 0;
  if (!stateNumbers.has(doc)) stateNumbers.set(doc, nextStateNumber++);
  return stateNumbers.get(doc);
}

/**
 * A cache of one compression per key (document state, mode, options): `run(key, compute)` starts `compute` once and
 * returns its promise; a later call with the same key gets the same promise, so the panel's estimate and the export
 * never compress twice. `onProgress` of the newest caller receives the progress.
 */
export function createCompressionCache() {
  let entry = null;
  return {
    run(key, compute, onProgress = null) {
      if (!entry || entry.key !== key) {
        const next = { key, progress: onProgress, promise: null };
        next.promise = compute(value => next.progress?.(value));
        // A failed run is not kept: the next try computes again.
        next.promise.catch(() => { if (entry === next) entry = null; });
        entry = next;
      } else if (onProgress) {
        entry.progress = onProgress;
      }
      return entry.promise;
    },
    clear() { entry = null; },
  };
}

/**
 * { state: 'idle'|'busy'|'ready'|'failed', size, originalSize, kept } for `key`, worked out after a short pause. One
 * estimate runs at a time: a key that changes meanwhile is worked out when the running one ends.
 */
export function useCompressEstimate(estimate, key, enabled) {
  const [result, setResult] = useState({ state: 'idle', key: '' });
  const [finishedRuns, setFinishedRuns] = useState(0);
  const running = useRef(false);
  const estimateRef = useRef(estimate);
  estimateRef.current = estimate;
  useEffect(() => {
    if (!enabled || running.current || (result.key === key && result.state !== 'busy')) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      const work = estimateRef.current?.();
      if (!work) return;
      running.current = true;
      Promise.resolve(work).then(blob => {
        if (cancelled || !blob) return;
        const info = blob.fernworkOptimization || {};
        setResult({ state: 'ready', key, size: blob.size, originalSize: info.inputSize || 0,
          kept: Boolean(info.sizeRejected || blob.size >= info.inputSize) });
      }).catch(() => { if (!cancelled) setResult({ state: 'failed', key }); })
        .finally(() => { running.current = false; setFinishedRuns(count => count + 1); });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [key, enabled, finishedRuns]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!enabled) return { state: 'idle', key };
  return result.key === key ? result : { state: 'busy', key };
}

/** The panel line for an estimate, or '' when there is nothing to say. */
export function compressEstimateText(estimate, formatFileSize) {
  if (estimate.state === 'busy') return tr('Working out the expected size…');
  if (estimate.state === 'failed') return tr('The expected size could not be worked out; Optimize still tries.');
  if (estimate.state !== 'ready') return '';
  if (estimate.kept) {
    return tr("Expected: no smaller than the original ({size}). You get the original file back; a smaller image resolution or a raster copy may help.", { size: formatFileSize(estimate.originalSize) });
  }
  const saved = estimate.originalSize ? Math.round((1 - estimate.size / estimate.originalSize) * 100) : 0;
  return tr("Expected: {size} (−{saved}% of {original}).", { size: formatFileSize(estimate.size), saved, original: formatFileSize(estimate.originalSize) });
}
