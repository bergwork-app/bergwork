import { t as tr } from '../i18n.js';
import React, { useCallback, useEffect, useRef } from 'react';
import { Button } from './button.jsx';
import { checkProgressBannerProps, createCancelOnce } from './contracts.js';
import { cx, UiIcon, UiSpinner } from './icon.jsx';

/**
 * A running job (loading a large PDF, OCR, export) with its progress. Contract (PDF-F11): Cancel is always there, and
 * the job is cancelled when the banner goes away before the job is `done` — e.g. because the document that owns it
 * was closed. Pass `onCancel(reason)` (reason 'user' or 'unmount') and/or an AbortController (`controller`); each is
 * called at most once. `value`/`max` give the progress; without them the bar is indeterminate.
 */
export function ProgressBanner({ label, detail, value, max = 1, onCancel, controller, cancelLabel = tr("Cancel"), done = false,
  tone = 'neutral', className, ...rest }) {
  checkProgressBannerProps({ onCancel, controller });
  const latest = useRef({ onCancel, controller });
  latest.current = { onCancel, controller };
  const job = useRef(null);
  if (!job.current) {
    job.current = createCancelOnce({
      onCancel: reason => latest.current.onCancel?.(reason),
      controller: { abort: reason => latest.current.controller?.abort?.(reason) },
    });
  }
  if (done) job.current.finish();
  // Cancel on unmount, but not on React StrictMode's rehearsal (cleanup and setup run back to back): the cancel waits
  // a microtask and is dropped when the effect ran again.
  const mounted = useRef(0);
  useEffect(() => {
    const generation = ++mounted.current;
    return () => queueMicrotask(() => { if (mounted.current === generation) job.current?.cancel('unmount'); });
  }, []);
  const cancel = useCallback(() => job.current?.cancel('user'), []);
  const known = Number.isFinite(value) && Number.isFinite(max) && max > 0;
  const fraction = known ? Math.min(1, Math.max(0, value / max)) : null;
  // Layout: icon, text (takes the room), bar (fixed), percent (fixed), Cancel. Narrow (phones): the text gets its own
  // row above the bar. The icon slot stays when the job is done (a check mark), so nothing moves.
  return <div {...rest} role="status" aria-live="polite" className={cx('oo-ui-banner', `is-${tone}`, done && 'is-done', className)}>
    <div className="oo-ui-banner-inner">
      <span className="oo-ui-banner-icon">{done ? <UiIcon name="check" /> : <UiSpinner />}</span>
      <div className="oo-ui-banner-text">
        <span className="oo-ui-banner-label">{label}</span>
        {detail && <span className="oo-ui-banner-detail">{detail}</span>}
      </div>
      <div className={cx('oo-ui-progress', fraction == null && 'is-indeterminate')} role="progressbar" aria-label={label}
        aria-valuemin={known ? 0 : undefined} aria-valuemax={known ? 100 : undefined}
        aria-valuenow={known ? Math.round(fraction * 100) : undefined}>
        <span className="oo-ui-progress-fill" style={fraction == null ? undefined : { width: `${fraction * 100}%` }} />
      </div>
      <span className="oo-ui-banner-percent">{fraction != null ? `${Math.round(fraction * 100)}%` : ''}</span>
      {/* Done: Cancel keeps its place (hidden), so the bar does not jump. */}
      <span className="oo-ui-banner-action" aria-hidden={done || undefined} style={done ? { visibility: 'hidden' } : undefined}>
        <Button variant="quiet" onClick={cancel} disabled={done} tabIndex={done ? -1 : undefined}>{cancelLabel}</Button>
      </span>
    </div>
  </div>;
}

/**
 * An AbortController per job that its owner (a document view, a panel) aborts when it unmounts or starts the next job:
 * `const startJob = useOwnedAbortController(); const controller = startJob();`.
 */
export function useOwnedAbortController() {
  const current = useRef(null);
  const mounted = useRef(0);
  useEffect(() => {
    const generation = ++mounted.current;
    return () => queueMicrotask(() => {
      if (mounted.current !== generation) return; // StrictMode rehearsal
      current.current?.abort('unmount');
      current.current = null;
    });
  }, []);
  return useCallback(() => {
    current.current?.abort('replaced');
    current.current = new AbortController();
    return current.current;
  }, []);
}
